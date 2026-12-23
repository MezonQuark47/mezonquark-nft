# MezonQuark NFT: design

## Goal

Loop users should own, see and send NFTs from their Loop wallet. We build the
NFTs on the Canton Network token standard (CIP-0056, with CIP-0112 views), so
any wallet that already moves tokens can move them, and Loop needs no
NFT-specific protocol.

What is missing in wallets today is the picture. This project supplies
everything else: contracts, a registry API, media storage, a launchpad and a
gallery. It also includes a small integration kit that lets a wallet show each
NFT's own image.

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
   view. The integration kit in this repo will provide that.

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
`n` moves the first `n` input holdings whole. Any further inputs are left
untouched and are reported back as change. A self-transfer, which wallets use
to merge holdings, changes nothing.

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
| `NftDirectory` | admin | `Directory_CreateCollection` (controller: the creator, any party), `Directory_SetCreationOpen` (admin) |
| `Collection` | admin, creator | `Collection_Mint` (creator, 1-25 items per call), `Collection_CloseMinting` (creator) |
| `Nft` | admin, owner | `Nft_Burn` (owner, only when unlocked); implements Holding V1 and V2 |
| `NftRegistry` | admin | implements `TransferFactory` V1 |
| `NftTransferOffer` | admin, sender (receiver observes) | implements `TransferInstruction` V1: accept, reject (receiver), withdraw (sender); update is refused |

### Flows

1. **Create a collection.** The creator exercises `Directory_CreateCollection`
   on the directory, which the registry API discloses to them. That is one
   signature in Loop. The directory hands out the next `col-<n>` id, so two
   creators never share an instrument.
2. **Mint.** The creator exercises `Collection_Mint` with up to 25 items. Token
   ids are assigned in order and the supply cap is enforced. The creator pays
   the network traffic from their own wallet.
3. **Send.** The wallet calls `TransferFactory_Transfer` on the registry
   (disclosed by the registry API). The chosen NFTs are locked and an offer is
   created. The receiver sees the offer, including copies of the pictures, and
   accepts or rejects it. The sender can withdraw at any time. After
   `executeBefore` the offer can only be withdrawn.
4. **Burn.** The owner burns an unlocked NFT.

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
- **Accepted uploads.** PNG, JPEG, GIF, WebP, MP4 and metadata JSON,
  recognized by their first bytes. SVG and HTML are refused because they can
  carry scripts. Files are at most 15 MiB.
- **Metadata JSON.** It follows the common NFT shape: `name`, `description`,
  `image` (or `animation_url` for video) and `attributes`. Other fields are
  refused, so stored metadata stays predictable.
- **Before public use.** The upload endpoint needs authentication, for
  example a wallet-signed challenge, and per-creator quotas. Today it only
  has a size cap and a total store cap.
- Input checks on ledger:
  - URIs: allowed schemes only, printable ASCII, no spaces.
  - Hashes: 64 lowercase hex characters.
  - Display texts: control characters, zero-width characters and
    bidirectional overrides are refused, so a name cannot imitate another.
  - Royalty: at most 10%.
  - Supply: at most 100,000.

## Trust and privacy

- The admin co-signs every NFT, so nobody else can create pieces of a
  collection outside `Collection_Mint`. The admin itself can: an NFT it owns
  needs no other signature. It could add pieces to any collection without the
  creator, past the supply cap or after minting closed, and send them on.
  Collectors trust the admin not to do that, as they trust the admin of any
  CIP-0056 instrument with its supply.
- The admin has no choice that moves, changes or burns a user's NFT.
- A piece's media and metadata cannot change after mint.
- Only the owner and the admin see an NFT. The receiver of an offer also sees
  the offer. Tests check that an outsider sees nothing.
- The admin's node confirms every transaction, so it must stay online.

## Registry API

Wallets reach the registry through the standard CIP-0056 endpoints. Creators
and galleries use a few more endpoints under `/nft/v1`. The README lists them
all. Notes:

- **Transfer factory.** The factory is the `NftRegistry` contract, served with
  its disclosure. The transfer kind is `self` for a transfer to oneself and
  `offer` otherwise. This registry has no direct transfers.
- **Accept, reject and withdraw contexts.** These disclose the NFTs locked in
  the offer, which the receiver's node does not hold. They answer 404 once the
  offer is closed.
- **Privacy.** No answer names an owner or an NFT's contract id. The public
  token listing shows what exists in a collection, not who holds it.
- **Errors.** Ledger failures are logged and reported to callers as a generic
  502. They never contain internal details.
- **Ledger reads.** Reads are shared for 2 seconds. For now, supply and
  listings come from the admin's active contracts. An indexer will take over
  when collections grow large.

## What deployment needs

- The admin party is hosted on a validator we control. The registry API
  needs ledger read access to serve disclosures and choice contexts.
- For Loop users, this DAR must be vetted on Loop's validator (Five North DAR
  review).
- Wallets discover the registry API through the token list `registryUrl`, or
  through the admin party's CNS entry metadata
  (`splice.lfdecentralizedtrust.org/registryUrls`).

## Status

Done:
- [x] Contracts and 16 Daml Script tests (`./scripts/test.ps1`).
- [x] Registry API (`registry/`): the standard metadata and transfer
      instruction endpoints, plus the directory and public listings. 21 unit
      tests.
- [x] LocalNet end to end (`node scripts/e2e-localnet.ts`): one scenario, run
      twice (51 checks):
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
      the right supply and that the public listings name no owner.

### What a signing wallet sees

The external run prints what each signer checked, from the decoded prepared
transaction. These lines are the material a clear-signing wallet has to
work with:

| Step | Signer | Decoded transaction |
|---|---|---|
| open collection | creator | `Directory_CreateCollection` on `NftDirectory`; creates `Collection`, `NftDirectory`; archives `NftDirectory` |
| mint | creator | `Collection_Mint` on `Collection`; creates 3x `Nft`, `Collection`; archives `Collection` |
| send | sender | `TransferFactory_Transfer` on `NftRegistry`; creates `Nft` (locked), `NftTransferOffer`; archives `Nft` |
| accept | receiver | `TransferInstruction_Accept` on `NftTransferOffer`; creates `Nft`; archives `NftTransferOffer`, `Nft` |
| reject / withdraw | receiver / sender | same shape: the NFT comes back unlocked |

Also done:
- [x] Media storage with IPFS CIDs and SHA-256, served locally (`/media/v1`,
      `/ipfs`).
- [x] Launchpad and gallery (`app/`):
      - open a collection, then mint with a CSV sheet in batches of 25;
      - every picture is verified in the browser;
      - a detail panel with traits from the verified metadata;
      - send, accept, reject and take back.

      Tested end to end in Chrome on LocalNet with the dev wallets, including
      a swapped file on the server.

Next:
- [ ] Loop wallet adapter in the app (Loop SDK: connect, active contracts,
      submit with disclosures), tested on DevNet.
- [ ] Pin to IPFS and mirror to R2; authenticated uploads.
- [ ] An indexer for supply and listings, so the API no longer reads the
      admin's active contracts on each request.
- [ ] Wallet integration kit and a demo of NFT pictures inside the wallet.
- [ ] CIP-0112 V2 transfer interfaces. The Holding V2 view is already in place.
- [ ] Paid mints and a marketplace, settled with allocations.

## Open questions

- Which inputs does Loop's generic Send pass for a whole-number NFT amount?
  Does Loop's Requests page fetch the accept context from our registry URL?
  This can be checked on DevNet once the DAR is vetted.
- Where the admin party is hosted on DevNet.
