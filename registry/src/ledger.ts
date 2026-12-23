// Minimal client for the Canton JSON Ledger API v2.

export type DamlCommand =
  | { CreateCommand: { templateId: string; createArguments: unknown } }
  | { ExerciseCommand: { templateId: string; contractId: string; choice: string; choiceArgument: unknown } }

export interface DisclosedContract {
  templateId: string
  contractId: string
  createdEventBlob: string
  synchronizerId: string
}

export interface Contract<T> {
  contractId: string
  templateId: string
  payload: T
  createdAt?: string
  /** Present when the contract was read with its created-event blob. */
  disclosed?: DisclosedContract
}

interface CreatedEvent {
  contractId: string
  templateId: string
  createArgument: unknown
  createdAt?: string
  createdEventBlob?: string
  interfaceViews?: Array<{ interfaceId?: string; viewValue?: unknown }>
}

export interface Transaction {
  updateId: string
  effectiveAt: string
  events: Array<{
    CreatedEvent?: CreatedEvent
    ArchivedEvent?: { contractId: string; templateId: string }
    ExercisedEvent?: { contractId: string; templateId: string; choice: string; exerciseResult?: unknown }
  }>
}

// Response template ids carry the package id; ours use the package name.
// Compare on the "Module:Entity" suffix.
export const sameTemplate = (a: string, b: string) => a.split(':').slice(-2).join(':') === b.split(':').slice(-2).join(':')

let commandCounter = 0
export const newCommandId = () =>
  `mezonquark-nft-${Date.now().toString(36)}-${(commandCounter++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`

export class LedgerError extends Error {
  readonly status: number
  readonly body: string
  constructor(status: number, body: string) {
    super(LedgerError.summarize(body) ?? `Ledger API error ${status}`)
    this.status = status
    this.body = body
  }

  // The human-readable part of a Canton error ("... failed: <reason>").
  static summarize(body: string): string | undefined {
    try {
      const parsed = JSON.parse(body)
      const cause: string = parsed.cause ?? parsed.message ?? ''
      const assertion = cause.match(/(?:Assertion failed|UnhandledException)[^:]*:\s*(.*?)(?:"|$)/)
      if (assertion?.[1]) return assertion[1]
      return cause.slice(0, 240) || undefined
    } catch {
      return body.slice(0, 240) || undefined
    }
  }
}

// ---------- auth ----------

// HS256 JWT for participants running with `unsafe-jwt-hmac-256` auth, as the
// Splice LocalNet does. Never use this against a real network.
export interface HmacAuth {
  secret: string
  audience: string
}

// A real validator: OAuth 2.0 client credentials at its identity provider.
export interface OidcAuth {
  tokenUrl: string
  clientId: string
  clientSecret: string
  audience?: string
  scope?: string
}

export type LedgerAuth = HmacAuth | OidcAuth

const b64url = (bytes: Uint8Array | string) => {
  const raw = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes
  let s = ''
  for (const b of raw) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export async function hmacJwt(auth: HmacAuth, userId: string, ttlSeconds = 3600): Promise<string> {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const now = Math.floor(Date.now() / 1000)
  const payload = b64url(JSON.stringify({ sub: userId, aud: auth.audience, iat: now, exp: now + ttlSeconds }))
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(auth.secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${header}.${payload}`)))
  return `${header}.${payload}.${b64url(sig)}`
}

const oidcTokens = new Map<string, { value: string; exp: number }>()

export async function oidcToken(auth: OidcAuth): Promise<string> {
  const key = [auth.tokenUrl, auth.clientId, auth.audience ?? '', auth.scope ?? ''].join('|')
  const cached = oidcTokens.get(key)
  if (cached && cached.exp > Date.now() + 60_000) return cached.value
  const form = new URLSearchParams({ grant_type: 'client_credentials', client_id: auth.clientId, client_secret: auth.clientSecret })
  if (auth.audience) form.set('audience', auth.audience)
  if (auth.scope) form.set('scope', auth.scope)
  const res = await fetch(auth.tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form })
  const text = await res.text()
  if (!res.ok) throw new Error(`login at ${auth.tokenUrl} failed: ${res.status} ${text.slice(0, 200)}`)
  const r = JSON.parse(text) as { access_token?: string; expires_in?: number }
  if (!r.access_token) throw new Error(`login at ${auth.tokenUrl} returned no access token`)
  oidcTokens.set(key, { value: r.access_token, exp: Date.now() + (r.expires_in ?? 300) * 1000 })
  return r.access_token
}

// ---------- client ----------

const templateFilter = (templateId: string, includeCreatedEventBlob: boolean) => ({
  identifierFilter: { TemplateFilter: { value: { templateId, includeCreatedEventBlob } } },
})

const interfaceFilter = (interfaceId: string) => ({
  identifierFilter: { InterfaceFilter: { value: { interfaceId, includeInterfaceView: true, includeCreatedEventBlob: false } } },
})

type AcsRow = { contractEntry: { JsActiveContract?: { createdEvent: CreatedEvent; synchronizerId: string } } }

const toContract = <T>(e: CreatedEvent, synchronizerId: string): Contract<T> => ({
  contractId: e.contractId,
  templateId: e.templateId,
  payload: e.createArgument as T,
  createdAt: e.createdAt,
  disclosed: e.createdEventBlob
    ? { templateId: e.templateId, contractId: e.contractId, createdEventBlob: e.createdEventBlob, synchronizerId }
    : undefined,
})

export class JsonLedger {
  readonly baseUrl: string
  readonly userId: string
  protected readonly authConfig?: LedgerAuth
  private token?: { value: string; exp: number }

  constructor(baseUrl: string, userId: string, auth?: LedgerAuth) {
    this.baseUrl = baseUrl.replace(/\/$/, '')
    this.userId = userId
    this.authConfig = auth
  }

  /** A client for the same participant acting as another ledger user. */
  as(userId: string): JsonLedger {
    return new JsonLedger(this.baseUrl, userId, this.authConfig)
  }

  private async headers(json: boolean): Promise<Record<string, string>> {
    const h: Record<string, string> = json ? { 'content-type': 'application/json' } : {}
    const auth = this.authConfig
    if (!auth) return h
    if (!('secret' in auth)) {
      h.authorization = `Bearer ${await oidcToken(auth)}`
      return h
    }
    if (!this.token || this.token.exp < Date.now() + 60_000) {
      this.token = { value: await hmacJwt(auth, this.userId, 3600), exp: Date.now() + 3600_000 }
    }
    h.authorization = `Bearer ${this.token.value}`
    return h
  }

  protected get<T>(path: string): Promise<T> {
    return this.call<T>(path)
  }

  protected post<T>(path: string, body: unknown): Promise<T> {
    return this.call<T>(path, body)
  }

  private async call<T>(path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: await this.headers(body !== undefined),
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    if (!res.ok) throw new LedgerError(res.status, text)
    return text ? (JSON.parse(text) as T) : (undefined as T)
  }

  async ledgerEnd(): Promise<number> {
    return (await this.call<{ offset: number }>('/v2/state/ledger-end')).offset
  }

  async listParties(): Promise<string[]> {
    const r = await this.call<{ partyDetails: Array<{ party: string }> }>('/v2/parties')
    return r.partyDetails.map((p) => p.party)
  }

  async allocateParty(hint: string): Promise<string> {
    const r = await this.call<{ partyDetails: { party: string } }>('/v2/parties', { partyIdHint: hint, identityProviderId: '' })
    return r.partyDetails.party
  }

  /** Upload a DAR. Uploading a package that is already loaded is a no-op. */
  async uploadDar(bytes: Uint8Array): Promise<void> {
    const res = await fetch(`${this.baseUrl}/v2/packages`, {
      method: 'POST',
      headers: { ...(await this.headers(false)), 'content-type': 'application/octet-stream' },
      body: new Blob([bytes as Uint8Array<ArrayBuffer>]),
    })
    if (!res.ok) throw new LedgerError(res.status, await res.text())
  }

  /** Make sure a ledger user exists and may act and read as `parties`. */
  async ensureUser(userId: string, parties: string[]): Promise<void> {
    const rights = parties.flatMap((party) => [
      { kind: { CanActAs: { value: { party } } } },
      { kind: { CanReadAs: { value: { party } } } },
    ])
    try {
      await this.call('/v2/users', {
        user: { id: userId, primaryParty: '', isDeactivated: false, identityProviderId: '', metadata: { resourceVersion: '', annotations: {} } },
        rights,
      })
    } catch (err) {
      if (!(err instanceof LedgerError) || !/ALREADY_EXISTS|already exists/i.test(err.body)) throw err
      await this.call(`/v2/users/${encodeURIComponent(userId)}/rights`, { userId, rights, identityProviderId: '' })
    }
  }

  /** Active contracts of the given templates visible to `party`. */
  async query<T>(party: string, templateIds: string[], withBlobs = false): Promise<Contract<T>[]> {
    const activeAtOffset = await this.ledgerEnd()
    const rows = await this.call<AcsRow[]>('/v2/state/active-contracts', {
      eventFormat: {
        filtersByParty: { [party]: { cumulative: templateIds.map((t) => templateFilter(t, withBlobs)) } },
        verbose: true,
      },
      activeAtOffset,
    })
    return rows
      .map((r) => r.contractEntry.JsActiveContract)
      .filter((a): a is NonNullable<typeof a> => !!a)
      .map((a) => toContract<T>(a.createdEvent, a.synchronizerId))
  }

  /** Active contracts implementing an interface, with their interface view. */
  async queryInterface<V>(party: string, interfaceId: string): Promise<Array<{ contractId: string; templateId: string; view: V }>> {
    const activeAtOffset = await this.ledgerEnd()
    const rows = await this.call<AcsRow[]>('/v2/state/active-contracts', {
      eventFormat: { filtersByParty: { [party]: { cumulative: [interfaceFilter(interfaceId)] } }, verbose: true },
      activeAtOffset,
    })
    return rows
      .map((r) => r.contractEntry.JsActiveContract?.createdEvent)
      .filter((e): e is CreatedEvent => !!e?.interfaceViews?.[0]?.viewValue)
      .map((e) => ({ contractId: e.contractId, templateId: e.templateId, view: e.interfaceViews![0].viewValue as V }))
  }

  /**
   * One contract by id, if it is still active and visible to `party`, read
   * with its created-event blob so it can be disclosed to others.
   */
  async activeContract<T>(party: string, contractId: string): Promise<Contract<T> | undefined> {
    try {
      const r = await this.call<{
        created?: { createdEvent: CreatedEvent; synchronizerId: string }
        archived?: unknown
      }>('/v2/events/events-by-contract-id', {
        contractId,
        eventFormat: {
          filtersByParty: { [party]: { cumulative: [{ identifierFilter: { WildcardFilter: { value: { includeCreatedEventBlob: true } } } }] } },
          verbose: true,
        },
      })
      if (!r.created || r.archived) return undefined
      return toContract<T>(r.created.createdEvent, r.created.synchronizerId)
    } catch (err) {
      if (err instanceof LedgerError && err.status === 404) return undefined
      throw err
    }
  }

  async submit(
    actAs: string[],
    commands: DamlCommand[],
    disclosedContracts: DisclosedContract[] = [],
    commandId: string = newCommandId(),
  ): Promise<Transaction> {
    const r = await this.call<{ transaction: Transaction }>('/v2/commands/submit-and-wait-for-transaction', {
      commands: { commands, commandId, userId: this.userId, actAs, readAs: [], disclosedContracts },
      transactionFormat: {
        eventFormat: { filtersByParty: Object.fromEntries(actAs.map((p) => [p, { cumulative: [] }])), verbose: true },
        transactionShape: 'TRANSACTION_SHAPE_LEDGER_EFFECTS',
      },
    })
    return r.transaction
  }
}

// ---------- external parties (interactive submission) ----------
//
// An external party's key never reaches the node. The node prepares a
// transaction, the key holder checks and signs its hash, and the node
// executes it with that signature. This is how wallet users submit.

export interface SigningPublicKey {
  format: 'CRYPTO_KEY_FORMAT_DER_X509_SUBJECT_PUBLIC_KEY_INFO'
  keyData: string // base64
  keySpec: 'SIGNING_KEY_SPEC_EC_CURVE25519'
}

export interface PartySignature {
  format: 'SIGNATURE_FORMAT_CONCAT'
  signature: string // base64
  signedBy: string // key fingerprint
  signingAlgorithmSpec: 'SIGNING_ALGORITHM_SPEC_ED25519'
}

export interface ExternalTopology {
  partyId: string
  publicKeyFingerprint: string
  topologyTransactions: string[] // base64
  multiHash: string // base64
}

export interface PreparedSubmission {
  preparedTransaction: string // base64
  preparedTransactionHash: string // base64
  hashingSchemeVersion: string
}

export class InteractiveLedger extends JsonLedger {
  override as(userId: string): InteractiveLedger {
    return new InteractiveLedger(this.baseUrl, userId, this.authConfig)
  }

  async synchronizerId(): Promise<string> {
    const r = await this.get<{ connectedSynchronizers?: Array<{ synchronizerId: string; synchronizerAlias?: string }> }>('/v2/state/connected-synchronizers')
    const list = r.connectedSynchronizers ?? []
    const id = (list.find((s) => s.synchronizerAlias === 'global') ?? list[0])?.synchronizerId
    if (!id) throw new Error(`${this.baseUrl} is not connected to a synchronizer`)
    return id
  }

  generateExternalTopology(synchronizer: string, partyHint: string, publicKey: SigningPublicKey): Promise<ExternalTopology> {
    return this.post('/v2/parties/external/generate-topology', {
      synchronizer,
      partyHint,
      publicKey,
      localParticipantObservationOnly: false,
      otherConfirmingParticipantUids: [],
      observingParticipantUids: [],
    })
  }

  async allocateExternalParty(synchronizer: string, topologyTransactions: string[], multiHashSignature: PartySignature): Promise<string> {
    const r = await this.post<{ partyId: string }>('/v2/parties/external/allocate', {
      synchronizer,
      onboardingTransactions: topologyTransactions.map((transaction) => ({ transaction })),
      multiHashSignatures: [multiHashSignature],
      waitForAllocation: true,
    })
    return r.partyId
  }

  prepare(p: {
    commandId: string
    commands: DamlCommand[]
    actAs: string[]
    disclosedContracts: DisclosedContract[]
    synchronizerId: string
  }): Promise<PreparedSubmission> {
    return this.post('/v2/interactive-submission/prepare', {
      userId: this.userId,
      commandId: p.commandId,
      commands: p.commands,
      actAs: p.actAs,
      readAs: [],
      disclosedContracts: p.disclosedContracts,
      synchronizerId: p.synchronizerId,
      packageIdSelectionPreference: [],
      hashingSchemeVersion: 'HASHING_SCHEME_VERSION_V2',
      verboseHashing: false,
    })
  }

  async executeAndWaitForTransaction(prepared: PreparedSubmission, party: string, signature: PartySignature): Promise<Transaction> {
    const r = await this.post<{ transaction: Transaction }>('/v2/interactive-submission/executeAndWaitForTransaction', {
      preparedTransaction: prepared.preparedTransaction,
      partySignatures: { signatures: [{ party, signatures: [signature] }] },
      deduplicationPeriod: { DeduplicationDuration: { value: { seconds: 300, nanos: 0 } } },
      submissionId: crypto.randomUUID(),
      userId: this.userId,
      hashingSchemeVersion: prepared.hashingSchemeVersion,
      transactionFormat: {
        eventFormat: { filtersByParty: { [party]: { cumulative: [] } }, verbose: true },
        transactionShape: 'TRANSACTION_SHAPE_LEDGER_EFFECTS',
      },
    })
    return r.transaction
  }
}

/** The first contract of a template created in a transaction. */
export const createdOf = (tx: Transaction, templateId: string) =>
  tx.events.map((e) => e.CreatedEvent).find((e): e is CreatedEvent => !!e && sameTemplate(e.templateId, templateId))

/** Every contract of a template created in a transaction. */
export const allCreatedOf = (tx: Transaction, templateId: string) =>
  tx.events.map((e) => e.CreatedEvent).filter((e): e is CreatedEvent => !!e && sameTemplate(e.templateId, templateId))
