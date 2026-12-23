import { useEffect, useRef, useState } from 'react'
import { myOffers, useRegistryAdmin } from './data.ts'
import { shortParty } from './format.ts'
import { CollectionPage } from './pages/CollectionPage.tsx'
import { Create } from './pages/Create.tsx'
import { Explore } from './pages/Explore.tsx'
import { Mine } from './pages/Mine.tsx'
import { Mint } from './pages/Mint.tsx'
import { Check } from './pages/Check.tsx'
import { Offers } from './pages/Offers.tsx'
import { href, useRoute, type Route } from './router.ts'
import { NETWORK, NETWORK_LABEL } from './networks.ts'
import { CopyText, useLoad } from './ui.tsx'
import { useWallet } from './wallet.tsx'

function Mark() {
  return (
    <svg className="brand-mark" width="26" height="26" viewBox="0 0 32 32" aria-hidden="true">
      <rect x="3" y="3" width="26" height="26" rx="3" fill="none" stroke="currentColor" strokeWidth="2.2" />
      <rect x="10" y="10" width="12" height="12" rx="1.5" fill="currentColor" />
    </svg>
  )
}

const NAV: Array<{ route: Route; label: string; match: Route['page'][] }> = [
  { route: { page: 'explore' }, label: 'Collections', match: ['explore', 'collection'] },
  { route: { page: 'create' }, label: 'Open a collection', match: ['create'] },
  { route: { page: 'mint' }, label: 'Mint', match: ['mint'] },
  { route: { page: 'mine' }, label: 'My pieces', match: ['mine'] },
  { route: { page: 'offers' }, label: 'Offers', match: ['offers'] },
  { route: { page: 'check' }, label: 'Network check', match: ['check'] },
]

function Rail({ route }: { route: Route }) {
  const { wallet, version } = useWallet()
  const admin = useRegistryAdmin()
  const offers = useLoad(() => (wallet && admin ? myOffers(wallet, admin) : Promise.resolve([])), [wallet?.party, admin, version])
  const incoming = offers.data?.filter((o) => o.incoming).length ?? 0
  return (
    <nav className="rail" aria-label="Main">
      <a className="brand" href={href({ page: 'explore' })}>
        <Mark />
        <span className="brand-text">
          <span className="brand-name">MezonQuark NFT</span>
          <span className="brand-tag">prototype</span>
        </span>
      </a>
      <ol className="nav">
        {NAV.map((n, i) => (
          <li key={n.label}>
            <a className={`nav-item${n.match.includes(route.page) ? ' is-on' : ''}`} href={href(n.route)}>
              <span className="nav-no">{String(i + 1).padStart(2, '0')}</span>
              <span>{n.label}</span>
              {n.route.page === 'offers' && incoming > 0 && <span className="nav-badge">{incoming}</span>}
            </a>
          </li>
        ))}
      </ol>
      <div className="rail-foot">
        <span className="net">
          <span className="net-dot" /> {NETWORK_LABEL[NETWORK]}
        </span>
        {admin && (
          <span className="mono muted small" title={admin}>
            registry {shortParty(admin)}
          </span>
        )}
        <span className="muted small">Canton token standard · CIP-0056</span>
      </div>
    </nav>
  )
}

function WalletMenu() {
  const { wallet, devWallets, connect, disconnect } = useWallet()
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false)
    window.addEventListener('mousedown', away)
    return () => window.removeEventListener('mousedown', away)
  }, [open])

  return (
    <div className="wallet" ref={box}>
      {wallet ? (
        <div className="wallet-chip">
          <span className="wallet-dot" />
          <span className="wallet-name">{wallet.name}</span>
          <CopyText text={wallet.party} label={<span className="mono">{shortParty(wallet.party)}</span>} />
          <button type="button" className="wallet-switch" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            switch
          </button>
        </div>
      ) : (
        <button type="button" className="btn is-primary is-small" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          Connect wallet
        </button>
      )}
      {open && (
        <div className="wallet-menu" role="menu">
          {NETWORK === 'localnet' ? (
            <>
              <p className="eyebrow">LocalNet dev wallets</p>
              {devWallets.map((w) => (
                <button
                  key={w.name}
                  type="button"
                  role="menuitem"
                  className={`wallet-option${wallet?.name === w.name ? ' is-on' : ''}`}
                  onClick={() => {
                    connect(w.name)
                    setOpen(false)
                  }}
                >
                  <span>{w.name}</span>
                  <span className="mono muted">{shortParty(w.party)}</span>
                </button>
              ))}
              {!devWallets.length && <p className="muted small">none: the API is not on LocalNet</p>}
              <button type="button" role="menuitem" className="wallet-option" disabled>
                <span>Loop wallet</span>
                <span className="mono muted">on DevNet</span>
              </button>
            </>
          ) : (
            <>
              <p className="eyebrow">{NETWORK_LABEL[NETWORK]}</p>
              <button
                type="button"
                role="menuitem"
                className={`wallet-option${wallet?.kind === 'loop' ? ' is-on' : ''}`}
                onClick={() => {
                  connect('loop')
                  setOpen(false)
                }}
              >
                <span>Loop wallet</span>
                <span className="mono muted">{wallet?.kind === 'loop' ? 'connected' : 'approve in Loop'}</span>
              </button>
            </>
          )}
          {wallet && (
            <button
              type="button"
              role="menuitem"
              className="wallet-option is-quiet"
              onClick={() => {
                disconnect()
                setOpen(false)
              }}
            >
              Disconnect
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export function App() {
  const route = useRoute()
  let page
  switch (route.page) {
    case 'collection':
      page = <CollectionPage key={route.id} id={route.id} />
      break
    case 'create':
      page = <Create />
      break
    case 'mint':
      page = <Mint key={route.collectionId ?? ''} collectionId={route.collectionId} />
      break
    case 'mine':
      page = <Mine />
      break
    case 'offers':
      page = <Offers />
      break
    case 'check':
      page = <Check />
      break
    default:
      page = <Explore />
  }
  return (
    <div className="shell">
      <Rail route={route} />
      <div className="main">
        <header className="topbar">
          <span className="topbar-note mono muted">every picture is checked against its ledger hash before it is shown</span>
          <WalletMenu />
        </header>
        <main>{page}</main>
      </div>
    </div>
  )
}
