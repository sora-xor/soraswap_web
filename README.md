# SoraSwap Web

SoraSwap Web is the Vue 3 frontend for the SoraSwap DEX on Sora Nexus. Its first release targets the Taira testnet and the `universal` dataspace. It keeps the six-tab Tonswap shell, replaces TON-specific services with direct Torii reads, and deploys as a static SoraFS/IPFS bundle without middleware or centralized servers.

## Current scope

- Direct runtime reads from Torii: public endpoint health, account assets and transactions, contract state and views, pipeline status, and SCCP discovery
- Browser-safe Iroha Connect session bootstrap for wallet pairing
- Connect bootstrap, approval verification, and raw detached signing come from the browser-safe sibling `@iroha/iroha-js` Connect client
- Runtime-configurable Torii endpoint and poll interval with TAIRA/local presets persisted in browser storage; the endpoint NetworkId is proven from block 1
- Generated SoraSwap release registry synced from deployment evidence in `../soraswap`; product roles without a deployment are unavailable
- Sora-specific red/black/white UI, hash-routing support, and IPFS-friendly asset resolution
- Capability-gated execution surfaces for Spot, Perps, Options, Launchpad, and DeFi, plus a read-only Crosschain SCCP discovery view

## Important status

The browser write path prepares fee-quoted Torii transaction payloads, rejects any unsigned draft that does not match the release registry's exact address, code hash, ABI hash, dataspace, and entrypoint, signs the exact `signing_message_b64` through Connect `sign_raw`, submits the detached Ed25519 signature, and polls pipeline status. No anonymous aggregate Connect, node-capability, or retired contract-instance endpoint is part of the browser runtime model.

Crosschain is deliberately non-executable in this release. It reads the current SCCP V1 capabilities, governed route registry, and recent transfer metadata directly from Torii without presenting a proof-submit mutation path.

The frontend accepts only deployment-backed contract addresses from `../soraswap/deployments/<env>/*.deploy.json`. The registry is pinned to the deployment records' genesis-derived NetworkId, so evidence from a previous testnet reset disables contract reads and writes. Registry sync fails when deployment or chain-fingerprint evidence is absent; it never turns compiled artifacts into executable targets.

## Environment

Copy `.env.example` to `.env.local` if you need build-time defaults.

The release is bound to the `universal` dataspace. The More tab can override the runtime endpoint, app URL, and refresh interval without rebuilding the IPFS bundle. The browser derives the endpoint NetworkId from Torii block 1; neither chain identity nor dataspace is user-entered.

Default values:

- `VITE_TORII_URL=https://taira.sora.org`
- `VITE_CONNECT_APP_NAME=SoraSwap`

## Commands

- `npm install`
- `npm run sync:iroha-sdk`
- `npm run sync:registry`
- `npm run doctor:local`
- `npm run doctor:testnet`
- `npm run verify:taira-release`
- `npm run build:iroha-cli`
- `npm run compile:soraswap`
- `npm run verify:local:drafts`
- `npm run verify:local`
- `npm run verify:siblings`
- `npm run dev`
- `npm run typecheck`
- `npm run test`
- `npm run build`
- `npm run build:ipfs`
- `npm run taira:package`
- `npm run taira:proposal`
- `npm run taira:publish`
- `npm run taira:probe`
- `npm run ipfs:publish`
- `npm run preview`

## IPFS publish

The repo now has the same publish workflow shape as `../tonswap_web`.

- `yarn ipfs:publish` or `npm run ipfs:publish` builds with `VITE_BASE=./`, adds `dist/` to IPFS, and prints the CID plus local gateway and `dweb.link` URLs.
- The script uses your writable `~/.ipfs` repo if available. Otherwise it falls back to a repo-local `.ipfs/` directory and will start a local daemon if needed.
- Optional IPNS publish is enabled when an `ipfs` key named `soraswap-web` exists locally. Override that with `IPFS_IPNS_KEY_NAME=<name>`, or force the printed IPNS id with `IPFS_IPNS_KEY_ID=<peer-id>`.
- Runtime Nexus settings still come from the More tab. Reads can target any endpoint; a write reaches the wallet only after that endpoint returns an exact registry-matching unsigned draft.

## SoraFS publish

The repo now also has a CLI-first SoraFS flow aligned with the patched Taira gateway:

- `npm run taira:package` builds the static bundle, packs it into a SoraFS CAR, and writes `site.manifest.to`, `site.manifest.json`, `site.content-cid.txt`, and `site.urls.json` under `artifacts/sorafs-taira/`.
- `npm run verify:taira-release` proves that live Taira and the checked-in universal deployment registry share the same genesis-derived NetworkId and that the public Connect handshake is canonical.
- `npm run taira:proposal` runs that release gate, then generates `site.pin-proposal.json` for the current Taira epoch.
- `npm run taira:publish` runs the same gate, submits the manifest, waits for approval, and uploads the payload into SoraFS storage.
- `npm run taira:probe` validates the published bundle through Torii and, once wildcard DNS/TLS is live, through the canonical CID host too.

Primary browser target:

- `https://<cid>.sorafs.taira.sora.org/`

Torii diagnostic path (probe only, never emitted as the browser target):

- `https://taira.sora.org/sorafs/cid/<cid>/`

Publish prerequisites:
- `SORAFS_AUTHORITY`
- exactly one of `SORAFS_PRIVATE_KEY` or `SORAFS_PRIVATE_KEY_FILE`
- optional `SORAFS_SUBMITTED_EPOCH`

The release emits only the CID-host URL as its browser target. The Torii path is retained in probe metadata solely to diagnose storage and gateway availability.

## Repo relationships

- `../soraswap`: Kotodama contracts, deployment scripts, parity register
- `../iroha`: Torii, Connect, and SDK/runtime patches
- `../tonswap_web`: UX shell and route-structure reference

## Registry sync

`npm run sync:registry` scans the sibling `../soraswap` repo for deployment manifests.

The default source is `deployments/testnet/*.manifest.json`, and every manifest must have matching `*.deploy.json` metadata with a canonical contract address.

Explicit local resolution:

- `SORASWAP_REGISTRY_ENV=local npm run sync:registry`

Choose `SORASWAP_REGISTRY_ENV=testnet` or `SORASWAP_REGISTRY_ENV=local`. The generator refuses compiled-only metadata. The local verifier selects `local` automatically.

The generated output is committed at `src/generated/soraswapRegistry.ts` so the app can build without needing sibling-repo access at runtime.

## Sibling verification

`npm run verify:siblings` runs the full local integration chain for the neighboring repos:

- refresh the sibling `@iroha/iroha-js` browser helper dist and local file dependency
- build the sibling `../iroha` CLI
- compile the sibling `../soraswap` contracts
- refresh the generated frontend registry
- report current TAIRA readiness and deployment blockers

`npm run verify:local` runs the local Nexus and SoraSwap contract flow end to end:

- stop any stale sibling localnet
- start `../soraswap` local Nexus
- deploy all local SoraSwap contracts
- execute a no-write `n3x.n3x_hub.main` smoke call through the contract-call path
- verify the canonical detached-sign submit directly against local Torii
- refresh the frontend registry and report local readiness

`npm run doctor:local` reads the generated sibling localnet config, checks the canonical public Torii status route, and reports deployment evidence from `../soraswap/deployments/local`. Exact live contract binding is proven by the draft verifier rather than a retired instance-catalogue route.
