// A stand-in for a user's wallet on LocalNet, where the Loop wallet does not
// run. It offers a dApp what the Loop SDK offers: the user's party, their
// active contracts by template or interface, and submitting commands with
// disclosed contracts. Its parties are signed for by their node, so it asks
// nobody to approve anything: LocalNet only, never on a real network.
//
//   GET  /dev/v1/wallets
//   POST /dev/v1/wallets/{name}/active-contracts   { templateId } or { interfaceId }
//   POST /dev/v1/wallets/{name}/submit             { commands, disclosedContracts }
//   POST /dev/v1/wallets/{name}/session            an upload session; the party
//                                                  has no key of its own to sign with

import { HttpError } from './errors.ts'
import { readJson, type Route } from './http.ts'
import type { DamlCommand, DisclosedContract, JsonLedger } from './ledger.ts'
import type { UploadSessions } from './sessions.ts'

export const DEV_WALLET_USER = 'mezonquark-nft-dev'

const IDENTIFIER = /^#[a-z0-9-]{1,64}:[A-Za-z0-9_.]{1,128}:[A-Za-z0-9_]{1,128}$/
const MAX_COMMANDS = 10
const MAX_DISCLOSED = 50

export interface WalletContract {
  contractId: string
  templateId: string
  payload?: unknown
  view?: unknown
}

export class DevWallets {
  private readonly admin: JsonLedger
  private readonly names: string[]
  private parties = new Map<string, string>()

  constructor(admin: JsonLedger, names = ['alice', 'bob', 'carol']) {
    this.admin = admin
    this.names = names
  }

  /** Finds or creates one party per wallet name, all usable by one ledger user. */
  async ready(): Promise<void> {
    const known = await this.admin.listParties()
    for (const name of this.names) {
      const hint = `nft-dev-${name}`
      this.parties.set(name, known.find((p) => p.startsWith(`${hint}::`)) ?? (await this.admin.allocateParty(hint)))
    }
    await this.admin.ensureUser(DEV_WALLET_USER, [...this.parties.values()])
  }

  list() {
    return [...this.parties].map(([name, party]) => ({ name, party }))
  }

  party(name: string): string {
    const p = this.parties.get(name)
    if (!p) throw new HttpError(404, 'no such dev wallet')
    return p
  }

  private get ledger(): JsonLedger {
    return this.admin.as(DEV_WALLET_USER)
  }

  async activeContracts(name: string, filter: unknown): Promise<WalletContract[]> {
    const party = this.party(name)
    const f = (filter ?? {}) as { templateId?: unknown; interfaceId?: unknown }
    if (typeof f.interfaceId === 'string' && IDENTIFIER.test(f.interfaceId)) {
      return (await this.ledger.queryInterface(party, f.interfaceId)).map((c) => ({ contractId: c.contractId, templateId: c.templateId, view: c.view }))
    }
    if (typeof f.templateId === 'string' && IDENTIFIER.test(f.templateId)) {
      return (await this.ledger.query(party, [f.templateId])).map((c) => ({ contractId: c.contractId, templateId: c.templateId, payload: c.payload }))
    }
    throw new HttpError(400, 'give a templateId or an interfaceId like #package:Module:Entity')
  }

  async submit(name: string, body: unknown) {
    const party = this.party(name)
    const b = (body ?? {}) as { commands?: unknown; disclosedContracts?: unknown }
    const commands = b.commands
    const disclosed = b.disclosedContracts ?? []
    const isCommand = (c: unknown) => {
      if (typeof c !== 'object' || c === null) return false
      const e = (c as { ExerciseCommand?: { templateId?: unknown } }).ExerciseCommand
      const k = (c as { CreateCommand?: { templateId?: unknown } }).CreateCommand
      const inner = e ?? k
      return Object.keys(c).length === 1 && !!inner && typeof inner.templateId === 'string' && IDENTIFIER.test(inner.templateId)
    }
    if (!Array.isArray(commands) || !commands.length || commands.length > MAX_COMMANDS || !commands.every(isCommand)) {
      throw new HttpError(400, `commands must be 1-${MAX_COMMANDS} Create or Exercise commands on #package:Module:Entity ids`)
    }
    const isDisclosed = (d: unknown) =>
      typeof d === 'object' && d !== null && ['templateId', 'contractId', 'createdEventBlob', 'synchronizerId'].every((k) => typeof (d as Record<string, unknown>)[k] === 'string')
    if (!Array.isArray(disclosed) || disclosed.length > MAX_DISCLOSED || !disclosed.every(isDisclosed)) {
      throw new HttpError(400, `disclosedContracts must be at most ${MAX_DISCLOSED} contracts with templateId, contractId, createdEventBlob, synchronizerId`)
    }
    const tx = await this.ledger.submit([party], commands as DamlCommand[], disclosed as DisclosedContract[])
    return {
      updateId: tx.updateId,
      created: tx.events.flatMap((e) => (e.CreatedEvent ? [{ contractId: e.CreatedEvent.contractId, templateId: e.CreatedEvent.templateId, payload: e.CreatedEvent.createArgument }] : [])),
    }
  }
}

export function devWalletRoutes(wallets: DevWallets, sessions: UploadSessions, origins: string[]): Route[] {
  return [
    { method: 'GET', pattern: /^\/dev\/v1\/wallets$/, origins, handle: () => wallets.list() },
    {
      method: 'POST',
      pattern: /^\/dev\/v1\/wallets\/([a-z]{1,16})\/active-contracts$/,
      origins,
      handle: async (m, _url, req) => wallets.activeContracts(m[1], await readJson(req)),
    },
    {
      method: 'POST',
      pattern: /^\/dev\/v1\/wallets\/([a-z]{1,16})\/submit$/,
      origins,
      handle: async (m, _url, req) => wallets.submit(m[1], await readJson(req)),
    },
    {
      method: 'POST',
      pattern: /^\/dev\/v1\/wallets\/([a-z]{1,16})\/session$/,
      status: 201,
      origins,
      handle: (m) => sessions.grant(wallets.party(m[1])),
    },
  ]
}
