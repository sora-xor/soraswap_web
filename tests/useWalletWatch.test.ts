import { effectScope, ref } from 'vue';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { useWalletWatch } from '@/composables/useWalletWatch';
import { toriiClient } from '@/services/torii';
import type { AccountAssetPage, AccountTransactionPage } from '@/types';

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

const assets = (id: string): AccountAssetPage => ({
  items: [{
    asset: id,
    account_id: 'i105owner',
    scope: 'global',
    asset_name: id.split('#', 1)[0] ?? id,
    asset_alias: null,
    quantity: '1',
    primary_alias: null,
    primary_alias_name: null,
    primary_alias_dataspace: null,
    primary_alias_domain: null,
    has_primary_alias: false
  }],
  has_more: false,
  count_mode: 'bounded'
});
const transactions = (hash: string): AccountTransactionPage => ({
  items: [{ entrypoint_hash: hash, result_ok: true }],
  has_more: false,
  count_mode: 'bounded'
});
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useWalletWatch request ordering', () => {
  test('clears immediately and ignores the previous endpoint response', async () => {
    const oldAssets = deferred<AccountAssetPage>();
    const oldTransactions = deferred<AccountTransactionPage>();
    const nextAssets = deferred<AccountAssetPage>();
    const nextTransactions = deferred<AccountTransactionPage>();
    vi.spyOn(toriiClient, 'fetchAccountAssets').mockImplementation((url) =>
      url === 'https://old.example' ? oldAssets.promise : nextAssets.promise
    );
    vi.spyOn(toriiClient, 'fetchAccountTransactions').mockImplementation((url) =>
      url === 'https://old.example' ? oldTransactions.promise : nextTransactions.promise
    );

    const endpoint = ref('https://old.example');
    const scope = effectScope();
    const wallet = scope.run(() => useWalletWatch(endpoint));
    if (!wallet) throw new Error('wallet watch scope did not initialize');
    wallet.setAccountId('alice');
    endpoint.value = 'https://next.example';

    expect(wallet.state.value.assets).toEqual([]);
    expect(wallet.state.value.transactions).toEqual([]);
    expect(wallet.state.value.loading).toBe(true);

    oldAssets.resolve(assets('old#asset'));
    oldTransactions.resolve(transactions('old-hash'));
    await flush();
    expect(wallet.state.value.assets).toEqual([]);
    expect(wallet.state.value.loading).toBe(true);

    nextAssets.resolve(assets('next#asset'));
    nextTransactions.resolve(transactions('next-hash'));
    await flush();
    expect(wallet.state.value.assets).toEqual(assets('next#asset').items);
    expect(wallet.state.value.transactions).toEqual(transactions('next-hash').items);
    expect(wallet.state.value.loading).toBe(false);
    scope.stop();
  });

  test('ignores an obsolete account failure after a new account succeeds', async () => {
    const aliceAssets = deferred<AccountAssetPage>();
    const aliceTransactions = deferred<AccountTransactionPage>();
    vi.spyOn(toriiClient, 'fetchAccountAssets').mockImplementation((_url, accountId) =>
      accountId === 'alice' ? aliceAssets.promise : Promise.resolve(assets('bob#asset'))
    );
    vi.spyOn(toriiClient, 'fetchAccountTransactions').mockImplementation((_url, accountId) =>
      accountId === 'alice' ? aliceTransactions.promise : Promise.resolve(transactions('bob-hash'))
    );

    const scope = effectScope();
    const wallet = scope.run(() => useWalletWatch(ref('https://torii.example')));
    if (!wallet) throw new Error('wallet watch scope did not initialize');
    wallet.setAccountId('alice');
    wallet.setAccountId('bob');
    await flush();

    aliceAssets.reject(new Error('stale alice failure'));
    aliceTransactions.resolve(transactions('alice-hash'));
    await flush();
    expect(wallet.state.value.accountId).toBe('bob');
    expect(wallet.state.value.assets).toEqual(assets('bob#asset').items);
    expect(wallet.state.value.error).toBeNull();
    expect(wallet.state.value.loading).toBe(false);
    scope.stop();
  });
});
