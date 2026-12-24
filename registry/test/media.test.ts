import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Server } from 'node:http'
import { after, before, describe, it } from 'node:test'
import { CID } from 'multiformats/cid'
import * as raw from 'multiformats/codecs/raw'
import { sha256 } from 'multiformats/hashes/sha2'
import { mediaRoutes, serve } from '../src/http.ts'
import { MEDIA_TYPES, MediaError, MediaStore, checkMetadata, ipfsCid, parseCid, sniffType } from '../src/media.ts'
import { UploadSessions } from '../src/sessions.ts'
import { ALICE, BOB } from './fake-ledger.ts'

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest of a tiny png')])
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpeg body')])
const GIF = Buffer.from('GIF89a and pixels')
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBPVP8 data')])
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.from('more')])
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
const HTML = Buffer.from('<!doctype html><script>alert(1)</script>')
const json = (o: unknown) => Buffer.from(JSON.stringify(o))

const rejects = (p: Promise<unknown> | (() => unknown), status: number) => {
  const run = typeof p === 'function' ? Promise.resolve().then(p) : p
  return assert.rejects(run, (err: unknown) => {
    assert.ok(err instanceof MediaError, `expected MediaError, got ${err}`)
    assert.equal(err.status, status)
    return true
  })
}

describe('file types', () => {
  it('recognizes formats by their first bytes', () => {
    assert.equal(sniffType(PNG), MEDIA_TYPES.png)
    assert.equal(sniffType(JPEG), MEDIA_TYPES.jpeg)
    assert.equal(sniffType(GIF), MEDIA_TYPES.gif)
    assert.equal(sniffType(WEBP), MEDIA_TYPES.webp)
    assert.equal(sniffType(MP4), MEDIA_TYPES.mp4)
    assert.equal(sniffType(json({ name: 'x' })), MEDIA_TYPES.json)
  })

  it('refuses anything that could run script', () => {
    assert.equal(sniffType(SVG), undefined)
    assert.equal(sniffType(HTML), undefined)
    assert.equal(sniffType(Buffer.from('plain text')), undefined)
  })
})

describe('metadata JSON', () => {
  const ok = { name: 'Night Orb #1', description: 'an orb', image: 'ipfs://bafkreiabc', attributes: [{ trait_type: 'Hat', value: 'Red' }, { trait_type: 'Level', value: 3 }] }

  it('accepts the common NFT shape', () => {
    checkMetadata(json(ok))
    checkMetadata(json({ name: 'Only a name' }))
  })

  it('refuses everything else', () => {
    const bad = [
      { ...ok, name: '' },
      { ...ok, name: 'x'.repeat(129) },
      { ...ok, image: 'javascript:alert(1)' },
      { ...ok, image: 'http://plain.example/a.png' },
      { ...ok, extra: true },
      { ...ok, attributes: [{ trait_type: 'Hat' }] },
      { ...ok, attributes: [{ trait_type: 'Hat', value: { nested: true } }] },
      { ...ok, attributes: [{ trait_type: 'Hat', value: 'Red', extra: 1 }] },
      { ...ok, attributes: 'Hat' },
      [ok],
    ]
    for (const b of bad) assert.throws(() => checkMetadata(json(b)), MediaError, JSON.stringify(b))
    assert.throws(() => checkMetadata(Buffer.from('{not json')), MediaError)
    assert.throws(() => checkMetadata(json({ name: 'x', description: 'y'.repeat(70_000) })), MediaError)
  })
})

describe('IPFS CIDs', () => {
  it('a small file is one raw block: CIDv1, raw codec, sha2-256 of the bytes', async () => {
    const expected = CID.create(1, raw.code, await sha256.digest(PNG)).toString()
    assert.equal(await ipfsCid(PNG), expected)
    assert.match(expected, /^bafkrei/)
  })

  it('a large file becomes a UnixFS DAG, and the same bytes always give the same CID', async () => {
    const big = Buffer.alloc(3 * 1024 * 1024 + 7, 0x5a)
    const a = await ipfsCid(big)
    assert.equal(a, await ipfsCid(Buffer.from(big)))
    assert.match(a, /^bafybei/)
    assert.notEqual(a, await ipfsCid(Buffer.concat([big, Buffer.from([1])])))
  })

  it('only accepts canonical v1 CIDs, which also keeps paths safe', async () => {
    const cid = await ipfsCid(PNG)
    assert.equal(parseCid(cid), cid)
    for (const bad of ['../etc/passwd', `${cid}/x`, cid.toUpperCase(), 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG', '', 'b']) assert.equal(parseCid(bad), undefined, bad)
  })
})

describe('media store', () => {
  let dir = ''
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mezonquark-nft-media-'))
  })
  after(() => rm(dir, { recursive: true, force: true }))

  it('stores a file once under its CID and gives it back with its hash', async () => {
    const store = new MediaStore(dir)
    const a = await store.put(PNG)
    assert.equal(a.uri, `ipfs://${a.cid}`)
    assert.equal(a.sha256, createHash('sha256').update(PNG).digest('hex'))
    assert.equal(a.size, PNG.length)
    assert.equal(a.contentType, 'image/png')
    const again = await store.put(Buffer.from(PNG))
    assert.deepEqual(again, a)
    const back = await store.get(a.cid)
    assert.ok(back)
    assert.deepEqual(Buffer.from(back.bytes), PNG)
    assert.deepEqual(back.meta, a)
    assert.equal(await store.get('../usage.json'), undefined)
    assert.ok(!(await readdir(dir)).some((f) => f.endsWith('.tmp')))
  })

  it('refuses empty, oversized and unsupported files', async () => {
    const store = new MediaStore(dir, { maxFileBytes: 100 })
    await rejects(store.put(Buffer.alloc(0)), 400)
    await rejects(store.put(Buffer.concat([PNG, Buffer.alloc(200)])), 413)
    await rejects(store.put(SVG), 415)
    await rejects(store.put(json({ name: '' })), 400)
  })

  it('stops when the store is full but still serves files it has', async () => {
    const small = await mkdtemp(join(tmpdir(), 'mezonquark-nft-full-'))
    try {
      const store = new MediaStore(small, { maxStoreBytes: PNG.length + 5 })
      const a = await store.put(PNG)
      await rejects(store.put(JPEG), 507)
      assert.deepEqual(await store.put(PNG), a) // already stored: no new space needed
    } finally {
      await rm(small, { recursive: true, force: true })
    }
  })
})

describe('media over HTTP', () => {
  let dir = ''
  let server: Server
  let base = ''
  const sessions = new UploadSessions({ bytesPerDay: 4 * 1024 * 1024 })
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mezonquark-nft-http-'))
    server = await serve(mediaRoutes(new MediaStore(dir, { maxFileBytes: 1024 * 1024 }), sessions), 0)
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  const upload = (body: Buffer, token?: string) =>
    fetch(`${base}/media/v1/files`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: new Uint8Array(body) })
  after(async () => {
    server.close()
    await rm(dir, { recursive: true, force: true })
  })

  it('uploads and serves a file inertly', async () => {
    const up = await upload(PNG, sessions.grant(ALICE).token)
    assert.equal(up.status, 201)
    const stored = (await up.json()) as { cid: string; sha256: string }
    const r = await fetch(`${base}/ipfs/${stored.cid}`)
    assert.equal(r.status, 200)
    assert.equal(r.headers.get('content-type'), 'image/png')
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff')
    assert.match(r.headers.get('content-security-policy') ?? '', /sandbox/)
    assert.equal(r.headers.get('access-control-allow-origin'), '*')
    assert.match(r.headers.get('cache-control') ?? '', /immutable/)
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), PNG)
  })

  it('stores nothing without a session', async () => {
    const files = (await readdir(dir)).length
    for (const token of [undefined, 'x', 'f'.repeat(64)]) {
      const r = await upload(GIF, token)
      assert.equal(r.status, 401)
      assert.match(((await r.json()) as { error: string }).error, /sign in/)
    }
    assert.equal((await readdir(dir)).length, files)
    // Browsers ask first whether they may send the session along.
    const preflight = await fetch(`${base}/media/v1/files`, { method: 'OPTIONS' })
    assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /authorization/)
  })

  it('stops a wallet at its daily amount and leaves the others alone', async () => {
    const { token } = sessions.grant(BOB)
    const mb = (fill: number) => Buffer.concat([PNG, Buffer.alloc(1024 * 1024 - PNG.length, fill)])
    for (const fill of [1, 2, 3, 4]) assert.equal((await upload(mb(fill), token)).status, 201)
    const r = await upload(mb(5), token)
    assert.equal(r.status, 429)
    assert.ok(Number(r.headers.get('retry-after')) > 3600)
    // a new session of the same wallet does not start a new day
    assert.equal((await upload(PNG, sessions.grant(BOB).token)).status, 429)
    assert.equal((await upload(PNG, sessions.grant(ALICE).token)).status, 201)
  })

  it('refuses scripts, oversize bodies and unknown CIDs', async () => {
    const { token } = sessions.grant(ALICE)
    assert.equal((await upload(SVG, token)).status, 415)
    assert.equal((await upload(Buffer.alloc(2 * 1024 * 1024, 1), token)).status, 413)
    assert.equal((await fetch(`${base}/ipfs/bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`)).status, 404)
    assert.equal((await fetch(`${base}/ipfs/..%2Fusage.json`)).status, 404)
  })
})
