import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { plateNo, shortHash } from './format.ts'
import { useVerified, type Verified } from './verify.ts'

// ---------------------------------------------------------------- hash bars

/** A SHA-256 drawn as 32 bars, one per byte: every piece gets its own barcode. */
export function HashBars({ sha256, lit = false, width = 96 }: { sha256: string; lit?: boolean; width?: number }) {
  const bytes = sha256.match(/../g)?.map((h) => parseInt(h, 16)) ?? []
  const w = width / 32
  return (
    <svg className={`hashbars${lit ? ' is-lit' : ''}`} width={width} height={14} viewBox={`0 0 ${width} 14`} aria-hidden="true">
      {bytes.map((b, i) => {
        const h = 2 + (b / 255) * 12
        return <rect key={i} x={i * w} y={14 - h} width={Math.max(1, w - 1)} height={h} rx={0.5} />
      })}
    </svg>
  )
}

// ---------------------------------------------------------------- media

function MediaBody({ v, alt }: { v: Verified; alt: string }) {
  if (v.status === 'verified') {
    return v.contentType.startsWith('video/') ? (
      <video className="media-el" src={v.url} muted loop autoPlay playsInline aria-label={alt} />
    ) : (
      <img className="media-el" src={v.url} alt={alt} draggable={false} />
    )
  }
  return null
}

/**
 * A picture shown only once its bytes hash to the ledger's SHA-256. While it
 * checks, a scan line runs over the frame; a mismatch is never shown.
 */
export function VerifiedMedia({ uri, sha256, alt, seal = true }: { uri: string; sha256: string; alt: string; seal?: boolean }) {
  const v = useVerified(uri, sha256)
  return (
    <div className={`media is-${v.status}`}>
      <MediaBody v={v} alt={alt} />
      {v.status === 'checking' && (
        <div className="media-state">
          <HashBars sha256={sha256} />
          <span>checking sha-256</span>
        </div>
      )}
      {v.status === 'mismatch' && (
        <div className="media-state is-bad" role="alert">
          <strong>Not shown</strong>
          <span>This file does not match the hash on the ledger.</span>
        </div>
      )}
      {v.status === 'unavailable' && (
        <div className="media-state is-quiet">
          <span>media not reachable</span>
        </div>
      )}
      {seal && v.status === 'verified' && (
        <span className="seal" title={`SHA-256 ${sha256} matches the ledger`}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M1.5 5.2 4 7.6 8.6 2.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          matches ledger
        </span>
      )}
    </div>
  )
}

/** A piece framed like a museum plate, with its catalogue label. */
export function Plate({
  tokenId,
  name,
  mediaUri,
  mediaSha256,
  tag,
  onOpen,
  delay = 0,
}: {
  tokenId: string
  name: string
  mediaUri: string
  mediaSha256: string
  tag?: ReactNode
  onOpen?: () => void
  delay?: number
}) {
  const body = (
    <>
      <div className="plate-frame">
        <VerifiedMedia uri={mediaUri} sha256={mediaSha256} alt={name} />
        {tag && <span className="plate-tag">{tag}</span>}
      </div>
      <figcaption className="plate-label">
        <span className="plate-no">{plateNo(tokenId)}</span>
        <span className="plate-name">{name}</span>
        <span className="plate-hash">
          <HashBars sha256={mediaSha256} width={64} />
          <code>{shortHash(mediaSha256)}</code>
        </span>
      </figcaption>
    </>
  )
  return (
    <figure className="plate reveal" style={{ animationDelay: `${delay}ms` }}>
      {onOpen ? (
        <button type="button" className="plate-open" onClick={onOpen} aria-label={`Open ${name}`}>
          {body}
        </button>
      ) : (
        body
      )}
    </figure>
  )
}

// ---------------------------------------------------------------- toasts

type Toast = { id: number; kind: 'ok' | 'err' | 'info'; text: string }
const ToastContext = createContext<(kind: Toast['kind'], text: string) => void>(() => {})

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const next = useRef(1)
  const push = useCallback((kind: Toast['kind'], text: string) => {
    const id = next.current++
    setToasts((t) => [...t.slice(-3), { id, kind, text }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'err' ? 9000 : 5000)
  }, [])
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast is-${t.kind}`}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}

export const useToast = () => useContext(ToastContext)

// ---------------------------------------------------------------- drawer

export function Drawer({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode }) {
  useEffect(() => {
    if (!open) return
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [open, onClose])
  if (!open) return null
  return (
    <div className="drawer-shade" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : 'Details'}>
        <header className="drawer-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <path d="M2 2l10 10M12 2 2 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </header>
        <div className="drawer-body">{children}</div>
      </aside>
    </div>
  )
}

// ---------------------------------------------------------------- bits

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-mark" aria-hidden="true" />
      <h3>{title}</h3>
      {children && <p>{children}</p>}
    </div>
  )
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="spinner" role="status">
      <span className="spinner-dot" />
      {label && <span>{label}</span>}
    </span>
  )
}

/** Runs a promise-returning loader and reloads when its deps change. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]): { data?: T; error?: string; loading: boolean } {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true })
  useEffect(() => {
    let live = true
    setState((s) => ({ ...s, loading: true, error: undefined }))
    load().then(
      (data) => live && setState({ data, loading: false }),
      (err: unknown) => live && setState({ error: err instanceof Error ? err.message : String(err), loading: false }),
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  return state
}

/** For a step nobody can undo: the first click asks, the second one does it. */
export function ConfirmButton({ label, question, busy, onConfirm }: { label: string; question: string; busy: boolean; onConfirm: () => void }) {
  const [asking, setAsking] = useState(false)
  if (!asking) {
    return (
      <button type="button" className="btn is-ghost" onClick={() => setAsking(true)}>
        {label}
      </button>
    )
  }
  return (
    <span className="confirm">
      <span>{question}</span>
      <button type="button" className="btn is-danger" disabled={busy} onClick={onConfirm}>
        {busy ? 'Signing…' : label}
      </button>
      <button type="button" className="btn is-ghost" disabled={busy} onClick={() => setAsking(false)}>
        Cancel
      </button>
    </span>
  )
}

export function CopyText({ text, label }: { text: string; label: ReactNode }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      className="copy"
      title={text}
      onClick={() => {
        navigator.clipboard?.writeText(text).then(() => {
          setDone(true)
          setTimeout(() => setDone(false), 1400)
        })
      }}
    >
      {label}
      <span className="copy-hint">{done ? 'copied' : 'copy'}</span>
    </button>
  )
}
