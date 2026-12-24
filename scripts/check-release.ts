// Is the DAR in daml/ the release that daml/release.json names?
//
// A package id is a hash of the compiled package, so everybody who builds the
// same sources with the same SDK gets the same one. The app and the reviewers
// go by the id in release.json; after a change to the contracts this check
// fails until the file is updated.
//
// Usage (from the repo root, daml built):  node scripts/check-release.ts

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import release from '../daml/release.json' with { type: 'json' }

export const DAR = new URL(`../daml/${release.name}/.daml/dist/${release.name}-${release.version}.dar`, import.meta.url)

/** One file out of a zip archive, which is what a DAR is. */
function unzip(zip: Buffer, name: string): Buffer {
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'))
  if (end < 0) throw new Error('not a zip archive')
  let p = zip.readUInt32LE(end + 16)
  for (let i = zip.readUInt16LE(end + 10); i > 0; i--) {
    const nameLength = zip.readUInt16LE(p + 28)
    if (zip.toString('utf8', p + 46, p + 46 + nameLength) === name) {
      const local = zip.readUInt32LE(p + 42)
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
      const data = zip.subarray(start, start + zip.readUInt32LE(p + 20))
      return zip.readUInt16LE(p + 10) === 0 ? data : inflateRawSync(data)
    }
    p += 46 + nameLength + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32)
  }
  throw new Error(`the archive has no ${name}`)
}

/** The id of a DAR's main package, from its manifest. */
export function packageIdOf(dar: Buffer): string {
  // Manifest lines longer than 72 characters continue on the next line, after a space.
  const manifest = unzip(dar, 'META-INF/MANIFEST.MF').toString('utf8').replace(/\r?\n /g, '')
  const id = /^Main-Dalf: .*-([0-9a-f]{64})\.dalf$/m.exec(manifest)?.[1]
  if (!id) throw new Error('the DAR does not name its main package')
  return id
}

async function main() {
  const dar = await readFile(DAR)
  const packageId = packageIdOf(dar)
  console.log(`${release.name}-${release.version}.dar`)
  console.log(`package  ${packageId}`)
  console.log(`sha-256  ${createHash('sha256').update(dar).digest('hex')}`)
  if (packageId !== release.packageId) throw new Error(`daml/release.json names another package: ${release.packageId}`)
  console.log('matches daml/release.json')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
