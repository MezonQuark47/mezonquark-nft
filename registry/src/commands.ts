// The Daml commands of every MezonQuark NFT action, as the JSON Ledger API and
// the Loop SDK take them. Shared by the web app and the end-to-end run, so the
// app sends exactly what the end-to-end run proves on a ledger.

import type { DamlCommand, DisclosedContract } from './ledger.ts'
import { I, T } from './templates.ts'

export const exercise = (templateId: string, contractId: string, choice: string, choiceArgument: unknown): DamlCommand => ({
  ExerciseCommand: { templateId, contractId, choice, choiceArgument },
})

export const noExtraArgs = { context: { values: {} }, meta: { values: {} } }

/** What the registry API answers for a factory or a choice: context and disclosures. */
export interface ChoiceContext {
  choiceContextData: { values?: Record<string, unknown> }
  disclosedContracts: DisclosedContract[]
}

const extraArgsFrom = (ctx: ChoiceContext) => ({ context: { values: ctx.choiceContextData.values ?? {} }, meta: { values: {} } })

export interface CollectionInfoInput {
  name: string
  symbol: string
  description: string
  coverUri: string
  coverSha256: string
  royaltyBps: number
}

/** Opens a collection; the creator alone signs it, on the disclosed directory. */
export function createCollection(directoryCid: string, creator: string, info: CollectionInfoInput, maxSupply: number | null): DamlCommand {
  return exercise(T.Directory, directoryCid, 'Directory_CreateCollection', {
    creator,
    info: { ...info, royaltyBps: String(info.royaltyBps) },
    maxSupply: maxSupply === null ? null : String(maxSupply),
  })
}

export interface MintItemInput {
  name: string
  mediaUri: string
  mediaSha256: string
  metadataUri: string
  metadataSha256: string
}

/** Mints up to 25 pieces into the creator's collection. */
export function mint(collectionCid: string, items: MintItemInput[]): DamlCommand {
  return exercise(T.Collection, collectionCid, 'Collection_Mint', { items })
}

/** Ends minting into a collection for good. */
export const closeMinting = (collectionCid: string): DamlCommand => exercise(T.Collection, collectionCid, 'Collection_CloseMinting', {})

/** Destroys an NFT for good. */
export const burn = (nftCid: string): DamlCommand => exercise(T.Nft, nftCid, 'Nft_Burn', {})

export interface TransferInput {
  admin: string
  sender: string
  receiver: string
  collectionId: string
  /** Holding contract ids; all of them move. */
  holdingCids: string[]
  now?: number
  /** How long the receiver has to accept. */
  validForMs?: number
}

/** The arguments of TransferFactory_Transfer, also what the registry API needs to pick the factory. */
export function transferArguments(t: TransferInput) {
  const now = t.now ?? Date.now()
  return {
    expectedAdmin: t.admin,
    transfer: {
      sender: t.sender,
      receiver: t.receiver,
      amount: `${t.holdingCids.length}.0`,
      instrumentId: { admin: t.admin, id: t.collectionId },
      // a minute back, so a node whose clock runs a little behind still accepts it
      requestedAt: new Date(now - 60_000).toISOString(),
      executeBefore: new Date(now + (t.validForMs ?? 7 * 24 * 3600_000)).toISOString(),
      inputHoldingCids: t.holdingCids,
      meta: { values: {} },
    },
    extraArgs: noExtraArgs,
  }
}

export function transfer(factoryId: string, args: ReturnType<typeof transferArguments>, ctx: ChoiceContext): DamlCommand {
  return exercise(I.TransferFactoryV1, factoryId, 'TransferFactory_Transfer', { ...args, extraArgs: extraArgsFrom(ctx) })
}

export type OfferAction = 'accept' | 'reject' | 'withdraw'

const OFFER_CHOICES: Record<OfferAction, string> = {
  accept: 'TransferInstruction_Accept',
  reject: 'TransferInstruction_Reject',
  withdraw: 'TransferInstruction_Withdraw',
}

/** Accept or reject (receiver) or withdraw (sender) a transfer offer. */
export function answerOffer(offerId: string, action: OfferAction, ctx: ChoiceContext): DamlCommand {
  return exercise(I.TransferInstructionV1, offerId, OFFER_CHOICES[action], { extraArgs: extraArgsFrom(ctx) })
}
