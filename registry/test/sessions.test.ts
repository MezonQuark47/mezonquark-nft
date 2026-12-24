import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { describe, it } from 'node:test'
import { HttpError } from '../src/errors.ts'
import { Allowance } from '../src/limits.ts'
import { UploadSessions, fingerprintOf } from '../src/sessions.ts'

/** A wallet: an Ed25519 key and the party named after it. */
function wallet(hint: string) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const spki = publicKey.export({ type: 'spki', format: 'der' })
  const raw = spki.subarray(12)
  return { party: `${hint}::${fingerprintOf(raw)}`, raw, spki, sign: (text: string) => sign(null, Buffer.from(text, 'utf8'), privateKey) }
}

function world(opts: { bytesPerDay?: number } = {}) {
  let t = Date.parse('2026-12-24T12:00:00Z')
  const sessions = new UploadSessions({ now: () => t, ...opts })
  return { sessions, wait: (ms: number) => (t += ms) }
}

const refuses = (fn: () => unknown, status: number, text: RegExp) =>
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof HttpError, `expected HttpError, got ${err}`)
    assert.equal(err.status, status, err.message)
    assert.match(err.message, text)
    return true
  })

const MINUTE = 60_000
const HOUR = 60 * MINUTE

describe('upload sessions', () => {
  const alice = wallet('alice')

  it('open for a party that signs with its own key', () => {
    const { sessions } = world()
    const { message } = sessions.challenge(alice.party)
    assert.ok(message.includes(alice.party))
    assert.match(message, /moves nothing and costs nothing/)
    const s = sessions.open({ message, signature: alice.sign(message).toString('hex'), publicKey: alice.raw.toString('hex') })
    assert.equal(s.party, alice.party)
    assert.equal(sessions.partyOf(`Bearer ${s.token}`), alice.party)
  })

  it('take keys and signatures in base64 too, and keys as SubjectPublicKeyInfo', () => {
    const { sessions } = world()
    for (const publicKey of [alice.raw.toString('base64'), alice.spki.toString('base64'), alice.spki.toString('hex')]) {
      const { message } = sessions.challenge(alice.party)
      assert.equal(sessions.open({ message, signature: alice.sign(message).toString('base64'), publicKey }).party, alice.party)
    }
  })

  it('stay closed for anybody else', () => {
    const { sessions } = world()
    const mallory = wallet('alice') // same hint, another key
    const ask = () => sessions.challenge(alice.party).message
    const hex = (b: Buffer) => b.toString('hex')

    let message = ask()
    refuses(() => sessions.open({ message, signature: hex(mallory.sign(message)), publicKey: hex(mallory.raw) }), 401, /does not belong/)
    message = ask()
    refuses(() => sessions.open({ message, signature: hex(mallory.sign(message)), publicKey: hex(alice.raw) }), 401, /does not match/)
    message = ask()
    refuses(() => sessions.open({ message, signature: hex(alice.sign(message + ' ')), publicKey: hex(alice.raw) }), 401, /does not match/)
    // a text we never handed out, however well signed
    const own = message.replace(/Code: .*/, 'Code: 00')
    refuses(() => sessions.open({ message: own, signature: hex(alice.sign(own)), publicKey: hex(alice.raw) }), 401, /unknown/)
    for (const body of [undefined, null, {}, 'x', { message: 1 }]) refuses(() => sessions.open(body), 401, /unknown/)
    message = ask()
    refuses(() => sessions.open({ message, signature: 'zz', publicKey: hex(alice.raw) }), 400, /signature/)
    message = ask()
    refuses(() => sessions.open({ message, signature: hex(alice.sign(message)), publicKey: '00' }), 400, /publicKey/)
    for (const party of [undefined, '', 'alice', 'alice::1220zz', `${alice.party}\nParty: x`]) refuses(() => sessions.challenge(party), 400, /party id/)
  })

  it('use each text once, and only for ten minutes', () => {
    const { sessions, wait } = world()
    const { message } = sessions.challenge(alice.party)
    const signed = { message, signature: alice.sign(message).toString('hex'), publicKey: alice.raw.toString('hex') }
    sessions.open(signed)
    refuses(() => sessions.open(signed), 401, /unknown/)

    const late = sessions.challenge(alice.party).message
    wait(10 * MINUTE)
    refuses(() => sessions.open({ message: late, signature: alice.sign(late).toString('hex'), publicKey: alice.raw.toString('hex') }), 401, /too old/)
  })

  it('end after twelve hours', () => {
    const { sessions, wait } = world()
    const { token } = sessions.grant(alice.party)
    wait(12 * HOUR - 1)
    assert.equal(sessions.partyOf(`Bearer ${token}`), alice.party)
    wait(1)
    refuses(() => sessions.partyOf(`Bearer ${token}`), 401, /sign in/)
    for (const header of [undefined, '', 'Bearer ', `Basic ${token}`, 'Bearer nope']) refuses(() => sessions.partyOf(header), 401, /sign in/)
  })

  it('count small files as 64 KB and start over the next day', () => {
    const { sessions, wait } = world({ bytesPerDay: 3 * 64 * 1024 })
    for (let i = 0; i < 3; i++) sessions.charge(alice.party, 1)
    refuses(() => sessions.charge(alice.party, 1), 429, /for today/)
    sessions.charge(wallet('bob').party, 1)
    wait(24 * HOUR)
    sessions.charge(alice.party, 1)
  })
})

describe('allowance', () => {
  it('says how long to wait, and books nothing when it refuses', () => {
    let t = 1000
    const a = new Allowance(3, 10_000, () => t)
    assert.equal(a.take('x', 2), 0)
    t += 4000
    assert.equal(a.take('x', 2), 6)
    assert.equal(a.take('x', 1), 0)
    assert.equal(a.take('y', 3), 0)
    t += 6000
    assert.equal(a.take('x', 3), 0)
  })
})
