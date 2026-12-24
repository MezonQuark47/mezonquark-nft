import { useMemo, useState } from 'react'
import { answerOffer, type ChoiceContext, type OfferAction } from '../../../registry/src/commands.ts'
import { ApiError, api } from '../api.ts'
import { myOffers, useMintCheck, useRegistryAdmin, type MyOffer } from '../data.ts'
import { plateNo, shortParty, timeLeft } from '../format.ts'
import { Empty, Spinner, VerifiedMedia, useLoad, useToast } from '../ui.tsx'
import { useWallet } from '../wallet.tsx'
import { ConnectPrompt } from './Connect.tsx'

// Senders see the NFTs locked in their own offers. Taking an open offer back
// needs nothing from the API, so it also works while the API is away.
const NO_CONTEXT: ChoiceContext = { choiceContextData: {}, disclosedContracts: [] }

const DONE: Record<OfferAction, string> = {
  accept: 'Accepted: the pieces are yours',
  reject: 'Rejected: the pieces went back',
  withdraw: 'Withdrawn: the pieces are back with you',
}

function OfferCard({ offer, doubts, onDone }: { offer: MyOffer; doubts: string[]; onDone: () => void }) {
  const { wallet } = useWallet()
  const toast = useToast()
  const [busy, setBusy] = useState<OfferAction>()
  const t = offer.payload.transfer
  const expired = new Date(t.executeBefore).getTime() <= Date.now()

  async function act(action: OfferAction) {
    if (!wallet) return
    setBusy(action)
    try {
      const ctx = await api.offerContext(offer.contractId, action).catch((err: unknown) => {
        if (action === 'withdraw' && err instanceof ApiError && err.status === 0) return NO_CONTEXT
        throw err
      })
      await wallet.submit([answerOffer(offer.contractId, action, ctx)], ctx.disclosedContracts)
      toast('ok', expired ? 'The old offer is cleared' : DONE[action])
      onDone()
    } catch (err) {
      toast('err', err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <article className="offer reveal">
      <div className="offer-strip">
        {offer.payload.nfts.map((n) => (
          <figure key={`${n.collectionId}-${n.tokenId}`} className="offer-piece">
            <VerifiedMedia uri={n.mediaUri} sha256={n.mediaSha256} alt={n.name} seal={false} />
            <figcaption>
              <span className="plate-no">{plateNo(n.tokenId)}</span>
              <span>{n.name}</span>
            </figcaption>
          </figure>
        ))}
      </div>
      <div className="offer-meta">
        <span className="mono">{offer.incoming ? `from ${shortParty(t.sender)}` : `to ${shortParty(t.receiver)}`}</span>
        <span className={`pill${expired ? ' is-dead' : ''}`}>{timeLeft(t.executeBefore)}</span>
      </div>
      {doubts.map((d) => (
        <p key={d} className="warning">
          Careful: {d}.
        </p>
      ))}
      {expired && (
        <p className="muted small offer-note">
          {offer.incoming ? 'It can no longer be accepted. Clearing it takes it off your list.' : 'Nobody can accept it any more, and the pieces are free: send them again from My pieces, or clear the offer.'}
        </p>
      )}
      <div className="offer-actions">
        {offer.incoming ? (
          <>
            {!expired && (
              <button type="button" className="btn is-primary is-small" disabled={!!busy} onClick={() => void act('accept')}>
                {busy === 'accept' ? 'Accepting…' : 'Accept'}
              </button>
            )}
            <button type="button" className="btn is-ghost is-small" disabled={!!busy} onClick={() => void act('reject')}>
              {expired ? (busy ? 'Clearing…' : 'Clear') : busy === 'reject' ? 'Rejecting…' : 'Reject'}
            </button>
          </>
        ) : (
          <button type="button" className="btn is-ghost is-small" disabled={!!busy} onClick={() => void act('withdraw')}>
            {expired ? (busy ? 'Clearing…' : 'Clear') : busy === 'withdraw' ? 'Withdrawing…' : 'Take back'}
          </button>
        )}
      </div>
    </article>
  )
}

export function Offers() {
  const { wallet, version, bump } = useWallet()
  const admin = useRegistryAdmin()
  const offers = useLoad(() => (wallet && admin ? myOffers(wallet, admin) : Promise.resolve([] as MyOffer[])), [wallet?.party, admin, version])
  const { doubtAbout } = useMintCheck(useMemo(() => offers.data?.flatMap((o) => o.payload.nfts), [offers.data]))

  if (!wallet) return <div className="page"><ConnectPrompt why="Offers are made to and from your wallet." /></div>

  const incoming = offers.data?.filter((o) => o.incoming) ?? []
  const outgoing = offers.data?.filter((o) => !o.incoming) ?? []
  const card = (o: MyOffer) => {
    const doubts = o.payload.nfts.flatMap((n) => {
      const d = doubtAbout(n)
      return d ? [`${plateNo(n.tokenId)} ${d}`] : []
    })
    return <OfferCard key={o.contractId} offer={o} doubts={doubts} onDone={bump} />
  }
  return (
    <div className="page offers">
      <header className="page-head reveal">
        <p className="eyebrow">Transfers</p>
        <h1>
          <em>Offers</em>
        </h1>
        <p className="lede">Nothing lands in a wallet uninvited: every transfer is an offer. You see the pictures, checked against the ledger and against their collection's mint, before you accept.</p>
      </header>
      {offers.loading && !offers.data && <Spinner label="reading your offers" />}
      {offers.error && <p className="error-line">{offers.error}</p>}
      {offers.data && (
        <div className="offer-cols">
          <section>
            <header className="section-head">
              <h2>Coming to you</h2>
              <span className="rule" />
              <span className="section-note">{incoming.length}</span>
            </header>
            {incoming.length ? incoming.map(card) : <Empty title="Nothing waiting" />}
          </section>
          <section>
            <header className="section-head">
              <h2>Sent, waiting</h2>
              <span className="rule" />
              <span className="section-note">{outgoing.length}</span>
            </header>
            {outgoing.length ? outgoing.map(card) : <Empty title="No open offers" />}
          </section>
        </div>
      )}
    </div>
  )
}
