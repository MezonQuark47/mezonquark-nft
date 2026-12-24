// The people in the end-to-end run. A local party is signed for by its node;
// an external party, like a wallet user, holds its own key: the node prepares
// each transaction, the key holder checks and signs its hash, the node runs it.

import { InteractiveLedger, newCommandId, type DamlCommand, type DisclosedContract, type JsonLedger, type Transaction } from '../../registry/src/ledger.ts'
import { Ed25519Signer } from './signer.ts'
import { checkOnboarding, checkPrepared } from './verify.ts'

/** The ledger user the end-to-end run reads and submits with. */
export const E2E_USER = 'mezonquark-nft-e2e'

export interface Actor {
  name: string
  party: string
  kind: 'local' | 'external'
  /** Reads as this party on the node that hosts it. */
  ledger: JsonLedger
  submit(commands: DamlCommand[], disclosed?: DisclosedContract[]): Promise<Transaction>
  /** Signs a text with the party's own key, as a wallet does; a local party has none. */
  key?: { signText(text: string): string; publicKey: string }
}

/** A party its node signs for (hosted with submission rights). */
export async function localActor(name: string, hint: string, admin: JsonLedger): Promise<Actor> {
  const known = await admin.listParties()
  const party = known.find((p) => p.startsWith(`${hint}::`)) ?? (await admin.allocateParty(hint))
  await admin.ensureUser(E2E_USER, [party])
  const ledger = admin.as(E2E_USER)
  return { name, party, kind: 'local', ledger, submit: (commands, disclosed = []) => ledger.submit([party], commands, disclosed) }
}

/**
 * A new external party with a fresh key, onboarded on the node behind
 * `admin`. Every transaction it signs is decoded and its hash recomputed
 * before signing; `onSign` receives the readable summary.
 */
export async function externalActor(
  name: string,
  hint: string,
  admin: InteractiveLedger,
  onSign: (name: string, summary: string[]) => void = () => {},
): Promise<Actor> {
  const key = Ed25519Signer.generate()
  const synchronizerId = await admin.synchronizerId()
  const topology = await admin.generateExternalTopology(synchronizerId, hint, key.signingPublicKey)
  const multiHash = await checkOnboarding(topology, hint, key.fingerprint)
  const party = await admin.allocateExternalParty(synchronizerId, topology.topologyTransactions, key.sign(multiHash))
  if (party !== topology.partyId) throw new Error(`the node allocated ${party}, not the proposed ${topology.partyId}`)
  await admin.ensureUser(E2E_USER, [party])
  const ledger = admin.as(E2E_USER)

  const submit = async (commands: DamlCommand[], disclosed: DisclosedContract[] = []) => {
    const commandId = newCommandId()
    const prepared = await ledger.prepare({ commandId, commands, actAs: [party], disclosedContracts: disclosed, synchronizerId })
    const { hash, summary } = await checkPrepared(prepared, { party, commandId })
    onSign(name, summary)
    return ledger.executeAndWaitForTransaction(prepared, party, key.sign(hash))
  }
  return { name, party, kind: 'external', ledger, submit, key: { signText: (text) => key.signText(text), publicKey: key.rawPublicKey.toString('hex') } }
}
