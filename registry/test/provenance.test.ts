import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mintProblem, sortByMint } from '../src/provenance.ts'

const collection = { creator: 'alice::1', minted: 12 }
const piece = (tokenId: string, creator = 'alice::1') => ({ tokenId, creator })

describe('mint check', () => {
  it('accepts what the collection minted', () => {
    for (const id of ['1', '9', '12']) assert.equal(mintProblem(piece(id), collection), undefined, id)
  })

  it('names what does not fit', () => {
    for (const id of ['0', '13', '-1', '01', '1.0', '1e1', ' 1', '', 'x']) assert.match(mintProblem(piece(id), collection) ?? '', /never minted/, id)
    assert.match(mintProblem(piece('1', 'bob::1'), collection) ?? '', /another creator/)
    assert.match(mintProblem({ tokenId: '1' }, collection) ?? '', /another creator/)
    assert.match(mintProblem(piece('1'), { ...collection, minted: 0 }) ?? '', /never minted/)
  })

  it('trusts neither piece when a number exists twice', () => {
    const [a, b, c] = [piece('1'), piece('2'), piece('2')]
    assert.deepEqual(sortByMint([a, b, c], collection), { minted: [a], irregular: [b, c] })
    assert.deepEqual(sortByMint([], collection), { minted: [], irregular: [] })
  })
})
