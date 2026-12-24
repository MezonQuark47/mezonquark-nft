// The registry and media API. Everything here is public data: no answer names
// an owner; the user's own NFTs come from their wallet.

import type { ChoiceContext, OfferAction, transferArguments } from '../../registry/src/commands.ts'
import type { DisclosedContract } from '../../registry/src/ledger.ts'

export const API_URL: string = import.meta.env.VITE_API_URL ?? 'http://127.0.0.1:7700'
const GATEWAY: string = import.meta.env.VITE_IPFS_GATEWAY ?? `${API_URL}/ipfs/`

export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let r: Response
  try {
    r = await fetch(`${API_URL}${path}`, init)
  } catch {
    throw new ApiError(0, `The API at ${API_URL} is not reachable`)
  }
  const body = (await r.json().catch(() => ({}))) as { error?: string }
  if (!r.ok) throw new ApiError(r.status, body.error ?? `HTTP ${r.status}`)
  return body as T
}

const postJson = <T,>(path: string, body: unknown) => call<T>(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

/** Every page of a paged listing. */
async function all<T>(path: string): Promise<T[]> {
  const out: T[] = []
  let token: string | undefined
  for (let i = 0; i < 50; i++) {
    const sep = path.includes('?') ? '&' : '?'
    const page = await call<{ items: T[]; nextPageToken?: string }>(`${path}${sep}pageSize=100${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`)
    out.push(...page.items)
    if (!page.nextPageToken) return out
    token = page.nextPageToken
  }
  return out
}

export interface Collection {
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
  /** Pieces that exist and that the collection's mint explains. */
  supply: number
  /** Numbers of pieces that carry the collection's name without its mint. */
  irregular: string[]
  mintingOpen: boolean
  contractId: string
}

export interface Piece {
  tokenId: string
  name: string
  mediaUri: string
  mediaSha256: string
  metadataUri: string | null
  metadataSha256: string | null
}

export interface StoredMedia {
  cid: string
  uri: string
  sha256: string
  size: number
  contentType: string
}

export interface UploadSession {
  party: string
  token: string
  expiresAt: string
}

export interface Directory {
  contractId: string
  creationOpen: boolean
  nextCollectionId: string
  disclosedContract: DisclosedContract
}

export interface Factory {
  factoryId: string
  transferKind: 'offer' | 'direct' | 'self'
  choiceContext: ChoiceContext
}

export const api = {
  info: () => call<{ adminId: string }>('/registry/metadata/v1/info'),
  collections: () => all<Collection>('/nft/v1/collections'),
  collection: (id: string) => call<Collection>(`/nft/v1/collections/${encodeURIComponent(id)}`),
  pieces: (id: string) => all<Piece>(`/nft/v1/collections/${encodeURIComponent(id)}/tokens`),
  /** A directory to open a collection with, or a given one: 404 once that is used up. */
  directory: (contractId?: string) => call<Directory>(`/nft/v1/directory${contractId ? `?contractId=${encodeURIComponent(contractId)}` : ''}`),
  transferFactory: (choiceArguments: ReturnType<typeof transferArguments>) =>
    postJson<Factory>('/registry/transfer-instruction/v1/transfer-factory', { choiceArguments }),
  offerContext: (offerId: string, action: OfferAction) =>
    postJson<ChoiceContext>(`/registry/transfer-instruction/v1/${encodeURIComponent(offerId)}/choice-contexts/${action}`, { meta: {} }),
  /** A text for the party's wallet to sign; signed, it opens an upload session. */
  challenge: (party: string) => postJson<{ message: string; expiresAt: string }>('/media/v1/session/challenge', { party }),
  openSession: (signed: { message: string; signature: string; publicKey: string }) => postJson<UploadSession>('/media/v1/session', signed),
  upload: (file: Blob, token: string) => call<StoredMedia>('/media/v1/files', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: file }),
}

/** Where to fetch a media link from. */
export function gatewayUrl(uri: string): string | undefined {
  if (uri.startsWith('ipfs://')) return `${GATEWAY}${uri.slice('ipfs://'.length)}`
  if (uri.startsWith('ar://')) return `https://arweave.net/${uri.slice('ar://'.length)}`
  if (uri.startsWith('https://')) return uri
  return undefined
}
