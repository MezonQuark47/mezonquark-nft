// Network check: can a Loop wallet use the MezonQuark NFT package on this network?
//
// Read-only. It asks the user's own Loop node, through the Loop SDK, whether
// the mezonquark-nft package is there and vetted together with the registry's
// node. No transaction, no fee; the user only approves the connection.

import { useState } from 'react'
import { I } from '../../../registry/src/templates.ts'
import { shortParty } from '../format.ts'
import { loopCip103 } from '../loop.ts'
import { DEVNET, NETWORK, NETWORK_LABEL } from '../networks.ts'
import { useWallet } from '../wallet.tsx'

type Outcome = { state: 'ok' | 'fail' | 'run'; detail?: string }

interface Probe {
  key: string
  label: string
  why: string
}

const PROBES: Probe[] = [
  { key: 'session', label: 'Loop session', why: 'The wallet is connected and names its party.' },
  { key: 'holdings', label: 'Standard holdings (control)', why: 'Reading CIP-0056 holdings through Loop works at all.' },
  { key: 'package', label: 'mezonquark-nft on the Loop node', why: 'GET /v2/packages/{id}/status on the Loop node.' },
  { key: 'vetting', label: 'Vetted by both nodes', why: 'Preferred packages for mezonquark-nft with the Loop party and the registry admin.' },
  { key: 'template', label: 'Query by NFT template', why: 'The Loop SDK can read mezonquark-nft holdings.' },
]

const show = (v: unknown) => {
  try {
    return typeof v === 'string' ? v : JSON.stringify(v, null, 1)
  } catch {
    return String(v)
  }
}

const errorText = (err: unknown) => {
  if (err && typeof err === 'object') {
    const e = err as { message?: string; code?: unknown; data?: unknown }
    return [e.code !== undefined ? `code ${String(e.code)}` : '', e.message ?? '', e.data !== undefined ? show(e.data) : ''].filter(Boolean).join(' · ')
  }
  return String(err)
}

export function Check() {
  const { wallet, connect } = useWallet()
  const [results, setResults] = useState<Record<string, Outcome>>({})
  const [running, setRunning] = useState(false)

  if (NETWORK === 'localnet') {
    return (
      <div className="page netcheck">
        <header className="page-head reveal">
          <p className="eyebrow">Network check</p>
          <h1>
            Loop <em>readiness</em>
          </h1>
          <p className="lede">This check runs against the Loop wallet on DevNet. Start the app with VITE_NETWORK=devnet.</p>
        </header>
      </div>
    )
  }

  const set = (key: string, o: Outcome) => setResults((r) => ({ ...r, [key]: o }))

  async function run() {
    if (!wallet || running) return
    setRunning(true)
    setResults({})
    const step = async (key: string, fn: () => Promise<string>) => {
      set(key, { state: 'run' })
      try {
        set(key, { state: 'ok', detail: await fn() })
        return true
      } catch (err) {
        set(key, { state: 'fail', detail: errorText(err) })
        return false
      }
    }
    const cip = loopCip103()
    await step('session', async () => {
      const status = await cip.request<{ connection?: { isConnected?: boolean } }>({ method: 'status' })
      if (!status?.connection?.isConnected) await cip.request({ method: 'connect' })
      return `party ${wallet.party}`
    })
    await step('holdings', async () => {
      const rows = await wallet.activeContracts({ interfaceId: I.HoldingV1 })
      return `${rows.length} holding(s) readable`
    })
    await step('package', async () => {
      const r = await cip.request<{ packageStatus?: string }>({
        method: 'ledgerApi',
        params: { requestMethod: 'get', resource: `/v2/packages/${DEVNET.packageId}/status` },
      })
      if (r?.packageStatus !== 'PACKAGE_STATUS_REGISTERED') throw new Error(`status ${show(r)}`)
      return 'PACKAGE_STATUS_REGISTERED'
    })
    await step('vetting', async () => {
      if (!DEVNET.registry) throw new Error('no registry runs this package yet')
      const r = await cip.request({
        method: 'ledgerApi',
        params: {
          requestMethod: 'post',
          resource: '/v2/interactive-submission/preferred-packages',
          body: { packageVettingRequirements: [{ parties: [wallet.party, DEVNET.registry.admin], packageName: DEVNET.packageName }], synchronizerId: DEVNET.synchronizerId },
        },
      })
      return show(r)
    })
    await step('template', async () => {
      const rows = await wallet.activeContracts({ templateId: `#${DEVNET.packageName}:MezonQuarkNft.Nft:Nft` })
      return `${rows.length} NFT(s); the template is known`
    })
    setRunning(false)
  }

  return (
    <div className="page netcheck">
      <header className="page-head reveal">
        <p className="eyebrow">Network check · {NETWORK_LABEL[NETWORK]}</p>
        <h1>
          Loop <em>readiness</em>
        </h1>
        <p className="lede">
          Asks your own Loop node whether the mezonquark-nft package is installed and vetted together with the registry's node. Read-only: no transaction and no fee. You only approve the connection in Loop.
        </p>
      </header>

      <dl className="facts check-facts reveal" style={{ animationDelay: '60ms' }}>
        <div>
          <dt>Package</dt>
          <dd className="mono">
            {DEVNET.packageName} · {DEVNET.packageId.slice(0, 12)}…
          </dd>
        </div>
        <div>
          <dt>Registry admin</dt>
          <dd className="mono">{DEVNET.registry ? shortParty(DEVNET.registry.admin) : 'not set up yet'}</dd>
        </div>
        <div>
          <dt>Registry node</dt>
          <dd>{DEVNET.registry?.validator ?? 'not set up yet'}</dd>
        </div>
        <div>
          <dt>Your wallet</dt>
          <dd className="mono">{wallet ? shortParty(wallet.party) : 'not connected'}</dd>
        </div>
      </dl>

      <div className="check-actions reveal" style={{ animationDelay: '120ms' }}>
        {!wallet ? (
          <button type="button" className="btn is-primary" onClick={() => connect('loop')}>
            Connect Loop wallet
          </button>
        ) : (
          <button type="button" className="btn is-primary" disabled={running} onClick={() => void run()}>
            {running ? 'Checking…' : 'Run the checks'}
          </button>
        )}
      </div>

      <ol className="checks">
        {PROBES.map((p) => {
          const o = results[p.key]
          return (
            <li key={p.key} className={`check-row is-${o?.state ?? 'todo'}`}>
              <span className="check-mark" aria-hidden="true">
                {o?.state === 'ok' ? '✓' : o?.state === 'fail' ? '×' : ''}
              </span>
              <div>
                <strong>{p.label}</strong>
                <span className="muted small">{p.why}</span>
                {o?.detail && <pre className="check-detail">{o.detail}</pre>}
              </div>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
