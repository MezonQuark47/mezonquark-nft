import { useEffect, useMemo, useRef, useState } from 'react'
import { mint, type MintItemInput } from '../../../registry/src/commands.ts'
import { T, type NftPayload } from '../../../registry/src/templates.ts'
import type { StoredMedia } from '../api.ts'
import { readMintSheet, type SheetRow } from '../csv.ts'
import { myCollections, useRegistryAdmin, type MyCollection } from '../data.ts'
import { bytes, textProblem } from '../format.ts'
import { go, href } from '../router.ts'
import { upload, useNeedsSignIn } from '../session.ts'
import { Empty, Spinner, useLoad, useToast } from '../ui.tsx'
import { isTemplate, useWallet, type Wallet } from '../wallet.tsx'
import { ConnectPrompt, SIGN_IN_WHY, SignInButton } from './Connect.tsx'

const MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'video/mp4']
const MAX_FILE = 15 * 1024 * 1024
const BATCH = 25
const UPLOADS_AT_ONCE = 3

type ItemState = 'ready' | 'storing' | 'stored' | 'minting' | 'minted' | 'failed'

interface Item {
  key: string
  file: File
  preview: string
  name: string
  description?: string
  attributes: Array<{ trait_type: string; value: string }>
  state: ItemState
  note?: string
  media?: StoredMedia
  meta?: StoredMedia
  tokenId?: string
}

const baseName = (f: string) => f.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 128) || 'Untitled'

function CollectionPicker({ list, selected, onPick }: { list: MyCollection[]; selected?: string; onPick: (id: string) => void }) {
  return (
    <ul className="picker">
      {list.map((c) => {
        const p = c.payload
        const left = p.maxSupply === null ? null : Number(p.maxSupply) - Number(p.minted)
        return (
          <li key={p.collectionId}>
            <button type="button" className={`picker-row${p.collectionId === selected ? ' is-on' : ''}`} onClick={() => onPick(p.collectionId)} disabled={!p.mintingOpen}>
              <span className="picker-name">{p.info.name}</span>
              <span className="mono muted">
                {p.collectionId} · {p.minted}
                {p.maxSupply !== null && ` / ${p.maxSupply}`}
              </span>
              <span className="picker-tag">{!p.mintingOpen ? 'closed' : left === null ? 'open edition' : `${left} left`}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

export function Mint({ collectionId }: { collectionId?: string }) {
  const { wallet, version, bump } = useWallet()
  const needsSignIn = useNeedsSignIn(wallet)
  const admin = useRegistryAdmin()
  const toast = useToast()
  const mine = useLoad(() => (wallet && admin ? myCollections(wallet, admin) : Promise.resolve([] as MyCollection[])), [wallet?.party, admin, version])
  const [selected, setSelected] = useState<string | undefined>(collectionId)
  const [items, setItems] = useState<Item[]>([])
  const [sheet, setSheet] = useState<Map<string, SheetRow>>()
  const [sheetNote, setSheetNote] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const keyCounter = useRef(0)
  const itemsRef = useRef(items)
  itemsRef.current = items

  useEffect(() => () => itemsRef.current.forEach((i) => URL.revokeObjectURL(i.preview)), [])
  useEffect(() => {
    if (!selected && mine.data?.length) setSelected(mine.data.find((c) => c.payload.mintingOpen)?.payload.collectionId)
  }, [mine.data, selected])

  const target = mine.data?.find((c) => c.payload.collectionId === selected)
  const left = target ? (target.payload.maxSupply === null ? Infinity : Number(target.payload.maxSupply) - Number(target.payload.minted)) : 0
  const pending = items.filter((i) => i.state !== 'minted')
  const problems = useMemo(() => pending.map((i) => textProblem(i.name, 128)).filter(Boolean).length, [pending])

  if (!wallet) return <div className="page"><ConnectPrompt why="Minting is done by the collection's creator, with their wallet." /></div>

  const update = (key: string, patch: Partial<Item>) => setItems((list) => list.map((i) => (i.key === key ? { ...i, ...patch } : i)))

  function applySheet(it: Item, rows = sheet): Item {
    const row = rows?.get(it.file.name)
    return row ? { ...it, name: (row.name ?? it.name).slice(0, 128), description: row.description, attributes: row.attributes } : it
  }

  function addFiles(files: FileList | File[]) {
    const added: Item[] = []
    const refused: string[] = []
    for (const file of Array.from(files)) {
      if (!MEDIA_TYPES.includes(file.type) || file.size > MAX_FILE) {
        refused.push(file.name)
        continue
      }
      added.push(applySheet({ key: `f${keyCounter.current++}`, file, preview: URL.createObjectURL(file), name: baseName(file.name), attributes: [], state: 'ready' }))
    }
    if (refused.length) toast('err', `Skipped ${refused.length} file(s): PNG, JPEG, GIF, WebP or MP4 up to ${bytes(MAX_FILE)}`)
    setItems((list) => [...list, ...added])
  }

  async function loadSheet(file?: File) {
    if (!file) return
    try {
      const rows = readMintSheet(await file.text())
      setSheet(rows)
      const matched = items.filter((i) => rows.has(i.file.name)).length
      setSheetNote(`${rows.size} rows read${items.length ? ` · ${matched} of ${items.length} pictures matched` : ''}`)
      setItems((list) => list.map((i) => (i.state === 'minted' ? i : applySheet(i, rows))))
    } catch (err) {
      setSheetNote(err instanceof Error ? err.message : String(err))
    }
  }

  async function store(wallet: Wallet, it: Item): Promise<Item> {
    update(it.key, { state: 'storing', note: undefined })
    const media = it.media ?? (await upload(wallet, it.file))
    const isVideo = media.contentType.startsWith('video/')
    const doc = {
      name: it.name,
      ...(it.description ? { description: it.description } : {}),
      ...(isVideo ? { animation_url: media.uri } : { image: media.uri }),
      ...(it.attributes.length ? { attributes: it.attributes } : {}),
    }
    const meta = await upload(wallet, new Blob([JSON.stringify(doc)], { type: 'application/json' }))
    const done = { ...it, media, meta, state: 'stored' as const }
    update(it.key, { media, meta, state: 'stored' })
    return done
  }

  async function run() {
    if (!wallet || !target || busy) return
    const todo = items.filter((i) => i.state !== 'minted')
    if (!todo.length || problems || todo.length > left) return
    setBusy(true)
    try {
      // 1. Store every file and its metadata JSON, a few at a time.
      const stored: Item[] = []
      for (let i = 0; i < todo.length; i += UPLOADS_AT_ONCE) {
        const chunk = todo.slice(i, i + UPLOADS_AT_ONCE)
        const results = await Promise.allSettled(chunk.map((it) => store(wallet, it)))
        results.forEach((r, j) => {
          if (r.status === 'fulfilled') stored.push(r.value)
          else update(chunk[j].key, { state: 'failed', note: r.reason instanceof Error ? r.reason.message : String(r.reason) })
        })
      }
      if (stored.length !== todo.length) throw new Error('some files could not be stored; fix or remove them and mint again')

      // 2. Mint in batches of 25; each batch hands back the collection's new contract id.
      let collectionCid = target.contractId
      for (let i = 0; i < stored.length; i += BATCH) {
        const batch = stored.slice(i, i + BATCH)
        batch.forEach((b) => update(b.key, { state: 'minting' }))
        const mintItems: MintItemInput[] = batch.map((b) => ({
          name: b.name,
          mediaUri: b.media!.uri,
          mediaSha256: b.media!.sha256,
          metadataUri: b.meta!.uri,
          metadataSha256: b.meta!.sha256,
        }))
        let result
        try {
          result = await wallet.submit([mint(collectionCid, mintItems)])
        } catch (err) {
          batch.forEach((b) => update(b.key, { state: 'stored', note: 'not minted' }))
          throw err
        }
        const nfts = result.created.filter((e) => isTemplate(e.templateId, T.Nft)).map((e) => e.payload as NftPayload)
        batch.forEach((b, j) => update(b.key, { state: 'minted', tokenId: nfts[j]?.nft.tokenId, note: undefined }))
        const next = result.created.find((e) => isTemplate(e.templateId, T.Collection))
        if (!next) throw new Error('the ledger did not report the collection after minting')
        collectionCid = next.contractId
      }
      toast('ok', `Minted ${stored.length} piece${stored.length === 1 ? '' : 's'} into ${target.payload.info.name}`)
      bump()
    } catch (err) {
      toast('err', err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const minted = items.filter((i) => i.state === 'minted').length
  const storedCount = items.filter((i) => ['stored', 'minting', 'minted'].includes(i.state)).length

  return (
    <div className="page mint">
      <header className="page-head reveal">
        <p className="eyebrow">Launchpad</p>
        <h1>
          Mint <em>pieces</em>
        </h1>
        <p className="lede">Each picture is hashed and stored, gets a metadata file, and is minted with both hashes on the ledger. Up to 25 pieces per signature.</p>
      </header>

      {mine.loading && !mine.data && <Spinner label="reading your collections" />}
      {mine.data && !mine.data.length && (
        <Empty title="No collection of yours yet">
          <a className="link" href={href({ page: 'create' })}>
            Open a collection
          </a>{' '}
          first; then mint into it here.
        </Empty>
      )}

      {mine.data && mine.data.length > 0 && (
        <div className="mint-layout">
          <aside className="reveal" style={{ animationDelay: '60ms' }}>
            <p className="eyebrow">Into collection</p>
            <CollectionPicker list={mine.data} selected={selected} onPick={setSelected} />
            <div className="sheet">
              <p className="eyebrow">Optional sheet</p>
              <label className="btn is-ghost is-small file-btn">
                <input type="file" accept=".csv,text/csv" onChange={(e) => void loadSheet(e.target.files?.[0])} />
                Load CSV
              </label>
              <p className="muted small">
                Columns: <code>file_name</code>, <code>name</code>, <code>description</code>; any other column becomes an attribute.
              </p>
              {sheetNote && <p className="mono small">{sheetNote}</p>}
            </div>
          </aside>

          <section className="reveal" style={{ animationDelay: '120ms' }}>
            <label
              className={`dropzone${dragging ? ' is-over' : ''}`}
              onDragOver={(e) => {
                e.preventDefault()
                setDragging(true)
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault()
                setDragging(false)
                addFiles(e.dataTransfer.files)
              }}
            >
              <input type="file" multiple accept={MEDIA_TYPES.join(',')} onChange={(e) => e.target.files && addFiles(e.target.files)} />
              <span className="dropzone-title">Drop pictures here</span>
              <span className="muted">PNG, JPEG, GIF, WebP or MP4 · up to {bytes(MAX_FILE)} each · file names match the sheet</span>
            </label>

            {items.length > 0 && (
              <ul className="sheet-grid">
                {items.map((it) => {
                  const problem = textProblem(it.name, 128)
                  return (
                    <li key={it.key} className={`sheet-item is-${it.state}`}>
                      <div className="sheet-thumb">
                        {it.file.type.startsWith('video/') ? <video src={it.preview} muted /> : <img src={it.preview} alt="" />}
                        <span className={`state-chip is-${it.state}`}>{it.state === 'minted' && it.tokenId ? `No. ${it.tokenId}` : it.state}</span>
                      </div>
                      <input
                        className={`sheet-name${problem ? ' is-bad' : ''}`}
                        value={it.name}
                        disabled={busy || it.state === 'minted'}
                        maxLength={128}
                        onChange={(e) => update(it.key, { name: e.target.value })}
                        aria-label={`Name for ${it.file.name}`}
                      />
                      <span className="sheet-sub mono">
                        {it.file.name} · {bytes(it.file.size)}
                        {it.attributes.length > 0 && ` · ${it.attributes.length} traits`}
                      </span>
                      {(problem || it.note) && <span className="field-problem">{problem ?? it.note}</span>}
                      {!busy && it.state !== 'minted' && (
                        <button
                          type="button"
                          className="sheet-remove"
                          aria-label={`Remove ${it.file.name}`}
                          onClick={() => {
                            URL.revokeObjectURL(it.preview)
                            setItems((list) => list.filter((x) => x.key !== it.key))
                          }}
                        >
                          ×
                        </button>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}

            {items.length > 0 && target && (
              <div className="mint-bar">
                <div className="mint-progress">
                  <span className="mono">
                    stored {storedCount}/{items.length} · minted {minted}/{items.length}
                  </span>
                  <span className="bar">
                    <span style={{ width: `${(100 * (storedCount + minted)) / (2 * items.length)}%` }} />
                  </span>
                </div>
                {pending.length > left && <span className="field-problem">Only {left} piece(s) left in this collection.</span>}
                {needsSignIn && minted < items.length && <span className="muted small">{SIGN_IN_WHY}</span>}
                {minted === items.length ? (
                  <button type="button" className="btn is-primary" onClick={() => go({ page: 'collection', id: target.payload.collectionId })}>
                    See the collection
                  </button>
                ) : needsSignIn ? (
                  <SignInButton wallet={wallet} />
                ) : (
                  <button type="button" className="btn is-primary" disabled={busy || !!problems || pending.length > left} onClick={() => void run()}>
                    {busy ? 'Minting…' : `Mint ${pending.length} piece${pending.length === 1 ? '' : 's'} into ${target.payload.info.name}`}
                  </button>
                )}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  )
}
