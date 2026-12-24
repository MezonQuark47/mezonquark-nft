// Daml identifiers and payload shapes as the JSON Ledger API v2 returns them.
// Int64 fields arrive as strings; Optional as the value or null.

export const T = {
  Nft: '#mezonquark-nft:MezonQuarkNft.Nft:Nft',
  Collection: '#mezonquark-nft:MezonQuarkNft.Collection:Collection',
  Directory: '#mezonquark-nft:MezonQuarkNft.Collection:NftDirectory',
  Registry: '#mezonquark-nft:MezonQuarkNft.Transfer:NftRegistry',
  Offer: '#mezonquark-nft:MezonQuarkNft.Transfer:NftTransferOffer',
} as const

export const I = {
  HoldingV1: '#splice-api-token-holding-v1:Splice.Api.Token.HoldingV1:Holding',
  HoldingV2: '#splice-api-token-holding-v2:Splice.Api.Token.HoldingV2:Holding',
  TransferFactoryV1: '#splice-api-token-transfer-instruction-v1:Splice.Api.Token.TransferInstructionV1:TransferFactory',
  TransferInstructionV1: '#splice-api-token-transfer-instruction-v1:Splice.Api.Token.TransferInstructionV1:TransferInstruction',
} as const

/** Must match MezonQuarkNft.Meta.metaPrefix. */
export const META_PREFIX = 'nft.mezonquark.dev/'

export const META_KEYS = {
  tokenId: `${META_PREFIX}token-id`,
  name: `${META_PREFIX}name`,
  mediaUri: `${META_PREFIX}media-uri`,
  mediaSha256: `${META_PREFIX}media-sha256`,
  metadataUri: `${META_PREFIX}metadata-uri`,
  metadataSha256: `${META_PREFIX}metadata-sha256`,
  creator: `${META_PREFIX}creator`,
} as const

/** Choice context key, as MezonQuarkNft.Meta.expireLockKey: whether closing an offer has anything left to unlock. */
export const EXPIRE_LOCK_KEY = 'expire-lock'

/** A Canton party id: a hint, then the fingerprint of the key that owns the name. */
export const PARTY_ID = /^[A-Za-z0-9_-][A-Za-z0-9_:.-]{0,184}::1220[0-9a-f]{64}$/

export type Int = string | number

export interface NftData {
  collectionId: string
  tokenId: string
  name: string
  mediaUri: string
  mediaSha256: string
  metadataUri: string
  metadataSha256: string
  creator: string
}

export interface NftPayload {
  admin: string
  owner: string
  nft: NftData
  // The JSON Ledger API leaves an empty Optional field out of create arguments.
  lock?: { expiresAt: string; context: string } | null
}

export interface CollectionInfo {
  name: string
  symbol: string
  description: string
  coverUri: string
  coverSha256: string
  royaltyBps: Int
}

export interface CollectionPayload {
  admin: string
  creator: string
  collectionId: string
  info: CollectionInfo
  maxSupply: Int | null
  minted: Int
  mintingOpen: boolean
}

export interface DirectoryPayload {
  admin: string
  nextNumber: Int
  creationOpen: boolean
  /** Set once the directory was split; like every empty Optional, otherwise left out. */
  step?: Int | null
}

export interface RegistryPayload {
  admin: string
}

export interface TransferPayload {
  sender: string
  receiver: string
  amount: string
  instrumentId: { admin: string; id: string }
  requestedAt: string
  executeBefore: string
  inputHoldingCids: string[]
  meta: { values: Record<string, string> }
}

export interface OfferPayload {
  admin: string
  transfer: TransferPayload
  lockedNftCids: string[]
  nfts: NftData[]
}

/** The number in a collection id ("col-12" -> 12), for ordering. */
export const collectionNumber = (id: string) => {
  const m = /^col-(\d+)$/.exec(id)
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER
}
