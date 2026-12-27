import { createHash } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { auditTairaReceipts } from '../scripts/verify-taira-mcp-receipts.mjs';
import isolated from '../docs/taira-mcp-swap.json';
import { canonicalHashLiteral } from './currentDeploymentFixture.mjs';

const { networkId, baseAsset } = isolated;
const quoteAsset = '7Dsw1EgqCsPmv9HpEztf26xEL2qo';
const trader = 'fixture trader';
const status = { authority: null, networkId, environment: 'testnet', deployment: 'configured' };

function reader(evidence) {
  const heights = new Map(evidence.confirmation.transactions.map(tx => [tx.hash, tx.block]));
  return vi.fn(async (name, args) => {
    if (name === 'soraswap_status') return status;
    expect(name).toBe('soraswap_transaction');
    expect(args).toEqual({ hash: expect.any(String) });
    return { hash: args.hash, outcome: 'succeeded', blockHeight: heights.get(args.hash) };
  });
}

function fixture() {
  const [pool, router] = ['pool', 'router'].map((role, i) => ({
    ...isolated[role], contractAlias: `dlmm_${role}::dlmm.universal`,
    commitHash: (i ? 'ab' : 'cd').repeat(32), commitBlock: 10 + i
  }));
  const registry = {
    status: 'ready', sourceEnv: 'testnet', networkId, sourceRoot: '../soraswap/deployments/testnet/spot',
    contracts: [pool, router].map((contract, i) => ({
      ...contract, contractKey: 'dlmm.dlmm_' + (i ? 'router' : 'pool'), chainDiscriminant: 369,
      codeHashHex: contract.codeHash, abiHashHex: contract.abiHash, dataspaceAlias: 'universal', dataspaceId: '0',
      entrypoints: i ? { views: ['quote_direct'], calls: ['route_swap'] } : { views: ['pool_config'], calls: [] }
    }))
  };
  const trade = {
    networkId, pay: 'XOR', receive: 'USDT', amountIn: '2', expectedOut: '1', minimumOut: '1',
    slippageBps: 50, funded: true, hash: 'ef'.repeat(32), blockHeight: 12, outcome: 'succeeded',
    netDebited: '199.8', netReceived: '1', feeDebited: '197.8', feeAsset: 'XOR',
    traderDigest: createHash('sha256').update(trader).digest('hex')
  };
  const evidence = {
    network: 'Taira', torii: 'https://taira.sora.org', networkId, baseAsset, quoteAsset,
    quoteAlias: 'usdt#soraswap.universal', pool, router, trade,
    balances: { before: { XOR: '201', USDT: '0' }, after: { XOR: '1.2', USDT: '1' } },
    routerHistory: { record: 1, amountIn: '2', amountOut: '1', minOut: '1', height: '12', signerMatched: true },
    confirmation: {
      scope: 'global', resolvedFrom: 'state',
      transactions: [
        ...[pool, router].map(item => ({ hash: item.commitHash, block: item.commitBlock, status: 'Applied' })),
        { hash: trade.hash, block: trade.blockHeight, status: 'Applied' }
      ]
    }
  };
  const read = reader(evidence);
  const detail = {
    authority: trader, hash: canonicalHashLiteral(trade.hash), status: 'Committed', block: trade.blockHeight,
    executable: 'ContractCall', executable_payload: {
      contract_address: router.contractAddress, entrypoint: 'route_swap', expected_code_hash: canonicalHashLiteral(router.codeHash)
    }
  };
  const values = {
    BaseAsset: baseAsset, QuoteAsset: quoteAsset, PoolContract: Buffer.from(pool.contractAddress).toString('base64'),
    'SwapHistoryInputIsBase/1': '1', 'SwapHistoryAmountIn/1': '2', 'SwapHistoryAmountOut/1': '1',
    'SwapHistoryMinOut/1': '1', 'SwapHistorySlot/1': '12', 'SwapHistoryTrader/1': trader
  };
  const headers = {};
  const fetchImpl = vi.fn(async (url, init) => {
    expect(url.origin).toBe('https://taira.sora.org');
    expect(init.method ?? 'GET').toBe('GET');
    expect(init).toMatchObject({ redirect: 'error', credentials: 'omit', headers: { Accept: 'application/json' } });
    expect(init.body).toBeUndefined();
    if (url.pathname === '/v1/explorer/transactions/' + trade.hash) return Response.json(detail);
    expect(url.pathname).toBe('/v1/contracts/state');
    const { contract_alias, paths, decode, include_value } = Object.fromEntries(url.searchParams);
    expect({ decode, include_value }).toEqual({ decode: 'json', include_value: 'false' });
    const deployed = [pool, router].find(item => item.contractAlias === contract_alias);
    const entries = paths.split(',').map(path => ({ path, found: true, value_json: values[path] }));
    return Response.json({
      contract_alias, contract_address: deployed.contractAddress,
      paths: paths.split(','), offset: 0, limit: entries.length, entries
    }, { headers });
  });
  const run = () => auditTairaReceipts(evidence, read, { spot: true, registry, fetchImpl });
  return { evidence, read, run, registry, detail, values, headers, fetchImpl };
}

test('retains the unsigned historical audit without requiring a spot registry', async () => {
  const read = reader(isolated);
  const fetchImpl = vi.fn();
  await expect(auditTairaReceipts(isolated, read, { fetchImpl })).resolves.toEqual({
    networkId, confirmed: isolated.confirmation.transactions.length, swap: isolated.trade.hash, blockHeight: isolated.trade.blockHeight
  });
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledTimes(isolated.confirmation.transactions.length + 1);
});

test('checks every spot receipt, registry, explorer invocation and on-chain history without a signer', async () => {
  const { run, read, fetchImpl, evidence } = fixture();
  await expect(run()).resolves.toEqual({ networkId, confirmed: 3, swap: evidence.trade.hash, blockHeight: 12 });
  expect(read).toHaveBeenCalledTimes(4);
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  expect(fetchImpl.mock.calls[2][0].searchParams.get('paths')).toContain('SwapHistoryTrader/1');
}, 20_000);

test('refuses a different network, wrong scope, missing commits, duplicate or non-Applied receipts and inconsistent amounts', async () => {
  const { run, read, evidence: e, registry } = fixture();
  registry.networkId = 'retired';
  await expect(run()).rejects.toThrow(/spot registry/);
  registry.networkId = networkId;
  e.confirmation.resolvedFrom = 'cache';
  await expect(run()).rejects.toThrow(/global state/);
  e.confirmation.resolvedFrom = 'state';
  e.router.commitBlock = 12;
  await expect(run()).rejects.toThrow(/router deployment receipt/);
  e.router.commitBlock = 11;
  const swap = e.confirmation.transactions.pop();
  await expect(run()).rejects.toThrow(/exclude the swap/);
  e.confirmation.transactions.push(swap, swap);
  await expect(run()).rejects.toThrow(/Invalid receipt/);
  e.confirmation.transactions.pop();
  swap.status = 'Committed';
  await expect(run()).rejects.toThrow(/Invalid receipt/);
  swap.status = 'Applied';
  e.trade.feeDebited = '197.800000001';
  await expect(run()).rejects.toThrow(/reconcile/);
  e.trade.feeDebited = '197.8';
  e.router.contractAddress = e.pool.contractAddress;
  await expect(run()).rejects.toThrow(/router evidence/);
  expect(read).not.toHaveBeenCalled();
});

test('rejects a signed session, unrelated transaction, mismatched trader, changed routing or incomplete reads', async () => {
  const { run, read, detail, values, headers, fetchImpl } = fixture();
  read.mockResolvedValueOnce({ ...status, authority: 'signer' });
  await expect(run()).rejects.toThrow(/unsigned/);
  expect(fetchImpl).not.toHaveBeenCalled();
  detail.executable_payload.entrypoint = 'unrelated';
  await expect(run()).rejects.toThrow(/router swap/);
  detail.executable_payload.entrypoint = 'route_swap';
  detail.authority = 'other';
  await expect(run()).rejects.toThrow(/trader digest/);
  detail.authority = trader;
  values['SwapHistoryAmountOut/1'] = '2';
  await expect(run()).rejects.toThrow(/SwapHistoryAmountOut/);
  values.PoolContract = 'other';
  await expect(run()).rejects.toThrow(/PoolContract/);
  headers['x-iroha-fanout-routes-denied'] = '1';
  await expect(run()).rejects.toThrow(/incomplete/);
});

test('requires global success for the exact hash and height even when the explorer returned Committed', async () => {
  for (const change of [{ hash: 'ab'.repeat(32) }, { blockHeight: 0 }, { outcome: 'pending' }, { outcome: 'failed' }]) {
    const { read, run, evidence } = fixture();
    read.mockResolvedValueOnce(status).mockResolvedValueOnce({
      hash: evidence.pool.commitHash, blockHeight: evidence.pool.commitBlock, outcome: 'succeeded', ...change
    });
    await expect(run()).rejects.toThrow(/global Applied/);
  }
});

test('reconciles reverse trades against the net XOR received after the fee', async () => {
  const { run, evidence, values } = fixture();
  Object.assign(evidence.trade, {
    pay: 'USDT', receive: 'XOR', amountIn: '500', expectedOut: '300', minimumOut: '298.5',
    netDebited: '500', netReceived: '102.2'
  });
  Object.assign(evidence.routerHistory, { amountIn: '500', amountOut: '300', minOut: '298.5' });
  evidence.balances = { before: { XOR: '500', USDT: '500' }, after: { XOR: '602.2', USDT: '0' } };
  Object.assign(values, {
    'SwapHistoryInputIsBase/1': '0', 'SwapHistoryAmountIn/1': '500', 'SwapHistoryAmountOut/1': '300',
    'SwapHistoryMinOut/1': '298.5'
  });
  await expect(run()).resolves.toMatchObject({ confirmed: 3, swap: evidence.trade.hash });
});

function roundFixture() {
  const { evidence: single, values, detail, registry, fetchImpl: get } = fixture();
  const { trade, routerHistory, balances, ...shared } = single;
  const ceilings = [{ kind: { kind: 'nexus', value: null }, asset_definition_id: baseAsset, max_amount: '240' }];
  const forward = {
    trade: { ...trade, feeLimits: structuredClone(ceilings) }, routerHistory,
    balances: { before: { ...balances.before, XOR: '501' }, after: { ...balances.after, XOR: '301.2' } },
    preflightGasLimit: 4_799_000, preflightFeeCeilings: structuredClone(ceilings),
    meteredBytes: 500, gasLimit: 4_799_000, gasUsed: 3_955_000
  };
  const reverse = {
    trade: {
      ...trade, pay: 'USDT', receive: 'XOR', amountIn: '1', expectedOut: '2', minimumOut: '1.99',
      hash: '13'.repeat(32), blockHeight: 14, netDebited: '1', netReceived: '-195.8',
      feeLimits: structuredClone(ceilings)
    },
    balances: { before: structuredClone(forward.balances.after), after: { XOR: '105.4', USDT: '0' } },
    routerHistory: { record: 2, amountIn: '1', amountOut: '2', minOut: '1.99', height: '14', signerMatched: true },
    preflightGasLimit: 4_798_000, preflightFeeCeilings: structuredClone(ceilings),
    meteredBytes: 1000, gasLimit: 4_798_000
  };
  const evidence = {
    ...shared, feePolicy: { perGasUnitFee: '0.00005', perByteFee: '0.0001' },
    reference: { gas: 180, meteredBytes: 910, xorPerTeu: '0.1' }, maxFeePerSwapXor: '240',
    budget: { XOR: '482', USDT: '1' }, swaps: [forward, reverse]
  };
  const update = Buffer.from('test parameter instruction');
  evidence.feeUpdate = { hash: '15'.repeat(32), block: 11, instructionSha256: createHash('sha256').update(update).digest('hex') };
  evidence.confirmation.transactions.push({ hash: evidence.feeUpdate.hash, block: 11, status: 'Applied' },
    { hash: reverse.trade.hash, block: 14, status: 'Applied' });
  const read = reader(evidence);
  const reverseDetail = { ...structuredClone(detail), hash: canonicalHashLiteral(reverse.trade.hash), block: 14 };
  Object.assign(values, {
    'SwapHistoryInputIsBase/2': '0', 'SwapHistoryAmountIn/2': '1', 'SwapHistoryAmountOut/2': '2',
    'SwapHistoryMinOut/2': '1.99', 'SwapHistorySlot/2': '14', 'SwapHistoryTrader/2': trader
  });
  const fetchImpl = vi.fn((url, init) => {
    if (url.pathname === '/v1/explorer/instructions/' + evidence.feeUpdate?.hash + '/0') {
      return Response.json({
        transaction_hash: canonicalHashLiteral(evidence.feeUpdate.hash), index: 0, block: 11,
        transaction_status: 'Committed', kind: 'SetParameter',
        box: { wire_id: 'iroha.set_parameter', framed_sha256: createHash('sha256').update(update).digest('hex'),
          instruction: update.toString('base64') }
      });
    }
    if (url.pathname !== '/v1/explorer/transactions/' + reverse.trade.hash) return get(url, init);
    expect(url.origin).toBe('https://taira.sora.org');
    expect(init.method ?? 'GET').toBe('GET');
    expect(init.credentials).toBe('omit');
    return Response.json(reverseDetail);
  });
  const run = () => auditTairaReceipts(evidence, read, { both: true, registry, fetchImpl });
  return { run, forward, reverse, evidence, registry, read, values, reverseDetail, fetchImpl };
}

function rolloutFixture() {
  const { evidence, read, registry, values, fetchImpl: get } = roundFixture();
  const block = { height: 11, hash: canonicalHashLiteral('17'.repeat(32)) };
  const build = { git_commit_sha: 'ab'.repeat(20) };
  evidence.rollout = {
    commit: build.git_commit_sha, predecessor: 'cd'.repeat(20),
    preservedHeight: block.height, preservedHash: block.hash,
    referenceQuoteBeforeXor: '0.100547395', referenceQuoteAfterXor: '0.1'
  };
  const headers = {};
  const fetchImpl = vi.fn((url, init) => {
    if (url.pathname !== '/v1/explorer/blocks/11' && url.pathname !== '/status') return get(url, init);
    expect(url.origin).toBe('https://taira.sora.org');
    expect(init.method ?? 'GET').toBe('GET');
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', cache: 'no-store' });
    expect(init.body).toBeUndefined();
    return Response.json(url.pathname === '/status' ? { build } : block, { headers });
  });
  const run = () => auditTairaReceipts(evidence, read, { rollout: true, registry, fetchImpl });
  return { run, evidence, read, fetchImpl, block, build, headers, values };
}

test('checks the preserved block, present build and both MCP trades without credentials', async () => {
  const { run, evidence, read, fetchImpl, values } = rolloutFixture();
  const result = await run();
  expect(result.rollout).toEqual({
    ...evidence.rollout, currentCommit: evidence.rollout.commit, currentBuildMatches: true
  });
  expect(result.confirmed).toBe(5);
  expect(result.swaps.map(swap => swap.swap)).toEqual(evidence.swaps.map(({ trade }) => trade.hash));
  expect(read).toHaveBeenCalledTimes(6);
  expect(fetchImpl).toHaveBeenCalledTimes(9);
  values['SwapHistoryAmountOut/2'] = '3';
  await expect(run()).rejects.toThrow(/SwapHistoryAmountOut\/2/);
}, 20_000);

test('reports a different current build without rewriting historical rollout evidence', async () => {
  const { run, evidence, build } = rolloutFixture();
  build.git_commit_sha = 'ef'.repeat(20);
  const result = await run();
  expect(result.rollout).toEqual({
    ...evidence.rollout, currentCommit: build.git_commit_sha, currentBuildMatches: false
  });
  expect(result.confirmed).toBe(5);
});

test('rejects a missing rollout, invalid commit, mismatched timeline or altered quote before public reads', async () => {
  for (const [change, error] of [
    [null, /distinct full Git commits/],
    [{ commit: 'AB'.repeat(20) }, /distinct full Git commits/],
    [{ commit: '0'.repeat(40) }, /distinct full Git commits/],
    [{ predecessor: 'cd'.repeat(19) }, /distinct full Git commits/],
    [{ predecessor: 'ab'.repeat(20) }, /distinct full Git commits/],
    [{ preservedHeight: 10 }, /preserved block/],
    [{ preservedHeight: 12 }, /preserved block/],
    [{ preservedHeight: '11' }, /preserved block/],
    [{ preservedHash: '17'.repeat(32) }, /Preserved block hash/],
    [{ preservedHash: canonicalHashLiteral('17'.repeat(32)).replace(/#....$/, '#FFFF') }, /checksum/],
    [{ referenceQuoteBeforeXor: '0.1' }, /reference quote/],
    [{ referenceQuoteAfterXor: 0.1 }, /reference quote/]
  ]) {
    const { run, evidence, read, fetchImpl } = rolloutFixture();
    if (change) Object.assign(evidence.rollout, change);
    else delete evidence.rollout;
    await expect(run()).rejects.toThrow(error);
    expect(read).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  }
});

test('refuses a different block, incomplete read or missing full build identity', async () => {
  const { run, block, build, headers } = rolloutFixture();
  block.height++;
  await expect(run()).rejects.toThrow(/differs from the preserved block/);
  block.height--;
  const originalHash = block.hash;
  block.hash = canonicalHashLiteral('19'.repeat(32));
  await expect(run()).rejects.toThrow(/differs from the preserved block/);
  block.hash = originalHash;
  headers['x-iroha-fanout-routes-unavailable'] = '1';
  await expect(run()).rejects.toThrow(/incomplete/);
  delete headers['x-iroha-fanout-routes-unavailable'];
  build.git_commit_sha = 'deadbeef';
  await expect(run()).rejects.toThrow(/full build Git commit/);
  delete build.git_commit_sha;
  await expect(run()).rejects.toThrow(/full build Git commit/);
});

test('audits consecutive router records, including a negative net XOR return after fees', async () => {
  const { run, forward, reverse, read, fetchImpl } = roundFixture();
  await expect(run()).resolves.toEqual({
    networkId, confirmed: 5, swaps: [
      {
        swap: forward.trade.hash, blockHeight: 12, record: 1,
        networkFee: { workXor: '197.75', storageXor: '0.05', totalXor: '197.8', totalTeu: '1978', ceilingXor: '240' }
      },
      {
        swap: reverse.trade.hash, blockHeight: 14, record: 2,
        networkFee: { workXor: '197.7', storageXor: '0.1', totalXor: '197.8', totalTeu: '1978', ceilingXor: '240' }
      }
    ]
  });
  expect(read).toHaveBeenCalledTimes(6);
  expect(read).toHaveBeenLastCalledWith('soraswap_transaction', { hash: reverse.trade.hash });
  expect(fetchImpl).toHaveBeenCalledTimes(7);
});

test('requires a distinct committed parameter instruction before both trades', async () => {
  const { run, evidence } = roundFixture();
  evidence.feeUpdate.instructionSha256 = '00'.repeat(32);
  await expect(run()).rejects.toThrow(/committed Taira parameter/);
  delete evidence.feeUpdate;
  await expect(run()).rejects.toThrow(/confirmed fee update/);
});

test('requires only the two exact XOR rates and reconciles both ceilings and actual work plus storage', async () => {
  for (const [alter, message] of [
    [({ evidence }) => { evidence.perGasUnitFee = '0.00005'; delete evidence.feePolicy; }, /fee policy/],
    [({ evidence }) => { delete evidence.feePolicy.perByteFee; }, /fee policy/],
    [({ evidence }) => { evidence.feePolicy.baseFee = '0.01'; }, /fee policy/],
    [({ evidence }) => { evidence.feePolicy.perByteFee = 0.0001; }, /fee policy/],
    [({ evidence }) => { evidence.feePolicy.perByteFee = '0.0001000001'; }, /9 decimal/],
    [({ evidence }) => { evidence.feePolicy.perGasUnitFee = '0.000050001'; }, /gas/],
    [({ evidence }) => { evidence.reference.meteredBytes--; }, /one TEU/],
    [({ evidence }) => { evidence.reference.xorPerTeu = '0.01'; }, /one TEU/],
    [({ evidence }) => { evidence.maxFeePerSwapXor = '239.999999999'; }, /fee cap/],
    [({ forward }) => { delete forward.meteredBytes; }, /metered bytes/],
    [({ reverse }) => { reverse.meteredBytes++; }, /metered bytes/],
    [({ reverse }) => { delete reverse.gasLimit; }, /gas limits/],
    [({ forward }) => { forward.gasLimit++; }, /gas/],
    [({ forward }) => { forward.gasUsed = 3_956_000; }, /gas/],
    [({ reverse }) => {
      // Even without gasUsed, a one-nano-XOR variance is not an integral unit of work.
      reverse.trade.feeDebited = '197.800000001';
      reverse.trade.netReceived = '-195.800000001';
      reverse.balances.after.XOR = '105.399999999';
    }, /gas/],
    [({ reverse }) => {
      reverse.preflightGasLimit++;
      reverse.preflightFeeCeilings[0].max_amount = '240.00005';
    }, /ceiling/]
  ]) {
    const round = roundFixture();
    alter(round);
    await expect(round.run()).rejects.toThrow(message);
    expect(round.read).not.toHaveBeenCalled();
    expect(round.fetchImpl).not.toHaveBeenCalled();
  }
});

test('rejects an unmatched round before accessing public receipts', async () => {
  for (const [alter, message] of [
    [round => round.evidence.swaps.pop(), /exactly two/],
    [round => round.evidence.swaps.reverse(), /consecutive/],
    [round => round.reverse.routerHistory.record++, /consecutive/],
    [round => { round.reverse.trade.traderDigest = '12'.repeat(32); }, /same bot/],
    [round => { round.reverse.trade.hash = round.forward.trade.hash; }, /exclude the swap/],
    [round => { round.reverse.trade.feeDebited = '197.9'; }, /reconcile/],
    [round => {
      round.reverse.balances.before.XOR = '302.2';
      round.reverse.balances.after.XOR = '106.4';
    }, /intermediate balances/],
    [round => { round.evidence.budget.XOR = '481.999999999'; }, /budget/],
    [round => { round.evidence.budget.USDT = '0'; }, /budget/],
    [round => { round.forward.gasUsed++; }, /gas/],
    [round => { round.reverse.preflightGasLimit++; }, /gas/],
    [round => { round.reverse.trade.feeLimits[0].asset_definition_id = quoteAsset; }, /Nexus/],
    [round => { round.reverse.preflightFeeCeilings[0].max_amount = '239'; }, /ceiling/],
    [round => {
      round.reverse.balances.before.XOR = '201.2';
      round.reverse.balances.after.XOR = '5.4';
    }, /Pre-trade/]
  ]) {
    const round = roundFixture();
    alter(round);
    await expect(round.run()).rejects.toThrow(message);
    expect(round.read).not.toHaveBeenCalled();
    expect(round.fetchImpl).not.toHaveBeenCalled();
  }
});

test('checks the second explorer invocation, signer and history against the same router', async () => {
  const { run, reverseDetail, values, evidence } = roundFixture();
  reverseDetail.executable_payload.contract_address = evidence.pool.contractAddress;
  await expect(run()).rejects.toThrow(/router swap/);
  reverseDetail.executable_payload.contract_address = evidence.router.contractAddress;
  reverseDetail.authority = 'other';
  await expect(run()).rejects.toThrow(/trader digest/);
  reverseDetail.authority = trader;
  values['SwapHistoryTrader/2'] = 'other';
  await expect(run()).rejects.toThrow(/SwapHistoryTrader\/2/);
  values['SwapHistoryTrader/2'] = trader;
  values['SwapHistoryInputIsBase/2'] = '1';
  await expect(run()).rejects.toThrow(/SwapHistoryInputIsBase\/2/);
});
