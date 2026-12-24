// The connected wallet, behind the shape the Loop SDK gives a dApp: the
// user's party, their active contracts by template or interface, and
// submitting commands with disclosed contracts.
//
// On LocalNet, where the Loop wallet does not run, a dev wallet served by the
// API stands in. The Loop wallet adapter plugs in here for DevNet.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { DamlCommand, DisclosedContract } from '../../registry/src/ledger.ts'
import { API_URL, ApiError, type UploadSession } from './api.ts'
import { connectLoop, disconnectLoop, loopWallet, onLoop, startLoop, type Provider } from './loop.ts'
import { NETWORK } from './networks.ts'

export interface WalletContract {
  contractId: string
  templateId: string
  payload?: any
  view?: any
}

export interface SubmitResult {
  updateId?: string
  created: Array<{ contractId: string; templateId: string; payload: any }>
}

export interface Wallet {
  kind: 'dev' | 'loop'
  name: string
  party: string
  activeContracts(filter: { templateId: string } | { interfaceId: string }): Promise<WalletContract[]>
  submit(commands: DamlCommand[], disclosedContracts?: DisclosedContract[]): Promise<SubmitResult>
  /** Shows the media API whose wallet this is, with a signature that touches no ledger. */
  signIn(): Promise<UploadSession>
}

async function dev<T>(path: string, body?: unknown): Promise<T> {
  let r: Response
  try {
    r = await fetch(`${API_URL}/dev/v1${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  } catch {
    throw new ApiError(0, 'The dev wallet is not reachable')
  }
  const out = (await r.json().catch(() => ({}))) as { error?: string }
  if (!r.ok) throw new ApiError(r.status, out.error ?? `HTTP ${r.status}`)
  return out as T
}

function devWallet(name: string, party: string): Wallet {
  return {
    kind: 'dev',
    name,
    party,
    activeContracts: (filter) => dev<WalletContract[]>(`/wallets/${name}/active-contracts`, filter),
    submit: (commands, disclosedContracts = []) => dev<SubmitResult>(`/wallets/${name}/submit`, { commands, disclosedContracts }),
    signIn: () => dev<UploadSession>(`/wallets/${name}/session`, {}),
  }
}

interface WalletState {
  wallet?: Wallet
  /** Dev wallets the API offers; empty when it offers none (not LocalNet). */
  devWallets: Array<{ name: string; party: string }>
  connect(name: string): void
  disconnect(): void
  /** Bumped after every submission, so views reload what changed. */
  version: number
  bump(): void
}

const WalletContext = createContext<WalletState | undefined>(undefined)
const STORAGE_KEY = 'mezonquark-nft.wallet'

const remembered = () => {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? undefined
  } catch {
    return undefined
  }
}

const remember = (name?: string) => {
  try {
    if (name) localStorage.setItem(STORAGE_KEY, name)
    else localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* private mode: the choice is just not kept */
  }
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const [devWallets, setDevWallets] = useState<Array<{ name: string; party: string }>>([])
  const [chosen, setChosen] = useState<string | undefined>(remembered)
  const [loopProvider, setLoopProvider] = useState<Provider>()
  const [version, setVersion] = useState(0)

  useEffect(() => {
    if (NETWORK === 'localnet') {
      dev<Array<{ name: string; party: string }>>('/wallets').then(setDevWallets, () => setDevWallets([]))
      return
    }
    startLoop(NETWORK)
    return onLoop(setLoopProvider)
  }, [])

  const wallet = useMemo(() => {
    if (NETWORK !== 'localnet') return loopProvider ? loopWallet(loopProvider) : undefined
    const w = devWallets.find((d) => d.name === chosen)
    return w ? devWallet(w.name, w.party) : undefined
  }, [devWallets, chosen, loopProvider])

  const connect = useCallback((name: string) => {
    if (name === 'loop') {
      void connectLoop()
      return
    }
    setChosen(name)
    remember(name)
  }, [])
  const disconnect = useCallback(() => {
    if (NETWORK !== 'localnet') disconnectLoop()
    setChosen(undefined)
    remember(undefined)
  }, [])
  const bump = useCallback(() => setVersion((v) => v + 1), [])

  const value = useMemo(() => ({ wallet, devWallets, connect, disconnect, version, bump }), [wallet, devWallets, connect, disconnect, version, bump])
  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>
}

export function useWallet(): WalletState {
  const ctx = useContext(WalletContext)
  if (!ctx) throw new Error('useWallet outside WalletProvider')
  return ctx
}

/** Response template ids carry the package id; ours the package name. */
export const isTemplate = (actual: string, expected: string) => actual.split(':').slice(-2).join(':') === expected.split(':').slice(-2).join(':')
