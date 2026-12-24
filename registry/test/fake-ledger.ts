// An in-memory stand-in for the registry admin's ledger view.

import { sameTemplate, type Contract } from '../src/ledger.ts'
import type { RegistryLedger } from '../src/service.ts'
import type { CollectionPayload, NftData, NftPayload } from '../src/templates.ts'

export const ADMIN = 'mezonquark-nft-admin::1220aa'
export const ALICE = 'alice::1220bb'
export const BOB = 'bob::1220cc'

// Response template ids carry a package id instead of the package name.
export const ID = {
  Nft: 'pkg1:MezonQuarkNft.Nft:Nft',
  Collection: 'pkg1:MezonQuarkNft.Collection:Collection',
  Directory: 'pkg1:MezonQuarkNft.Collection:NftDirectory',
  Registry: 'pkg1:MezonQuarkNft.Transfer:NftRegistry',
  Offer: 'pkg1:MezonQuarkNft.Transfer:NftTransferOffer',
}

export const hash = (c: string) => c.repeat(64)

export class FakeLedger implements RegistryLedger {
  contracts: Contract<unknown>[] = []
  failWith?: Error
  private n = 0

  add<P>(templateId: string, payload: P): string {
    const contractId = `00cid${++this.n}`
    this.contracts.push({
      contractId,
      templateId,
      payload,
      disclosed: { templateId, contractId, createdEventBlob: `blob-${contractId}`, synchronizerId: 'global::1220ff' },
    })
    return contractId
  }

  archive(contractId: string) {
    this.contracts = this.contracts.filter((c) => c.contractId !== contractId)
  }

  async query<T>(_party: string, templateIds: string[], withBlobs = false): Promise<Contract<T>[]> {
    if (this.failWith) throw this.failWith
    return this.contracts
      .filter((c) => templateIds.some((t) => sameTemplate(c.templateId, t)))
      .map((c) => ({ ...c, disclosed: withBlobs ? c.disclosed : undefined }) as Contract<T>)
  }

  async activeContract<T>(_party: string, contractId: string): Promise<Contract<T> | undefined> {
    if (this.failWith) throw this.failWith
    return this.contracts.find((c) => c.contractId === contractId) as Contract<T> | undefined
  }

  // ---------- fixtures ----------

  setup() {
    this.add(ID.Registry, { admin: ADMIN })
    this.add(ID.Directory, { admin: ADMIN, nextNumber: '4', creationOpen: true })
  }

  collection(collectionId: string, extra: Partial<CollectionPayload> = {}) {
    return this.add<CollectionPayload>(ID.Collection, {
      admin: ADMIN,
      creator: ALICE,
      collectionId,
      info: { name: `Name ${collectionId}`, symbol: collectionId.toUpperCase(), description: '', coverUri: 'ipfs://cover', coverSha256: hash('c'), royaltyBps: '500' },
      maxSupply: '100',
      minted: '0',
      mintingOpen: true,
      ...extra,
    })
  }

  /** An NFT as its collection's mint makes it; the collection counts it. */
  nft(collectionId: string, tokenId: string, owner = ALICE, lock: NftPayload['lock'] = null) {
    const c = this.contracts.find((c) => c.templateId === ID.Collection && (c.payload as CollectionPayload).collectionId === collectionId)
    const p = c?.payload as CollectionPayload | undefined
    if (p) p.minted = String(Math.max(Number(p.minted), Number(tokenId)))
    return this.write(collectionId, tokenId, {}, owner, lock)
  }

  /** An NFT the admin writes without any mint. */
  write(collectionId: string, tokenId: string, extra: Partial<NftData> = {}, owner = ADMIN, lock: NftPayload['lock'] = null) {
    const nft: NftData = {
      collectionId,
      tokenId,
      name: `Piece ${tokenId}`,
      mediaUri: `ipfs://media${tokenId}`,
      mediaSha256: hash('a'),
      metadataUri: '',
      metadataSha256: '',
      creator: ALICE,
      ...extra,
    }
    return this.add<NftPayload>(ID.Nft, { admin: ADMIN, owner, nft, lock })
  }
}
