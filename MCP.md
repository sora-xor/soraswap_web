# Trade spot on SoraSwap with an agent

Use **WebMCP** with a connected browser wallet, or run the **local MCP server** for a bot. Both use the deployed DLMM router directly through Torii. Agents choose a pair, an input amount and a slippage limit. They cannot supply a recipient, key, endpoint, contract or raw transaction.

## Shared Taira XOR/USDT

The public testnet uses `https://taira.sora.org`. Its SoraSwap test USDT has no monetary value. It has zero decimal places. A small order can round down to zero output. Fees use faucet XOR and can exceed the size of a test order.

The optional `taira` profile uses `~/.iroha/soraswap-taira/bot.client.toml` and `budget.json` in the same directory. Keep that directory at mode 0700 and files at 0600. Give additional bots their own funded Ed25519 identity and budget. Keep the deployment owner separate. The server never needs the owner key. Use the [generic setup](#connect-an-mcp-client) for custom paths.

```sh
npm run mcp:taira:access
npm run mcp:taira:trade -- XOR USDT 1 --preflight
npm run mcp:taira:trade -- USDT XOR 1 --preflight
```

The access check compares the live router, pool, pair and direct account grants. If a new trader lacks access, `npm run mcp:taira:access -- --show-missing` prints the exact missing permissions locally. The market operator grants the trader router-scoped `AssetOps`. The trader grants the router subject `CanTransferAsset` on each input balance it wants to use. These ledger permissions persist independently of the local budget. Never grant the trader pool administration.

Check `fundedWithFees`, `budgetSufficient`, `feeCapSufficient` and `blockers` in each preflight. A null fee-cap result means there is no separate cap. Each `required` balance includes principal and fee ceilings. `minimumNetReceived` subtracts the maximum fee in the output token from the protected output. Skip orders with a nonpositive value if the output balance must increase.

Set a finite allowance locally. The optional `--max-fee-xor` caps the sum of all network fee limits per order and rejects other fee assets. The server rechecks it before signing and reserving the order.

```sh
npm run mcp:taira:budget -- MAX_XOR [MAX_USDT] [--max-fee-xor FEE_CAP]
npm run mcp:taira:budget -- MAX_XOR [MAX_USDT] [--max-fee-xor FEE_CAP] --replace
```

Use the first form to create the file and the second to replace an existing allowance. Omitted USDT means zero. Use `0 --replace` to disable all spending. The initial maximum slippage is 50 basis points. Replacing limits preserves the last transaction hash, slippage policy and any existing per-swap cap unless a new cap is supplied. A pending order prevents replacement.

For a live testnet order, compile the matching contracts and choose a verifier as described below. Each `--execute` requests **one real testnet swap**. Check the first receipt and run a fresh reverse preflight before selling USDT.

```sh
SORASWAP_ALLOW_TESTNET_MUTATIONS=1 npm run mcp:taira:trade -- XOR USDT 1 --execute
SORASWAP_ALLOW_TESTNET_MUTATIONS=1 npm run mcp:taira:trade -- USDT XOR 1 --preflight
SORASWAP_ALLOW_TESTNET_MUTATIONS=1 npm run mcp:taira:trade -- USDT XOR 1 --execute
```

To connect an external agent, use the stdio configuration below and add `"env": {"SORASWAP_MCP_PROFILE": "taira"}` beside `"args"`. Add `"SORASWAP_ALLOW_TESTNET_MUTATIONS": "1"` inside that object only to allow spending. The equivalent interactive server command is `npm run --silent mcp:taira`. The profile rejects custom client and budget overrides. Plain `npm run mcp` never discovers credentials in your home directory.

For operators, `npm run prepare:taira-spot` regenerates the two-contract registry from the matching deployment receipts and manifests under `../soraswap/deployments/testnet/spot/`. Keep the pool and its dependent router together. `npm run doctor:taira-spot` verifies this evidence, checks both directions' grants, and runs a read-only 1 XOR preflight. It can return a valid preview with the spending switch off or a spent budget. The full application release gate remains `npm run verify:taira-release`.

## Connect an MCP client

Use Node.js 24 and run `npm ci` in this checkout. Add this entry to the client's MCP settings, replacing the path with the absolute path to this repo.

```json
{
  "mcpServers": {
    "soraswap": {
      "command": "node",
      "args": ["/absolute/path/to/soraswap_web/scripts/soraswap-mcp.mjs"]
    }
  }
}
```

The server runs over stdin and stdout. It opens no port. To start it from the repo use `npm run --silent mcp`. For a one-time diagnostic use `npm run mcp:check`. It prints the same result as `soraswap_status` and exits nonzero when swaps are disabled. It never asks for a signature.

With no credentials, the server supports discovery, readiness and public transaction lookup on the verified Taira network. For signed views supply the dedicated client file described below. Trading requires a separate budget.

## Try it

Ask your agent to **check SoraSwap readiness and show the live pair and balances. Quote selling 1.25 of the base token with at most 0.5% slippage. Stop after the quote.**

| Tool | Arguments | Result |
| --- | --- | --- |
| `soraswap_status` | `{}` | Check `canQuote`, `canSwap`, `blockers`, network, signing mode and unresolved hash. |
| `soraswap_market` | `{}` | Live base and quote symbols, IDs, scales, pool fee in pips and spendable signer balances. |
| `soraswap_quote` | `{"pay":"XOR","receive":"USDT","amountIn":"1.25","slippageBps":50,"estimateFees":true}` | Expected output, protected minimum, funding check, `quoteId` and expiry in Unix milliseconds. Use the actual symbols from the market. The optional `estimateFees` flag adds a fee preview. |
| `soraswap_swap` | `{"quoteId":"<returned UUID>"}` | Requests execution once. Returns the hash, outcome and quoted fee ceilings when dispatched. |
| `soraswap_transaction` | `{"hash":"<64 lowercase hex characters>"}` | Global ledger outcome and block height when available. |

Use decimal strings in token units. Omit `slippageBps` for 50 basis points or the configured maximum if lower. Rounding favors the quoted minimum. A quote lasts up to two minutes and stays in the originating process or page. Only the 32 newest quotes are retained. Changing the wallet or network invalidates browser quotes. The `funded` flag covers the input amount alone.

Set `estimateFees` to `true` to simulate the exact swap and prepare an unsigned Torii draft. This works without a bot budget or the Taira mutation switch. A wallet may ask to authenticate Torii requests. The preview never requests a transaction signature, reserves funds or submits a trade.

- `gasLimit` and `feeLimits` show the draft's gas limit and maximum charges by asset and fee component.
- `balanceChecks` shows each debit asset's current balance and `required` amount in token units. This adds the principal and all maximum fees for that asset. `fundedWithFees` requires every debit to be covered before any swap proceeds arrive.
- `budgetSufficient` checks the bot's remaining allowance for the same amounts. It is false without a bot budget and null for browser wallets. Resolve any `blockers` and request a new quote before proceeding. Execution always prepares a fresh draft and fees may change.

**Only `succeeded` confirms execution.** A pending, missing or interrupted response can still result in a completed trade. Check `pendingHash` and `lastHash` with `soraswap_status`, then call `soraswap_transaction`. Never place a new order to retry a status check. Save returned hashes in your own trading log.

## Verify one trade

Start with a quote. These commands use the same local stdio server as other agents. They read the client and budget settings from your shell. Use the pair returned by `soraswap_market`.

```sh
npm run mcp:check
npm run mcp:trade -- XOR USDT 1
npm run mcp:trade -- XOR USDT 1 --preflight
```

The default command checks the price. Add `--preflight` for the unsigned fee and balance checks. A quote-only setup can run both commands even when `mcp:check` reports that swaps are disabled. Use `--preflight` and `--execute` separately.

For a dedicated account on Taira or a local network, the following command **places one order**. The amount is in whole token units. Use the account exclusively for this test while the order is pending.

```sh
npm run mcp:trade -- XOR USDT 1 --execute
```

The command gets a fresh quote, dispatches once, prints the hash and polls `soraswap_transaction`. It requires global `Applied` at a positive height, the same account and market, an input debit within the principal plus fee ceilings and an output balance change consistent with the protected minimum and fee ceiling. It reports both balance snapshots and net changes in token units. When receiving XOR, a small trade can have a negative `netReceived` after network charges. If any check fails after dispatch, reconcile the hash before placing another order.

For a self-contained acceptance run, `npm run verify:local` provisions a fresh local network, deploys and seeds the contracts and performs this trade with an isolated budget and registry. The unit suite uses a loopback Torii fixture and a verifier fixture. Its result alone cannot establish a ledger fill.

## Verify the shared market

### After the fee quote rollout

Run `npm run --silent verify:mcp:rollout` without credentials. The [rollout receipts](docs/taira-mcp-rollout.json) cover the shared XOR and SoraSwap test USDT pool. The audit checks the retained hash of block 2219, the deployment and fee parameter receipts, both swaps and router records 5 and 6. It compares the public node’s current Git commit to the recorded release. A later upgrade can change `rollout.currentBuildMatches` to `false` while earlier receipts remain valid.

All four validators ran `6819a63853fa7112b7cb29ce648b1d138ef0d6dc` when checked. They retained the same ledger and fee rates. The unsigned reference transfer with empty fee limits quoted 0.100547395 XOR before the upgrade and 0.1 XOR after it. A separate unsigned case where the fee limit changes the payload size previously returned HTTP 503. It now quotes a 0.1036493 XOR cap for a calculated charge of 0.103466835 XOR. The before and after quote samples are local observations. No reference transfers were submitted.

| Block | Sold | Router output | Network fee | Net output |
| --- | --- | --- | --- | --- |
| 2220 | 1 XOR | 1 USDT | 0.401087748 XOR | 1 USDT |
| 2221 | 1 USDT | 0.9920398 XOR | 0.403146819 XOR | 0.588892981 XOR |

The bot used the stdio MCP server with the native Iroha JS verifier. Both trades passed preflight and settled within the 0.45 XOR per-swap fee cap. The operator returned both local spending limits to zero.

### Initial fee activation

The [shared receipt](docs/taira-shared-spot.json) records a stdio MCP trade from a separate faucet-funded bot. The pool started with 1,000 XOR and 1,000 test USDT in bin 1. A 5,000 ppm bin step sets the initial price at 1.005 USDT per XOR. With the 3,000 ppm pool fee, selling 1 XOR cleared the whole-unit minimum of 1 USDT.

At block 2210, the original transaction paid 197.80995 XOR because 3,956,199 gas cost 0.00005 XOR each. Block 2211 activated work and storage pricing on Taira. One transfer equivalent unit (TEU) costs 0.1 XOR. The reference is a 1,000 XOR transfer with one Ed25519 signer, no nonce, an exact 0.1 XOR fee limit, 180 gas and 548 billed bytes.

```text
fee in nano-XOR = 51 × gas used + 182465 × metered bytes
```

The ledger bills the canonical payload frame and authority witness. Encoded quantities, charge limits and optional fields affect size. A live 1 XOR transfer quote used 550 bytes and cost 0.10036493 XOR. Including a nonce brought that to 555 bytes and 0.101277255 XOR. Contract state operations contribute to gas. A fee ceiling uses the signed gas limit. Settlement uses the work performed. The pool fee is already reflected in the router output.

The [two-way MCP receipts](docs/taira-mcp-both.json) used one bot, a 1.9 XOR and 1 USDT budget and a 0.45 XOR network fee cap per swap. The bot's remaining allowance was disabled after confirmation.

| Block | Sold | Router output | TEU | Network fee | Net output |
| --- | --- | --- | --- | --- | --- |
| 2212 | 1 XOR | 1 USDT | 4.01072754 | 0.401072754 XOR | 1 USDT |
| 2213 | 1 USDT | 0.9920398 XOR | 4.03094493 | 0.403094493 XOR | 0.588945307 XOR |

Run `npm run verify:mcp:both` without a signer to check the deployment, fee update and swap receipts, both router invocations, trader identity and records 2 and 3. The audit reconciles the local balance snapshots and signed ceilings against the router outputs and fee formula. The recorded gas usage is derived from the fee debits and metered bytes. `npm run verify:mcp:spot` checks the original deployment and trade history.

Bots can run `npm run --silent verify:mcp:both` and read `swaps[].networkFee` from the JSON result. The decimal strings `workXor` and `storageXor` sum to `totalXor`. The same cost appears in `totalTeu`. The signed maximum is `ceilingXor`.

## Recheck the isolated Taira swap

The [test receipt](docs/taira-mcp-swap.json) records one swap at block 2190. An MCP SDK client connected to the SoraSwap server in memory. A disposable faucet account sold 1 test XOR and received 0.997 TESTQUOTE. The account paid another 197.84775 test XOR in network charges. We confirmed the order in the router history and reconciled both token balances.

Run `npm run verify:mcp:taira` to check every recorded hash and block height through the stdio server without a signer. For a single receipt, run `npm run mcp:check -- <hash>`. Both commands are read-only. Receipt verification checks ledger finality. The recorded balances and router history came from the original authenticated session.

This run used a dedicated namespace and an isolated asset catalog. Its test key was discarded.

## Taira prerequisites

- Use a registered, funded, single-key Ed25519 bot account. Direct bot requests use the controller key. A wallet with a separate registered off-chain signing key should use Connect, which signs the generation-bound request.
- The current deployment must contain the pool and router. The configured pair needs active aliases, funded liquidity and matching router bytecode. Use `npm run doctor:taira-spot` for the shared pair or `npm run doctor:testnet` for the full application. After a network reset an authorized operator needs to bootstrap assets and deploy the contracts before regenerating the web registry.
- Check `CanUseContractPermission` for `AssetOps` on the router and the router subject's `CanTransferAsset` grant for the exact input balance of the bot. The deployment account's grants do not carry over to a separate trader. These grants are independent of the bot budget.
- Build the pool before the router and deploy the pair together. The router embeds the pool code hash. After changing the pool, an older router can return a nested permission error even if both contracts initialize. Verify the deployed addresses and artifacts before changing grants.
- The status flags report local configuration and deployment binding. The market and quote tools require authenticated Torii reads. Execution also requires successful contract simulation, current funds and permission checks.

## Browser agents

For local testing, use `npm run dev` or `npm run preview` on `http://127.0.0.1:3000`. Taira explicitly allows that origin. Open SoraSwap at the top level in a secure browser context with [WebMCP](https://developer.chrome.com/docs/modern-web-guidance/guides/webmcp/agentic-javascript-tools) enabled. Connect a wallet with both Torii authorization and transaction signing. A compatible browser discovers all five tools on the page. Contract views and simulations may prompt for authenticated requests. The app shows the exact trade, minimum, fees and account for review before requesting the wallet transaction signature. Cancelling ends that attempt. Browsers without WebMCP keep the ordinary trading UI.

## Local bot setup

1. **Verify the deployment.** Use `npm run prepare:taira-registry` with current deployment evidence from the contracts repo or `npm run sync:registry:local` for an existing local deployment. Restart the server after changing the registry. Stale evidence and a different block-1 NetworkId block contract operations. A successful connection to Torii alone does not prove deployment.
2. **Enable quotes.** Set `SORASWAP_MCP_CLIENT_CONFIG` to a dedicated, funded Ed25519 Iroha client TOML. Use the [canonical client settings](README.md#commands). The URL must be a bare HTTPS origin or a loopback origin for development. The signer, network and account prefix must match Torii. Keep client and budget files outside the checkout, owned by you with mode `0600`. Use a separate private key file with the same permissions. Never put keys in MCP arguments or chat.
3. **Enable execution only when wanted.** Build the native verifier from the matching SoraSwap and Iroha checkouts. The verifier reconstructs the complete transaction from the local artifact before signing.

```sh
bash ../soraswap/tools/contract_deploy/build.sh /absolute/path/to/iroha
```

The default helper is `target/debug/soraswap-contract-deploy` under Iroha. Use `SORASWAP_CONTRACT_DEPLOY_BIN` for a separate installation. The `taira` profile includes the exact router deployed at block 2200 and its [manifest](scripts/taira-market/dlmm_router.manifest.json). Both verifiers check the artifact SHA-256, code hash, ABI and argument schema before use. Leave `SORASWAP_ROOT` unset to use that pinned copy. An explicit override must match the deployment.

For other profiles, run `npm run compile:soraswap` to produce `artifacts/compiled/dlmm/dlmm_router.to` under SoraSwap. Set `SORASWAP_ROOT` or `IROHA_REPO` to use other checkout paths.

For the pinned shared Taira router, a host with a trusted Iroha checkout and a built native JavaScript SDK can use the SDK verifier. Set these variables in the MCP host or shell before starting the bot.

```sh
export IROHA_REPO=/absolute/path/to/iroha
export SORASWAP_MCP_VERIFIER=iroha-js
```

Use the `taira` profile and leave `SORASWAP_CONTRACT_DEPLOY_BIN` unset. The verifier checks the local compiled artifact against the shared deployment SHA-256, code hash, ABI and argument schema. It builds the canonical transaction locally, then compares the entire unsigned payload and signing digest. A mismatch stops signing. The SDK checks its native module when the process starts.

4. **Authorize a finite budget.** Use the exact `authority` and `networkId` from status and asset IDs from the market and fee preview. Create a private JSON file using this template. Include a separate entry for each permitted input and fee asset. Set each amount to a decimal string for the maximum you authorize across all trades.

Use a fresh preview to choose limits. The optional `maxFeesPerSwap` map uses the same exact asset IDs as `remaining`. A missing asset in this map cannot be used to pay fees.

```json
{
  "authority": "<dedicated account ID>",
  "networkId": "<verified network ID>",
  "maxSlippageBps": 50,
  "maxFeesPerSwap": { "<fee asset definition ID>": "<per-order decimal limit>" },
  "remaining": {
    "<exact asset definition ID>": "<authorized decimal amount>"
  }
}
```

5. Add the following `env` object beside `command` and `args` in the MCP settings and restart the client. Include the testnet switch only to authorize Taira submissions. Omit the budget and switch for quote-only operation.

```json
{
  "SORASWAP_MCP_CLIENT_CONFIG": "/private/path/bot.client.toml",
  "SORASWAP_MCP_BUDGET": "/private/path/soraswap-budget.json",
  "SORASWAP_ALLOW_TESTNET_MUTATIONS": "1"
}
```

The bot can trade without an interactive prompt within this authorization. Use one budget file per signer across hosts and prevent the agent from editing it or accessing the key through other tools. The server deducts principal and quoted fee ceilings before sending and saves the pending hash across restarts. It never credits proceeds or refunds unused fees or failed trades automatically. A pending hash blocks further trades until a terminal global result. If the process crashes while writing and leaves a `.lock` file, stop all writers, inspect the budget and lock, and reconcile any hashes with the ledger before restoring access.
