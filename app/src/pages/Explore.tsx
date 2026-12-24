import { api, type Collection, type Piece } from '../api.ts'
import { shortParty } from '../format.ts'
import { href } from '../router.ts'
import { Empty, Spinner, VerifiedMedia, useLoad } from '../ui.tsx'
import { useWallet } from '../wallet.tsx'

function CollectionCard({ c, featured, delay }: { c: Collection; featured: boolean; delay: number }) {
  return (
    <a className={`coll-card reveal${featured ? ' is-featured' : ''}`} href={href({ page: 'collection', id: c.id })} style={{ animationDelay: `${delay}ms` }}>
      <div className="coll-cover">
        <VerifiedMedia uri={c.coverUri} sha256={c.coverSha256} alt={`${c.name} cover`} />
      </div>
      <div className="coll-meta">
        <div className="coll-title">
          <h3>{c.name}</h3>
          <span className="sym">{c.symbol}</span>
        </div>
        <dl className="coll-facts">
          <div>
            <dt>pieces</dt>
            <dd>
              {c.supply}
              {c.maxSupply !== null && <span className="of"> / {c.maxSupply}</span>}
            </dd>
          </div>
          <div>
            <dt>royalty asked</dt>
            <dd>{(c.royaltyBps / 100).toFixed(c.royaltyBps % 100 ? 1 : 0)}%</dd>
          </div>
          <div>
            <dt>creator</dt>
            <dd className="mono">{shortParty(c.creator)}</dd>
          </div>
        </dl>
        {c.mintingOpen && <span className="pill is-live">minting</span>}
      </div>
    </a>
  )
}

/** The newest collection's cover and first pieces, hung like a small exhibit. */
function Exhibit({ latest }: { latest?: Collection }) {
  const pieces = useLoad(() => (latest ? api.pieces(latest.id) : Promise.resolve([] as Piece[])), [latest?.id])
  if (!latest) {
    return (
      <div className="exhibit is-empty" aria-hidden="true">
        <div className="exhibit-frame is-a" />
        <div className="exhibit-frame is-b" />
        <div className="exhibit-frame is-c" />
      </div>
    )
  }
  const works = [
    { key: 'cover', uri: latest.coverUri, sha: latest.coverSha256, alt: `${latest.name} cover` },
    ...(pieces.data ?? []).slice(0, 2).map((p) => ({ key: p.tokenId, uri: p.mediaUri, sha: p.mediaSha256, alt: p.name })),
  ]
  const frames = ['is-a', 'is-b', 'is-c']
  return (
    <a className="exhibit" href={href({ page: 'collection', id: latest.id })} aria-label={`Newest collection: ${latest.name}`}>
      {works.map((w, i) => (
        <div key={w.key} className={`exhibit-frame ${frames[i]}`}>
          <VerifiedMedia uri={w.uri} sha256={w.sha} alt={w.alt} seal={i === 0} />
        </div>
      ))}
      <span className="exhibit-label">
        <span className="plate-no">newest</span> {latest.name} <span className="mono muted">{latest.id}</span>
      </span>
    </a>
  )
}

export function Explore() {
  const { version } = useWallet()
  const { data, error, loading } = useLoad(() => api.collections(), [version])
  const pieces = data?.reduce((n, c) => n + c.supply, 0) ?? 0
  return (
    <div className="page explore">
      <section className="hero reveal">
        <div className="hero-text">
        <p className="eyebrow">Canton Network · CIP-0056 holdings</p>
        <h1>
          Pictures that <em>prove</em> themselves.
        </h1>
        <p className="lede">
          Every piece keeps the SHA-256 of its file on the ledger. This gallery hashes each file again in your browser and only shows the ones that match.
        </p>
        <div className="hero-foot">
          <a className="btn is-primary" href={href({ page: 'create' })}>
            Open a collection
          </a>
          <dl className="hero-stats">
            <div>
              <dt>collections</dt>
              <dd>{data?.length ?? '—'}</dd>
            </div>
            <div>
              <dt>pieces</dt>
              <dd>{data ? pieces : '—'}</dd>
            </div>
          </dl>
        </div>
        </div>
        <Exhibit latest={data?.at(-1)} />
      </section>

      <section>
        <header className="section-head">
          <h2>Collections</h2>
          <span className="rule" />
        </header>
        {loading && !data && <Spinner label="reading the registry" />}
        {error && <p className="error-line">{error}</p>}
        {data && !data.length && <Empty title="No collections yet">Open the first one; all it takes is a cover picture and your wallet.</Empty>}
        {data && data.length > 0 && (
          <div className="coll-grid">
            {[...data].reverse().map((c, i) => (
              <CollectionCard key={c.id} c={c} featured={i === 0} delay={80 + i * 60} />
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
