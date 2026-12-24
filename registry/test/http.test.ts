import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after, before, describe, it } from 'node:test'
import type { IncomingMessage, Server } from 'node:http'
import { callerAddress, registryRoutes, serve } from '../src/http.ts'
import { RegistryService } from '../src/service.ts'
import { ADMIN, ALICE, BOB, FakeLedger, ID } from './fake-ledger.ts'

describe('HTTP API', () => {
  const ledger = new FakeLedger()
  const logged: unknown[][] = []
  let server: Server
  let base = ''

  before(async () => {
    ledger.setup()
    ledger.collection('col-1')
    const nft = ledger.nft('col-1', '1', ALICE, { expiresAt: '2026-12-04T00:00:00Z', context: 'offered' })
    ledger.add(ID.Offer, { admin: ADMIN, transfer: {}, lockedNftCids: [nft], nfts: [] })
    server = await serve(registryRoutes(new RegistryService(ledger, ADMIN, { cacheMs: 0 })), 0, (...a) => logged.push(a))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  after(() => server.close())

  const get = (path: string) => fetch(`${base}${path}`)
  // Response bodies are checked field by field, so they are read untyped.
  const json = async (r: Response | Promise<Response>): Promise<any> => (await r).json()
  const post = (path: string, body: unknown) =>
    fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) })

  it('serves the standard metadata endpoints', async () => {
    const info = await json(get('/registry/metadata/v1/info'))
    assert.equal(info.adminId, ADMIN)
    const list = await json(get('/registry/metadata/v1/instruments?pageSize=10'))
    assert.equal(list.instruments[0].id, 'col-1')
    const one = await get('/registry/metadata/v1/instruments/col-1')
    assert.equal(one.status, 200)
    assert.equal(one.headers.get('access-control-allow-origin'), '*')
    const missing = await get('/registry/metadata/v1/instruments/col-404')
    assert.equal(missing.status, 404)
    assert.ok((await json(missing)).error)
  })

  it('serves the transfer factory and offer contexts', async () => {
    const r = await post('/registry/transfer-instruction/v1/transfer-factory', {
      choiceArguments: { expectedAdmin: ADMIN, transfer: { sender: ALICE, receiver: BOB, instrumentId: { admin: ADMIN, id: 'col-1' } } },
    })
    assert.equal(r.status, 200)
    const body = await json(r)
    assert.equal(body.transferKind, 'offer')
    assert.equal(body.choiceContext.disclosedContracts.length, 1)

    const offer = ledger.contracts.find((c) => c.templateId === ID.Offer)!
    const ctx = await post(`/registry/transfer-instruction/v1/${encodeURIComponent(offer.contractId)}/choice-contexts/accept`, { meta: {} })
    assert.equal(ctx.status, 200)
    assert.equal((await json(ctx)).disclosedContracts.length, 1)

    const bad = await post('/registry/transfer-instruction/v1/00x/choice-contexts/steal', {})
    assert.equal(bad.status, 404)
  })

  it('rejects malformed requests', async () => {
    assert.equal((await post('/registry/transfer-instruction/v1/transfer-factory', '{not json')).status, 400)
    assert.equal((await post('/registry/transfer-instruction/v1/transfer-factory', { choiceArguments: 1 })).status, 400)
    assert.equal((await post('/registry/transfer-instruction/v1/transfer-factory', 'x'.repeat(70_000))).status, 413)
    assert.equal((await get('/registry/metadata/v1/instruments?pageSize=0')).status, 400)
    assert.equal((await post('/registry/metadata/v1/info', {})).status, 405)
    assert.equal((await get('/nowhere')).status, 404)
    assert.equal((await get('/nft/v1/collections/%E0%A4%A')).status, 400)
  })

  it('answers CORS preflights', async () => {
    const r = await fetch(`${base}/registry/transfer-instruction/v1/transfer-factory`, { method: 'OPTIONS' })
    assert.equal(r.status, 204)
    assert.match(r.headers.get('access-control-allow-methods') ?? '', /POST/)
  })

  it('serves the directory, also by its contract id', async () => {
    const dir = await json(get('/nft/v1/directory'))
    assert.ok(dir.disclosedContract.createdEventBlob)
    assert.equal((await get(`/nft/v1/directory?contractId=${dir.contractId}`)).status, 200)
    assert.equal((await get('/nft/v1/directory?contractId=00gone')).status, 404)
  })

  it('slows down a caller who keeps asking for directories', async () => {
    const answers = await Promise.all(Array.from({ length: 40 }, () => get('/nft/v1/directory')))
    const refused = answers.filter((r) => r.status === 429)
    assert.ok(refused.length >= 10, `${refused.length} refused`)
    assert.ok(Number(refused[0].headers.get('retry-after')) > 0)
    assert.equal((await get('/nft/v1/collections')).status, 200)
  })

  it('counts by the address the own proxy reports, not by what the caller claims', () => {
    const req = (headers: Record<string, string>) => ({ headers, socket: { remoteAddress: '10.0.0.1' } }) as unknown as IncomingMessage
    assert.equal(callerAddress(req({ 'x-forwarded-for': '6.6.6.6' })), '10.0.0.1')
    assert.equal(callerAddress(req({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9' }), 'X-Forwarded-For'), '203.0.113.9')
    assert.equal(callerAddress(req({}), 'X-Forwarded-For'), '10.0.0.1')
  })

  it('serves the own endpoints', async () => {
    const cols = await json(get('/nft/v1/collections'))
    assert.equal(cols.items[0].id, 'col-1')
    const tokens = await json(get('/nft/v1/collections/col-1/tokens'))
    assert.deepEqual(tokens.items.map((t: { tokenId: string }) => t.tokenId), ['1'])
  })

  it('hides ledger failures behind a generic error', async () => {
    ledger.failWith = new Error('connection refused to 10.0.0.5:3975')
    try {
      const r = await get('/registry/metadata/v1/instruments')
      assert.equal(r.status, 502)
      const text = await r.text()
      assert.ok(!text.includes('10.0.0.5'))
      assert.ok(logged.some((l) => String(l.join(' ')).includes('10.0.0.5')))
    } finally {
      ledger.failWith = undefined
    }
  })
})
