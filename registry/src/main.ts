// Starts the API: the registry, media storage and, on LocalNet only, the dev
// wallet.  Usage:  node src/main.ts

import { LOCALNET, loadConfig } from './config.ts'
import { DevWallets, devWalletRoutes } from './devwallet.ts'
import { mediaRoutes, registryRoutes, serve, type Route } from './http.ts'
import { JsonLedger } from './ledger.ts'
import { MediaStore } from './media.ts'
import { RegistryService } from './service.ts'
import { UploadSessions } from './sessions.ts'

const log = (...args: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...args)

const cfg = await loadConfig()
const ledger = new JsonLedger(cfg.ledgerUrl, cfg.ledgerUser, cfg.auth)
const sessions = new UploadSessions({ bytesPerDay: cfg.uploadBytesPerDay })
const routes: Route[] = [...registryRoutes(new RegistryService(ledger, cfg.admin)), ...mediaRoutes(new MediaStore(cfg.mediaDir), sessions)]

if (cfg.network === 'localnet') {
  const wallets = new DevWallets(new JsonLedger(LOCALNET.userUrl, LOCALNET.adminUser, cfg.auth))
  await wallets.ready()
  routes.push(...devWalletRoutes(wallets, sessions, cfg.appOrigins))
  log(`dev wallets: ${wallets.list().map((w) => w.name).join(', ')} (for ${cfg.appOrigins.join(', ')})`)
}

await serve(routes, cfg.port, log, cfg.host, cfg.addressHeader)
log(`API for registry ${cfg.admin.split('::')[0]} on ${cfg.network}: http://${cfg.host ?? 'localhost'}:${cfg.port}`)
log(`media in ${cfg.mediaDir}`)
