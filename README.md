# SoraSwap Web

SoraSwap Web is the Vue 3 frontend for the SoraSwap DEX on Sora Nexus. Its first release targets the Taira testnet and the `universal` dataspace. It keeps the six-tab Tonswap shell, replaces TON-specific services with direct Torii reads, and deploys as a static SoraFS/IPFS bundle without middleware or centralized servers.

Fearless can open a registered Connect link from Safari or scan the pairing QR. The wallet signs its grants. Account sharing, transaction signatures and authenticated Torii requests have independent permissions. Swaps require a release registry for the selected network, a funded wallet, and both signing permissions.

## Trade with an agent

For a dedicated Taira bot, run `npm run mcp:taira:access` and `npm run mcp:taira:trade -- XOR USDT 1 --preflight`. See [shared spot setup](MCP.md#shared-taira-xorusdt) for credentials, fee ceilings and access grants. Run `npm run verify:mcp:rollout` without a signer to check [both trades after the fee quote fix](docs/taira-mcp-rollout.json), the preserved block and the currently served release. The earlier [two-way trade receipts](docs/taira-mcp-both.json) remain available through `npm run verify:mcp:both`.

The [MCP quickstart](MCP.md) covers browser agents using WebMCP and bots using a local stdio server. Both offer the same five spot trading tools. Start with `npm run mcp:check` to see the verified network, required setup and pending transaction hash. Use `npm run mcp:check -- <hash>` to check a previous transaction without submitting anything. The command exits successfully only on global, state-resolved confirmation. Once configured, `npm run mcp:trade -- XOR USDT 1` runs a quote through the stdio client. Only `--execute` requests a swap.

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

Use Node.js 24 (`nvm use`) and `npm ci` to install the locked dependencies. Browser builds use the checked-in SDK. The Taira bot can verify transactions with the Rust helper or the official Iroha JavaScript native binding. See [MCP setup](MCP.md) for signer requirements.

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

Operator-produced deployment evidence remains ignored. The generated `src/generated/soraswapRegistry.ts` contains public contract metadata. The shared spot profile uses only the exact Taira DLMM pool and router records in `../soraswap/deployments/testnet/spot/`. Run `npm run prepare:taira-spot` to refresh that profile. A full application release requires separate deployment evidence for all modules through `npm run prepare:taira-registry`. The full gate checks those records with `npm run verify:registry:testnet`.

## Sibling verification

`npm run verify:siblings` refreshes and builds the neighboring dependencies, regenerates the testnet registry from exact deployment evidence, and runs Taira readiness checks:

- rebuild the pinned browser and Node SDK bundles
- build the CLI from the selected Iroha workspace
- compile the sibling `../soraswap` contracts
- refresh the generated frontend registry
- report current TAIRA readiness and deployment blockers

`npm run verify:contracts` compiles a fresh copy of the sibling contract sources with Iroha's `koto`. It checks the bytecode hashes, manifests, web bindings and unsigned draft targets without starting peers or using a signer.

`npm run verify:local` starts an isolated Nexus network on reserved loopback ports, deploys the contracts and runs the sibling smoke suite. It checks the local deployment records against the freshly compiled artifacts, verifies the isolated registry and runs the local doctor. It then submits `farms.farm.sync_slot` and checks the transaction hash and global pipeline finality. This advances local farm accounting. Finally it starts the stdio MCP server against the isolated registry, swaps one local XOR for USDT and verifies global finality and both account balances. The standalone `npm run verify:local:drafts` command submits the same transaction to an existing loopback network.

Both commands retain their private run directory under `../soraswap/tmp/soraswap-web-*`. The network runner uses the sibling's PID checks and the generated stop script to shut down only its own peers. The working frontend registry and sibling deployments stay unchanged. The local doctor and detached verifier resolve relative `SORASWAP_LOCALNET_DIR` paths under `SORASWAP_ROOT`, which defaults to the sibling contract project.

Use `IROHA_REPO=/path/to/clean/iroha npm run verify:local -- --pinned` to check the release against the SDK revision. Build the official native binding in that checkout first. The runner compares the installed and vendored SDKs, runs `verify:iroha-sdk`, checks the Git revision and clean working tree, and verifies the native checksum manifest and embedded revision.

Pinned verification builds `iroha3d`, `kagami`, `iroha`, `koto` and `account_literal_reencode` together using the checkout's lockfile and `target/debug` directory. It overrides external tool paths and checks the revisions reported by the node, Kagami and CLI before starting peers.

The [pinned Iroha revision](vendor/iroha-js/SOURCE.txt) includes the Kotodama test driver for grants on individual global balances. The sibling contract unit suite (`make dev-test`) and the web integration run use the same compiler.

The isolated runner creates a disposable treasury account in the network directory. Its owner grants the farm, referral and bridge contracts access to the specific balances required by bootstrap. Keep the run directory private because it contains local signer files.

Browser pairing requires HTTPS for Torii's native account inspection, including on localhost. The local HTTP doctor checks session creation, socket transport and cleanup. These checks do not exercise wallet approval.

Both doctors read the committed block height from the public `/v1/explorer/health` endpoint used by Options, DeFi and Launchpad. They check each configured swap token through the browser's Torii decoders. The alias resolver and asset definition must agree on the asset ID, and the definition must include a usable scale.

After artifact verification, the doctors read one bootstrapped DLMM position and one perps market. They decode each key from its record path and confirm that an exact lookup returns the same owner or asset. Invalid keys, empty maps and inconsistent lookups block readiness.

The doctors also check Torii's genesis, account network prefix, signing policy and Connect handshake. For each deployment they authenticate the artifact read, check the published manifest with the native SDK, verify the network, dataspace and hashes, read the parameterless `main` view and validate an unsigned draft with the browser's receipt checks. They serialize views and honor short retry delays on throttled reads. The doctors never sign or submit a transaction.
