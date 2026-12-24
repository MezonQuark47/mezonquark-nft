# MezonQuark NFT

NFTs for Loop wallet users on the Canton Network, built on the Canton token
standard (CIP-0056, with CIP-0112 views). A collection is one instrument. Each
NFT is a holding of exactly one unit. The ledger stores the address of its
picture and the picture's SHA-256 hash, so a wallet can show the right image
and prove it was not swapped.

This is an independent project, not an official Loop product.

![Collections](docs/screens/explore.jpg)

See [docs/DESIGN.md](docs/DESIGN.md) for the model, the flows, who has to be
trusted and the status.

## What it does

- **Launchpad.** A creator opens a collection with a cover picture and mints
  pictures into it, up to 25 per signature. A CSV sheet can supply names,
  descriptions and traits. Each picture and its metadata file get an IPFS
  address, and both SHA-256 hashes go on the ledger.
- **Gallery.** Every picture is downloaded, hashed again in the browser, and
  shown only if the hash matches the ledger. A swapped file is refused:

  ![A swapped file is not shown](docs/screens/tamper-detected.jpg)

- **Transfers.** Every transfer is an offer. The receiver sees the pictures,
  checked against the ledger, before accepting. The sender can take an offer
  back, and one that nobody answers holds nothing back after its deadline.
  Wallets use the standard CIP-0056 factory and choice contexts, so any
  token-standard wallet can move these NFTs.
- **Mint check.** The registry admin co-signs every NFT, so the admin alone
  could write one that no mint made. The API and the app hold each piece
  against its collection and point out those that do not fit.

## Layout

```
daml/
  dars/              Splice token standard API packages (data dependencies)
  mezonquark-nft/    contracts: collections, minting, NFT holdings, transfers
  mezonquark-nft-test/
                     Daml Script tests
  release.json       name, version and package id of the current contracts
registry/            the API: CIP-0056 registry endpoints, collection directory
                     and listings, media storage, and a LocalNet dev wallet
app/                 launchpad and gallery (Vite, React)
scripts/
  test.ps1           build everything and run all unit tests and type checks
  check-release.ts   is the built DAR the one release.json names?
  localnet.ps1       start / stop the Splice LocalNet (Docker)
  localnet-setup.ts  load the package and create the app's registry on LocalNet
  e2e-localnet.ts    create, mint, send, accept, reject, withdraw, burn and
                     close on LocalNet, with node-signed parties and with
                     external parties that sign their own transactions, like
                     wallet users
  sample-art.ts      draw a demo collection (six pictures, a cover, a sheet)
  lib/               the shared scenario, actors, Ed25519 signer, and the
                     checks a wallet runs before it signs
```

## Test

Requires [dpm](https://docs.digitalasset.com) with SDK 3.7.3, Java 17+ for the
Daml tests, and Node 22.18+.

```powershell
cd registry; npm install; cd ..
cd scripts; npm install; cd ..
cd app; npm install; cd ..
./scripts/test.ps1
```

End to end on LocalNet (Docker Desktop running), with the DAR that `test.ps1`
built:

```powershell
./scripts/localnet.ps1 up
node scripts/e2e-localnet.ts            # local, external, or all (default)
```

After a cold start of LocalNet, the `splice` container sometimes fails to
reach its database. `docker restart splice` fixes it. The NFT flows only need
the Canton nodes.

## Build the package yourself

The contracts are the package `mezonquark-nft` 0.2.0, built with SDK 3.7.3 for
Daml-LF 2.3. Its package id is

```
0cf1e141e370ef6b23275d402b475db9ac669ce0120b2c753badc409eb42f13f
```

A package id is a hash of the compiled contracts, so everybody who builds the
same sources with the same SDK gets the same one:

```powershell
cd daml; dpm build --all; cd ..
node scripts/check-release.ts
```

This reads the id from the DAR and compares it with
[daml/release.json](daml/release.json), where the app takes it from too. It
also prints the DAR's SHA-256. That one depends on the operating system as
well, so compare it only with a build from the same system. CI builds the DAR
on Linux for every push to `main`, keeps it as an artifact of the run, and
shows both values in the run's summary.

## Run the app on LocalNet

```powershell
node scripts/localnet-setup.ts          # once per LocalNet: the app's registry
node scripts/sample-art.ts              # optional: demo pictures in data/sample
cd registry; npm start                  # API on http://127.0.0.1:7700
cd app; npm run dev                     # app on http://localhost:5173
```

The Loop wallet does not run on LocalNet. The API offers three dev wallets
(alice, bob, carol) instead. They have the same shape the Loop SDK gives a
dApp: the party, active contracts by template or interface, and submitting
commands with disclosed contracts. Only the app's own origin may use them.

The API's settings are environment variables, listed at the top of
[registry/src/config.ts](registry/src/config.ts).

## API

| Endpoint | Purpose |
|---|---|
| `GET /registry/metadata/v1/info` | registry admin and supported standards |
| `GET /registry/metadata/v1/instruments[/{id}]` | collections as instruments: name, symbol, supply |
| `POST /registry/transfer-instruction/v1/transfer-factory` | factory and disclosure for sending NFTs |
| `POST /registry/transfer-instruction/v1/{id}/choice-contexts/{accept,reject,withdraw}` | what a wallet needs to answer an offer |
| `GET /nft/v1/directory` | a directory contract to open a collection with; with `?contractId=`, that very one, as long as it is unused |
| `GET /nft/v1/collections[/{id}]` | public collection terms and cover, and the numbers of pieces that no mint made (`irregular`, normally empty) |
| `GET /nft/v1/collections/{id}/tokens` | the pieces a collection minted, without owners |
| `POST /media/v1/session/challenge` | a text for the creator's wallet to sign |
| `POST /media/v1/session` | the signed text for an upload session of 12 hours |
| `POST /media/v1/files` | store a picture, video or metadata JSON; answers its `ipfs://` address and SHA-256. Needs a session |
| `GET /ipfs/{cid}` | a stored file |
| `GET, POST /dev/v1/wallets/...` | LocalNet only: the dev wallets |

No listing names an owner or an NFT's contract id; a wallet reads its own NFTs
from its own ledger view. Only the choice contexts disclose NFTs, those of one
offer, to a caller who knows the offer's contract id.

Uploads are for creators who sign in with their wallet: it signs a short text,
which costs nothing and moves nothing. Each wallet can store 256 MB a day.
PNG, JPEG, GIF, WebP, MP4 and metadata JSON are accepted, recognized by their
first bytes. SVG and HTML are refused because they can carry scripts. Files
are kept under `data/media` for now. Their IPFS CIDs are computed with the
`unixfs-v1-2025` profile, so pinning them to IPFS later gives the same
addresses the ledger already holds.
