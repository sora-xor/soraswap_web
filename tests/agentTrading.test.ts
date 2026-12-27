import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createAgentTrading, type TradingSession, type TradingTool } from '@/services/agentTrading';
import { CONTRACT_CALL_TTL_MS } from '@/services/draftLifetime';

// Exercise the real deployment, balance scope, amount and spot intent checks.
vi.mock('@/generated/soraswapRegistry', () => ({
  generatedSoraswapRegistry: {
    sourceEnv: 'local', status: 'ready', networkId: 'local',
    contracts: [
      { contractKey: 'dlmm.dlmm_pool', contractAddress: 'pool' },
      { contractKey: 'dlmm.dlmm_router', contractAddress: 'router' }
    ]
  }
}));
const live = vi.hoisted(() => ({
  pool: vi.fn(), assets: vi.fn(), token: vi.fn(), feeAsset: vi.fn(), price: vi.fn(), prepare: vi.fn(), draft: vi.fn(), poll: vi.fn()
}));
vi.mock('@/services/torii', () => ({
  toriiClient: { fetchAccountAssets: live.assets }, waitForPipelineTransactionStatus: live.poll
}));
vi.mock('@/services/assets', async importOriginal => ({
  ...await importOriginal<typeof import('@/services/assets')>(), resolveTokenAssetMetadata: live.token,
  resolveAssetDefinitionMetadata: live.feeAsset
}));
vi.mock('@/services/contracts', () => ({
  fetchDlmmPoolConfig: live.pool, quoteDlmmDirect: live.price, prepareContractCallDraft: live.draft,
  createAuthorityDraftRequest: live.prepare
}));

const hash = 'a'.repeat(64);
const order = { pay: 'XOR', receive: 'USDT', amountIn: '1.25' };
const fees = {
  payer: 'authority',
  value: { gas_limit: 5_000_000, charge_limits: [{ kind: { kind: 'nexus', value: null }, asset_definition_id: 'base', max_amount: '1' }] }
};
const balances = (base: string) => ({
  items: [
    { account_id: 'alice', asset: 'base', scope: 'global', quantity: base },
    { account_id: 'alice', asset: 'counter', scope: 'dataspace:0', quantity: '10' },
    { account_id: 'alice', asset: 'counter', scope: 'global', quantity: '1000' },
    { account_id: 'bob', asset: 'base', scope: 'global', quantity: '1000' }
  ]
});
const definition = async (_url: string, token: string) => {
  if (token === 'XOR') return { token, id: 'base', scale: 9, balanceScopePolicy: 'Global' };
  if (token === 'USDT') return { token, id: 'counter', scale: 2, balanceScopePolicy: 'DataspaceRestricted' };
  throw new Error('Unrelated token is unavailable.');
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  live.token.mockImplementation(definition);
  live.pool.mockResolvedValue({ baseAssetId: 'base', quoteAssetId: 'counter', feePips: 3000 });
  live.assets.mockResolvedValue(balances('3'));
  live.price.mockResolvedValue('20.09');
  live.prepare.mockImplementation(async (_: unknown, request: object) => request);
  live.draft.mockResolvedValue({
    creation_time_ms: Date.now(), transaction_ttl_ms: CONTRACT_CALL_TTL_MS, transaction_payload_b64: 'AQIDBA==',
    operation_receipt: { gas_limit: 5_000_000, fee_payment: fees }
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

function trading(overrides: Partial<TradingSession> = {}) {
  const confirm = vi.fn<TradingSession['confirm']>().mockResolvedValue(true);
  const submit = vi.fn().mockResolvedValue({
    response: { tx_hash_hex: hash }, pipelineOutcome: 'succeeded', pipelineStatus: { status: { block_height: 42 } }
  });
  const onOutcome = vi.fn();
  const session: TradingSession = {
    authority: 'alice', toriiUrl: 'https://fixture.invalid', networkId: 'local', mode: 'connect',
    maxSlippageBps: 100, post: vi.fn(), confirm, submit, onOutcome, ...overrides
  };
  const getSession = vi.fn(async () => session);
  const agent = createAgentTrading(getSession);
  const call = (name: TradingTool, args: unknown = {}) => agent.call(name, args, new AbortController().signal);
  const quote = (args: object = {}) => call('soraswap_quote', { ...order, ...args });
  const swap = (quoteId: unknown) => call('soraswap_swap', { quoteId });
  return { session, getSession, call, quote, swap, confirm, submit, onOutcome, invalidate: agent.invalidate };
}

test('discovers both scoped balances and keeps the full-fill minimum fixed across review and signing', async () => {
  const { session, call, quote, swap, confirm, submit, onOutcome } = trading();
  const amount = '9007199254740993.123456789';
  live.assets.mockResolvedValue(balances(amount));
  expect(await call('soraswap_market')).toMatchObject({
    authority: 'alice', networkId: 'local', feePips: 3000,
    base: { token: 'XOR', id: 'base', scale: 9, balance: amount },
    quote: { token: 'USDT', id: 'counter', scale: 2, balance: '10' }
  });
  const result = await quote({ amountIn: amount });
  expect(result).toMatchObject({
    amountIn: amount, slippageBps: 50, expectedOut: '20.09', minimumOut: '19.99', funded: true,
    quoteId: expect.any(String), expiresAtMs: Date.now() + 120_000
  });
  expect(live.draft).not.toHaveBeenCalled();
  live.assets.mockResolvedValue(balances('9007199254740994.123456789'));
  live.price.mockResolvedValueOnce('21').mockResolvedValueOnce('19.99');
  expect(await swap(result.quoteId)).toEqual({
    hash, outcome: 'succeeded', blockHeight: 42, gasLimit: 5_000_000, feeLimits: fees.value.charge_limits
  });
  expect(live.price).toHaveBeenCalledTimes(3);
  expect(live.price).toHaveBeenCalledWith(session.post, 'alice', 'router',
    { amountIn: amount, inputIsBase: true }, expect.any(AbortSignal));
  const review = {
    authority: 'alice', networkId: 'local', router: 'router', pay: 'XOR', receive: 'USDT',
    payAssetId: 'base', receiveAssetId: 'counter', amountIn: amount, expectedOut: '21', quotedOut: '20.09', minimumOut: '19.99',
    slippageBps: 50, gasLimit: 5_000_000, feePayment: fees, expiresAtMs: result.expiresAtMs
  };
  expect(confirm).toHaveBeenCalledWith(review, expect.any(AbortSignal));
  expect(submit.mock.calls[0][0]).toMatchObject({
    review, request: { authority: 'alice', contract_address: 'router', entrypoint: 'route_swap',
      payload: { amount_in: amount, input_is_base: '1', min_out: '19.99' } }
  });
  expect(onOutcome).toHaveBeenCalledWith(hash, 'succeeded');
  expect(await swap(result.quoteId)).toMatchObject({ code: 'invalid_quote' });
  expect(submit).toHaveBeenCalledOnce();
});

test('previews the exact unsigned swap without a budget, confirmation, reservation or dispatch', async () => {
  const { session, quote, confirm, submit } = trading({ mode: 'local', executionIssue: 'No budget configured.' });
  const result = await quote({ estimateFees: true });
  const request = { authority: 'alice', contract_address: 'router', entrypoint: 'route_swap',
    payload: { amount_in: order.amountIn, input_is_base: '1', min_out: '19.99' } };
  expect(live.prepare).toHaveBeenCalledWith(session.post, request, expect.any(AbortSignal));
  expect(live.draft).toHaveBeenCalledWith(session.post, request, expect.any(AbortSignal));
  expect(result).toMatchObject({
    ...order, gasLimit: 5_000_000, meteredBytes: 94, feeLimits: fees.value.charge_limits, funded: true, fundedWithFees: true,
    balanceChecks: [{ assetId: 'base', principal: '1.25', maxFees: '1', required: '2.25', balance: '3', sufficient: true }],
    budgetSufficient: false, blockers: expect.arrayContaining([session.executionIssue]), next: expect.stringMatching(/blockers/)
  });
  expect(result).not.toHaveProperty('draft');
  expect(result).not.toHaveProperty('transaction_payload_b64');
  expect(confirm).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});

test('local execution measures the final prepared payload independently of its fee preview', async () => {
  const { quote, swap } = trading({ mode: 'local', remaining: { base: '10' } });
  const preview = await quote({ estimateFees: true });
  // Norito header (40), four payload bytes, single Ed25519 witness (V1, 50).
  expect(preview).toMatchObject({ gasLimit: 5_000_000, meteredBytes: 94 });
  live.draft.mockResolvedValueOnce({
    creation_time_ms: Date.now(), transaction_ttl_ms: CONTRACT_CALL_TTL_MS, transaction_payload_b64: 'AQIDBAU=',
    operation_receipt: {
      gas_limit: 4_000_000,
      fee_payment: { payer: 'authority', value: { ...fees.value, gas_limit: 4_000_000 } }
    }
  });
  const result = await swap(preview.quoteId);
  expect(result).toEqual({
    hash, outcome: 'succeeded', blockHeight: 42, gasLimit: 4_000_000, meteredBytes: 95,
    feeLimits: fees.value.charge_limits
  });
});

test('combines same-asset charges precisely and checks the current budget without spending it', async () => {
  const remaining = { base: '76.249999999' };
  const { quote, submit, confirm } = trading({ mode: 'local', remaining });
  const charge_limits = [...fees.value.charge_limits,
    { kind: { kind: 'pipeline_gas', value: null }, asset_definition_id: 'base', max_amount: '74' }];
  live.draft.mockResolvedValue({
    creation_time_ms: Date.now(), transaction_ttl_ms: CONTRACT_CALL_TTL_MS, transaction_payload_b64: 'AQIDBA==',
    operation_receipt: { gas_limit: 1_500_000, fee_payment: { payer: 'authority', value: { gas_limit: 1_500_000, charge_limits } } }
  });
  live.assets.mockResolvedValue(balances('76.25'));
  expect(await quote({ estimateFees: true })).toMatchObject({
    gasLimit: 1_500_000, feeLimits: charge_limits, funded: true, fundedWithFees: true, budgetSufficient: false,
    balanceChecks: [{ maxFees: '75', required: '76.25', sufficient: true }], blockers: [expect.stringMatching(/budget/)]
  });
  remaining.base = '76.25';
  live.assets.mockResolvedValue(balances('76.249999999'));
  expect(await quote({ estimateFees: true })).toMatchObject({
    funded: true, fundedWithFees: false, budgetSufficient: true,
    balanceChecks: [{ required: '76.25', sufficient: false }], blockers: [expect.stringMatching(/balance/)]
  });
  expect(remaining).toEqual({ base: '76.25' });
  expect(confirm).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});

test('fees paid from the output require a pre-trade balance even when the proceeds would cover them', async () => {
  const { quote, confirm, submit } = trading();
  live.assets.mockResolvedValue(balances('0'));
  const result = await quote({ estimateFees: true, pay: 'USDT', receive: 'XOR' });
  expect(result).not.toHaveProperty('meteredBytes');
  expect(result).toMatchObject({
    funded: true, fundedWithFees: false, budgetSufficient: null,
    balanceChecks: [
      { assetId: 'counter', required: '1.25', sufficient: true },
      { assetId: 'base', required: '1', principal: '0', balance: '0', sufficient: false }
    ]
  });
  expect(confirm).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});

test('checks the scope of a separate fee asset and requires an explicit budget entry', async () => {
  const { quote } = trading({ mode: 'local', remaining: { base: '10' } });
  live.feeAsset.mockResolvedValue({ id: 'gas', balanceScopePolicy: 'Global' });
  live.draft.mockResolvedValue({
    creation_time_ms: Date.now(), transaction_ttl_ms: CONTRACT_CALL_TTL_MS, transaction_payload_b64: 'AQIDBA==',
    operation_receipt: { gas_limit: 5_000_000, fee_payment: { payer: 'authority', value: {
      gas_limit: 5_000_000, charge_limits: [{ ...fees.value.charge_limits[0], asset_definition_id: 'gas' }]
    } } }
  });
  const funds = balances('3');
  funds.items.push({ account_id: 'alice', asset: 'gas', scope: 'dataspace:0', quantity: '1000' });
  live.assets.mockResolvedValue(funds);
  expect(await quote({ estimateFees: true })).toMatchObject({
    fundedWithFees: false, budgetSufficient: false,
    balanceChecks: [{ assetId: 'base', required: '1.25' }, { assetId: 'gas', required: '1', balance: '0' }]
  });
});

test('preflight never reuses its draft for signing or hides simulation errors', async () => {
  const { quote, swap, submit, confirm } = trading();
  const basic = await quote({ estimateFees: false });
  expect(basic).not.toHaveProperty('feeLimits');
  expect(live.prepare).not.toHaveBeenCalled();
  live.prepare.mockRejectedValueOnce(new Error('Could not simulate route_swap.'));
  expect(await quote({ estimateFees: true })).toMatchObject({ code: 'trade_blocked', error: expect.stringMatching(/simulate/) });
  expect(live.draft).not.toHaveBeenCalled();
  const result = await quote({ estimateFees: true });
  expect(result).toMatchObject({ blockers: [], fundedWithFees: true });
  expect(confirm).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
  expect(await swap(result.quoteId)).toMatchObject({ outcome: 'succeeded' });
  expect(live.draft).toHaveBeenCalledTimes(2);
  expect(submit).toHaveBeenCalledOnce();
});

test('routes reverse trades without rounding away a single output atom', async () => {
  const { quote, swap, submit } = trading();
  live.price.mockResolvedValue('0.000000001');
  const result = await quote({ pay: 'USDT', receive: 'XOR', amountIn: '10.00', estimateFees: true });
  expect(result).toMatchObject({ amountIn: '10', minimumOut: '0.000000001', minimumNetReceived: '-0.999999999', funded: true });
  await swap(result.quoteId);
  expect(submit.mock.calls[0][0].request.payload).toEqual({ amount_in: '10', input_is_base: '0', min_out: '0.000000001' });
});

test('requires uniquely resolved deployable assets and exact input precision before quoting', async () => {
  const { quote } = trading();
  expect(await quote({ receive: 'USDC' })).toMatchObject({ code: 'trade_blocked', error: expect.stringMatching(/deployed pair/) });
  expect(await quote({ amountIn: '0.0000000001' })).toMatchObject({ code: 'trade_blocked', error: expect.stringMatching(/decimal/) });
  live.token.mockImplementation(async (url: string, token: string) =>
    token === 'USDC' ? { ...await definition(url, 'USDT'), token } : definition(url, token));
  expect(await quote()).toMatchObject({ code: 'trade_blocked', error: expect.stringMatching(/uniquely/) });
  expect(live.price).not.toHaveBeenCalled();
});

test('rejects invalid inputs and attempts to override a reviewed order before opening the session', async () => {
  const { getSession, quote, call } = trading();
  for (const input of [
    { amountIn: 1 }, { amountIn: '0' }, { amountIn: '1e3' }, { pay: 'USDT' }, { receive: 'unknown' },
    { slippageBps: 0.5 }, { slippageBps: -1 }, { slippageBps: 10_000 }, { authority: 'bob' },
    { estimateFees: 'true' }, { estimateFees: null }, { estimateFees: 1 }
  ]) expect(await quote(input)).toMatchObject({ code: 'invalid_input' });
  expect(await call('soraswap_swap', { quoteId: crypto.randomUUID(), minimumOut: '0' })).toMatchObject({ code: 'invalid_input' });
  expect(await call('soraswap_transaction', { hash: 'short' })).toMatchObject({ code: 'invalid_input' });
  expect(getSession).not.toHaveBeenCalled();
});

test.each([null, 'wrong-network'])('requires the exact deployment network before quoting (%s)', async networkId => {
  const { call, quote } = trading({ networkId });
  expect(await call('soraswap_status')).toMatchObject({
    canQuote: false, canSwap: false, deployment: networkId ? 'network-mismatch' : 'network-unverified'
  });
  expect(await quote()).toMatchObject({ code: 'deployment_unavailable' });
  expect(live.pool).not.toHaveBeenCalled();
});

test('distinguishes missing signing permissions from a quote-only session', async () => {
  const { session, call, quote, swap } = trading({ setupIssue: 'Connect a wallet.' });
  expect(await quote()).toMatchObject({ code: 'signer_unavailable' });
  session.setupIssue = undefined;
  session.executionIssue = 'No budget configured.';
  expect(await call('soraswap_status')).toMatchObject({ canQuote: true, canSwap: false, blockers: [session.executionIssue] });
  expect(await swap((await quote()).quoteId)).toMatchObject({ code: 'execution_disabled' });
  expect(live.draft).not.toHaveBeenCalled();
});

test('honors the slippage limit both at quote time and when policy changes before execution', async () => {
  const { session, quote, swap } = trading();
  expect(await quote({ slippageBps: 101 })).toMatchObject({ code: 'slippage_limit' });
  expect(live.pool).not.toHaveBeenCalled();
  const { quoteId } = await quote();
  session.maxSlippageBps = 49;
  expect(await swap(quoteId)).toMatchObject({ code: 'slippage_limit' });
  expect(live.draft).not.toHaveBeenCalled();
});

test('requires enough balance for principal and same-asset fees at signing time', async () => {
  const { quote, swap, submit, confirm } = trading();
  const result = await quote();
  confirm.mockImplementationOnce(async () => {
    live.assets.mockResolvedValue(balances('2.249999999'));
    return true;
  });
  expect(await swap(result.quoteId)).toMatchObject({ code: 'trade_blocked', error: expect.stringMatching(/XOR.*fee limits/) });
  expect(submit).not.toHaveBeenCalled();
});

test('allows an unfunded quote but refuses to spend another account’s balance', async () => {
  const { quote, swap } = trading();
  live.assets.mockResolvedValue(balances('1.249999999'));
  const result = await quote();
  expect(result.funded).toBe(false);
  expect(await swap(result.quoteId)).toMatchObject({ code: 'trade_blocked', error: expect.stringMatching(/balance/) });
  expect(live.draft).not.toHaveBeenCalled();
});

test.each(['balance', 'price', 'scope', 'scale'])('rechecks %s after confirmation and refuses a changed trade', async field => {
  const { quote, swap, confirm, submit } = trading();
  const { quoteId } = await quote();
  confirm.mockImplementationOnce(async () => {
    if (field === 'balance') live.assets.mockResolvedValue(balances('0'));
    if (field === 'price') live.price.mockResolvedValue('19.98');
    if (field === 'scope' || field === 'scale') {
      live.token.mockImplementation(async (url: string, token: string) => {
        const asset = await definition(url, token);
        if (token === 'USDT') {
          if (field === 'scope') asset.balanceScopePolicy = 'Global';
          else asset.scale = 3;
        }
        return asset;
      });
    }
    return true;
  });
  expect(await swap(quoteId)).toMatchObject({
    code: 'trade_blocked',
    error: expect.stringMatching(field === 'balance' ? /balance/ : field === 'price' ? /minimum/ : /assets changed/)
  });
  expect(confirm).toHaveBeenCalledOnce();
  expect(submit).not.toHaveBeenCalled();
  expect(await swap(quoteId)).toMatchObject({ code: 'invalid_quote' });
});

test('expires quotes before preparation and again if review takes too long', async () => {
  const { quote, swap, confirm, submit } = trading();
  const first = await quote();
  vi.setSystemTime(first.expiresAtMs as number);
  expect(await swap(first.quoteId)).toMatchObject({ code: 'invalid_quote' });
  expect(live.draft).not.toHaveBeenCalled();
  const second = await quote();
  confirm.mockImplementationOnce(async review => { vi.setSystemTime(review.expiresAtMs); return true; });
  expect(await swap(second.quoteId)).toMatchObject({ code: 'invalid_quote' });
  expect(confirm).toHaveBeenCalledOnce();
  expect(submit).not.toHaveBeenCalled();
});

test('binds quote IDs to the signer and endpoint and invalidates in-flight reviews', async () => {
  const { session, quote, swap, confirm, submit, invalidate } = trading();
  const first = await quote();
  session.authority = 'bob';
  expect(await swap(first.quoteId)).toMatchObject({ code: 'invalid_quote' });
  session.authority = 'alice';
  const second = await quote();
  session.toriiUrl = 'https://other.invalid';
  expect(await swap(second.quoteId)).toMatchObject({ code: 'invalid_quote' });
  expect(live.draft).not.toHaveBeenCalled();
  const third = await quote();
  const spare = await quote();
  confirm.mockImplementationOnce(async () => { invalidate(); return true; });
  expect(await swap(third.quoteId)).toMatchObject({ code: 'session_changed' });
  expect(await swap(spare.quoteId)).toMatchObject({ code: 'invalid_quote' });
  expect(submit).not.toHaveBeenCalled();
});

test('serializes wallet operations and consumes a cancelled quote without submission', async () => {
  const { call, quote, swap, confirm, submit } = trading();
  const { quoteId } = await quote();
  confirm.mockResolvedValueOnce(false);
  const attempt = swap(quoteId);
  expect(await swap(quoteId)).toMatchObject({ code: 'busy' });
  expect(await quote()).toMatchObject({ code: 'busy' });
  expect(await call('soraswap_status')).toMatchObject({ networkId: 'local' });
  expect(await attempt).toMatchObject({ code: 'cancelled' });
  expect(await swap(quoteId)).toMatchObject({ code: 'invalid_quote' });
  expect(submit).not.toHaveBeenCalled();
});

test('retains a dispatched hash across transport failure and checks finality without resubmitting', async () => {
  const { session, call, quote, swap, submit, onOutcome } = trading({ mode: 'local', remaining: { base: '10' } });
  submit.mockImplementationOnce(async ({ onDispatch }) => {
    onDispatch(hash);
    session.pendingHash = hash;
    throw new Error('Disconnected');
  });
  const result = await swap((await quote()).quoteId);
  expect(result).toMatchObject({
    hash, admission: 'unconfirmed', outcome: 'pending', gasLimit: 5_000_000, meteredBytes: 94,
    next: expect.stringMatching(/Do not resubmit/)
  });
  expect(await call('soraswap_status')).toMatchObject({ pendingHash: hash, canSwap: false });
  expect(await swap((await quote()).quoteId)).toMatchObject({ code: 'pending_trade', hash });
  session.authority = null;
  live.poll.mockResolvedValueOnce({ outcome: 'pending', status: null })
    .mockResolvedValueOnce({ outcome: 'succeeded', status: { status: { block_height: 90 } } });
  expect(await call('soraswap_transaction', { hash })).toMatchObject({ outcome: 'pending', blockHeight: null });
  expect(await call('soraswap_transaction', { hash })).toEqual({ hash, outcome: 'succeeded', blockHeight: 90 });
  expect(live.poll).toHaveBeenCalledWith(session.toriiUrl, hash, { maxAttempts: 1, signal: expect.any(AbortSignal) });
  expect(onOutcome).toHaveBeenLastCalledWith(hash, 'succeeded');
  expect(submit).toHaveBeenCalledOnce();
});

test('a fee preview flags a per-swap cap even when the full spending budget covers the swap', async () => {
  const { quote, confirm, submit } = trading({ mode: 'local', remaining: { base: '500' }, maxFeesPerSwap: { base: '0.5' } });
  const preview = await quote({ estimateFees: true });
  expect(preview).toMatchObject({ budgetSufficient: true, feeCapSufficient: false,
    maxFeesPerSwap: { base: '0.5' }, blockers: expect.arrayContaining([expect.stringContaining('fee cap')]) });
  expect(confirm).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});
