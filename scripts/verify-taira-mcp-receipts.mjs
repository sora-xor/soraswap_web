// Read-only audit of a completed test. Never bootstrap, sign or replay an order.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { tsImport } from 'tsx/esm/api';
import { requireCanonicalHashLiteral, requireLowerHashHex } from './deployment-record.mjs';
import { loadBrowserProbes } from './readiness-probes.mjs';
import taira from '../src/data/taira.json' with { type: 'json' };

const origin = 'https://taira.sora.org';
const xor = '6TEAJqbb8oEPmLncoNiMRbLEK6tw';
const usdt = '7Dsw1EgqCsPmv9HpEztf26xEL2qo';
const positive = value => Number.isSafeInteger(value) && value > 0;
const gitCommit = value => typeof value === 'string' && /^[0-9a-f]{40}$/u.test(value) && value !== '0'.repeat(40);

function verifySpotRegistry(evidence, registry, receipts, swaps) {
  if (registry?.status !== 'ready' || registry.sourceEnv !== 'testnet' || registry.networkId !== taira.networkId ||
      registry.sourceRoot !== '../soraswap/deployments/testnet/spot' || registry.contracts.length !== 2 ||
      evidence.baseAsset !== xor || evidence.quoteAsset !== usdt || evidence.quoteAlias !== 'usdt#soraswap.universal') {
    throw new Error('Expected the shared Taira XOR/USDT spot registry and assets.');
  }
  const commits = new Set(swaps.map(({ trade }) => trade.hash));
  for (const role of ['pool', 'router']) {
    const recorded = evidence[role];
    const deployed = registry.contracts.find(item => item.contractKey === `dlmm.dlmm_${role}`);
    if (!deployed || deployed.chainDiscriminant !== taira.accountPrefix ||
        deployed.dataspaceAlias !== 'universal' || deployed.dataspaceId !== '0' ||
        deployed.contractAlias !== `dlmm_${role}::dlmm.universal` || deployed.contractAlias !== recorded.contractAlias ||
        deployed.contractAddress !== recorded.contractAddress || deployed.codeHashHex !== recorded.codeHash ||
        deployed.abiHashHex !== recorded.abiHash || (role === 'pool'
          ? !deployed.entrypoints.views.includes('pool_config')
          : !deployed.entrypoints.views.includes('quote_direct') || !deployed.entrypoints.calls.includes('route_swap'))) {
      throw new Error(`Shared ${role} evidence differs from the generated Taira registry.`);
    }
    if (commits.has(recorded.commitHash) || !receipts.has(recorded.commitHash) ||
        receipts.get(recorded.commitHash) !== recorded.commitBlock || recorded.commitBlock > swaps[0].trade.blockHeight) {
      throw new Error(`Missing or inconsistent ${role} deployment receipt.`);
    }
    commits.add(recorded.commitHash);
  }
}

async function verifyAmounts({ trade, balances, routerHistory: history }) {
  const { quantityToScaledInteger } = await tsImport('../src/services/amounts.ts', import.meta.url);
  const units = (amount, allowZero = false) => quantityToScaledInteger(amount, 28, 'Receipt amount', { allowZero });
  const { pay, receive } = trade;
  if (!((pay === 'XOR' && receive === 'USDT') || (pay === 'USDT' && receive === 'XOR')) ||
      trade.feeAsset !== 'XOR' || trade.funded !== true || !positive(history.record) || history.signerMatched !== true ||
      history.height !== String(trade.blockHeight) || history.amountIn !== trade.amountIn || history.minOut !== trade.minimumOut ||
      !Number.isInteger(trade.slippageBps) || trade.slippageBps < 0 || trade.slippageBps >= 10_000) {
    throw new Error('Shared trade terms and router history disagree.');
  }
  const fee = units(trade.feeDebited, true);
  const debit = units(trade.netDebited);
  const credit = receive === 'XOR' && trade.netReceived.startsWith('-')
    ? -units(trade.netReceived.slice(1)) : units(trade.netReceived, receive === 'XOR');
  const minimum = units(trade.minimumOut);
  const expected = units(trade.expectedOut);
  const change = token => units(balances.after[token], true) - units(balances.before[token], true);
  if (minimum > expected || minimum * 10_000n < expected * BigInt(10_000 - trade.slippageBps) ||
      units(history.amountOut) < minimum || change(pay) !== -debit || change(receive) !== credit ||
      debit !== units(trade.amountIn) + (pay === 'XOR' ? fee : 0n) ||
      credit + (receive === 'XOR' ? fee : 0n) !== units(history.amountOut)) {
    throw new Error('Shared swap balances, output, slippage or fee do not reconcile.');
  }
}

// The balance snapshots and fee quotes are local attestations. Check them
// against one another separately from the public invocation and router state.
async function verifyRound({ swaps, feePolicy, reference, maxFeePerSwapXor, budget }) {
  const [forward, reverse] = swaps;
  if (forward.trade.pay !== 'XOR' || reverse.trade.pay !== 'USDT' ||
      forward.trade.traderDigest !== reverse.trade.traderDigest ||
      forward.trade.blockHeight >= reverse.trade.blockHeight ||
      forward.routerHistory.record + 1 !== reverse.routerHistory.record ||
      forward.routerHistory.amountOut !== reverse.trade.amountIn) {
    throw new Error('Expected consecutive forward and reverse swaps by the same bot, returning the full USDT output.');
  }

  const { quantityToScaledInteger, scaledIntegerToQuantity } = await tsImport('../src/services/amounts.ts', import.meta.url);
  const units = (amount, token = 'XOR', allowZero = false) =>
    quantityToScaledInteger(amount, token === 'XOR' ? 9 : 0, token, { allowZero });
  if (typeof feePolicy?.perGasUnitFee !== 'string' || typeof feePolicy.perByteFee !== 'string' ||
      Object.keys(feePolicy).length !== 2) {
    throw new Error('Expected an XOR fee policy with only perGasUnitFee and perByteFee.');
  }
  const gasPrice = units(feePolicy.perGasUnitFee);
  const bytePrice = units(feePolicy.perByteFee);
  if (!positive(reference?.gas) || !positive(reference?.meteredBytes) || reference.xorPerTeu !== '0.1' ||
      BigInt(reference.gas) * gasPrice + BigInt(reference.meteredBytes) * bytePrice !== units(reference.xorPerTeu)) {
    throw new Error('The reference transfer gas and storage rates must price one TEU at 0.1 XOR.');
  }
  const swapCap = units(maxFeePerSwapXor);
  function feeLimit(limits) {
    if (!Array.isArray(limits) || limits.length !== 1 || limits[0]?.asset_definition_id !== xor ||
        limits[0].kind?.kind !== 'nexus' || limits[0].kind.value !== null) {
      throw new Error('Expected one Nexus fee ceiling in XOR.');
    }
    return units(limits[0].max_amount);
  }
  const required = { XOR: 0n, USDT: 0n };
  const fees = [];
  for (const { trade, balances, preflightFeeCeilings, preflightGasLimit, gasLimit, meteredBytes, gasUsed } of swaps) {
    const principal = units(trade.amountIn, trade.pay);
    const maximum = feeLimit(trade.feeLimits);
    const preflight = feeLimit(preflightFeeCeilings);
    if (maximum > swapCap) throw new Error('Signed ceiling exceeds the per-swap network fee cap.');
    if (!positive(meteredBytes) || !positive(gasLimit) || !positive(preflightGasLimit)) {
      throw new Error('Expected positive metered bytes and gas limits for each swap.');
    }
    // Each amount and rate is an integer count of 10^-9 XOR units. A
    // contract invocation pays for metered bytes and execution gas only.
    const storage = BigInt(meteredBytes) * bytePrice;
    const work = units(trade.feeDebited) - storage;
    if (maximum !== storage + BigInt(gasLimit) * gasPrice ||
        preflight !== storage + BigInt(preflightGasLimit) * gasPrice || maximum !== preflight ||
        work <= 0n || work > maximum - storage || work % gasPrice !== 0n ||
        (gasUsed !== undefined && (!positive(gasUsed) || work !== BigInt(gasUsed) * gasPrice))) {
      throw new Error('Swap gas, metered bytes, network fee or preflight ceiling is inconsistent.');
    }
    const needed = maximum + (trade.pay === 'XOR' ? principal : 0n);
    if (units(balances.before.XOR, 'XOR', true) < needed) {
      throw new Error('Pre-trade XOR balance cannot cover principal and fee ceiling.');
    }
    required[trade.pay] += principal;
    required.XOR += maximum;
    // The checked reference is 0.1 XOR per TEU, so one nano-XOR
    // represents 10^-8 TEU. Keep the full precision in both units.
    fees.push({
      workXor: scaledIntegerToQuantity(work, 9),
      storageXor: scaledIntegerToQuantity(storage, 9),
      totalXor: scaledIntegerToQuantity(work + storage, 9),
      totalTeu: scaledIntegerToQuantity(work + storage, 8),
      ceilingXor: scaledIntegerToQuantity(maximum, 9)
    });
  }
  for (const token of ['XOR', 'USDT']) {
    if (units(forward.balances.after[token], token, true) !== units(reverse.balances.before[token], token, true)) {
      throw new Error('The two swaps do not share the same intermediate balances.');
    }
    if (budget !== undefined && units(budget[token], token, true) < required[token]) {
      throw new Error('Round budget cannot cover both principals and fee ceilings.');
    }
  }
  return fees;
}

function validateRollout({ rollout, feeUpdate, pool, router, swaps }) {
  if (!gitCommit(rollout?.commit) || !gitCommit(rollout.predecessor) || rollout.commit === rollout.predecessor) {
    throw new Error('Expected distinct full Git commits for the Taira rollout and its predecessor.');
  }
  if (!positive(rollout.preservedHeight) ||
      rollout.preservedHeight < Math.max(feeUpdate.block, pool.commitBlock, router.commitBlock) ||
      rollout.preservedHeight >= swaps[0].trade.blockHeight) {
    throw new Error('The preserved block must include the deployment and fee update and precede both trades.');
  }
  requireCanonicalHashLiteral(rollout.preservedHash, 'Preserved block hash');
  // Historical draft quotes are local observations. Neither the explorer
  // nor today's node status can reproduce a previous build's quote.
  if (rollout.referenceQuoteBeforeXor !== '0.100547395' || rollout.referenceQuoteAfterXor !== '0.1') {
    throw new Error('Expected the recorded reference quote to change from 0.100547395 to 0.1 XOR.');
  }
}

async function verifyRollout(rollout, readJson) {
  const { commit, predecessor, preservedHeight, preservedHash, referenceQuoteBeforeXor, referenceQuoteAfterXor } = rollout;
  const block = await readJson(new URL(`/v1/explorer/blocks/${preservedHeight}`, origin));
  if (block.height !== preservedHeight || block.hash !== preservedHash) {
    throw new Error('Taira block height or hash differs from the preserved block.');
  }
  const currentCommit = (await readJson(new URL('/status', origin))).build?.git_commit_sha;
  if (!gitCommit(currentCommit)) throw new Error('Taira status did not return a full build Git commit.');
  // A later upgrade can change /status without changing any historical receipt.
  return {
    commit, predecessor, preservedHeight, preservedHash, referenceQuoteBeforeXor, referenceQuoteAfterXor,
    currentCommit, currentBuildMatches: currentCommit === commit
  };
}

async function verifyFeeUpdate({ hash, block, instructionSha256 }, readJson) {
  const instruction = await readJson(new URL(`/v1/explorer/instructions/${hash}/0`, origin));
  const box = instruction.box;
  if (instruction.kind !== 'SetParameter' || instruction.index !== 0 || instruction.block !== block ||
      instruction.transaction_status !== 'Committed' || box?.wire_id !== 'iroha.set_parameter' ||
      requireCanonicalHashLiteral(instruction.transaction_hash, 'Fee update hash') !== hash ||
      box.framed_sha256 !== instructionSha256 || typeof box.instruction !== 'string' ||
      createHash('sha256').update(Buffer.from(box.instruction, 'base64')).digest('hex') !== instructionSha256) {
    throw new Error('The recorded fee update differs from the committed Taira parameter instruction.');
  }
}

async function verifyOnChain({ trade, routerHistory: history }, { pool, router }, readJson) {
  const { validateContractStateResponse } = await loadBrowserProbes();

  // Public state queries resolve a contract alias and return both its name and
  // the address used to read the selected records in a single response.
  async function state(contract, expected) {
    const paths = Object.keys(expected);
    const url = new URL('/v1/contracts/state', origin);
    url.search = new URLSearchParams({
      contract_alias: contract.contractAlias, paths: paths.join(','), include_value: 'false', decode: 'json'
    });
    const { contract_alias, ...result } = await readJson(url);
    if (contract_alias !== contract.contractAlias) throw new Error('Torii returned a different contract alias.');
    const { entries } = validateContractStateResponse(result, {
      contract_address: contract.contractAddress, paths, include_value: false, decode: 'json'
    }, contract);
    for (const entry of entries) {
      if (!entry.found || entry.value_json !== expected[entry.path]) {
        throw new Error(`On-chain ${contract_alias} state differs at ${entry.path}.`);
      }
    }
  }

  // A successful hash alone cannot establish what that transaction called.
  const detail = await readJson(new URL(`/v1/explorer/transactions/${trade.hash}`, origin));
  const call = detail.executable_payload;
  if (requireCanonicalHashLiteral(detail.hash, 'Explorer hash') !== trade.hash ||
      detail.block !== trade.blockHeight || detail.status !== 'Committed' || detail.executable !== 'ContractCall' ||
      call?.contract_address !== router.contractAddress || call.entrypoint !== 'route_swap' ||
      requireCanonicalHashLiteral(call.expected_code_hash, 'Router code hash') !== router.codeHash) {
    throw new Error('The recorded transaction is not the expected shared router swap.');
  }
  const pair = { BaseAsset: xor, QuoteAsset: usdt };
  await state(pool, pair);
  const record = history.record;
  const expected = {
    ...pair, PoolContract: Buffer.from(pool.contractAddress, 'utf8').toString('base64'),
    [`SwapHistoryInputIsBase/${record}`]: trade.pay === 'XOR' ? '1' : '0',
    [`SwapHistoryAmountIn/${record}`]: history.amountIn,
    [`SwapHistoryAmountOut/${record}`]: history.amountOut,
    [`SwapHistoryMinOut/${record}`]: history.minOut,
    [`SwapHistorySlot/${record}`]: history.height
  };
  if (typeof detail.authority !== 'string' || !detail.authority ||
      createHash('sha256').update(detail.authority).digest('hex') !== trade.traderDigest) {
    throw new Error('The recorded trader digest differs from the swap authority.');
  }
  expected[`SwapHistoryTrader/${record}`] = detail.authority;
  await state(router, expected);
}

export async function auditTairaReceipts(evidence, read, { spot = false, both: round = false, rollout = false, registry, fetchImpl } = {}) {
  const { confirmation } = evidence;
  const both = round || rollout;
  const shared = spot || both;
  const swaps = both ? evidence.swaps : [evidence];
  if (both && (!Array.isArray(swaps) || swaps.length !== 2)) {
    throw new Error('Expected exactly two swaps in the Taira round.');
  }
  if (evidence.network !== 'Taira' || evidence.torii !== origin || evidence.networkId !== taira.networkId ||
      swaps.some(({ trade }) => trade.networkId !== taira.networkId || trade.outcome !== 'succeeded') ||
      confirmation.scope !== 'global' || confirmation.resolvedFrom !== 'state' || !Array.isArray(confirmation.transactions)) {
    throw new Error('Expected a confirmed Taira swap and global state receipts.');
  }
  const receipts = new Map();
  for (const { hash, block, status } of confirmation.transactions) {
    requireLowerHashHex(hash, 'Receipt hash');
    if (receipts.has(hash) || status !== 'Applied' || !positive(block)) throw new Error(`Invalid receipt record for ${hash}.`);
    receipts.set(hash, block);
  }
  if (swaps.some(({ trade }) => !receipts.has(trade.hash) || receipts.get(trade.hash) !== trade.blockHeight)) {
    throw new Error('The verified receipts exclude the swap.');
  }
  let fees;
  if (shared) {
    verifySpotRegistry(evidence, registry, receipts, swaps);
    for (const swap of swaps) await verifyAmounts(swap);
    if (both) {
      fees = await verifyRound(evidence);
      const update = evidence.feeUpdate;
      if (!positive(update?.block) || receipts.get(update.hash) !== update.block ||
          update.block >= swaps[0].trade.blockHeight ||
          [evidence.pool.commitHash, evidence.router.commitHash].includes(update.hash)) {
        throw new Error('Expected a confirmed fee update before both swaps.');
      }
      if (rollout) validateRollout(evidence);
    }
  }
  const status = await read('soraswap_status');
  if (status.authority !== null || status.networkId !== taira.networkId ||
      (shared && (status.environment !== 'testnet' || status.deployment !== 'configured'))) {
    throw new Error('This audit requires unsigned reads on the Taira network that recorded the swap.');
  }
  const summary = { networkId: status.networkId, confirmed: receipts.size };
  if (shared) {
    const { createToriiFetch } = await loadBrowserProbes();
    const get = createToriiFetch({ fetchImpl, retryGet: true });
    async function readJson(url) {
      const response = await get(url, { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error(`Could not verify ${url.pathname} (HTTP ${response.status}).`);
      return response.json();
    }
    if (both) await verifyFeeUpdate(evidence.feeUpdate, readJson);
    if (rollout) summary.rollout = await verifyRollout(evidence.rollout, readJson);
    for (const swap of swaps) await verifyOnChain(swap, evidence, readJson);
  }
  for (const [hash, block] of receipts) {
    const result = await read('soraswap_transaction', { hash });
    if (result.hash !== hash || result.outcome !== 'succeeded' || result.blockHeight !== block) {
      throw new Error(`Could not confirm global Applied for ${hash} at block ${block}.`);
    }
  }
  if (both) {
    return { ...summary, swaps: swaps.map(({ trade, routerHistory }, index) => ({
      swap: trade.hash, blockHeight: trade.blockHeight, record: routerHistory.record, networkFee: fees[index]
    })) };
  }
  return { ...summary, swap: evidence.trade.hash, blockHeight: evidence.trade.blockHeight };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && !['--spot', '--both', '--rollout'].includes(args[0]))) {
    throw new Error('Usage: node scripts/verify-taira-mcp-receipts.mjs [--spot | --both | --rollout]');
  }
  const spot = args[0] === '--spot';
  const both = args[0] === '--both';
  const rollout = args[0] === '--rollout';
  const file = rollout ? '../docs/taira-mcp-rollout.json' : both ? '../docs/taira-mcp-both.json'
    : spot ? '../docs/taira-shared-spot.json' : '../docs/taira-mcp-swap.json';
  const evidence = JSON.parse(await readFile(new URL(file, import.meta.url), 'utf8'));
  const registry = spot || both || rollout
    ? (await tsImport('../src/generated/soraswapRegistry.ts', import.meta.url)).generatedSoraswapRegistry
    : undefined;
  const client = new Client({ name: 'soraswap-receipt-audit', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('./soraswap-mcp.mjs', import.meta.url))],
    env: {}
  });
  async function read(name, args = {}) {
    const response = await client.callTool({ name, arguments: args });
    if (response.isError || !response.structuredContent) throw new Error(`${name} failed during the receipt audit.`);
    return response.structuredContent;
  }
  try {
    await client.connect(transport);
    console.log(JSON.stringify(await auditTairaReceipts(evidence, read, { spot, both, rollout, registry }), null, 2));
  } finally {
    await client.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
