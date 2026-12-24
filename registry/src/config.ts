// Settings from the environment.
//
//   NFT_NETWORK      localnet (default) or the name of a real network
//   LEDGER_URL       JSON Ledger API of the participant hosting the admin
//   LEDGER_USER      ledger user with read rights for the admin party
//   REGISTRY_ADMIN   the admin party; on LocalNet read from localnet.json
//   PORT             HTTP port (default 7700)
//   HOST             interface to listen on (LocalNet default: 127.0.0.1)
//   ADDRESS_HEADER   header in which your own proxy reports the caller's address,
//                    such as x-forwarded-for; the request limits count by it.
//                    Leave it unset when callers connect directly
//   MEDIA_DIR        where uploaded files are kept (default: data/media)
//   UPLOAD_MB_PER_DAY  how much one wallet may store in a day (default: 256)
//   APP_ORIGINS      comma-separated origins of the web app, the only pages
//                    allowed to use the LocalNet dev wallet
//                    (default: http://localhost:5173,http://127.0.0.1:5173)
//   OIDC_TOKEN_URL, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, OIDC_AUDIENCE, OIDC_SCOPE
//                    login for a real validator; LocalNet uses its dev secret

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { LedgerAuth } from './ledger.ts'

export interface Config {
  network: string
  ledgerUrl: string
  ledgerUser: string
  auth: LedgerAuth
  admin: string
  port: number
  host?: string
  addressHeader?: string
  mediaDir: string
  uploadBytesPerDay: number
  appOrigins: string[]
}

export const LOCALNET = {
  providerUrl: 'http://localhost:3975',
  userUrl: 'http://localhost:2975',
  svUrl: 'http://localhost:4975',
  adminUser: 'ledger-api-user',
  audience: 'https://canton.network.global',
  registryUser: 'mezonquark-nft-registry',
  adminHint: 'mezonquark-nft-admin',
  e2eAdminHint: 'mezonquark-nft-e2e-admin',
  stateFile: new URL('../../localnet.json', import.meta.url),
}

export interface LocalnetState {
  adminParty: string
}

export async function readLocalnetState(): Promise<LocalnetState | undefined> {
  try {
    return JSON.parse(await readFile(LOCALNET.stateFile, 'utf8')) as LocalnetState
  } catch {
    return undefined
  }
}

export function authFrom(env: NodeJS.ProcessEnv, network: string): LedgerAuth {
  if (env.OIDC_TOKEN_URL) {
    const clientId = env.OIDC_CLIENT_ID
    const clientSecret = env.OIDC_CLIENT_SECRET
    if (!clientId || !clientSecret) throw new Error('OIDC_TOKEN_URL needs OIDC_CLIENT_ID and OIDC_CLIENT_SECRET')
    return { tokenUrl: env.OIDC_TOKEN_URL, clientId, clientSecret, audience: env.OIDC_AUDIENCE, scope: env.OIDC_SCOPE }
  }
  // The well-known development secret must never reach a real network.
  if (network !== 'localnet') throw new Error(`${network} needs an OIDC login (OIDC_TOKEN_URL ...)`)
  return { secret: env.LEDGER_AUTH_SECRET ?? 'unsafe', audience: env.LEDGER_AUDIENCE ?? LOCALNET.audience }
}

export async function loadConfig(env: NodeJS.ProcessEnv = process.env): Promise<Config> {
  const network = env.NFT_NETWORK ?? 'localnet'
  const local = network === 'localnet'
  const admin = env.REGISTRY_ADMIN ?? (local ? (await readLocalnetState())?.adminParty : undefined)
  if (!admin) {
    throw new Error(local ? 'no localnet.json yet: run "node scripts/localnet-setup.ts" first' : 'set REGISTRY_ADMIN to the admin party')
  }
  const ledgerUrl = env.LEDGER_URL ?? (local ? LOCALNET.providerUrl : undefined)
  if (!ledgerUrl) throw new Error('set LEDGER_URL')
  const port = Number(env.PORT ?? 7700)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('PORT must be a TCP port number')
  const uploadMb = Number(env.UPLOAD_MB_PER_DAY ?? 256)
  if (!Number.isFinite(uploadMb) || uploadMb <= 0) throw new Error('UPLOAD_MB_PER_DAY must be a positive number')
  const appOrigins = (env.APP_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean)
  return {
    network,
    ledgerUrl,
    ledgerUser: env.LEDGER_USER ?? LOCALNET.registryUser,
    auth: authFrom(env, network),
    admin,
    port,
    host: env.HOST ?? (local ? '127.0.0.1' : undefined),
    addressHeader: env.ADDRESS_HEADER || undefined,
    mediaDir: env.MEDIA_DIR ?? fileURLToPath(new URL('../../data/media', import.meta.url)),
    uploadBytesPerDay: uploadMb * 1024 * 1024,
    appOrigins,
  }
}
