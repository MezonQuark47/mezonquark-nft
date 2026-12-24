import { useEffect, useState } from 'react'
import { burn, transfer, transferArguments } from '../../../registry/src/commands.ts'
import { api } from '../api.ts'
import { myPieces, useMintCheck, useRegistryAdmin, type MyPiece } from '../data.ts'
import { plateNo, shortHash, shortParty, shortUri } from '../format.ts'
import { href } from '../router.ts'
import { ConfirmButton, Drawer, Empty, HashBars, Plate, Spinner, VerifiedMedia, useLoad, useToast } from '../ui.tsx'
import { verifiedJson } from '../verify.ts'
import { useWallet } from '../wallet.tsx'
import { ConnectPrompt } from './Connect.tsx'

const PARTY = /^[A-Za-z0-9_-][A-Za-z0-9_:.-]{0,184}::1220[0-9a-f]{64}$/

function Attributes({ piece }: { piece: MyPiece }) {
  const [doc, setDoc] = useState<Record<string, unknown> | null>()
  useEffect(() => {
    let live = true
    setDoc(undefined)
    if (!piece.metadataUri || !piece.metadataSha256) return setDoc(null)
    verifiedJson(piece.metadataUri, piece.metadataSha256).then((d) => live && setDoc(d ?? null))
    return () => {
      live = false
    }
  }, [piece.metadataUri, piece.metadataSha256])
  if (doc === undefined) return <Spinner label="checking the metadata" />
  if (doc === null) return piece.metadataUri ? <p className="error-line">The metadata file does not match its ledger hash; it is not shown.</p> : null
  const attrs = Array.isArray(doc.attributes) ? (doc.attributes as Array<{ trait_type: string; value: string | number }>) : []
  return (
    <div className="attrs">
      {typeof doc.description === 'string' && <p className="lede small">{doc.description}</p>}
      {attrs.length > 0 && (
        <ul className="traits">
          {attrs.map((a, i) => (
            <li key={i}>
              <span className="trait-type">{a.trait_type}</span>
              <span className="trait-value">{String(a.value)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function SendForm({ piece, onSent }: { piece: MyPiece; onSent: () => void }) {
  const { wallet, devWallets } = useWallet()
  const admin = useRegistryAdmin()
  const toast = useToast()
  const [receiver, setReceiver] = useState('')
  const [busy, setBusy] = useState(false)
  const valid = PARTY.test(receiver.trim()) && receiver.trim() !== wallet?.party

  async function send() {
    if (!wallet || !admin || !valid) return
    setBusy(true)
    try {
      const args = transferArguments({ admin, sender: wallet.party, receiver: receiver.trim(), collectionId: piece.collectionId, holdingCids: [piece.contractId] })
      const factory = await api.transferFactory(args)
      await wallet.submit([transfer(factory.factoryId, args, factory.choiceContext)], factory.choiceContext.disclosedContracts)
      toast('ok', `${piece.name} is offered to ${shortParty(receiver.trim())}; it moves when they accept`)
      onSent()
    } catch (err) {
      toast('err', err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  if (piece.locked) return <p className="muted">This piece waits in an open offer. Withdraw the offer under Offers to send it elsewhere.</p>
  const others = devWallets.filter((d) => d.party !== wallet?.party)
  return (
    <form
      className="send"
      onSubmit={(e) => {
        e.preventDefault()
        void send()
      }}
    >
      <label className="field">
        <span className="field-label">Send to party</span>
        <input className="mono" value={receiver} onChange={(e) => setReceiver(e.target.value)} placeholder="name::1220…" spellCheck={false} />
      </label>
      {others.length > 0 && (
        <div className="quick">
          {others.map((d) => (
            <button key={d.name} type="button" className="chip" onClick={() => setReceiver(d.party)}>
              {d.name}
            </button>
          ))}
        </div>
      )}
      <button className="btn is-primary" type="submit" disabled={!valid || busy}>
        {busy ? 'Sending…' : 'Send as an offer'}
      </button>
      <span className="muted small">The receiver accepts or rejects. Until then the piece stays with you, locked.</span>
    </form>
  )
}

function BurnPiece({ piece, onBurned }: { piece: MyPiece; onBurned: () => void }) {
  const { wallet } = useWallet()
  const toast = useToast()
  const [busy, setBusy] = useState(false)

  async function run() {
    if (!wallet) return
    setBusy(true)
    try {
      await wallet.submit([burn(piece.contractId)])
      toast('ok', `${piece.name} is burned`)
      onBurned()
    } catch (err) {
      toast('err', err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="burn">
      <ConfirmButton label="Burn this piece" question="It will be gone for good." busy={busy} onConfirm={() => void run()} />
    </div>
  )
}

export function Mine() {
  const { wallet, version, bump } = useWallet()
  const admin = useRegistryAdmin()
  const pieces = useLoad(() => (wallet && admin ? myPieces(wallet, admin) : Promise.resolve([] as MyPiece[])), [wallet?.party, admin, version])
  const { collections, doubtAbout } = useMintCheck(pieces.data)
  const [open, setOpen] = useState<MyPiece>()
  const done = () => {
    setOpen(undefined)
    bump()
  }

  if (!wallet) return <div className="page"><ConnectPrompt why="Your NFTs live in your wallet; the gallery reads them from there." /></div>

  const groups = new Map<string, MyPiece[]>()
  for (const p of pieces.data ?? []) groups.set(p.collectionId, [...(groups.get(p.collectionId) ?? []), p])

  return (
    <div className="page mine">
      <header className="page-head reveal">
        <p className="eyebrow">{shortParty(wallet.party)}</p>
        <h1>
          My <em>pieces</em>
        </h1>
        <p className="lede">Read from your wallet through the standard holding interface. Each picture is hashed again here before it is shown.</p>
      </header>

      {pieces.loading && !pieces.data && <Spinner label="reading your wallet" />}
      {pieces.error && <p className="error-line">{pieces.error}</p>}
      {pieces.data && !pieces.data.length && (
        <Empty title="No pieces yet">
          Mint into a <a className="link" href={href({ page: 'create' })}>collection of your own</a>, or accept an offer someone sent you.
        </Empty>
      )}

      {[...groups].map(([cid, list]) => (
        <section key={cid} className="group">
          <header className="section-head">
            <h2>
              <a href={href({ page: 'collection', id: cid })}>{collections?.get(cid)?.name ?? cid}</a>
            </h2>
            <span className="rule" />
            <span className="section-note">
              {list.length} piece{list.length === 1 ? '' : 's'}
            </span>
          </header>
          <div className="plate-grid">
            {list.map((p, i) => (
              <Plate
                key={p.contractId}
                tokenId={p.tokenId}
                name={p.name}
                mediaUri={p.mediaUri}
                mediaSha256={p.mediaSha256}
                tag={doubtAbout(p) ? 'not from its mint?' : p.locked ? 'offered' : undefined}
                onOpen={() => setOpen(p)}
                delay={40 + Math.min(i, 16) * 40}
              />
            ))}
          </div>
        </section>
      ))}

      <Drawer open={!!open} onClose={() => setOpen(undefined)} title={open ? `${plateNo(open.tokenId)} · ${open.name}` : ''}>
        {open && (
          <div className="detail">
            <div className="detail-media">
              <VerifiedMedia uri={open.mediaUri} sha256={open.mediaSha256} alt={open.name} />
            </div>
            {doubtAbout(open) && (
              <p className="warning">
                Careful: {plateNo(open.tokenId)} {doubtAbout(open)}.
              </p>
            )}
            <Attributes piece={open} />
            <dl className="facts">
              <div>
                <dt>Collection</dt>
                <dd>{collections?.get(open.collectionId)?.name ?? open.collectionId}</dd>
              </div>
              <div>
                <dt>Media</dt>
                <dd className="mono">{shortUri(open.mediaUri)}</dd>
              </div>
              <div>
                <dt>SHA-256</dt>
                <dd className="mono hash-row">
                  <HashBars sha256={open.mediaSha256} width={64} lit />
                  {shortHash(open.mediaSha256, 10, 8)}
                </dd>
              </div>
              {open.creator && (
                <div>
                  <dt>Creator</dt>
                  <dd className="mono">{shortParty(open.creator)}</dd>
                </div>
              )}
            </dl>
            <SendForm piece={open} onSent={done} />
            {!open.locked && <BurnPiece key={open.contractId} piece={open} onBurned={done} />}
          </div>
        )}
      </Drawer>
    </div>
  )
}
