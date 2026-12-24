// Did a piece come out of its collection's mint?
//
// The registry admin co-signs every NFT. That lets the admin alone also write
// one that no mint made: past the supply, under somebody else's name, or with
// a number that is taken. The ledger does not rule this out, but it shows when
// a piece is held against its collection. The API and the app share this rule.

/** What a collection says about its own mints. */
export interface MintRecord {
  creator: string
  /** Pieces minted so far. Their ids run from 1 to this number. */
  minted: number
}

/** What a piece says about itself. */
export interface MintClaim {
  creator?: string
  tokenId: string
}

/**
 * What rules out that the piece came from the collection's mint, as the rest of
 * a sentence about it ("No. 4 has a number ..."), or undefined if nothing does.
 */
export function mintProblem(piece: MintClaim, collection: MintRecord): string | undefined {
  if (piece.creator !== collection.creator) return 'names another creator than its collection'
  if (!/^[1-9]\d*$/.test(piece.tokenId) || Number(piece.tokenId) > collection.minted) return 'has a number its collection never minted'
  return undefined
}

/**
 * Sorts all active pieces of a collection into those its mint explains and
 * the rest. When a number exists twice, neither piece counts as minted: one of
 * them is not real, and the active contracts do not say which.
 */
export function sortByMint<P extends MintClaim>(pieces: P[], collection: MintRecord): { minted: P[]; irregular: P[] } {
  const copies = new Map<string, number>()
  for (const p of pieces) copies.set(p.tokenId, (copies.get(p.tokenId) ?? 0) + 1)
  const minted: P[] = []
  const irregular: P[] = []
  for (const p of pieces) (copies.get(p.tokenId) === 1 && !mintProblem(p, collection) ? minted : irregular).push(p)
  return { minted, irregular }
}
