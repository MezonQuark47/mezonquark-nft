import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { after, before, describe, it } from 'node:test'
import { DevWallets, devWalletRoutes } from '../src/devwallet.ts'
import { serve } from '../src/http.ts'
import type { DamlCommand, DisclosedContract, JsonLedger } from '../src/ledger.ts'
import { UploadSessions } from '../src/sessions.ts'

// A ledger that records what the dev wallet asks of it.
class RecordingLedger {
  submitted: Array<{ actAs: string[]; commands: DamlCommand[]; disclosed: DisclosedContract[] }> = []
  users: Array<{ user: string; parties: string[] }> = []
  as() {
    return this
  }
  async listParties() {
    return ['nft-dev-alice::1220aa']
  }
  async allocateParty(hint: string) {
    return `${hint}::1220bb`
  }
  async ensureUser(user: string, parties: string[]) {
    this.users.push({ user, parties })
  }
  async query(party: string, templateIds: string[]) {
    return [{ contractId: '00c1', templateId: templateIds[0], payload: { owner: party } }]
  }
  async queryInterface(party: string) {
    return [{ contractId: '00h1', templateId: 'pkg:MezonQuarkNft.Nft:Nft', view: { owner: party } }]
  }
  async submit(actAs: string[], commands: DamlCommand[], disclosed: DisclosedContract[]) {
    this.submitted.push({ actAs, commands, disclosed })
    return { updateId: 'u1', effectiveAt: '', events: [{ CreatedEvent: { contractId: '00n1', templateId: 'pkg:MezonQuarkNft.Nft:Nft', createArgument: { owner: actAs[0] } } }] }
  }
}

const APP = 'http://localhost:5173'

describe('dev wallet', () => {
  const ledger = new RecordingLedger()
  const sessions = new UploadSessions()
  let server: Server
  let base = ''
  before(async () => {
    const wallets = new DevWallets(ledger as unknown as JsonLedger)
    await wallets.ready()
    server = await serve(devWalletRoutes(wallets, sessions, [APP]), 0)
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  after(() => server.close())

  const call = (path: string, body?: unknown, origin = APP) =>
    fetch(`${base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: body === undefined ? undefined : JSON.stringify(body),
    })

  it('reuses existing parties, creates missing ones, and gives one user all of them', async () => {
    const list = (await (await call('/dev/v1/wallets')).json()) as Array<{ name: string; party: string }>
    assert.deepEqual(list.map((w) => w.name), ['alice', 'bob', 'carol'])
    assert.equal(list[0].party, 'nft-dev-alice::1220aa')
    assert.equal(list[1].party, 'nft-dev-bob::1220bb')
    assert.deepEqual(ledger.users.at(-1)?.parties.length, 3)
  })

  it('reads active contracts by template or interface', async () => {
    const byTemplate = (await (await call('/dev/v1/wallets/alice/active-contracts', { templateId: '#mezonquark-nft:MezonQuarkNft.Collection:Collection' })).json()) as Array<{ payload: unknown }>
    assert.deepEqual(byTemplate[0].payload, { owner: 'nft-dev-alice::1220aa' })
    const byInterface = (await (await call('/dev/v1/wallets/bob/active-contracts', { interfaceId: '#splice-api-token-holding-v1:Splice.Api.Token.HoldingV1:Holding' })).json()) as Array<{ view: unknown }>
    assert.deepEqual(byInterface[0].view, { owner: 'nft-dev-bob::1220bb' })
    assert.equal((await call('/dev/v1/wallets/alice/active-contracts', { templateId: 'not an id' })).status, 400)
    assert.equal((await call('/dev/v1/wallets/zed/active-contracts', { templateId: '#mezonquark-nft:MezonQuarkNft.Nft:Nft' })).status, 404)
  })

  it('submits as the wallet party only, with checked commands', async () => {
    const command = { ExerciseCommand: { templateId: '#mezonquark-nft:MezonQuarkNft.Collection:Collection', contractId: '00c1', choice: 'Collection_Mint', choiceArgument: { items: [] } } }
    const r = await call('/dev/v1/wallets/alice/submit', { commands: [command], disclosedContracts: [] })
    assert.equal(r.status, 200)
    const body = (await r.json()) as { updateId: string; created: Array<{ contractId: string }> }
    assert.equal(body.updateId, 'u1')
    assert.equal(body.created[0].contractId, '00n1')
    assert.deepEqual(ledger.submitted.at(-1)?.actAs, ['nft-dev-alice::1220aa'])

    const bad = [
      { commands: [] },
      { commands: [{ ExerciseCommand: { templateId: 'x' } }] },
      { commands: [{ ...command, CreateCommand: {} }] },
      { commands: [command], disclosedContracts: [{ contractId: 'x' }] },
      { commands: Array(11).fill(command) },
    ]
    for (const b of bad) assert.equal((await call('/dev/v1/wallets/alice/submit', b)).status, 400, JSON.stringify(b))
  })

  it('opens upload sessions for its own parties, and only for the app', async () => {
    const r = await call('/dev/v1/wallets/alice/session', {})
    assert.equal(r.status, 201)
    const { token } = (await r.json()) as { token: string }
    assert.equal(sessions.partyOf(`Bearer ${token}`), 'nft-dev-alice::1220aa')
    assert.equal((await call('/dev/v1/wallets/zed/session', {})).status, 404)
    assert.equal((await call('/dev/v1/wallets/alice/session', {}, 'https://evil.example')).status, 403)
  })

  it('only answers pages of the app', async () => {
    const r = await call('/dev/v1/wallets', undefined, 'https://evil.example')
    assert.equal(r.status, 403)
    assert.equal(r.headers.get('access-control-allow-origin'), null)
    const ok = await call('/dev/v1/wallets')
    assert.equal(ok.headers.get('access-control-allow-origin'), APP)
    const pre = await fetch(`${base}/dev/v1/wallets/alice/submit`, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } })
    assert.equal(pre.headers.get('access-control-allow-origin'), null)
  })
})
