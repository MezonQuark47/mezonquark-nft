// One-time LocalNet setup: the package on both participants, the registry
// admin party, the ledger user the registry API reads with, and the registry
// contracts. Safe to run again.
//
// Usage (from the repo root, LocalNet up, daml built):
//   node scripts/localnet-setup.ts

import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { LOCALNET, authFrom, type LocalnetState } from '../registry/src/config.ts'
import { JsonLedger } from '../registry/src/ledger.ts'
import { T } from '../registry/src/templates.ts'

const DAR = new URL('../daml/mezonquark-nft/.daml/dist/mezonquark-nft-0.1.0.dar', import.meta.url)

export const log = (...args: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...args)

export async function retry<T>(what: string, fn: () => Promise<T>, attempts = 90): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn()
    } catch (err) {
      if (i >= attempts) throw err
      if (i === 1) log(`${what}: waiting (${err instanceof Error ? err.message.slice(0, 120) : err})`)
      await new Promise((r) => setTimeout(r, 2000))
    }
  }
}

/**
 * Sets up a registry. The app's registry is recorded in localnet.json for the
 * API; the end-to-end run uses a registry of its own and records nothing, so
 * its test collections never show up in the app.
 */
export async function setupLocalnet(adminHint = LOCALNET.adminHint, opts: { record: boolean } = { record: true }): Promise<LocalnetState> {
  const auth = authFrom(process.env, 'localnet')
  const provider = new JsonLedger(LOCALNET.providerUrl, LOCALNET.adminUser, auth)

  let dar: Uint8Array
  try {
    dar = await readFile(DAR)
  } catch {
    throw new Error('daml/mezonquark-nft is not built yet: run "dpm build --all" in daml/ first')
  }
  // NFT owners may live on any participant, and every participant hosting a
  // stakeholder must have the package.
  for (const url of [LOCALNET.providerUrl, LOCALNET.userUrl, LOCALNET.svUrl]) {
    const ledger = new JsonLedger(url, LOCALNET.adminUser, auth)
    await retry(`ledger at ${url}`, () => ledger.ledgerEnd())
    await retry(`upload to ${url}`, () => ledger.uploadDar(dar))
  }
  log('package mezonquark-nft uploaded to all three participants')

  const known = await provider.listParties()
  const admin = known.find((p) => p.startsWith(`${adminHint}::`)) ?? (await provider.allocateParty(adminHint))
  await provider.ensureUser(LOCALNET.registryUser, [admin])
  log(`registry admin ${admin}`)

  const registry = provider.as(LOCALNET.registryUser)
  if (!(await registry.query(admin, [T.Registry])).length) {
    await registry.submit([admin], [{ CreateCommand: { templateId: T.Registry, createArguments: { admin } } }])
    log('created NftRegistry')
  }
  if (!(await registry.query(admin, [T.Directory])).length) {
    await registry.submit([admin], [{ CreateCommand: { templateId: T.Directory, createArguments: { admin, nextNumber: '1', creationOpen: true } } }])
    log('created NftDirectory')
  }

  const state: LocalnetState = { adminParty: admin }
  if (opts.record) {
    await writeFile(LOCALNET.stateFile, JSON.stringify(state, null, 2) + '\n')
    log(`wrote ${LOCALNET.stateFile.pathname.split('/').pop()}`)
  }
  return state
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  setupLocalnet().catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
