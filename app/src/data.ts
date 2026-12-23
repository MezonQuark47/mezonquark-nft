// What the app reads: public registry data from the API, the user's own
// contracts from their wallet.

import { useEffect, useState } from 'react'
import { I, META_KEYS, T, type CollectionPayload, type OfferPayload } from '../../registry/src/templates.ts'
import { api } from './api.ts'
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
  locked: boolean
  lockNote?: string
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
        locked: !!v.lock,
        lockNote: v.lock?.context ?? undefined,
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
