# MezonQuark NFT: design

## Goal

Loop users should own, see and send NFTs from their Loop wallet. We build the
NFTs on the Canton Network token standard (CIP-0056, with CIP-0112 views), so
any wallet that already moves tokens can move them, and Loop needs no
NFT-specific protocol.

What is missing in wallets today is the picture. This project supplies
everything else: contracts, a registry API, media storage, a launchpad and a
gallery. A small integration kit that lets a wallet show each NFT's own image
is planned.

## How Loop shows tokens today (observed on DevNet, 2026-12-03)

- The portfolio lists every CIP-0056 holding the party owns, including
  instruments that are not in Loop's curated token list (for example a
  Tradecraft instrument that is not listed shows up under the name
  "Tradecraft").
- Each asset gets one icon per instrument. A listed instrument uses its token
  list PNG. An unlisted one gets a shared placeholder.
- The asset page shows the icon, the balance and the activity. It has no media
  area.

Consequences for this design:

1. Without any change on Loop's side, our NFTs appear in Loop as
   "collection name, amount n" with a placeholder icon. They can also be sent
   and accepted with Loop's normal flows.
2. One token list entry per collection gives the collection its picture in
   Loop today.
3. Showing each NFT's own picture needs a small change in the wallet: read
   the media from the holding metadata (keys below) and show a collectibles
   view. The integration kit will provide that.

## Data model

| Concept | On ledger |
|---|---|
| Registry | `NftRegistry` and `NftDirectory`, signed by the registry admin party |
| Collection | one CIP-0056 instrument: `admin` = registry admin, `id` = `col-<n>` |
| NFT | one `Nft` contract: a `Holding` of exactly `1.0` of its collection |
| Transfer | `NftTransferOffer` (a `TransferInstruction`) plus the offered NFTs, locked |

**Why one instrument per collection.** A wallet lists one row per collection
and counts the pieces. One token list entry covers the whole collection, and
the portfolio does not fill up with one row per NFT.

**NFTs never split or merge.** Each piece keeps its token id. A transfer of
`n` moves the first `n` input holdings whole. As the standard asks, it uses up
every input it is given: those it does not move come back to the sender as new
contracts and are reported as change. A self-transfer, which wallets use to
merge holdings or to cancel a transfer they have already signed, gives every
piece back in the same way.

**A royalty is a request.** A collection names the share its creator asks for
on resales, at most 10%. These contracts know no sales, so nothing here
collects it. It is there for marketplaces to read, and the app says so.

### Holding metadata

Every `Nft` carries these keys in its CIP-0056 holding metadata, so any wallet
can draw it without calling our API:

| Key | Value |
|---|---|
| `<prefix>token-id` | token id, unique within the collection (`1`, `2`, ...) |
| `<prefix>name` | display name of the piece |
| `<prefix>media-uri` | the picture or video: `https://`, `ipfs://` or `ar://` |
| `<prefix>media-sha256` | SHA-256 of the media file, lowercase hex |
| `<prefix>metadata-uri` | optional JSON with attributes |
| `<prefix>metadata-sha256` | SHA-256 of that JSON (present exactly when the URI is) |
| `<prefix>creator` | party that minted it |

`<prefix>` is `nft.mezonquark.dev/`. CIP-0056 asks for a DNS subdomain owned by
whoever defines the keys, and mezonquark.dev is the author's domain. Wallets
find the picture by these keys, so the prefix stays the same in every version.
It lives in one constant (`MezonQuarkNft.Meta.metaPrefix`).

## Contracts (`daml/mezonquark-nft`)

| Template | Signatories | Choices |
|---|---|---|
| `NftDirectory` | admin | `Directory_CreateCollection` (controller: the creator, any party), `Directory_SetCreationOpen` and `Directory_Split` (admin) |
| `Collection` | admin, creator | `Collection_Mint` (creator, 1-25 items per call), `Collection_CloseMinting` (creator) |
| `Nft` | admin, owner | `Nft_Burn` (owner, unless a running offer holds it); implements Holding V1 and V2 |
| `NftRegistry` | admin | implements `TransferFactory` V1 |
| `NftTransferOffer` | admin, sender (receiver observes) | implements `TransferInstruction` V1: accept, reject (receiver), withdraw (sender); update is refused |

### Flows

1. **Create a collection.** The creator exercises `Directory_CreateCollection`
   on a directory, which the registry API discloses to them. That is one
   signature in Loop. The directory hands out the next `col-<n>` id, so two
   creators never share an instrument.

   Every use replaces the directory. When two creators use the same one at the
   same moment, one goes through and the other has to sign again. If that
   happens often, the admin replaces a directory by several with
   `Directory_Split` (2 to 25 at a time). The parts take turns in numbering,
   so their ids never meet, and the API gives each caller one of them by
   chance.
2. **Mint.** The creator exercises `Collection_Mint` with up to 25 items. Token
   ids are assigned in order and the supply cap is enforced. The creator pays
   the network traffic from their own wallet.
3. **Send.** The wallet calls `TransferFactory_Transfer` on the registry
   (disclosed by the registry API). An offer holds at most 25 NFTs, and a
   transfer takes at most 100 inputs. The chosen NFTs are locked until
   `executeBefore` and an offer is created. The receiver sees the offer with
   the names, links and hashes of the pictures, and accepts or rejects it. The
   sender can withdraw it at any time.
4. **An offer runs out.** After `executeBefore` it can no longer be accepted,
   and its lock holds nothing back: the sender can send or burn the NFTs at
   once, without the receiver and without closing the offer first. A wallet
   that shows an NFT with an expired lock as sendable is right.

   The old offer can still be rejected or withdrawn, which gives the NFTs back
   unlocked. Once the sender has used one of them, the offer has nothing left
   to unlock. The registry API then says so in the choice context
   (`expire-lock`, the way Canton Coin does it), and the offer is only cleared
   away.
5. **Burn.** The owner burns an NFT that no running offer holds.

## Media and integrity

- **Hash on the ledger.** Every media and metadata file is hashed (SHA-256),
  and the hash goes on the ledger next to the file's link.
- **The gallery checks every file.** It downloads the file, hashes it again in
  the browser, and only shows it if the hash matches. It displays the very
  bytes it checked (an object URL), not a second download. Tested: when a
  stored file is swapped on the server, the gallery shows "Not shown" for that
  piece and still shows the others.
- **Recovering from a bad copy.** Files are served as immutable, so a wrong
  copy served once could stay in a browser's cache. On a mismatch the gallery
  downloads the file once more, bypassing the cache, before giving up. Tested:
  a browser that had cached the swapped file showed the piece again once the
  server was fixed.
- **Addresses.** Each file gets an IPFS CIDv1 computed with the
  `unixfs-v1-2025` profile (IPIP-499). The ledger records `ipfs://<cid>`.
- **Storage.** Files live on local disk for now (`data/media`). The API
  serves them under `/ipfs/<cid>`, acting as a small gateway, with
  `nosniff`, a sandboxing CSP and immutable caching.
- **Storage plan.** Pin the same files (or a CAR built from them) to an IPFS
  service, and mirror them to Cloudflare R2 for speed. Under the same profile
  the CIDs stay the same, so nothing on the ledger changes.
- **Who may upload.** Storing a file needs a session. The creator's wallet
  signs a short text; the API checks the signature, and that the key is the
  party's own (the party id of a wallet ends in the fingerprint of its key).
  This moves nothing and leaves nothing on the ledger. A session lasts 12
  hours.
- **How much.** One party can store 256 MiB a day, one address can ask for 20
  sign-ins a minute, and the store stops at 2 GiB. Keys cost nothing, so
  somebody could sign in under many names. The limits bound what that can do;
  they do not prevent it.
- **Accepted uploads.** PNG, JPEG, GIF, WebP, MP4 and metadata JSON,
  recognized by their first bytes. SVG and HTML are refused because they can
  carry scripts. Files are at most 15 MiB.
- **Metadata JSON.** It follows the common NFT shape: `name`, `description`,
  `image` (or `animation_url` for video) and `attributes`. Other fields are
  refused, so stored metadata stays predictable.
- Input checks on ledger:
  - URIs: allowed schemes only, printable ASCII, no spaces.
  - Hashes: 64 lowercase hex characters.
  - Display texts: control characters, zero-width characters and
    bidirectional overrides are refused, so a name cannot imitate another.
  - Royalty: at most 10%.
  - Supply: at most 100,000.

## Trust and privacy

- **What the admin could do.** The admin co-signs every NFT, so nobody else
  can create pieces of a collection outside `Collection_Mint`. The admin
  itself can: an NFT it owns needs no other signature. It could write a piece
  into any collection, past the supply cap or after minting closed, with any
  number and under any creator's name, and send it on. It could also write a
  collection of its own under an id that is taken. Collectors trust the admin
  not to do that, as they trust the admin of any CIP-0056 instrument with its
  supply.
- **What gives it away.** The registry API and the app hold every piece
  against its collection. One that names another creator, has a number that was
  never minted, or shares its number with another piece is left out of the
  public listing and named there as `irregular`. The app also warns about it
  before an offer is accepted, and shows its owner a note. This catches
  mistakes. It does not protect against a dishonest admin, who runs the API as
  well; and a number whose piece was burned could be written again without
  standing out.
- **What the admin cannot do.** It has no choice that moves, changes or burns
  a user's NFT, and it cannot open a collection in another party's name.
- **An offer hands over what it shows.** Accepting compares the NFTs with the
  copies in the offer, so even the admin cannot write an offer that shows one
  piece and delivers another.
- A piece's media and metadata cannot change after mint.
- Only the owner and the admin see an NFT. The receiver of an offer also sees
  the offer. Tests check that an outsider sees nothing.

## Who runs what

The admin co-signs every collection, NFT and offer. So the node that hosts the
admin party confirms every step, and the registry API hands out what a wallet
needs for some of them.

| Network | Node of the admin party | Admin's key and registry API | State |
|---|---|---|---|
| LocalNet | the app provider's node of the Splice LocalNet, on the developer's machine | the developer | in use |
| DevNet and TestNet | proposed: Loop's validator, run by Five North, with the admin as an ordinary party | MezonQuark | not set up; needs Five North's agreement |
| MainNet | to be decided after TestNet | MezonQuark | not set up |

Loop's validator is the proposal because every Loop user's own party lives
there. The admin would then be online whenever its users are, and no extra
node could hold them up.

When one of the two is down, nothing is lost. NFTs and offers stay on the
ledger as they are:

| Down | Still works | Has to wait |
|---|---|---|
| registry API | taking back an offer, burning, closing a collection, minting pieces whose files are already stored, seeing one's NFTs in a wallet | opening a collection, sending, accepting, rejecting, uploading; pictures that only the API stores |
| admin's node | seeing one's NFTs in a wallet, the pictures | every change |

An offer's deadline keeps running in the meantime.

## Registry API

Wallets reach the registry through the standard CIP-0056 endpoints. Creators
and galleries use a few more endpoints under `/nft/v1` and `/media/v1`. The
README lists them all. Notes:

- **Transfer factory.** The factory is the `NftRegistry` contract, served with
  its disclosure. The transfer kind is `self` for a transfer to oneself and
  `offer` otherwise. This registry has no direct transfers.
- **Accept, reject and withdraw contexts.** These disclose the NFTs locked in
  the offer, which the receiver's node does not hold. They answer 404 once the
  offer is closed. If the offer has run out and its NFTs have moved on, accept
  answers 409, and the other two carry the `expire-lock` value from above.
- **Directory.** It answers one open directory. After a failed submission the
  app asks for the same one again by its contract id. A 404 means it was used,
  and the collection list shows by whom.
- **Limits.** One address can ask for a directory 30 times a minute. That
  slows down a script but does not stop one: a creator's own node sees the
  next directory in the transaction that opened the last collection. The
  admin's brake is `Directory_SetCreationOpen`, on every part if the directory
  was split, and each new collection costs its creator network traffic.
- **Behind a proxy.** Set `ADDRESS_HEADER` to the header in which the proxy
  reports the caller. Without it all callers share one limit.
- **Privacy.** No listing names an owner or an NFT's contract id. The public
  token listing shows what exists in a collection, not who holds it. The
  contexts of an offer do disclose its NFTs, to a caller who knows the offer's
  contract id; only the parties of the offer see that id.
- **Errors.** Ledger failures are logged and reported to callers as a generic
  502. They never contain internal details.
- **Ledger reads.** Reads are shared for 2 seconds. For now, supply and
  listings come from the admin's active contracts. An indexer will take over
  when collections grow large.
- **Memory.** Sessions and limits are kept in memory. A restart signs everybody
  out, and two API processes would not share them.

## What a wallet signs

Every place where the app asks for a signature. Transactions go through
`submitAndWaitForTransaction` of the Loop SDK, the sign-in through
`signMessage`. The right column is what the end-to-end run decoded from the
prepared transactions, and so what a clear-signing wallet has to work with.

| In the app | Signer | What is signed |
|---|---|---|
| Sign in to upload | creator | a text that names the app, the party, a one-time code and its expiry; no transaction |
| Open a collection | creator | `Directory_CreateCollection` on `NftDirectory` (disclosed); creates `Collection`, `NftDirectory`; archives `NftDirectory` |
| Mint | creator | `Collection_Mint` on `Collection`; creates one `Nft` per item and `Collection`; archives `Collection` |
| Close minting | creator | `Collection_CloseMinting` on `Collection`; creates `Collection`; archives `Collection` |
| Send | sender | `TransferFactory_Transfer` on `NftRegistry` (disclosed); creates `Nft` (locked), `NftTransferOffer`; archives `Nft` |
| Accept | receiver | `TransferInstruction_Accept` on `NftTransferOffer`, with the locked `Nft` disclosed; creates `Nft`; archives `NftTransferOffer`, `Nft` |
| Reject | receiver | `TransferInstruction_Reject`, same disclosures; the NFT comes back to the sender unlocked |
| Take back | sender | `TransferInstruction_Withdraw`; the NFT comes back unlocked |
| Clear an offer that ran out | either one | the same choice; archives the offer, and creates nothing if its NFTs have moved on |
| Burn | owner | `Nft_Burn` on `Nft`; archives `Nft` |

Checked so far: every row on LocalNet, with parties that hold their own key, as
Loop users do. The app's Loop adapter ran against a stand-in for the SDK. **No
row has been signed by the real Loop wallet yet.** That needs the package on
DevNet.

## What deployment needs

- The DAR `mezonquark-nft` 0.2.0. `daml/release.json` names its package id,
  and the README shows how to rebuild and compare it. Every validator that
  hosts a creator, owner, sender or receiver has to vet it. For Loop users that
  is the Five North DAR review.
- The admin party on a validator, and read access to that party's contracts,
  with their disclosure blobs, for the registry API.
- One `NftRegistry` and one `NftDirectory`, created by the admin. On LocalNet
  `scripts/localnet-setup.ts` does that. The app reads the DevNet ones from
  `app/src/networks.ts`.
- Wallets discover the registry API through the token list `registryUrl`, or
  through the admin party's CNS entry metadata
  (`splice.lfdecentralizedtrust.org/registryUrls`).

## Status

Done:
- [x] Contracts and 20 Daml Script tests (`./scripts/test.ps1`). `dpm test`
      reports 21, because it counts the setup they share.
- [x] Registry API (`registry/`): the standard metadata and transfer
      instruction endpoints, the directory and public listings, the mint
      check, upload sessions and limits. 57 unit tests.
- [x] Media storage with IPFS CIDs and SHA-256, served locally (`/media/v1`,
      `/ipfs`).
- [x] LocalNet end to end (`node scripts/e2e-localnet.ts`): one scenario, run
      twice (79 checks):
      - **local**: creator and collector are parties their node signs for,
        on another participant than the registry admin;
      - **external**: creator and collector hold their own Ed25519 keys, as
        Loop users do. Every transaction is prepared by their node, decoded
        and re-hashed with Digital Asset's libraries
        (`@canton-network/core-tx-visualizer`), checked to act for that party
        alone, and only then signed. The collector sits on a third
        participant, so accepting works only with the registry's disclosures;
        without them his node refuses ("Contract could not be found"), and
        the run checks that too.

      The scenario: open a collection through the disclosed directory, then
      mint. Check that wallet holding views (V1 and V2) carry the media link
      and hash. Send through the standard factory: the receiver sees the
      picture before accepting. Accept, reject and withdraw with the
      registry's choice contexts. Check that the instrument metadata reports
      the right supply and that the public listings name no owner. Let an
      offer run out, send and burn its pieces, and clear it away. Let the
      admin write a piece no mint made, and see it reported. Close minting.
      The external run also signs in for uploads, and another key is refused.
- [x] Launchpad and gallery (`app/`):
      - open a collection, mint with a CSV sheet in batches of 25, close
        minting;
      - every picture is verified in the browser;
      - a detail panel with traits from the verified metadata;
      - send, accept, reject, take back, burn.

      Tested end to end in Chrome on LocalNet with the dev wallets, including
      a swapped file on the server.
- [x] Loop wallet adapter in the app (connect, active contracts, submit with
      disclosures, sign in). Tried against a stand-in for the SDK only.
- [x] CI: builds the contracts on Linux, compares the package id with
      `daml/release.json`, runs all tests, and keeps the DAR.

Next:
- [ ] Confirm every row of "What a wallet signs" with the real Loop wallet on
      DevNet.
- [ ] Pin to IPFS and mirror to R2.
- [ ] An indexer for supply and listings, so the API no longer reads the
      admin's active contracts on each request.
- [ ] Wallet integration kit and a demo of NFT pictures inside the wallet.
- [ ] CIP-0112 V2 transfer interfaces. The Holding V2 view is already in place.
- [ ] Paid mints and a marketplace, settled with allocations.

## Open questions

- Can the admin party live on Loop's validator, and can the registry API read
  its contracts there, with their disclosure blobs?
- Which inputs does Loop's generic Send pass for a whole-number NFT amount?
  Does Loop's Requests page fetch the accept context from our registry URL?
  This can be checked on DevNet once the DAR is vetted.
