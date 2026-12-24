import { useEffect, useMemo, useState } from 'react'
import { createCollection } from '../../../registry/src/commands.ts'
import { T, type CollectionPayload } from '../../../registry/src/templates.ts'
import { ApiError, api, type Directory } from '../api.ts'
import { bytes, descriptionProblem, symbolProblem, textProblem } from '../format.ts'
import { go, href } from '../router.ts'
import { upload, useNeedsSignIn } from '../session.ts'
import { StepTape, useSteps } from '../steps.tsx'
import { HashBars, useToast } from '../ui.tsx'
import { sha256Hex } from '../verify.ts'
import { isTemplate, useWallet } from '../wallet.tsx'
import { ConnectPrompt, SIGN_IN_WHY, SignInButton } from './Connect.tsx'

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
const MAX_FILE = 15 * 1024 * 1024
const STEPS = ['Hash and store the cover', 'Read the registry directory', 'Sign: open the collection']

interface Cover {
  file: File
  url: string
  sha256: string
}

/**
 * Who got the number a directory had to give, after a submission with it
 * failed: another creator who was faster, or this wallet itself if only the
 * answer got lost. Undefined when nobody did.
 */
async function whoGotNumber(dir: Directory): Promise<string | undefined> {
  const used = await api.directory(dir.contractId).then(
    () => false,
    (err: unknown) => err instanceof ApiError && err.status === 404,
  )
  if (!used) return undefined
  // The API can be two seconds behind with its list of collections.
  for (let tries = 0; tries < 4; tries++) {
    const c = await api.collection(dir.nextCollectionId).catch(() => undefined)
    if (c) return c.creator
    await new Promise((r) => setTimeout(r, 800))
  }
  return undefined
}

export function Create() {
  const { wallet, bump } = useWallet()
  const needsSignIn = useNeedsSignIn(wallet)
  const toast = useToast()
  const [name, setName] = useState('')
  const [symbol, setSymbol] = useState('')
  const [description, setDescription] = useState('')
  const [royalty, setRoyalty] = useState(5)
  const [open, setOpen] = useState(false)
  const [maxSupply, setMaxSupply] = useState(100)
  const [cover, setCover] = useState<Cover>()
  const [coverError, setCoverError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [touched, setTouched] = useState(false)
  const { steps, set, reset } = useSteps(STEPS)

  useEffect(() => () => cover && URL.revokeObjectURL(cover.url), [cover])

  const problems = useMemo(() => {
    const p: Record<string, string | undefined> = {
      name: textProblem(name, 64),
      symbol: symbolProblem(symbol),
      description: descriptionProblem(description, 1000),
      cover: cover ? undefined : 'choose a cover picture',
      maxSupply: open || (Number.isInteger(maxSupply) && maxSupply >= 1 && maxSupply <= 100000) ? undefined : '1 to 100,000',
    }
    return p
  }, [name, symbol, description, cover, open, maxSupply])
  const valid = Object.values(problems).every((p) => !p)

  if (!wallet) return <div className="page"><ConnectPrompt why="A collection belongs to the wallet that opens it." /></div>

  async function pick(file?: File) {
    setCoverError(undefined)
    if (!file) return
    if (!IMAGE_TYPES.includes(file.type)) return setCoverError('PNG, JPEG, GIF or WebP')
    if (file.size > MAX_FILE) return setCoverError(`at most ${bytes(MAX_FILE)}`)
    const sha256 = await sha256Hex(await file.arrayBuffer())
    setCover({ file, url: URL.createObjectURL(file), sha256 })
  }

  async function submit() {
    setTouched(true)
    if (!valid || !cover || !wallet) return
    setBusy(true)
    reset()
    let i = 0
    try {
      set(0, 'run')
      const stored = await upload(wallet, cover.file)
      if (stored.sha256 !== cover.sha256) throw new Error('the server stored different bytes than this file')
      set(0, 'done', stored.uri.slice(0, 22) + '…')
      i = 1
      set(1, 'run')
      const dir = await api.directory()
      if (!dir.creationOpen) throw new Error('the registry is not opening new collections right now')
      set(1, 'done', `next is ${dir.nextCollectionId}`)
      i = 2
      set(2, 'run', `as ${wallet.name}`)
      const info = { name, symbol, description, coverUri: stored.uri, coverSha256: stored.sha256, royaltyBps: Math.round(royalty * 100) }
      let id: string | undefined
      try {
        const result = await wallet.submit([createCollection(dir.contractId, wallet.party, info, open ? null : maxSupply)], [dir.disclosedContract])
        id = (result.created.find((e) => isTemplate(e.templateId, T.Collection))?.payload as CollectionPayload | undefined)?.collectionId
        if (!id) throw new Error('the ledger did not report the new collection')
      } catch (err) {
        const winner = await whoGotNumber(dir)
        if (!winner) throw err
        if (winner !== wallet.party) throw new Error('another creator opened a collection at the same moment, so yours was not opened; press the button again')
        id = dir.nextCollectionId
      }
      set(2, 'done', id)
      toast('ok', `${name} is open as ${id}`)
      bump()
      go({ page: 'collection', id })
    } catch (err) {
      set(i, 'fail', err instanceof Error ? err.message : String(err))
      toast('err', err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const show = (k: string) => touched && problems[k] && <span className="field-problem">{problems[k]}</span>

  return (
    <div className="page create">
      <header className="page-head reveal">
        <p className="eyebrow">Launchpad</p>
        <h1>
          Open a <em>collection</em>
        </h1>
        <p className="lede">One instrument on the Canton ledger. Wallets list it as one asset and count the pieces you mint into it.</p>
      </header>

      <div className="compose">
        <form
          className="form reveal"
          style={{ animationDelay: '80ms' }}
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <label className="field">
            <span className="field-label">Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} placeholder="Night Orbs" />
            {show('name')}
          </label>
          <label className="field">
            <span className="field-label">Symbol</span>
            <input value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} maxLength={16} placeholder="ORB" className="mono" />
            <span className="field-help">shown by wallets next to the count</span>
            {show('symbol')}
          </label>
          <label className="field">
            <span className="field-label">Description</span>
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1000} rows={3} placeholder="What the collection is about." />
            {show('description')}
          </label>

          <div className="field">
            <span className="field-label">Cover</span>
            <label className={`drop${cover ? ' has-file' : ''}`}>
              <input type="file" accept={IMAGE_TYPES.join(',')} onChange={(e) => void pick(e.target.files?.[0])} />
              {cover ? (
                <span className="drop-file">
                  <span>{cover.file.name}</span>
                  <span className="mono muted">{bytes(cover.file.size)}</span>
                </span>
              ) : (
                <span>Drop a picture or click to choose · PNG, JPEG, GIF, WebP</span>
              )}
            </label>
            {coverError && <span className="field-problem">{coverError}</span>}
            {show('cover')}
          </div>

          <div className="field-row">
            <label className="field">
              <span className="field-label">Royalty you ask for on resales</span>
              <span className="range">
                <input type="range" min={0} max={10} step={0.5} value={royalty} onChange={(e) => setRoyalty(Number(e.target.value))} />
                <output className="mono">{royalty.toFixed(1)}%</output>
              </span>
              <span className="field-help">written on the ledger for marketplaces to read; nothing here collects it</span>
            </label>
            <div className="field">
              <span className="field-label">Supply</span>
              <span className="supply">
                <label className="check">
                  <input type="checkbox" checked={open} onChange={(e) => setOpen(e.target.checked)} />
                  open edition
                </label>
                {!open && <input type="number" min={1} max={100000} value={maxSupply} onChange={(e) => setMaxSupply(Number(e.target.value))} className="mono narrow" />}
              </span>
              {show('maxSupply')}
            </div>
          </div>

          <div className="form-foot">
            {needsSignIn ? (
              <SignInButton wallet={wallet} />
            ) : (
              <button className="btn is-primary" type="submit" disabled={busy}>
                {busy ? 'Opening…' : 'Open the collection'}
              </button>
            )}
            <span className="muted">{needsSignIn ? SIGN_IN_WHY : `One signature, by ${wallet.name}. The network fee comes from your wallet.`}</span>
          </div>
          {steps.some((s) => s.state !== 'todo') && <StepTape steps={steps} />}
        </form>

        <aside className="preview reveal" style={{ animationDelay: '160ms' }} aria-label="Preview">
          <p className="eyebrow">How wallets and the gallery show it</p>
          <div className="coll-card is-preview">
            <div className="coll-cover">
              {cover ? (
                <div className="media is-verified">
                  <img className="media-el" src={cover.url} alt="cover preview" />
                </div>
              ) : (
                <div className="media is-empty">
                  <span>cover</span>
                </div>
              )}
            </div>
            <div className="coll-meta">
              <div className="coll-title">
                <h3>{name || 'Untitled collection'}</h3>
                <span className="sym">{symbol || 'SYMBOL'}</span>
              </div>
              <dl className="coll-facts">
                <div>
                  <dt>pieces</dt>
                  <dd>
                    0<span className="of"> / {open ? '∞' : maxSupply}</span>
                  </dd>
                </div>
                <div>
                  <dt>royalty asked</dt>
                  <dd>{royalty.toFixed(1)}%</dd>
                </div>
              </dl>
            </div>
          </div>
          {cover && (
            <div className="preview-hash">
              <HashBars sha256={cover.sha256} width={160} lit />
              <code>{cover.sha256}</code>
              <span className="muted">This hash goes on the ledger with the cover link.</span>
            </div>
          )}
          <a className="link" href={href({ page: 'explore' })}>
            ← back to collections
          </a>
        </aside>
      </div>
    </div>
  )
}
