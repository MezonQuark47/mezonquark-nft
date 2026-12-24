// An external party's signing key, kept by the caller the way a wallet keeps
// it: an Ed25519 key that never goes to the node.

import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import type { PartySignature, SigningPublicKey } from '../../registry/src/ledger.ts'
import { fingerprintOf } from '../../registry/src/sessions.ts'

export class Ed25519Signer {
  /** DER SubjectPublicKeyInfo (RFC 8410): 12 header bytes and the 32 key bytes. */
  readonly spki: Buffer
  readonly rawPublicKey: Buffer
  readonly fingerprint: string
  private readonly privateKey: KeyObject

  private constructor(privateKey: KeyObject, publicKey: KeyObject) {
    this.privateKey = privateKey
    this.spki = publicKey.export({ type: 'spki', format: 'der' })
    if (this.spki.length !== 44) throw new Error('unexpected Ed25519 public key encoding')
    this.rawPublicKey = this.spki.subarray(12)
    this.fingerprint = fingerprintOf(this.rawPublicKey)
  }

  static generate(): Ed25519Signer {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    return new Ed25519Signer(privateKey, publicKey)
  }

  get signingPublicKey(): SigningPublicKey {
    return {
      format: 'CRYPTO_KEY_FORMAT_DER_X509_SUBJECT_PUBLIC_KEY_INFO',
      keyData: this.spki.toString('base64'),
      keySpec: 'SIGNING_KEY_SPEC_EC_CURVE25519',
    }
  }

  /** Signs a text the way the Loop SDK does: its UTF-8 bytes, answered in hex. */
  signText(text: string): string {
    return sign(null, Buffer.from(text, 'utf8'), this.privateKey).toString('hex')
  }

  sign(message: Uint8Array): PartySignature {
    return {
      format: 'SIGNATURE_FORMAT_CONCAT',
      signature: sign(null, message, this.privateKey).toString('base64'),
      signedBy: this.fingerprint,
      signingAlgorithmSpec: 'SIGNING_ALGORITHM_SPEC_ED25519',
    }
  }
}
