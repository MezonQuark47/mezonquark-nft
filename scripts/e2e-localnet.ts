// End to end on LocalNet, doing what a wallet and the launchpad do (see
// lib/scenario.ts), twice:
//
//   local     creator and collector are parties their node signs for
//   external  both hold their own Ed25519 keys, like Loop users: every
//             transaction is prepared by the node, decoded and its hash
//             recomputed, then signed. The collector sits on a third node,
//             so accepting depends on the registry's disclosures.
//
// The registry admin is on the app-provider node in both runs.
//
// Usage (from the repo root, LocalNet up, daml built):
//   node scripts/e2e-localnet.ts [local|external|all]      (default: all)

import { mkdtemp, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exercise } from '../registry/src/commands.ts'
import { LOCALNET, authFrom } from '../registry/src/config.ts'
import { mediaRoutes, registryRoutes, serve } from '../registry/src/http.ts'
import { InteractiveLedger, JsonLedger } from '../registry/src/ledger.ts'
import { MediaStore } from '../registry/src/media.ts'
import { RegistryService } from '../registry/src/service.ts'
import { UploadSessions } from '../registry/src/sessions.ts'
import { T } from '../registry/src/templates.ts'
import { externalActor, localActor } from './lib/actors.ts'
import { runScenario, type Api } from './lib/scenario.ts'
import { log, setupLocalnet } from './localnet-setup.ts'

const mode = process.argv[2] ?? 'all'
if (!['local', 'external', 'all'].includes(mode)) {
  console.error('usage: node scripts/e2e-localnet.ts [local|external|all]')
  process.exit(2)
}

let failures = 0
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) log(`ok   ${label}`)
  else {
    failures++
    log(`FAIL ${label}`, detail ?? '')
  }
}

async function main() {
  const { adminParty: admin } = await setupLocalnet(LOCALNET.e2eAdminHint, { record: false })
  const auth = authFrom(process.env, 'localnet')

  // The registry API, in-process, reading as the registry admin.
  const adminLedger = new JsonLedger(LOCALNET.providerUrl, LOCALNET.registryUser, auth)
  const mediaDir = await mkdtemp(join(tmpdir(), 'mezonquark-nft-e2e-'))
  const routes = [...registryRoutes(new RegistryService(adminLedger, admin, { cacheMs: 0 })), ...mediaRoutes(new MediaStore(mediaDir), new UploadSessions())]
  const server = await serve(routes, 0, log)

  // This registry works with a split directory, as a busy one would.
  const directories = await adminLedger.query(admin, [T.Directory])
  if (directories.length === 1) {
    await adminLedger.submit([admin], [exercise(T.Directory, directories[0].contractId, 'Directory_Split', { parts: '4' })])
    log('split the directory in 4')
  }
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const call = async (path: string, init?: RequestInit) => {
    const r = await fetch(`${base}${path}`, init)
    return { status: r.status, body: await r.json() }
  }
  const api: Api = {
    get: (path) => call(path),
    post: (path, body) => call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    upload: (bytes, token) => call('/media/v1/files', { method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body: new Uint8Array(bytes) }),
  }
  const env = { admin, adminLedger, api, check, log }

  try {
    if (mode === 'local' || mode === 'all') {
      log('--- local parties (signed for by their node)')
      const userNode = new JsonLedger(LOCALNET.userUrl, LOCALNET.adminUser, auth)
      const alice = await localActor('Alice', 'mezonquark-nft-alice', userNode)
      const bob = await localActor('Bob', 'mezonquark-nft-bob', userNode)
      await runScenario(env, alice, bob)
    }
    if (mode === 'external' || mode === 'all') {
      log('--- external parties (own keys, like wallet users; Bob on a third node)')
      const showSigned = (name: string, summary: string[]) => log(`     ${name} checked the hash and signed: ${summary.join('; ')}`)
      const alice = await externalActor('Alice', 'mezonquark-nft-ext-alice', new InteractiveLedger(LOCALNET.userUrl, LOCALNET.adminUser, auth), showSigned)
      const bob = await externalActor('Bob', 'mezonquark-nft-ext-bob', new InteractiveLedger(LOCALNET.svUrl, LOCALNET.adminUser, auth), showSigned)
      log(`external parties ${alice.party.slice(0, 40)}... and ${bob.party.slice(0, 40)}...`)
      await runScenario(env, alice, bob)
    }
  } finally {
    server.close()
    await rm(mediaDir, { recursive: true, force: true })
  }

  if (failures) {
    log(`${failures} check(s) failed`)
    process.exit(1)
  }
  log('all checks passed')
}

main().catch((err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : err)
  process.exit(1)
})
