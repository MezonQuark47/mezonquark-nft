import { useState } from 'react'
import { shortParty } from '../format.ts'
import { NETWORK, NETWORK_LABEL } from '../networks.ts'
import { signIn } from '../session.ts'
import { useToast } from '../ui.tsx'
import { useWallet, type Wallet } from '../wallet.tsx'

/** Stands where a button that uploads would be, until the wallet has signed in. */
export function SignInButton({ wallet }: { wallet: Wallet }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  async function run() {
    setBusy(true)
    try {
      await signIn(wallet)
    } catch (err) {
      toast('err', err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <button type="button" className="btn is-primary" disabled={busy} onClick={() => void run()}>
      {busy ? `Waiting for ${wallet.name}…` : 'Sign in to upload'}
    </button>
  )
}

export const SIGN_IN_WHY = 'First you sign a short text, so the registry knows whose pictures it stores. It is free and moves nothing.'

/** Shown where a page needs the user's wallet. */
export function ConnectPrompt({ why }: { why: string }) {
  const { devWallets, connect } = useWallet()
  const local = NETWORK === 'localnet'
  return (
    <div className="connect-card reveal">
      <h2>Connect a wallet</h2>
      <p>{why}</p>
      <div className="connect-options">
        {local &&
          devWallets.map((w) => (
            <button key={w.name} type="button" className="connect-option" onClick={() => connect(w.name)}>
              <span className="connect-name">{w.name}</span>
              <span className="mono">{shortParty(w.party)}</span>
              <span className="tag">LocalNet dev wallet</span>
            </button>
          ))}
        <button type="button" className="connect-option" disabled={local} onClick={() => connect('loop')}>
          <span className="connect-name">Loop wallet</span>
          <span className="mono">signs in the Loop window</span>
          <span className="tag">{local ? 'DevNet' : NETWORK_LABEL[NETWORK]}</span>
        </button>
      </div>
      {local && !devWallets.length && <p className="muted">No dev wallets: the API is not running on LocalNet.</p>}
    </div>
  )
}
