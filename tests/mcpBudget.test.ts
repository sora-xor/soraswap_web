import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test, expect } from 'vitest';
import { OneShotBudget, readBudget, reserve, resolvePending, setSpendingLimits } from '../scripts/mcp-budget';
import type { AgentSwapReview } from '@/services/agentTrading';

const owner = { authority: 'alice', networkId: 'local' };
const hash = 'a'.repeat(64);
const order = (): AgentSwapReview => ({
  ...owner, router: 'router', pay: 'XOR', receive: 'USDT', payAssetId: 'base', receiveAssetId: 'quote',
  amountIn: '1.999999999', expectedOut: '1', minimumOut: '0.995', slippageBps: 50,
  gasLimit: 2_000_000, expiresAtMs: Date.now() + 10000,
  feePayment: {
    payer: 'authority', value: { gas_limit: 2_000_000, charge_limits: [
      { kind: { kind: 'nexus', value: null }, asset_definition_id: 'base', max_amount: '0.000000001' },
      { kind: { kind: 'pipeline_gas', value: null }, asset_definition_id: 'gas', max_amount: '0.25' }
    ] }
  }
});

let dir: string, file: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'soraswap-budget-'));
  file = path.join(dir, 'budget.json');
  writeFileSync(file, JSON.stringify({
    ...owner, maxSlippageBps: 50, remaining: { base: '2', gas: '1' }
  }), { mode: 0o600 });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('explicit replacement keeps the signer, replay guard and slippage limit and rejects pending orders', () => {
  const fresh = path.join(dir, 'new.json');
  const amounts = { base: '2', gas: '1' };
  setSpendingLimits(fresh, owner, amounts);
  expect(readBudget(fresh, owner)).toEqual({ ...owner, maxSlippageBps: 50, remaining: amounts });
  expect(() => setSpendingLimits(fresh, owner, amounts)).toThrow(/replace/);
  reserve(fresh, order(), hash);
  expect(() => setSpendingLimits(fresh, owner, amounts, true)).toThrow(/pending/);
  resolvePending(fresh, owner, hash);
  expect(() => setSpendingLimits(fresh, { ...owner, authority: 'bob' }, amounts, true)).toThrow();
  setSpendingLimits(fresh, owner, { base: '0' }, true);
  expect(readBudget(fresh, owner)).toEqual({ ...owner, lastHash: hash, maxSlippageBps: 50, remaining: { base: '0' } });
});

test('debits principal and fee ceilings exactly and persists the hash through restarts', () => {
  reserve(file, order(), hash);
  expect(readBudget(file, owner)).toMatchObject({
    remaining: { base: '0', gas: '0.75' }, pendingHash: hash, lastHash: hash
  });
  expect(() => reserve(file, order(), 'b'.repeat(64))).toThrow(/pending/);
  resolvePending(file, owner, 'c'.repeat(64));
  expect(readBudget(file, owner).pendingHash).toBe(hash);
  resolvePending(file, owner, hash);
  expect(readBudget(file, owner).pendingHash).toBeUndefined();
  expect(readBudget(file, owner).lastHash).toBe(hash);
  expect(() => reserve(file, order(), hash)).toThrow(/already/);
  expect(() => reserve(file, order(), 'b'.repeat(64))).toThrow(/budget/);
});

test('fails closed without consuming any budget on changed terms, identity, time, lock or permissions', () => {
  const original = readFileSync(file, 'utf8');
  for (const change of [
    { amountIn: '2' }, { slippageBps: 51 }, { payAssetId: 'unknown' }, { networkId: 'other' },
    { authority: 'bob' }, { expiresAtMs: Date.now() }, { feePayment: null }
  ]) expect(() => reserve(file, { ...order(), ...change }, hash)).toThrow();
  writeFileSync(file + '.lock', 'in use');
  expect(() => reserve(file, order(), hash)).toThrow(/locked/);
  expect(readFileSync(file + '.lock', 'utf8')).toBe('in use');
  chmodSync(file, 0o644);
  expect(() => readBudget(file, owner)).toThrow(/private/);
  expect(readFileSync(file, 'utf8')).toBe(original);
});

test('a runtime-only account can spend at most once even with funds left after confirmation', () => {
  const limits = { ...owner, maxSlippageBps: 50, remaining: { base: '5', gas: '1' } };
  expect(() => new OneShotBudget({ ...limits, maxSlippageBps: NaN })).toThrow();
  const budget = new OneShotBudget(limits);
  limits.remaining.base = '500';
  expect(() => reserve(budget, { ...order(), networkId: 'another' }, hash)).toThrow();
  expect(() => reserve(budget, { ...order(), amountIn: '6' }, hash)).toThrow(/budget/);
  reserve(budget, order(), hash);
  resolvePending(budget, owner, hash);
  expect(() => reserve(budget, order(), 'b'.repeat(64))).toThrow(/spent/);
  expect(readBudget(budget, owner)).toEqual({
    ...owner, maxSlippageBps: 50, remaining: { base: '3', gas: '0.75' }, lastHash: hash
  });
});

test('a fee cap is separate from principal, survives refills and covers every fee component', () => {
  const limits = { base: '500', gas: '500' };
  const feeCaps = { base: '0.1' };
  setSpendingLimits(file, owner, limits, true, feeCaps);
  setSpendingLimits(file, owner, limits, true);
  expect(readBudget(file, owner).maxFeesPerSwap).toEqual(feeCaps);
  const review = order();
  const charges = review.feePayment!.value.charge_limits;
  expect(() => reserve(file, review, hash)).toThrow(/fee cap/);
  charges[1].asset_definition_id = 'base';
  charges[1].max_amount = '0.1';
  expect(() => reserve(file, review, hash)).toThrow(/fee cap/);
  expect(readBudget(file, owner)).toEqual({ ...owner, remaining: limits, maxFeesPerSwap: feeCaps, maxSlippageBps: 50 });
  charges[1].max_amount = '0.099999999';
  reserve(file, review, hash);
  expect(readBudget(file, owner)).toMatchObject({ pendingHash: hash, remaining: { base: '497.900000001' } });
});

test('invalid or negative caps cannot replace the active policy', () => {
  const original = readFileSync(file, 'utf8');
  for (const amount of ['-0.1', '1.2e-3', 'NaN']) {
    expect(() => setSpendingLimits(file, owner, { base: '3' }, true, { base: amount })).toThrow();
    expect(readFileSync(file, 'utf8')).toBe(original);
  }
});
