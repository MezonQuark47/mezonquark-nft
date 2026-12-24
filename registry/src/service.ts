// The registry's off-ledger API, independent of HTTP.
//
// Standard part (CIP-0056): registry info and instrument metadata, the transfer
// factory, and the choice contexts for accepting, rejecting and withdrawing a
// transfer offer. Wallets call these to move NFTs exactly as they move tokens.
//
// Own part (/nft/v1): the collection directory for creators, and public
// collection and token listings for galleries. Listings hold every piece
// against its collection's mint (see provenance.ts).
//
// Privacy: the admin sees every NFT, but no answer here names an owner or an
// NFT's contract id. A wallet already holds its own NFTs and their metadata.

import { HttpError } from './errors.ts'
import { sameTemplate, type Contract, type DisclosedContract } from './ledger.ts'
import { sortByMint } from './provenance.ts'
import {
  EXPIRE_LOCK_KEY,
  T,
  collectionNumber,
  type CollectionPayload,
  type DirectoryPayload,
  type NftData,
  type NftPayload,
  type OfferPayload,
  type RegistryPayload,
} from './templates.ts'

/** What the service needs from the ledger, as the registry admin. */
export interface RegistryLedger {
  query<T>(party: string, templateIds: string[], withBlobs?: boolean): Promise<Contract<T>[]>
  activeContract<T>(party: string, contractId: string): Promise<Contract<T> | undefined>
}

export const REGISTRY_APIS = {
  'splice-api-token-metadata-v1': 1,
  'splice-api-token-holding-v1': 1,
  'splice-api-token-holding-v2': 1,
  'splice-api-token-transfer-instruction-v1': 1,
} as const

const INSTRUMENT_APIS = {
  'splice-api-token-holding-v1': 1,
  'splice-api-token-holding-v2': 1,
  'splice-api-token-transfer-instruction-v1': 1,
} as const

export type TransferAction = 'accept' | 'reject' | 'withdraw'

export interface ChoiceContext {
  choiceContextData: { values: Record<string, unknown> }
  disclosedContracts: DisclosedContract[]
}

export interface Page<T> {
  items: T[]
  nextPageToken?: string
}

const DEFAULT_PAGE = 25
const MAX_PAGE = 100

/** Validate a page size from a query string. */
export function pageSize(raw: string | null | undefined): number {
  if (raw === null || raw === undefined || raw === '') return DEFAULT_PAGE
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > MAX_PAGE) throw new HttpError(400, `pageSize must be an integer from 1 to ${MAX_PAGE}`)
  return n
}

/** Items after `token` (the last key of the previous page), `size` at most. */
function paginate<T>(sorted: T[], key: (t: T) => string, size: number, token?: string | null): Page<T> {
  let start = 0
  if (token) {
    const i = sorted.findIndex((t) => key(t) === token)
    if (i < 0) throw new HttpError(400, 'unknown pageToken')
    start = i + 1
  }
  const items = sorted.slice(start, start + size)
  const more = start + size < sorted.length
  return more ? { items, nextPageToken: key(items[items.length - 1]) } : { items }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export interface CollectionView {
  id: string
  name: string
  symbol: string
  description: string
  coverUri: string
  coverSha256: string
  royaltyBps: number
  creator: string
  maxSupply: number | null
  minted: number
  /** Active pieces that the mint explains. */
  supply: number
  /** Token ids of active pieces that it does not; normally empty. */
  irregular: string[]
  mintingOpen: boolean
  contractId: string
}

/** A collection with its active pieces, read at one moment. */
interface Book {
  collection: Contract<CollectionPayload>
  minted: NftData[]
  irregular: NftData[]
}

export interface TokenView {
  tokenId: string
  name: string
  mediaUri: string
  mediaSha256: string
  metadataUri: string | null
  metadataSha256: string | null
}

export class RegistryService {
  readonly admin: string
  private readonly ledger: RegistryLedger
  private readonly now: () => Date
  private readonly random: () => number
  private readonly cacheMs: number
  private readonly cache = new Map<string, { at: number; value: Promise<unknown> }>()

  constructor(ledger: RegistryLedger, admin: string, opts: { now?: () => Date; random?: () => number; cacheMs?: number } = {}) {
    this.ledger = ledger
    this.admin = admin
    this.now = opts.now ?? (() => new Date())
    this.random = opts.random ?? Math.random
    this.cacheMs = opts.cacheMs ?? 2000
  }

  // Ledger reads are shared for a moment so a burst of requests costs one query.
  private cached<V>(key: string, load: () => Promise<V>): Promise<V> {
    const hit = this.cache.get(key)
    const t = Date.now()
    if (hit && t - hit.at < this.cacheMs) return hit.value as Promise<V>
    const value = load()
    this.cache.set(key, { at: t, value })
    value.catch(() => this.cache.delete(key))
    return value
  }

  /**
   * Every collection with its pieces, in id order. Collections and NFTs come
   * from one query: read one after the other, a mint in between would make its
   * new pieces look as if no mint had made them.
   */
  private books(): Promise<Book[]> {
    return this.cached('books', async () => {
      const rows = (await this.ledger.query<CollectionPayload | NftPayload>(this.admin, [T.Collection, T.Nft])).filter((c) => c.payload.admin === this.admin)
      const pieces = new Map<string, NftData[]>()
      for (const c of rows) {
        if (!sameTemplate(c.templateId, T.Nft)) continue
        const { nft } = c.payload as NftPayload
        const list = pieces.get(nft.collectionId)
        if (list) list.push(nft)
        else pieces.set(nft.collectionId, [nft])
      }
      return rows
        .filter((c): c is Contract<CollectionPayload> => sameTemplate(c.templateId, T.Collection))
        .sort((a, b) => collectionNumber(a.payload.collectionId) - collectionNumber(b.payload.collectionId))
        .map((collection) => {
          const { collectionId, creator, minted } = collection.payload
          return { collection, ...sortByMint(pieces.get(collectionId) ?? [], { creator, minted: Number(minted) }) }
        })
    })
  }

  private async book(id: string): Promise<Book> {
    const b = (await this.books()).find((b) => b.collection.payload.collectionId === id)
    if (!b) throw new HttpError(404, `no instrument ${id} in this registry`)
    return b
  }

  /** The same check without reading any NFTs, for calls that need no counts. */
  private async requireCollection(id: string): Promise<void> {
    const rows = await this.cached('collections', () => this.ledger.query<CollectionPayload>(this.admin, [T.Collection]))
    if (!rows.some((c) => c.payload.admin === this.admin && c.payload.collectionId === id)) throw new HttpError(404, `no instrument ${id} in this registry`)
  }

  // ---------- token metadata API ----------

  info() {
    return { adminId: this.admin, supportedApis: { ...REGISTRY_APIS } }
  }

  private instrumentOf({ collection, minted, irregular }: Book) {
    const { collectionId, info } = collection.payload
    return {
      id: collectionId,
      name: info.name,
      symbol: info.symbol,
      // What wallets hold between them, so everything that is on the ledger.
      totalSupply: String(minted.length + irregular.length),
      totalSupplyAsOf: this.now().toISOString(),
      decimals: 0,
      supportedApis: { ...INSTRUMENT_APIS },
    }
  }

  async listInstruments(size: number, token?: string | null) {
    const page = paginate(await this.books(), (b) => b.collection.payload.collectionId, size, token)
    return {
      instruments: page.items.map((b) => this.instrumentOf(b)),
      ...(page.nextPageToken ? { nextPageToken: page.nextPageToken } : {}),
    }
  }

  async instrument(id: string) {
    return this.instrumentOf(await this.book(id))
  }

  // ---------- transfer instruction API ----------

  private async registryContract(): Promise<Contract<RegistryPayload> & { disclosed: DisclosedContract }> {
    const rows = await this.cached('registry', () => this.ledger.query<RegistryPayload>(this.admin, [T.Registry], true))
    const r = rows.find((r) => r.payload.admin === this.admin && r.disclosed)
    if (!r?.disclosed) throw new HttpError(503, 'this registry is not set up yet')
    return r as Contract<RegistryPayload> & { disclosed: DisclosedContract }
  }

  async transferFactory(body: unknown) {
    const args = isRecord(body) ? body.choiceArguments : undefined
    if (!isRecord(args)) throw new HttpError(400, 'choiceArguments is required')
    const transfer = args.transfer
    if (!isRecord(transfer) || !isRecord(transfer.instrumentId)) throw new HttpError(400, 'choiceArguments.transfer.instrumentId is required')
    if (args.expectedAdmin !== undefined && args.expectedAdmin !== this.admin) {
      throw new HttpError(400, `expectedAdmin does not match this registry's admin ${this.admin}`)
    }
    const { admin, id } = transfer.instrumentId
    if (admin !== this.admin || typeof id !== 'string') throw new HttpError(404, 'this registry does not manage that instrument')
    await this.requireCollection(id)
    if (typeof transfer.sender !== 'string' || typeof transfer.receiver !== 'string') {
      throw new HttpError(400, 'choiceArguments.transfer needs a sender and a receiver')
    }
    const registry = await this.registryContract()
    return {
      factoryId: registry.contractId,
      transferKind: transfer.sender === transfer.receiver ? 'self' : 'offer',
      choiceContext: { choiceContextData: { values: {} }, disclosedContracts: [registry.disclosed] } satisfies ChoiceContext,
    }
  }

  /**
   * The receiver of an offer cannot see the NFTs locked in it, yet accepting
   * or rejecting archives them, so the context discloses them.
   *
   * After the deadline the sender may use those NFTs again. Once one of them
   * has moved on, the offer has nothing to give back; rejecting or withdrawing
   * it then only clears it away, and the context says so.
   */
  async transferChoiceContext(instructionId: string, action: TransferAction): Promise<ChoiceContext> {
    const offer = await this.ledger.activeContract<OfferPayload>(this.admin, instructionId)
    if (!offer || !sameTemplate(offer.templateId, T.Offer) || offer.payload.admin !== this.admin) {
      throw new HttpError(404, 'no open NFT transfer offer with this id')
    }
    const locked = await Promise.all(offer.payload.lockedNftCids.map((cid) => this.ledger.activeContract<NftPayload>(this.admin, cid)))
    if (locked.some((c) => !c?.disclosed)) {
      if (Date.parse(offer.payload.transfer.executeBefore) > this.now().getTime()) throw new HttpError(409, 'the offer changed while it was read; try again')
      if (action === 'accept') throw new HttpError(409, 'this offer has expired')
      return { choiceContextData: { values: { [EXPIRE_LOCK_KEY]: { tag: 'AV_Bool', value: false } } }, disclosedContracts: [] }
    }
    return {
      choiceContextData: { values: {} },
      disclosedContracts: locked.map((c) => c!.disclosed!),
    }
  }

  // ---------- own API: directory and listings ----------

  /**
   * A directory to open the next collection with. The admin can split the
   * directory into several; each caller then gets one by chance, so creators
   * rarely meet on the same one.
   *
   * With a contract id it answers that directory, or 404 once it is used up.
   * That is asked right after a failed submission, so it reads the ledger anew.
   */
  async directory(contractId?: string | null) {
    let d: Contract<DirectoryPayload> | undefined
    if (contractId) {
      d = await this.ledger.activeContract<DirectoryPayload>(this.admin, contractId)
      if (!d?.disclosed || !sameTemplate(d.templateId, T.Directory) || d.payload.admin !== this.admin) throw new HttpError(404, 'this directory has been used; ask for the current one')
    } else {
      const rows = await this.cached('directory', () => this.ledger.query<DirectoryPayload>(this.admin, [T.Directory], true))
      const ours = rows.filter((r) => r.payload.admin === this.admin && r.disclosed)
      const open = ours.filter((r) => r.payload.creationOpen)
      const pool = open.length ? open : ours
      d = pool[Math.floor(this.random() * pool.length)]
      if (!d?.disclosed) throw new HttpError(503, 'this registry is not set up yet')
    }
    return {
      contractId: d.contractId,
      templateId: d.templateId,
      creationOpen: d.payload.creationOpen,
      nextCollectionId: `col-${Number(d.payload.nextNumber)}`,
      disclosedContract: d.disclosed,
    }
  }

  private collectionView({ collection, minted, irregular }: Book): CollectionView {
    const p = collection.payload
    return {
      id: p.collectionId,
      name: p.info.name,
      symbol: p.info.symbol,
      description: p.info.description,
      coverUri: p.info.coverUri,
      coverSha256: p.info.coverSha256,
      royaltyBps: Number(p.info.royaltyBps),
      creator: p.creator,
      maxSupply: p.maxSupply === null ? null : Number(p.maxSupply),
      minted: Number(p.minted),
      supply: minted.length,
      irregular: [...new Set(irregular.map((n) => n.tokenId))],
      mintingOpen: p.mintingOpen,
      contractId: collection.contractId,
    }
  }

  async listCollections(size: number, token?: string | null): Promise<Page<CollectionView>> {
    const page = paginate(await this.books(), (b) => b.collection.payload.collectionId, size, token)
    return { ...page, items: page.items.map((b) => this.collectionView(b)) }
  }

  async collection(id: string): Promise<CollectionView> {
    return this.collectionView(await this.book(id))
  }

  /** The pieces a collection minted that still exist, without who holds them. */
  async listTokens(id: string, size: number, token?: string | null): Promise<Page<TokenView>> {
    const pieces = [...(await this.book(id)).minted].sort((a, b) => Number(a.tokenId) - Number(b.tokenId))
    const page = paginate(pieces, (n) => n.tokenId, size, token)
    return {
      ...page,
      items: page.items.map((n) => ({
        tokenId: n.tokenId,
        name: n.name,
        mediaUri: n.mediaUri,
        mediaSha256: n.mediaSha256,
        metadataUri: n.metadataUri || null,
        metadataSha256: n.metadataSha256 || null,
      })),
    }
  }
}
