import { afterEach, describe, expect, test, vi } from 'vitest';
import { loadLaunchpadSales } from '@/services/liveSoraswap';

const originalFetch = globalThis.fetch;

const installLaunchpadState = (unitPrice: unknown) => {
  globalThis.fetch = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(input.toString());
    const contractAlias = url.searchParams.get('contract_alias');
    const prefix = url.searchParams.get('prefix');
    if (!contractAlias || !prefix) throw new Error('unexpected contract-state request');

    const value = prefix === 'SaleAsset' ? '6TEAJqbb8oEPmLncoNiMRbLEK6tw' :
      prefix === 'UnitPrice' ? unitPrice : undefined;
    const entries = value === undefined ? [] : [{
      path: `${prefix}/sale-one`,
      found: true,
      value_json: value
    }];
    return new Response(JSON.stringify({
      contract_address: 'tairac1111111111111111111111111111111111111111111111111111111111',
      contract_alias: contractAlias,
      prefix,
      entries,
      offset: 0,
      limit: 1000
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
};

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('current durable-state numeric encoding', () => {
  test('accepts canonical numeric strings', async () => {
    installLaunchpadState('1.25');
    await expect(loadLaunchpadSales('https://taira.sora.org')).resolves.toMatchObject([
      { id: 'sale-one', unitPrice: '1.25' }
    ]);
  });

  test('rejects predecessor JSON-number values', async () => {
    installLaunchpadState(1.25);
    await expect(loadLaunchpadSales('https://taira.sora.org')).rejects.toThrow(
      'Contract state numeric values must use the current canonical string encoding.'
    );
  });
});
