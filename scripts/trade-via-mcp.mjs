// Run a single order through the same stdio interface available to external agents.
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { canonicalizeQuantity, quantityToScaledInteger, scaledIntegerToQuantity } from '../src/services/amounts.ts';
import taira from '../src/data/taira.json' with { type: 'json' };

const units = value => quantityToScaledInteger(value, 28, 'Quantity', { allowZero: true });
const amount = value => scaledIntegerToQuantity(value, 28);
const hashPattern = /^[0-9a-f]{64}$/u;

// This stdio client uses the locally configured single-key Ed25519 bot.
function feeReport({ gasLimit, meteredBytes, feeLimits }, label) {
  if (!Number.isSafeInteger(gasLimit) || gasLimit <= 0 || !Number.isSafeInteger(meteredBytes) ||
      meteredBytes <= 0 || !Array.isArray(feeLimits)) {
    throw new Error(`Incomplete ${label}.`);
  }
  return { gasLimit, meteredBytes, feeLimits };
}

function pair(market, status, order) {
  if (market.networkId !== status.networkId || market.authority !== status.authority) {
    throw new Error('Market identity changed.');
  }
  const assets = [market.base, market.quote];
  const input = assets.find(asset => asset.token === order.pay);
  const output = assets.find(asset => asset.token === order.receive);
  if (!input || !output || input.id === output.id) {
    throw new Error(`Use the deployed pair ${market.base.token}/${market.quote.token} in either direction.`);
  }
  return { input, output };
}

export async function tradeViaMcp(client, order, { execute = false, preflight = false, wait = sleep, report = () => {} } = {}) {
  if (execute && preflight) throw new Error('Choose either --preflight or --execute.');
  async function call(name, args = {}) {
    const request = () => client.callTool({ name, arguments: args }, { timeout: 120_000 });
    let result = await request();
    // Only repeat a known read after the server reports a transport failure.
    // A failed swap response can hide a successful submission.
    if (['soraswap_market', 'soraswap_quote', 'soraswap_transaction'].includes(name) &&
        result.structuredContent?.error === 'fetch failed') {
      await wait(750);
      result = await request();
    }
    const data = result.structuredContent;
    if (result.isError || !data || data.error) throw new Error(data?.error || `${name} failed.`);
    return data;
  }

  const status = await call('soraswap_status');
  if (!status.canQuote || (execute && !status.canSwap)) {
    throw new Error(status.blockers.join(' ') || 'Server is unavailable.');
  }
  if (execute && !(status.environment === 'local' ||
      (status.environment === 'testnet' && status.networkId === taira.networkId))) {
    throw new Error('This verification command only trades on local networks or Taira.');
  }
  const before = pair(await call('soraswap_market'), status, order);
  const amountIn = canonicalizeQuantity(order.amountIn, before.input.scale, 'Input');
  const quote = await call('soraswap_quote', preflight ? { ...order, estimateFees: true } : order);
  if (quote.networkId !== status.networkId || quote.authority !== status.authority ||
      quote.payAssetId !== before.input.id || quote.receiveAssetId !== before.output.id ||
      quote.pay !== order.pay || quote.receive !== order.receive || quote.amountIn !== amountIn ||
      quote.slippageBps !== (order.slippageBps ?? Math.min(50, status.maxSlippageBps)) ||
      !(units(quote.minimumOut) > 0n && units(quote.expectedOut) >= units(quote.minimumOut)) ||
      !quote.quoteId || !(quote.expiresAtMs > Date.now())) throw new Error('Quote does not match the requested trade.');
  const terms = {
    networkId: status.networkId, pay: quote.pay, receive: quote.receive, amountIn,
    expectedOut: quote.expectedOut, minimumOut: quote.minimumOut, slippageBps: quote.slippageBps,
    funded: quote.funded
  };
  if (preflight) {
    const { balanceChecks, fundedWithFees, budgetSufficient, blockers } = quote;
    if (!Array.isArray(balanceChecks) || !balanceChecks.length || typeof fundedWithFees !== 'boolean' ||
        !(budgetSufficient === null || typeof budgetSufficient === 'boolean') || !Array.isArray(blockers)) {
      throw new Error('Incomplete fee preview.');
    }
    return { ...terms, outcome: 'preflight', minimumNetReceived: quote.minimumNetReceived,
      ...feeReport(quote, 'fee preview'), balanceChecks, fundedWithFees, budgetSufficient,
      maxFeesPerSwap: quote.maxFeesPerSwap, feeCapSufficient: quote.feeCapSufficient, blockers };
  }
  if (!execute) return { ...terms, outcome: 'quote_only' };
  if (!quote.funded) throw new Error('Insufficient input balance.');

  // Once swap has been called, never send another swap, even after a transport error.
  let hash;
  try {
    const swap = await call('soraswap_swap', { quoteId: quote.quoteId });
    if (!hashPattern.test(swap.hash)) throw new Error('Missing transaction hash.');
    hash = swap.hash;
    report({ hash, outcome: swap.outcome });
    if (swap.outcome === 'failed') throw new Error('The ledger rejected or expired the trade.');
    for (let n = 0; n < 60; n++) {
      if (n) await wait(2000);
      const receipt = await call('soraswap_transaction', { hash });
      if (receipt.hash !== hash) throw new Error('Transaction hash mismatch.');
      if (receipt.outcome === 'pending') continue;
      if (receipt.outcome !== 'succeeded' || !Number.isSafeInteger(receipt.blockHeight) || receipt.blockHeight <= 0 ||
          (swap.outcome === 'succeeded' && swap.blockHeight !== receipt.blockHeight)) {
        throw new Error('Trade did not reach a consistent global Applied state.');
      }
      const fees = feeReport(swap, 'submitted fee report');
      const limit = id => fees.feeLimits.reduce((sum, fee) =>
        fee.asset_definition_id === id ? sum + units(fee.max_amount) : sum, 0n);
      // Account reads may trail the confirmed block. Only retry reads.
      for (let i = 0; i < 5; i++) {
        if (i) await wait(1000);
        const after = pair(await call('soraswap_market'), status, order);
        for (const side of ['input', 'output']) {
          if (before[side].id !== after[side].id || before[side].scale !== after[side].scale ||
              before[side].scope !== after[side].scope) throw new Error('Market changed during execution.');
        }
        const debit = units(before.input.balance) - units(after.input.balance);
        const credit = units(after.output.balance) - units(before.output.balance);
        // On USDT -> XOR the network can charge more XOR than a small
        // swap returns. The protected minimum applies before network fees.
        if (debit >= units(amountIn) && debit <= units(amountIn) + limit(before.input.id) &&
            credit + limit(before.output.id) >= units(quote.minimumOut)) {
          const balances = ({ input, output }) => ({ [input.token]: input.balance, [output.token]: output.balance });
          return { ...terms, hash, blockHeight: receipt.blockHeight, outcome: 'succeeded',
            netDebited: amount(debit), netReceived: credit < 0n ? '-' + amount(-credit) : amount(credit),
            balances: { before: balances(before), after: balances(after) }, ...fees };
        }
      }
      throw new Error('Applied, but the balance changes could not be reconciled.');
    }
    throw new Error('Confirmation timed out.');
  } catch (error) {
    throw new Error(`${error.message} Check ${hash || 'pendingHash and lastHash in soraswap_status'} before trading again. Do not resubmit.`);
  }
}

async function main() {
  const [pay, receive, amountIn, ...flags] = process.argv.slice(2);
  if (!amountIn || flags.length > 1 || (flags.length && !['--preflight', '--execute'].includes(flags[0]))) {
    throw new Error('Usage: npm run mcp:trade -- PAY RECEIVE AMOUNT [--preflight | --execute]');
  }
  const client = new Client({ name: 'soraswap-trade', version: '1.0.0' });
  const keys = ['SORASWAP_MCP_PROFILE', 'SORASWAP_MCP_CLIENT_CONFIG', 'SORASWAP_MCP_BUDGET', 'SORASWAP_CONTRACT_DEPLOY_BIN',
    'SORASWAP_ROOT', 'SORASWAP_ALLOW_TESTNET_MUTATIONS', 'SORASWAP_MCP_VERIFIER', 'IROHA_REPO', 'IROHA_JS_NATIVE_DIR'];
  const transport = new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL('./soraswap-mcp.mjs', import.meta.url))],
    env: Object.fromEntries(keys.filter(key => process.env[key]).map(key => [key, process.env[key]]))
  });
  try {
    // A local SDK build validates the provenance of its native module on
    // startup. Allow that check to finish before requesting a short-lived quote.
    await client.connect(transport, { timeout: 180_000 });
    const result = await tradeViaMcp(client, { pay, receive, amountIn }, {
      execute: flags[0] === '--execute',
      preflight: flags[0] === '--preflight',
      report: receipt => console.error(JSON.stringify(receipt))
    });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await client.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
