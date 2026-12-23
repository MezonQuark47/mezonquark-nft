// What a careful wallet checks before its key signs: the node that prepares
// a transaction is not trusted, so every hash is recomputed from the raw
// bytes with Digital Asset's own libraries and must equal the node's.
//
// The summary is what a clear-signing wallet could show for a MezonQuark NFT
// transaction: which choice runs on which contract, and what it creates and
// archives.

import { computeMultiHashForTopology, computeSha256CantonHash, decodePreparedTransaction, hashPreparedTransaction } from '@canton-network/core-tx-visualizer'
import type { PreparedTransaction } from '@canton-network/core-ledger-proto'
import type { ExternalTopology, PreparedSubmission } from '../../registry/src/ledger.ts'

export class VerificationError extends Error {}

function fail(message: string): never {
  throw new VerificationError(message)
}

const equalBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])

// Canton's hash purposes: one per topology transaction, one for all of them.
const PURPOSE_TOPOLOGY_TX = 11
const PURPOSE_MULTI_TOPOLOGY = 55

/**
 * Before a key signs a new party's onboarding: the party is derived from
 * this key, and the multi-hash it signs is the hash of these exact
 * transactions.
 */
export async function checkOnboarding(t: ExternalTopology, partyHint: string, fingerprint: string): Promise<Uint8Array> {
  if (t.publicKeyFingerprint !== fingerprint) fail('the node reported another key fingerprint')
  if (t.partyId !== `${partyHint}::${fingerprint}`) fail('the node proposed a party not derived from this key')
  if (!t.topologyTransactions.length || t.topologyTransactions.length > 8) fail('unexpected number of topology transactions')
  const hashes: Uint8Array[] = []
  for (const tx of t.topologyTransactions) hashes.push(await computeSha256CantonHash(PURPOSE_TOPOLOGY_TX, Buffer.from(tx, 'base64')))
  const multiHash = await computeSha256CantonHash(PURPOSE_MULTI_TOPOLOGY, await computeMultiHashForTopology(hashes))
  if (!equalBytes(multiHash, Buffer.from(t.multiHash, 'base64'))) fail('the onboarding hash does not match its transactions')
  return multiHash
}

type Node = NonNullable<PreparedTransaction['transaction']>['nodes'][number]

const entity = (id: { moduleName: string; entityName: string } | undefined) => (id ? `${id.moduleName}:${id.entityName}` : '?')

/** One line per root action, then what the transaction creates and archives. */
function summarize(tx: PreparedTransaction): string[] {
  const nodes = new Map<string, Node>()
  for (const n of tx.transaction?.nodes ?? []) nodes.set(n.nodeId, n)
  const roots: string[] = []
  const created = new Map<string, number>()
  const archived = new Map<string, number>()
  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1)

  const walk = (id: string, depth: number, isRoot: boolean) => {
    if (depth > 64) fail('the transaction tree is too deep')
    const node = nodes.get(id) ?? fail('the transaction refers to a missing node')
    if (node.versionedNode.oneofKind !== 'v1') fail('unsupported transaction node version')
    const t = node.versionedNode.v1.nodeType
    switch (t.oneofKind) {
      case 'create':
        bump(created, entity(t.create.templateId))
        if (isRoot) roots.push(`create ${entity(t.create.templateId)}`)
        return
      case 'exercise': {
        const e = t.exercise
        if (e.consuming) bump(archived, entity(e.templateId))
        if (isRoot) roots.push(`${e.choiceId} on ${entity(e.templateId)} by ${e.actingParties.map((p) => p.split('::')[0]).join(', ')}`)
        for (const c of e.children) walk(c, depth + 1, false)
        return
      }
      case 'fetch':
        return
      case 'rollback':
        for (const c of t.rollback.children) walk(c, depth + 1, false)
        return
      default:
        fail('unknown transaction node')
    }
  }
  for (const r of tx.transaction?.roots ?? []) walk(r, 0, true)
  const list = (m: Map<string, number>) => [...m].map(([k, n]) => (n > 1 ? `${n}x ${k}` : k)).join(', ') || 'nothing'
  return [...roots, `creates ${list(created)}`, `archives ${list(archived)}`]
}

/**
 * Before signing a transaction: decode it strictly (unknown fields refused),
 * recompute its hash and require it to equal the node's, and require that it
 * acts for this party alone with the command id that was asked for. Returns
 * the recomputed hash, which is what gets signed.
 */
export async function checkPrepared(
  prepared: PreparedSubmission,
  expect: { party: string; commandId: string },
): Promise<{ hash: Uint8Array; summary: string[] }> {
  if (prepared.hashingSchemeVersion !== 'HASHING_SCHEME_VERSION_V2') fail(`unexpected hashing scheme ${prepared.hashingSchemeVersion}`)
  let tx: PreparedTransaction
  try {
    tx = decodePreparedTransaction(prepared.preparedTransaction, { readUnknownField: 'throw' })
  } catch {
    return fail('the prepared transaction could not be decoded')
  }
  const hash = Buffer.from(await hashPreparedTransaction(tx, 'base64', { readUnknownField: 'throw', hashingScheme: 'HASHING_SCHEME_VERSION_V2' }), 'base64')
  if (!equalBytes(hash, Buffer.from(prepared.preparedTransactionHash, 'base64'))) fail("the node's transaction hash does not match the transaction")
  const actAs = tx.metadata?.submitterInfo?.actAs ?? []
  if (actAs.length !== 1 || actAs[0] !== expect.party) fail('the transaction would act for other parties')
  if ((tx.metadata?.submitterInfo?.commandId ?? '') !== expect.commandId) fail('the transaction is not the one that was asked for')
  return { hash, summary: summarize(tx) }
}
