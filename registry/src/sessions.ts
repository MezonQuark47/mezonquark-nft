// Who may store files: a party that has just shown it holds its own key.
//
// A wallet's party id ends in the fingerprint of the wallet's key, so a
// signature over a fresh text proves who is calling. No ledger is asked and
// nothing is written to one. The wallet signs once and uploads with the
// session it gets for it.
//
//   POST /media/v1/session/challenge  { party }                          -> { message, expiresAt }
//   POST /media/v1/session            { message, signature, publicKey }  -> { party, token, expiresAt }
//
// Key and signature are Ed25519, in hex or base64. The Loop SDK signs the
// text's UTF-8 bytes and answers in hex.

import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'
import { HttpError } from './errors.ts'
import { Allowance } from './limits.ts'
import { PARTY_ID } from './templates.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const MAX_OPEN = 10_000
/** Small files cost room too, so every upload counts as at least this much. */
const LEAST_COUNTED = 64 * 1024

// DER header of an Ed25519 SubjectPublicKeyInfo (RFC 8410); 32 key bytes follow.
const SPKI_HEADER = Buffer.from('302a300506032b6570032100', 'hex')

// Canton's key fingerprint: SHA-256 over (hash purpose 12, big-endian) and the
// raw key bytes, as a multihash (0x12 0x20), in hex. It becomes the namespace
// of the party, the part after '::'.
const FINGERPRINT_PURPOSE = 12

export function fingerprintOf(rawPublicKey: Uint8Array): string {
  const purpose = Buffer.alloc(4)
  purpose.writeInt32BE(FINGERPRINT_PURPOSE)
  return `1220${createHash('sha256').update(purpose).update(rawPublicKey).digest('hex')}`
}

const decode = (text: unknown): Buffer | undefined => {
  if (typeof text !== 'string' || !text || text.length > 512) return undefined
  return /^([0-9a-f]{2})+$/i.test(text) ? Buffer.from(text, 'hex') : Buffer.from(text, 'base64')
}

/** The 32 key bytes, given bare or as SubjectPublicKeyInfo. */
function rawKey(text: unknown): Buffer | undefined {
  const b = decode(text)
  if (b?.length === 32) return b
  return b?.length === 44 && b.subarray(0, 12).equals(SPKI_HEADER) ? b.subarray(12) : undefined
}

export interface UploadSession {
  party: string
  token: string
  expiresAt: string
}

export class UploadSessions {
  private readonly now: () => number
  private readonly sessionMs: number
  private readonly quota: Allowance
  private readonly bytesPerDay: number
  private readonly challenges = new Map<string, { party: string; until: number }>()
  private readonly sessions = new Map<string, { party: string; until: number }>()

  constructor(opts: { now?: () => number; sessionMs?: number; bytesPerDay?: number } = {}) {
    this.now = opts.now ?? Date.now
    this.sessionMs = opts.sessionMs ?? 12 * HOUR
    this.bytesPerDay = opts.bytesPerDay ?? 256 * 1024 * 1024
    this.quota = new Allowance(this.bytesPerDay, 24 * HOUR, this.now)
  }

  /** A text for the party's wallet to sign, good for one try within ten minutes. */
  challenge(party: unknown): { message: string; expiresAt: string } {
    if (typeof party !== 'string' || !PARTY_ID.test(party)) throw new HttpError(400, 'party must be a Canton party id')
    const until = this.now() + 10 * MINUTE
    const expiresAt = new Date(until).toISOString()
    const message = [
      'MezonQuark NFT: sign in to store files',
      '',
      `Signing this moves nothing and costs nothing. It lets this app store pictures for you for ${Math.round(this.sessionMs / HOUR)} hours.`,
      '',
      `Party: ${party}`,
      `Code: ${randomBytes(16).toString('hex')}`,
      `Valid until: ${expiresAt}`,
    ].join('\n')
    this.put(this.challenges, message, { party, until })
    return { message, expiresAt }
  }

  /** Opens a session for whoever signed one of our texts with the party's own key. */
  open(body: unknown): UploadSession {
    const b = (typeof body === 'object' && body !== null ? body : {}) as { message?: unknown; signature?: unknown; publicKey?: unknown }
    const asked = typeof b.message === 'string' ? this.challenges.get(b.message) : undefined
    if (!asked || asked.until <= this.now()) throw new HttpError(401, 'this sign-in text is unknown or too old; ask for a new one')
    const message = b.message as string
    this.challenges.delete(message)
    const key = rawKey(b.publicKey)
    const signature = decode(b.signature)
    if (!key) throw new HttpError(400, 'publicKey must be an Ed25519 key in hex or base64')
    if (signature?.length !== 64) throw new HttpError(400, 'signature must be an Ed25519 signature in hex or base64')
    if (asked.party.split('::')[1] !== fingerprintOf(key)) throw new HttpError(401, 'this key does not belong to that party')
    const publicKey = createPublicKey({ key: Buffer.concat([SPKI_HEADER, key]), format: 'der', type: 'spki' })
    if (!verify(null, Buffer.from(message, 'utf8'), publicKey, signature)) throw new HttpError(401, 'the signature does not match the sign-in text')
    return this.grant(asked.party)
  }

  /** A session without a signature, for a caller whose party is known some other way. */
  grant(party: string): UploadSession {
    const until = this.now() + this.sessionMs
    const token = randomBytes(32).toString('hex')
    this.put(this.sessions, token, { party, until })
    return { party, token, expiresAt: new Date(until).toISOString() }
  }

  /** The party behind an `Authorization: Bearer` header. */
  partyOf(authorization: string | undefined): string {
    const token = /^Bearer ([0-9a-f]{64})$/.exec(authorization ?? '')?.[1]
    const session = token ? this.sessions.get(token) : undefined
    if (!session || session.until <= this.now()) throw new HttpError(401, 'sign in with your wallet to store files')
    return session.party
  }

  /** Counts an upload against the party's day. A refused file counts too. */
  charge(party: string, bytes: number): void {
    const wait = this.quota.take(party, Math.max(bytes, LEAST_COUNTED))
    if (wait) throw new HttpError(429, `this wallet has stored its ${Math.round(this.bytesPerDay / 1024 / 1024)} MB for today`, wait)
  }

  private put(map: Map<string, { party: string; until: number }>, key: string, value: { party: string; until: number }) {
    if (map.size >= MAX_OPEN) for (const [k, v] of map) if (v.until <= this.now()) map.delete(k)
    if (map.size >= MAX_OPEN) throw new HttpError(503, 'too many sign-ins at the moment; try again later')
    map.set(key, value)
  }
}
