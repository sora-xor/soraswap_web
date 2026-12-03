# SoraSwap Web

SoraSwap Web is the Vue 3 frontend for the SoraSwap DEX on Sora Nexus. It keeps the six-tab Tonswap shell, replaces TON-specific services with direct Torii reads, and targets IPFS deployment without middleware or centralized servers.

## Current scope

- Direct runtime reads from Torii: API versions, node capabilities, Connect status, contract instance discovery, account assets, and account transactions
- Browser-safe Iroha Connect session bootstrap for wallet pairing
- Connect discovery uses the endpoint’s account capabilities and genesis block; registration, approval verification, and encrypted signing use `@iroha/iroha-js/connect-browser`
- Runtime-configurable Torii endpoint, data space, optional genesis network pin, and poll interval with TAIRA/local presets persisted in browser storage
- Generated SoraSwap manifest registry synced from `../soraswap` so the frontend can compare runtime discovery against expected contract metadata
- Sora-specific red/black/white UI, hash-routing support, and IPFS-friendly asset resolution
- Capability-gated execution surfaces for Spot, Perps, Options, Launchpad, DeFi, and Crosschain

## Important status

The browser write path now covers Torii draft scaffolds, encrypted live Connect signing, detached contract-call submit, and pipeline-status polling.

The frontend prefers deployment-backed contract addresses from `../soraswap/deployments/<env>/*.deploy.json`. When the current sibling deployment root has no live deploy records, registry sync falls back to compiled manifests and disables live write targeting until fresh deploy evidence exists.

The app does not construct transactions in-browser. It requests a detached signature over Torii’s signing message when supplied, or forwards the provided transaction scaffold to the wallet. The approved account and SDK-verified signing key must match the submit authority.

Connect network identity is the exact genesis-header hash, not a chain UUID. Old `VITE_CONNECT_CHAIN_ID` settings are no longer used. The optional network pin must match both public identity reads; missing or inconsistent identity fails before session registration. The SDK validates the registration response and verifies wallet approvals using Torii’s native account inspection.

Wallet pairing requires an authenticated HTTPS Torii endpoint. The HTTP local preset supports watch/read access; configure HTTPS Torii in More before using Connect.

Crosschain is a read-only capability view of `/v1/sccp/capabilities`. The retired SCCP burn/governance proof helpers and submission routes are no longer used.

## Environment

Copy `.env.example` to `.env.local` if you need build-time defaults.

The More tab can override the runtime endpoint, data space, optional Connect network pin, app URL, and refresh interval without rebuilding the IPFS bundle.

Default values:

- `VITE_TORII_URL=https://taira.sora.org`
- `VITE_SORASWAP_DATASPACE=universal`
- `VITE_CONNECT_NETWORK_ID=` (optional canonical `hash:…#…` genesis pin; discovered and cross-checked from Torii when empty)
- `VITE_CONNECT_APP_NAME=SoraSwap`
- `VITE_TORII_API_VERSION=1.1`

## Commands

Use Node.js 24 LTS (`nvm use`); the supported Node ranges are declared in `package.json`.
Use `npm ci` to reproduce the committed dependency tree. The local Iroha SDK at
`../iroha/javascript/iroha_js` must be present with its browser dist built.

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

After dependency changes, run `npm audit`, `npm run typecheck`, `npm run test:unit`,
`npm run build`, and `npm run build:ipfs`. The linked Iroha SDK has its own lockfile;
audit its production dependencies separately with
`npm --prefix ../iroha/javascript/iroha_js audit --omit=dev`.
TypeScript stays on 6.0.x because `vue-tsc` requires its JavaScript compiler API;
check Vue tooling compatibility before moving to TypeScript 7.

## IPFS publish

The repo now has the same publish workflow shape as `../tonswap_web`.

- `yarn ipfs:publish` or `npm run ipfs:publish` builds with `VITE_BASE=./`, adds `dist/` to IPFS, and prints the CID plus local gateway and `dweb.link` URLs.
- The script uses your writable `~/.ipfs` repo if available. Otherwise it falls back to a repo-local `.ipfs/` directory and will start a local daemon if needed.
- Optional IPNS publish is enabled when an `ipfs` key named `soraswap-web` exists locally. Override that with `IPFS_IPNS_KEY_NAME=<name>`, or force the printed IPNS id with `IPFS_IPNS_KEY_ID=<peer-id>`.
- Runtime Nexus settings still come from the More tab, so changing TAIRA vs local Torii does not require rebuilding the IPFS bundle.

## Repo relationships

- `../soraswap`: Kotodama contracts, deployment scripts, parity register
- `../iroha`: Torii, Connect, and SDK/runtime patches
- `../tonswap_web`: UX shell and route-structure reference

## Registry sync

`npm run sync:registry` scans the sibling `../soraswap` repo for deployment manifests.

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
- build the sibling `../iroha` CLI
- compile the sibling `../soraswap` contracts
- refresh the generated frontend registry
- report current TAIRA readiness and deployment blockers

`npm run verify:local` runs the local Nexus and SoraSwap contract flow end to end:

- stop any stale sibling localnet
- start `../soraswap` local Nexus
- deploy all local SoraSwap contracts
- execute the local `n3x.n3x_hub.quote_mint` smoke call
- verify both detached-sign submit and scaffold re-sign submit directly against local Torii
- refresh the frontend registry and report local readiness

`npm run doctor:local` reads the generated sibling localnet config, checks Torii health, and compares live `universal` instances against `../soraswap/deployments/local`.
