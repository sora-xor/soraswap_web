# SoraSwap Web

SoraSwap Web is the Vue 3 frontend for the SoraSwap DEX on Sora Nexus. It keeps the six-tab Tonswap shell, replaces TON-specific services with direct Torii reads, and targets IPFS deployment without middleware or centralized servers.

## Current scope

- Direct runtime reads from Torii: the current API version, contract-alias state discovery, account assets, account transactions, bridge finality, and transfer-only SCCP proofs
- Browser-safe Iroha Connect session bootstrap for wallet pairing
- Connect preview, registration, encrypted session handling, approval, and transaction signing come from the sibling `@iroha/iroha-js/connect-browser` entry point
- Runtime-configurable Torii endpoint, exact `NetworkId`, dataspace alias/id pair, and poll interval with TAIRA/local presets persisted in browser storage
- Generated SoraSwap manifest registry synced from `../soraswap` so the frontend can compare runtime discovery against expected contract metadata
- Sora-specific red/black/white UI, hash-routing support, and IPFS-friendly asset resolution
- Capability-gated execution surfaces for Spot, Perps, Options, Launchpad, DeFi, and Crosschain

## Important status

The browser execution path uses SDK-managed Connect `signRaw` authorization for exact-network canonical Torii requests, including contract views, call preparation/submission, and SCCP proof preparation/submission. Prepared transaction payloads are signed separately with Connect `signTransaction`, then monitored through the current pipeline-status API. The app verifies that every returned signing prehash is the canonical marked Iroha hash of the corresponding payload before asking the wallet to sign.

The frontend prefers deployment-backed contract addresses from `../soraswap/deployments/<env>/*.deploy.json`. When the current sibling deployment root has no live deploy records, registry sync falls back to compiled manifests and disables live write targeting until fresh deploy evidence exists.

## Environment

Copy `.env.example` to `.env.local` if you need build-time defaults.

The More tab can override the runtime endpoint, dataspace, Connect `NetworkId`, app URL, and refresh interval without rebuilding the IPFS bundle.

Default values:

- `VITE_TORII_URL=https://taira.sora.org`
- `VITE_SORASWAP_DATASPACE_ALIAS=universal`
- `VITE_SORASWAP_DATASPACE_ID=0`
- `VITE_CONNECT_NETWORK_ID=hash:82531CE8EAE8BFF6BEECA4698BFD13A3BC8BEC5F0EE0D23D428C97FC17AB0F3B#3E94`
- `VITE_CONNECT_APP_NAME=SoraSwap`

## Commands

- `npm install`
- `npm run sync:iroha-sdk`
- `npm run sync:registry`
- `npm run doctor:local`
- `npm run doctor:testnet`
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
- `npm run ipfs:publish`
- `npm run preview`

## IPFS publish

The repo now has the same publish workflow shape as `../tonswap_web`.

- `yarn ipfs:publish` or `npm run ipfs:publish` builds with `VITE_BASE=./`, adds `dist/` to IPFS, and prints the CID plus local gateway and `dweb.link` URLs.
- The script uses your writable `~/.ipfs` repo if available. Otherwise it falls back to a repo-local `.ipfs/` directory and will start a local daemon if needed.
- Optional IPNS publish is enabled when an `ipfs` key named `soraswap-web` exists locally. Override that with `IPFS_IPNS_KEY_NAME=<name>`, or force the printed IPNS id with `IPFS_IPNS_KEY_ID=<peer-id>`.
- Runtime Nexus settings still come from the More tab, so changing TAIRA vs local Torii does not require rebuilding the IPFS bundle.

## Repo relationships

- `../soraswap`: Kotodama contracts, deployment scripts, parity register
- `../../iroha`: Torii, Connect, and SDK/runtime source
- `../tonswap_web`: UX shell and route-structure reference

## Registry sync

`npm run sync:registry` scans the sibling `../soraswap` repo for deployment manifests. The generated registry binds the textual `universal` alias separately from its canonical numeric dataspace ID `0`; current deployment records must provide both exact fields.

Default resolution order:

- `deployments/testnet/*.manifest.json` only when matching `*.deploy.json` files with canonical contract addresses exist
- `artifacts/compiled/**/*.manifest.json`

Explicit local resolution:

- `SORASWAP_REGISTRY_ENV=local npm run sync:registry`

Override the default selection with `SORASWAP_REGISTRY_ENV=testnet`, `SORASWAP_REGISTRY_ENV=local`, or `SORASWAP_REGISTRY_ENV=compiled` when you need a specific environment. The local verifier now uses `local` automatically.

The generated output is committed at `src/generated/soraswapRegistry.ts` so the app can build without needing sibling-repo access at runtime.

## Sibling verification

`npm run verify:siblings` runs the full local integration chain for the neighboring repos:

- refresh the sibling `@iroha/iroha-js` browser helper dist and local file dependency
- build the ancestor-adjacent `../../iroha` CLI
- compile the sibling `../soraswap` contracts
- refresh the generated frontend registry
- report current TAIRA readiness and deployment blockers

`npm run verify:local` runs the local Nexus and SoraSwap contract flow end to end:

- stop any stale sibling localnet
- start `../soraswap` local Nexus
- deploy all local SoraSwap contracts
- execute the local `n3x.n3x_hub.quote_mint` smoke call
- verify the current prepare, payload-hash validation, local detached signature, and submit flow directly against local Torii
- refresh the frontend registry and report local readiness

`npm run doctor:local` reads the generated sibling localnet config, checks Torii health, and resolves every deployment-backed contract alias through `/v1/contracts/state`, including exact address matching against `../soraswap/deployments/local`.
