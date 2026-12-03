# SoraSwap Web

SoraSwap Web is the Vue 3 frontend for the SoraSwap DEX on Sora Nexus. Its first release targets the Taira testnet and the `universal` dataspace. It keeps the six-tab Tonswap shell, replaces TON-specific services with direct Torii reads, and deploys as a static SoraFS/IPFS bundle without middleware or centralized servers.

Fearless can open a registered Connect link from Safari or scan the pairing QR. The wallet signs its grants. Account sharing, transaction signatures and authenticated Torii requests have independent permissions. Swaps require a release registry for the selected network, a funded wallet, and both signing permissions.

## Current scope

- Direct runtime reads from Torii: public endpoint health, account assets and transactions, contract state and views, pipeline status, and SCCP discovery
- Browser-safe Iroha Connect session bootstrap for wallet pairing
- Connect bootstrap, approval verification, exact-network canonical request authorization, and transaction signing come from the pinned browser-safe `@iroha/iroha-js` Connect client
- Runtime-configurable Torii endpoint and poll interval with TAIRA/local presets persisted in browser storage; the endpoint NetworkId is proven from block 1
- Deployment-evidence SoraSwap release registry with an explicit unavailable state; no network or contract identifiers are shipped when current evidence is absent
- Sora-specific red/black/white UI, hash-routing support, and IPFS-friendly asset resolution
- Capability-gated execution surfaces for Spot, Perps, Options, Launchpad, and DeFi, plus the current transfer-only Crosschain SCCP surface

## Important status

The browser execution path uses SDK-managed Connect `signRaw` authorization for exact-network canonical Torii requests, for contract views, call preparation, and detached submission. It rejects drafts that do not match the release registry's exact address, code hash, ABI hash, dataspace, and entrypoint. Prepared transaction payloads are signed separately with Connect `signTransaction`, after the app verifies the returned signing prehash, and are monitored through the current pipeline-status API.

Crosschain displays registered XOR routes and recent inbound and outbound SCCP transfers. Sending funds requires a deployed SoraSwap settlement adapter.

The frontend accepts only deployment-backed contract addresses from `../soraswap/deployments/<env>/*.deploy.json`. The registry is pinned to the deployment records' genesis-derived NetworkId, so evidence from a previous testnet reset disables contract reads and writes. Registry sync fails when deployment or chain-fingerprint evidence is absent; it never turns compiled artifacts into executable targets.

## Environment

Copy `.env.example` to `.env.local` if you need build-time defaults.

The release is bound to the `universal` dataspace. The More tab can override the runtime endpoint, app URL, and refresh interval without rebuilding the IPFS bundle. The browser derives the endpoint NetworkId from Torii block 1; neither chain identity nor dataspace is user-entered.

Default values:

- `VITE_TORII_URL=https://taira.sora.org`
- `VITE_CONNECT_APP_NAME=SoraSwap`

## Commands

Use Node.js 24 (`nvm use`) and `npm ci` to install the locked dependencies. Browser builds use the checked-in SDK. Node release tools and their unit tests use the official native binding from the Iroha checkout. Set `IROHA_REPO` to select a checkout or `IROHA_JS_NATIVE_DIR` to use a separately built binding and its checksum manifest.

- `npm install`
- `npm run sync:iroha-sdk`
- `npm run sync:registry`
- `npm run doctor:local`
- `npm run doctor:testnet`
- `npm run prepare:taira-registry`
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

- `npm run taira:package` first runs the full Taira release gate (exact ignored deployment evidence, atomic registry regeneration, live NetworkId, and Connect proof), then builds the static bundle, packs it into a SoraFS CAR, and writes `site.manifest.to`, `site.manifest.json`, `site.content-cid.txt`, and `site.urls.json` under `artifacts/sorafs-taira/`.
- `npm run verify:taira-release` regenerates the registry from that evidence, proves that live Taira shares its genesis-derived NetworkId, and verifies the public Connect handshake is canonical.
- `npm run taira:proposal` runs that release gate, then generates `site.pin-proposal.json` from the current manifest and chunk plan; Core derives the applicable epoch during submission.
- `npm run taira:publish` runs the same gate, submits the manifest, waits for approval, and prepares the canonical provider payload. Direct storage ingest is retired, so the resulting `site.provider-ingest.json` records `awaiting_finalized_provider_assignment` until finalized-ledger provider assignment and ingest complete.
- `npm run taira:probe` validates an available bundle through Torii and, once wildcard DNS/TLS is live, through the canonical CID host too. It is expected to fail while provider assignment or ingest remains pending.

Primary browser target:

- `https://<cid>.sorafs.taira.sora.org/`

Torii diagnostic path (probe only, never emitted as the browser target):

- `https://taira.sora.org/sorafs/cid/<cid>/`

Publish prerequisites:
- `SORAFS_AUTHORITY`
- `SORAFS_PRIVATE_KEY_FILE` pointing to the signing key; inline private-key values are not accepted

The release emits only the CID-host URL as its browser target. The Torii path is retained in probe metadata solely to diagnose storage and gateway availability.

## Repo relationships

- `../soraswap`: Kotodama contracts, deployment scripts, parity register
- `../../iroha`: Torii, Connect, and SDK/runtime source
- `../tonswap_web`: UX shell and route-structure reference

## Registry sync

`npm run sync:registry` scans the sibling `../soraswap` repo for deployment manifests. Each record must supply both the `universal` alias and its numeric dataspace ID `0`. The generator checks each manifest against the SDK, verifies its hashes against the deployment receipt, and writes the registry atomically.

The default source is `deployments/testnet/*.manifest.json`, and every manifest must have matching `*.deploy.json` metadata with a canonical contract address.

Explicit local resolution:

- `SORASWAP_REGISTRY_ENV=local npm run sync:registry`

Choose `SORASWAP_REGISTRY_ENV=testnet` or `SORASWAP_REGISTRY_ENV=local`. The generator refuses compiled-only metadata. The local verifier selects `local` automatically.

Operator-produced deployment evidence remains ignored. The committed `src/generated/soraswapRegistry.ts` is therefore an explicit unavailable registry with no stale NetworkId, hashes, aliases, or addresses. A Taira release requires that evidence through `npm run prepare:taira-registry`; `npm run verify:registry:testnet` then fails unless the generated module exactly matches it.

## Sibling verification

`npm run verify:siblings` refreshes and builds the neighboring dependencies, regenerates the testnet registry from exact deployment evidence, and runs Taira readiness checks:

- rebuild the pinned browser and Node SDK bundles
- build the CLI from the selected Iroha workspace
- compile the sibling `../soraswap` contracts
- refresh the generated frontend registry
- report current TAIRA readiness and deployment blockers

`npm run verify:local` runs the local Nexus and SoraSwap contract flow end to end:

- stop any stale sibling localnet
- start `../soraswap` local Nexus
- deploy all local SoraSwap contracts
- execute a no-write `n3x.n3x_hub.main` smoke call through the contract-call path
- verify canonical request authorization, deployment binding, payload-hash validation, detached signing, submission, and pipeline finality directly against local Torii
- refresh the frontend registry and report local readiness

`npm run doctor:local` reads the sibling localnet config and checks Torii and Connect. For each deployment in `../soraswap/deployments/local`, it authenticates the artifact read, verifies the network, dataspace, code hash and ABI hash, and prepares a draft bound to the deployed address.
