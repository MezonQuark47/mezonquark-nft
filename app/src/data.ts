// What the app reads: public registry data from the API, the user's own
// contracts from their wallet.

import { useEffect, useState } from 'react'
import { mintProblem, type MintClaim } from '../../registry/src/provenance.ts'
import { I, META_KEYS, T, type CollectionPayload, type OfferPayload } from '../../registry/src/templates.ts'
import { api, type Collection } from './api.ts'
import { DEVNET, NETWORK } from './networks.ts'
import { isTemplate, type Wallet } from './wallet.tsx'

let adminPromise: Promise<string | undefined> | undefined

/** The registry's admin party; its instruments are the ones this app shows. */
export function useRegistryAdmin(): string | undefined {
  const [admin, setAdmin] = useState<string>()
  useEffect(() => {
    // On DevNet the registry is deployed by hand; its admin is in networks.ts.
    adminPromise ??= NETWORK === 'devnet' ? Promise.resolve(DEVNET.registry?.admin) : api.info().then((i) => i.adminId)
    adminPromise.then(setAdmin, () => {
      adminPromise = undefined
    })
  }, [])
  return admin
}

type Claim = MintClaim & { collectionId: string }

function doubt(piece: Claim, collections: Map<string, Collection>): string | undefined {
  const c = collections.get(piece.collectionId)
  if (!c) return 'names a collection this registry does not have'
  return mintProblem(piece, c) ?? (c.irregular.includes(piece.tokenId) ? 'shares its number with another piece, so one of the two is not real' : undefined)
}

/**
 * The collections of these pieces, and what speaks against a piece having come
 * from its collection's mint.
 *
 * A wallet can hold a new piece a moment before the API has read the ledger
 * again. So a first doubt is not shown; the API is asked once more, later.
 */
export function useMintCheck(pieces: Claim[] | undefined): { collections?: Map<string, Collection>; doubtAbout: (piece: Claim) => string | undefined } {
  const [read, setRead] = useState<{ collections: Map<string, Collection>; settled: boolean }>()
  useEffect(() => {
    if (!pieces?.length) return
    let live = true
    const load = () => api.collections().then((list) => new Map(list.map((c) => [c.id, c])))
    const run = async () => {
      const first = await load()
      const settled = !pieces.some((p) => doubt(p, first))
      if (live) setRead({ collections: first, settled })
      if (settled) return
      await new Promise((r) => setTimeout(r, 2500))
      if (!live) return
      const second = await load()
      if (live) setRead({ collections: second, settled: true })
    }
    // Without the API nothing can be said about a piece, for or against it.
    run().catch(() => {})
    return () => {
      live = false
    }
  }, [pieces])
  return { collections: read?.collections, doubtAbout: (piece) => (read?.settled ? doubt(piece, read.collections) : undefined) }
}

export interface MyPiece {
  contractId: string
  collectionId: string
  tokenId: string
  name: string
  mediaUri: string
  mediaSha256: string
  metadataUri?: string
  metadataSha256?: string
  creator?: string
  /** Waits in an offer that can still be accepted. */
  locked: boolean
}

interface HoldingView {
  owner: string
  instrumentId: { admin: string; id: string }
  amount: string
  lock?: { context?: string | null; expiresAt?: string | null } | null
  meta: { values: Record<string, string> }
}

/** The user's NFTs from this registry, read through the standard holding interface. */
export async function myPieces(wallet: Wallet, admin: string): Promise<MyPiece[]> {
  const rows = await wallet.activeContracts({ interfaceId: I.HoldingV1 })
  return rows
    .map((r) => ({ contractId: r.contractId, v: r.view as HoldingView }))
    .filter(({ v }) => v && v.owner === wallet.party && v.instrumentId?.admin === admin && v.meta?.values?.[META_KEYS.mediaUri])
    .map(({ contractId, v }) => {
      const m = v.meta.values
      return {
        contractId,
        collectionId: v.instrumentId.id,
        tokenId: m[META_KEYS.tokenId] ?? '?',
        name: m[META_KEYS.name] ?? 'Untitled',
        mediaUri: m[META_KEYS.mediaUri],
        mediaSha256: m[META_KEYS.mediaSha256] ?? '',
        metadataUri: m[META_KEYS.metadataUri],
        metadataSha256: m[META_KEYS.metadataSha256],
        creator: m[META_KEYS.creator],
        // An expired lock holds nothing back; the piece can be sent as it is.
        locked: !!v.lock && !(v.lock.expiresAt && Date.parse(v.lock.expiresAt) <= Date.now()),
      }
    })
    .sort((a, b) => a.collectionId.localeCompare(b.collectionId, undefined, { numeric: true }) || Number(a.tokenId) - Number(b.tokenId))
}

export interface MyOffer {
  contractId: string
  payload: OfferPayload
  incoming: boolean
}

export async function myOffers(wallet: Wallet, admin: string): Promise<MyOffer[]> {
  const rows = await wallet.activeContracts({ templateId: T.Offer })
  return rows
    .filter((r) => isTemplate(r.templateId, T.Offer) && (r.payload as OfferPayload).admin === admin)
    .map((r) => ({ contractId: r.contractId, payload: r.payload as OfferPayload, incoming: (r.payload as OfferPayload).transfer.receiver === wallet.party }))
}

export interface MyCollection {
  contractId: string
  payload: CollectionPayload
}

/** Collections the user created, with the contract id minting needs. */
export async function myCollections(wallet: Wallet, admin: string): Promise<MyCollection[]> {
  const rows = await wallet.activeContracts({ templateId: T.Collection })
  return rows
    .filter((r) => isTemplate(r.templateId, T.Collection) && (r.payload as CollectionPayload).admin === admin && (r.payload as CollectionPayload).creator === wallet.party)
    .map((r) => ({ contractId: r.contractId, payload: r.payload as CollectionPayload }))
    .sort((a, b) => a.payload.collectionId.localeCompare(b.payload.collectionId, undefined, { numeric: true }))
}
