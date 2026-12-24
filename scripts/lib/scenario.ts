// The end-to-end scenario, the same for local and external parties: a
// creator opens a collection through the directory the registry API hands
// out, mints, and sends NFTs through the standard transfer factory; the
// collector accepts or rejects with the choice context from the registry API.
// Then an offer runs out unanswered, the admin writes an NFT no mint made, and
// the creator closes the collection.

import { createHash } from 'node:crypto'
import { answerOffer, burn, closeMinting, createCollection, exercise, mint, noExtraArgs, transfer, transferArguments, type OfferAction } from '../../registry/src/commands.ts'
import { allCreatedOf, createdOf, type DisclosedContract, type JsonLedger } from '../../registry/src/ledger.ts'
import { EXPIRE_LOCK_KEY, I, META_KEYS, T, type CollectionPayload, type NftPayload, type OfferPayload } from '../../registry/src/templates.ts'
import type { Actor } from './actors.ts'

export interface Api {
  get(path: string): Promise<{ status: number; body: any }>
  post(path: string, body: unknown): Promise<{ status: number; body: any }>
  upload(bytes: Uint8Array, token?: string): Promise<{ status: number; body: any }>
}

export interface Env {
  admin: string
  /** Acts as the admin on its node. */
  adminLedger: JsonLedger
  api: Api
  check: (label: string, ok: boolean, detail?: unknown) => void
  log: (...args: unknown[]) => void
}

interface HoldingView {
  owner: string
  instrumentId: { admin: string; id: string }
  amount: string
  lock: unknown
  meta: { values: Record<string, string> }
}

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Reads again for a few seconds: a node learns of another node's transaction a moment later. */
async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let tries = 0; ; tries++) {
    const value = await read()
    if (done(value) || tries >= 20) return value
    await sleep(250)
  }
}

/** What a refused submission said, or undefined when it went through. */
const refusal = (p: Promise<unknown>) => p.then(() => undefined, (err: unknown) => (err instanceof Error ? err.message : String(err)))

export async function runScenario(env: Env, alice: Actor, bob: Actor): Promise<void> {
  const { api, admin, adminLedger, check, log } = env

  // 0. A creator's key opens an upload session; nothing else does.
  if (alice.key && bob.key) {
    const picture = Buffer.concat([Buffer.from('GIF89a'), Buffer.from(alice.party)])
    const signIn = async (signer: NonNullable<Actor['key']>) => {
      const asked = await api.post('/media/v1/session/challenge', { party: alice.party })
      return api.post('/media/v1/session', { message: asked.body.message, signature: signer.signText(asked.body.message), publicKey: signer.publicKey })
    }
    check('uploading without a session is refused (401)', (await api.upload(picture)).status === 401)
    check("Bob's key opens no session for Alice (401)", (await signIn(bob.key)).status === 401)
    const session = await signIn(alice.key)
    check("Alice's key, checked against her party id, opens one", session.status === 201 && session.body.party === alice.party, session.body)
    const stored = await api.upload(picture, session.body.token)
    check('with it her file is stored under its hash', stored.status === 201 && stored.body.sha256 === sha256(picture), stored.body)
  }

  // 1. Open a collection through the directory. A creator racing another
  //    one for the directory just tries again with the new one.
  const dir = await api.get('/nft/v1/directory')
  check('directory is served with its disclosure', dir.status === 200 && !!dir.body.disclosedContract?.createdEventBlob, dir.body)
  const info = {
    name: 'Night Orbs',
    symbol: 'ORB',
    description: 'End-to-end test collection.',
    coverUri: 'ipfs://bafycover',
    coverSha256: sha256('cover image bytes'),
    royaltyBps: 500,
  }
  const createTx = await (async () => {
    for (let attempt = 1; ; attempt++) {
      const d = attempt === 1 ? dir : await api.get('/nft/v1/directory')
      try {
        return await alice.submit([createCollection(d.body.contractId, alice.party, info, 10)], [d.body.disclosedContract as DisclosedContract])
      } catch (err) {
        if (attempt >= 3) throw err
      }
    }
  })()
  const created = createdOf(createTx, T.Collection)
  const collection = created?.createArgument as CollectionPayload | undefined
  check('collection created by the creator alone', !!collection && collection.creator === alice.party, createTx)
  if (!created || !collection) throw new Error('no collection, cannot continue')
  const collectionId = collection.collectionId
  const usedUp = await eventually(() => api.get(`/nft/v1/directory?contractId=${dir.body.contractId}`), (r) => r.status === 404)
  check('the directory she used is gone (404), so the next creator gets a new one', usedUp.status === 404, usedUp.body)
  // An instrument is its admin and its id together: another registry may use the same id.
  const ours = (h: { view: HoldingView }) => h.view.instrumentId.admin === admin && h.view.instrumentId.id === collectionId
  log(`collection ${collectionId}`)

  // 2. Mint three pieces.
  const items = ['1', '2', '3'].map((n) => ({
    name: `Night Orb #${n}`,
    mediaUri: `ipfs://bafyorb${n}`,
    mediaSha256: sha256(`orb ${n} image bytes`),
    metadataUri: `ipfs://bafymeta${n}`,
    metadataSha256: sha256(`orb ${n} metadata`),
  }))
  const mintTx = await alice.submit([mint(created.contractId, items)])
  const minted = allCreatedOf(mintTx, T.Nft).map((e) => ({ cid: e.contractId, p: e.createArgument as NftPayload }))
  check('three NFTs minted with token ids 1-3', minted.map((m) => m.p.nft.tokenId).join() === '1,2,3', minted)
  const cids = new Map(minted.map((m) => [m.p.nft.tokenId, m.cid]))

  // 3. What a wallet sees: CIP-0056 holdings with the media in the metadata.
  const holdings = (await alice.ledger.queryInterface<HoldingView>(alice.party, I.HoldingV1)).filter(ours)
  const first = holdings.find((h) => h.view.meta.values[META_KEYS.tokenId] === '1')
  check('wallet sees 3 holdings of the collection', holdings.length === 3, holdings)
  check(
    'holding carries amount 1 and the media link and hash',
    !!first &&
      Number(first.view.amount) === 1 &&
      first.view.meta.values[META_KEYS.mediaUri] === items[0].mediaUri &&
      first.view.meta.values[META_KEYS.mediaSha256] === items[0].mediaSha256,
    first,
  )
  const v2 = await alice.ledger.queryInterface<{ account: { owner: string | null } }>(alice.party, I.HoldingV2)
  check('CIP-0112 holding view names the owner', v2.some((h) => h.view.account.owner === alice.party))

  // 4. Registry metadata.
  const inst = await eventually(() => api.get(`/registry/metadata/v1/instruments/${collectionId}`), (r) => r.body.totalSupply === '3')
  check('instrument metadata: symbol, 0 decimals, supply 3', inst.body.symbol === 'ORB' && inst.body.decimals === 0 && inst.body.totalSupply === '3', inst.body)

  // 5. Send #1 to Bob and let him accept.
  const transferArgs = (tokenIds: string[], receiver = bob.party, validForMs = 3600_000) =>
    transferArguments({ admin, sender: alice.party, receiver, collectionId, holdingCids: tokenIds.map((id) => cids.get(id)!), validForMs })
  const send = async (tokenIds: string[], validForMs?: number) => {
    const args = transferArgs(tokenIds, bob.party, validForMs)
    const f = await api.post('/registry/transfer-instruction/v1/transfer-factory', { choiceArguments: args })
    check(`transfer factory for #${tokenIds.join(',')} is an offer`, f.status === 200 && f.body.transferKind === 'offer', f.body)
    const tx = await alice.submit([transfer(f.body.factoryId, args, f.body.choiceContext)], f.body.choiceContext.disclosedContracts)
    const offer = createdOf(tx, T.Offer)
    if (!offer) throw new Error('no transfer offer created')
    await eventually(() => bob.ledger.query<OfferPayload>(bob.party, [T.Offer]), (offers) => offers.some((o) => o.contractId === offer.contractId))
    return offer.contractId
  }
  const contextFor = (offerId: string, action: OfferAction, status = 200) =>
    eventually(() => api.post(`/registry/transfer-instruction/v1/${encodeURIComponent(offerId)}/choice-contexts/${action}`, { meta: {} }), (r) => r.status === status)
  const act = async (who: Actor, offerId: string, action: OfferAction) => {
    const ctx = await contextFor(offerId, action)
    check(`${action} context discloses the locked NFTs`, ctx.status === 200 && ctx.body.disclosedContracts.length > 0, ctx.body)
    return who.submit([answerOffer(offerId, action, ctx.body)], ctx.body.disclosedContracts)
  }
  const nftOf = async (owner: Actor, tokenId: string) =>
    (await owner.ledger.query<NftPayload>(owner.party, [T.Nft])).find((n) => n.payload.owner === owner.party && n.payload.admin === admin && n.payload.nft.collectionId === collectionId && n.payload.nft.tokenId === tokenId)
  /** The NFT once it is free again, and its new contract id noted for the next send. */
  const freed = async (tokenId: string) => {
    const nft = await eventually(() => nftOf(alice, tokenId), (n) => !!n && n.payload.lock == null)
    if (nft) cids.set(tokenId, nft.contractId)
    return nft
  }

  const offer1 = await send(['1'])
  const pending = await bob.ledger.queryInterface<{ transfer: { receiver: string } }>(bob.party, I.TransferInstructionV1)
  check('Bob sees the pending offer', pending.some((p) => p.contractId === offer1 && p.view.transfer.receiver === bob.party))
  const offerSeenByBob = (await bob.ledger.query<OfferPayload>(bob.party, [T.Offer])).find((o) => o.contractId === offer1)
  check('Bob sees the picture before accepting', offerSeenByBob?.payload.nfts[0]?.mediaUri === items[0].mediaUri, offerSeenByBob)
  const locked = await nftOf(alice, '1')
  check('#1 stays with Alice, locked, while pending', !!locked?.payload.lock, locked)

  // On a node that does not host Alice, the locked NFT is unknown: accepting
  // only works with the registry's disclosures.
  if (alice.ledger.baseUrl !== bob.ledger.baseUrl) {
    const blind = (await refusal(bob.submit([exercise(I.TransferInstructionV1, offer1, 'TransferInstruction_Accept', { extraArgs: noExtraArgs })]))) ?? 'accepted'
    check("accepting without the registry's disclosures fails on Bob's node", /could not be found|CONTRACT_NOT_FOUND/i.test(blind), blind)
    log(`     (Bob's node said: ${blind.slice(0, 160)})`)
  }

  await act(bob, offer1, 'accept')
  const bobHoldings = (await bob.ledger.queryInterface<HoldingView>(bob.party, I.HoldingV1)).filter(ours)
  check(
    'Bob holds #1 with its media',
    bobHoldings.length === 1 && bobHoldings[0].view.owner === bob.party && bobHoldings[0].view.meta.values[META_KEYS.mediaSha256] === items[0].mediaSha256,
    bobHoldings,
  )
  const gone = await contextFor(offer1, 'accept', 404)
  check('an accepted offer has no context any more (404)', gone.status === 404, gone.body)

  // 6. Bob rejects #2: Alice has it back, unlocked.
  const offer2 = await send(['2'])
  await act(bob, offer2, 'reject')
  const back = await freed('2')
  check('rejected #2 is back with Alice, unlocked', !!back && back.payload.lock == null, back)

  // 7. Alice withdraws an offer of #3.
  const offer3 = await send(['3'])
  await act(alice, offer3, 'withdraw')
  await freed('3')
  const mine = (await alice.ledger.queryInterface<HoldingView>(alice.party, I.HoldingV1)).filter(ours)
  check('Alice holds #2 and #3, both unlocked', mine.length === 2 && mine.every((h) => h.view.lock == null), mine)

  // 8. Registry API answers.
  const self = await api.post('/registry/transfer-instruction/v1/transfer-factory', { choiceArguments: transferArgs(['2'], alice.party) })
  check('a transfer to oneself is a self-transfer', self.body.transferKind === 'self', self.body)
  const wrong = await api.post('/registry/transfer-instruction/v1/transfer-factory', { choiceArguments: { ...transferArgs(['2']), expectedAdmin: bob.party } })
  check('a wrong expected admin is refused (400)', wrong.status === 400, wrong.body)
  const tokens = await api.get(`/nft/v1/collections/${collectionId}/tokens`)
  const text = JSON.stringify(tokens.body)
  check('public token list has all 3 pieces', tokens.body.items?.length === 3, tokens.body)
  check('public token list names no owner', ![alice.party, bob.party].some((p) => text.includes(p.split('::')[0]) || text.includes(p.split('::')[1])))
  const supply = await api.get(`/registry/metadata/v1/instruments/${collectionId}`)
  check('supply is still 3', supply.body.totalSupply === '3', supply.body)

  // 9. An offer runs out. Bob never answers, and Alice needs neither him nor
  //    his node to use her pieces again.
  const validForMs = 15_000
  const deadline = Date.now() + validForMs
  const stale = await send(['2', '3'], validForMs)
  for (const id of ['2', '3']) cids.set(id, (await nftOf(alice, id))!.contractId)
  const tooEarly = await refusal(alice.submit([burn(cids.get('3')!)]))
  check('while the offer is open its pieces are held', /locked in a transfer offer until/.test(tooEarly ?? ''), tooEarly)
  await sleep(Math.max(0, deadline + 1000 - Date.now()))
  const again = await send(['2'])
  await alice.submit([burn(cids.get('3')!)])
  check('after the deadline Alice offers #2 again and burns #3', (await nftOf(alice, '3')) === undefined)
  const cleared = await contextFor(stale, 'reject')
  check('the old offer has nothing left to unlock, and the registry says so', cleared.body.choiceContextData?.values?.[EXPIRE_LOCK_KEY]?.value === false && cleared.body.disclosedContracts.length === 0, cleared.body)
  await bob.submit([answerOffer(stale, 'reject', cleared.body)], cleared.body.disclosedContracts)
  await act(bob, again, 'accept')
  check('Bob clears the old offer and accepts #2 from the new one', !!(await nftOf(bob, '2')))

  // 10. The admin co-signs every NFT, so it can write one without the mint.
  //     The API holds each piece against its collection and tells it apart.
  const byHand: NftPayload = { admin, owner: admin, nft: { ...minted[0].p.nft, tokenId: '4', name: 'Never minted' }, lock: null }
  const wrote = createdOf(await adminLedger.submit([admin], [{ CreateCommand: { templateId: T.Nft, createArguments: byHand } }]), T.Nft)!
  const seen = await eventually(() => api.get(`/nft/v1/collections/${collectionId}`), (r) => r.body.irregular?.length > 0)
  check('a piece no mint made is reported and not counted', seen.body.irregular?.join() === '4' && seen.body.supply === 2 && seen.body.minted === 3, seen.body)
  const listed = await api.get(`/nft/v1/collections/${collectionId}/tokens`)
  check('and it is not in the public token list', listed.body.items?.map((t: { tokenId: string }) => t.tokenId).join() === '1,2', listed.body)
  await adminLedger.submit([admin], [burn(wrote.contractId)])

  // 11. Alice closes the collection. Nobody mints into it again, she included.
  const closed = createdOf(await alice.submit([closeMinting(createdOf(mintTx, T.Collection)!.contractId)]), T.Collection)!
  const tooLate = await refusal(alice.submit([mint(closed.contractId, items.slice(0, 1))]))
  check('after Alice closes minting, even she cannot mint', /Minting is closed/.test(tooLate ?? ''), tooLate)
  const shut = await eventually(() => api.get(`/nft/v1/collections/${collectionId}`), (r) => r.body.mintingOpen === false)
  check('and the public listing says so', shut.body.mintingOpen === false && shut.body.minted === 3, shut.body)
}
