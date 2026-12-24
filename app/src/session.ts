// Before it stores files, the API wants to know whose they are. The wallet
// signs one text for that, and its uploads are taken for the next hours.
// Sessions stay in memory, so a reload asks again.

import { useSyncExternalStore } from 'react'
import { ApiError, api, type StoredMedia, type UploadSession } from './api.ts'
import type { Wallet } from './wallet.tsx'

const sessions = new Map<string, UploadSession>()
const asking = new Map<string, Promise<UploadSession>>()
const listeners = new Set<() => void>()

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function keep(party: string, session?: UploadSession) {
  if (session) sessions.set(party, session)
  else sessions.delete(party)
  listeners.forEach((l) => l())
}

function current(party: string): UploadSession | undefined {
  const s = sessions.get(party)
  return s && Date.parse(s.expiresAt) > Date.now() ? s : undefined
}

/** Opens the wallet's session. Uploads that start together share one signature. */
export function signIn(wallet: Wallet): Promise<UploadSession> {
  let p = asking.get(wallet.party)
  if (!p) {
    p = wallet
      .signIn()
      .then((s) => {
        keep(wallet.party, s)
        return s
      })
      .finally(() => asking.delete(wallet.party))
    asking.set(wallet.party, p)
  }
  return p
}

/**
 * Whether the user has to sign in before anything can be uploaded. Loop asks in
 * its own window, and browsers open one window per click, so that takes a
 * button of its own. Dev wallets sign in unseen.
 */
export function useNeedsSignIn(wallet?: Wallet): boolean {
  return useSyncExternalStore(subscribe, () => wallet?.kind === 'loop' && !current(wallet.party))
}

export async function upload(wallet: Wallet, file: Blob): Promise<StoredMedia> {
  const session = current(wallet.party) ?? (await signIn(wallet))
  try {
    return await api.upload(file, session.token)
  } catch (err) {
    // The API forgets its sessions when it restarts.
    if (err instanceof ApiError && err.status === 401 && current(wallet.party) === session) keep(wallet.party)
    throw err
  }
}
