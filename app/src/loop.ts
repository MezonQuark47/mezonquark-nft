// The Loop wallet through the Loop SDK. The user approves the connection and
// every transaction in their own Loop wallet; this app never holds a key.

import { loop } from '@fivenorth/loop-sdk'
import type { DamlCommand, DisclosedContract } from '../../registry/src/ledger.ts'
import { api } from './api.ts'
import type { SubmitResult, Wallet, WalletContract } from './wallet.tsx'

/** The SDK's provider type; the package does not export it by name. */
export type Provider = Parameters<NonNullable<Parameters<typeof loop.init>[0]['onAccept']>>[0]

type Listener = (provider: Provider | undefined) => void

let started = false
let current: Provider | undefined
const listeners = new Set<Listener>()

const notify = () => listeners.forEach((l) => l(current))

export function startLoop(network: 'devnet' | 'testnet' | 'mainnet') {
  if (started) return
  started = true
  loop.init({
    appName: 'MezonQuark NFT',
    network,
    onAccept: (provider) => {
      current = provider
      notify()
    },
    onReject: () => {
      current = undefined
      notify()
    },
    options: { openMode: 'popup', requestSigningMode: 'popup' },
  })
  // picks up a session approved earlier, without asking again
  loop.autoConnect().catch(() => {})
}

export function onLoop(listener: Listener): () => void {
  listeners.add(listener)
  listener(current)
  return () => listeners.delete(listener)
}

/** Must run inside a click, so the browser lets Loop open its window. */
export const connectLoop = () => loop.connect()

export function disconnectLoop() {
  loop.logout()
  current = undefined
  notify()
}

/** The CIP-0103 provider over the same Loop session, for ledger reads. */
export const loopCip103 = () => loop.getCip103Provider()

// Loop's API answers in snake_case; the JSON Ledger API in camelCase. Read both.
function normalize(row: Record<string, any>): WalletContract {
  return {
    contractId: row.contract_id ?? row.contractId,
    templateId: row.template_id ?? row.templateId,
    payload: row.payload ?? row.create_argument ?? row.createArgument ?? row.create_arguments ?? row.created_event?.create_argument,
    view: row.view ?? row.interface_view ?? row.interfaceViews?.[0]?.viewValue ?? row.interface_views?.[0]?.view_value,
  }
}

function createdEvents(result: any): SubmitResult['created'] {
  const events: any[] = result?.transaction?.events ?? result?.update_data?.transaction?.events ?? result?.update_data?.events ?? result?.events ?? []
  return events
    .map((e) => e?.CreatedEvent ?? e?.created ?? null)
    .filter(Boolean)
    .map((c: any) => ({ contractId: c.contractId ?? c.contract_id, templateId: c.templateId ?? c.template_id, payload: c.createArgument ?? c.create_argument }))
}

export function loopWallet(provider: Provider): Wallet {
  return {
    kind: 'loop',
    name: 'Loop',
    party: provider.party_id,
    activeContracts: async (filter) => ((await provider.getActiveContracts(filter)) as Array<Record<string, any>>).map(normalize),
    submit: async (commands: DamlCommand[], disclosedContracts: DisclosedContract[] = []) => {
      const result = await provider.submitAndWaitForTransaction({ commands, disclosedContracts, actAs: [provider.party_id] })
      return { updateId: result?.update_id ?? result?.updateId, created: createdEvents(result) }
    },
    signIn: async () => {
      const { message } = await api.challenge(provider.party_id)
      const signed = await provider.signMessage(message)
      const signature = typeof signed === 'string' ? signed : signed?.signature
      if (typeof signature !== 'string') throw new Error('Loop closed without a signature')
      return api.openSession({ message, signature, publicKey: provider.public_key })
    },
  }
}
