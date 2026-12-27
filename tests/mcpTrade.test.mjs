import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { tradeViaMcp } from '../scripts/trade-via-mcp.mjs';
import { createTradingServer } from '../scripts/trading-server.mjs';
import { tradingTools } from '@/services/agentTrading';

const order = { pay: 'XOR', receive: 'USDT', amountIn: '1.25' };
const owner = { networkId: 'isolated', authority: 'trader' };
const hash = 'ad'.repeat(32);
const execute = { execute: true, wait: async () => {} };
const quoteId = '1500f4df-74dc-4713-95d0-74297e679b70';

let client, server, scenario, swaps, reads;
beforeEach(async () => {
  swaps = reads = 0;
  scenario = {
    status: { ...owner, environment: 'local', canQuote: true, canSwap: true, maxSlippageBps: 100 },
    quote: {
      ...owner, ...order, quoteId, expiresAtMs: Date.now() + 120000, payAssetId: 'a', receiveAssetId: 'b',
      slippageBps: 50, minimumOut: '1.99', expectedOut: '2', funded: true
    },
    swap: { hash, outcome: 'pending', gasLimit: 4_400_000, meteredBytes: 482,
      feeLimits: [{ asset_definition_id: 'a', max_amount: '0.01' }] },
    receipt: { hash, outcome: 'succeeded', blockHeight: 123 },
    debitBalance: '8.74', creditBalance: '4'
  };
  const trading = {
    async call(name, args) {
      switch (name) {
        case 'soraswap_status': return scenario.status;
        case 'soraswap_market': return {
          ...owner,
          base: { token: 'XOR', id: 'a', scale: 9, scope: 'Global', balance: swaps ? scenario.debitBalance : '10' },
          quote: { token: 'USDT', id: 'b', scale: 6, scope: 'Global', balance: swaps ? scenario.creditBalance : '2' }
        };
        case 'soraswap_quote':
          scenario.request = args;
          return scenario.quote;
        case 'soraswap_swap':
          expect(args).toEqual({ quoteId });
          swaps++;
          return scenario.swap;
        case 'soraswap_transaction':
          expect(args).toEqual({ hash });
          return ++reads === 1 ? { hash, outcome: 'pending' } : scenario.receipt;
      }
    }
  };
  server = createTradingServer(tradingTools, trading);
  client = new Client({ name: 'trade-test', version: '1' });
  const [front, back] = InMemoryTransport.createLinkedPair();
  await server.connect(back);
  await client.connect(front);
});
afterEach(async () => {
  await client.close();
  await server.close();
});

test('the default MCP command only quotes and omits the expired session handle', async () => {
  const result = await tradeViaMcp(client, order);
  expect(result).toMatchObject({ ...order, outcome: 'quote_only', minimumOut: '1.99' });
  expect(result).not.toHaveProperty('quoteId');
  expect(scenario.request).toEqual(order);
  expect(swaps).toBe(0);
});

test('preflight requests fee limits over MCP even in quote-only mode and never dispatches', async () => {
  scenario.status.canSwap = false;
  const preview = {
    gasLimit: 1_500_000, meteredBytes: 484, feeLimits: [{ asset_definition_id: 'a', max_amount: '75' }],
    balanceChecks: [{ assetId: 'a', principal: '1.25', maxFees: '75', required: '76.25', balance: '10', sufficient: false }],
    fundedWithFees: false, budgetSufficient: false, blockers: ['Insufficient balance.', 'No budget.']
  };
  Object.assign(scenario.quote, preview);
  const result = await tradeViaMcp(client, order, { preflight: true });
  expect(scenario.request).toEqual({ ...order, estimateFees: true });
  expect(result).toMatchObject({ ...order, ...preview, outcome: 'preflight' });
  expect(result).not.toHaveProperty('quoteId');
  delete scenario.quote.meteredBytes;
  await expect(tradeViaMcp(client, order, { preflight: true })).rejects.toThrow(/Incomplete fee preview/);
  expect(swaps).toBe(0);
  expect(reads).toBe(0);
});

test('rejects conflicting options and incomplete fee estimates before submitting', async () => {
  await expect(tradeViaMcp(client, order, { preflight: true, execute: true })).rejects.toThrow(/either --preflight or --execute/u);
  expect(scenario.request).toBeUndefined();
  await expect(tradeViaMcp(client, order, { preflight: true })).rejects.toThrow(/Incomplete fee preview/u);
  expect(swaps).toBe(0);
});

test('one swap through the MCP SDK waits for the same hash and proves the net balance changes', async () => {
  const report = vi.fn();
  await expect(tradeViaMcp(client, order, { ...execute, report })).resolves.toMatchObject({
    outcome: 'succeeded', hash, blockHeight: 123, netDebited: '1.26', netReceived: '2',
    gasLimit: 4_400_000, meteredBytes: 482, feeLimits: scenario.swap.feeLimits,
    balances: { before: { XOR: '10', USDT: '2' }, after: { XOR: '8.74', USDT: '4' } }
  });
  expect(report).toHaveBeenCalledWith({ hash, outcome: 'pending' });
  expect(reads).toBe(2);
  expect(swaps).toBe(1);
});

test.each([{ gasLimit: 0 }, { meteredBytes: undefined }, { meteredBytes: 1.5 }])(
  'a malformed submitted fee report %j still checks the receipt and prevents a retry', async fields => {
    Object.assign(scenario.swap, fields);
    await expect(tradeViaMcp(client, order, execute)).rejects.toThrow(/Incomplete submitted fee report.*Do not resubmit/);
    expect(reads).toBe(2);
    expect(swaps).toBe(1);
  }
);

test.each([['8.99', true], ['8.98', false]])('reverse swap checks the net XOR change against output fees (%s)', async (balance, ok) => {
  const reverse = { pay: 'USDT', receive: 'XOR', amountIn: '1' };
  Object.assign(scenario.quote, reverse, { expectedOut: '1', minimumOut: '0.99', payAssetId: 'b', receiveAssetId: 'a' });
  scenario.swap.feeLimits = [{ asset_definition_id: 'a', max_amount: '2' }];
  scenario.debitBalance = balance;
  scenario.creditBalance = '1';
  const result = tradeViaMcp(client, reverse, execute);
  if (ok) await expect(result).resolves.toMatchObject({ outcome: 'succeeded', netDebited: '1', netReceived: '-1.01' });
  else await expect(result).rejects.toThrow(/balance changes/);
  expect(swaps).toBe(1);
});

test.each([
  { receipt: { hash, outcome: 'failed' } },
  { receipt: { hash, outcome: 'pending' } },
  { receipt: { hash: 'cd'.repeat(32), outcome: 'succeeded', blockHeight: 123 } },
  { receipt: { hash, outcome: 'succeeded', blockHeight: 0 } },
  { creditBalance: '3.98' },
  { debitBalance: '8.73' },
  { debitBalance: '10' }
])('never resubmits or reports unverified settlement for %j', async changes => {
  Object.assign(scenario, changes);
  await expect(tradeViaMcp(client, order, execute)).rejects.toThrow(/Do not resubmit/u);
  expect(swaps).toBe(1);
});

test('a changed asset or unfunded quote stops before dispatch', async () => {
  scenario.quote.funded = false;
  await expect(tradeViaMcp(client, order, execute)).rejects.toThrow(/Insufficient/u);
  Object.assign(scenario.quote, { funded: true, receiveAssetId: 'changed' });
  await expect(tradeViaMcp(client, order, execute)).rejects.toThrow(/Quote does not match/u);
  expect(swaps).toBe(0);
});

test('a failed read can be retried once but a swap with the same error cannot', async () => {
  const underlying = client.callTool.bind(client);
  let markets = 0;
  let requests = 0;
  const transport = {
    callTool(request, options) {
      if ((request.name === 'soraswap_market' && ++markets === 1) ||
          (request.name === 'soraswap_swap' && ++requests)) {
        return { isError: true, structuredContent: { error: 'fetch failed' } };
      }
      return underlying(request, options);
    }
  };
  await expect(tradeViaMcp(transport, order, execute)).rejects.toThrow(/Do not resubmit/);
  expect(markets).toBe(2);
  expect(requests).toBe(1);
});
