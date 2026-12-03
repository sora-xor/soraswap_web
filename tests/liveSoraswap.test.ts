import { afterEach, describe, expect, test, vi } from 'vitest';
import { loadLaunchpadSale, loadLaunchpadSales } from '@/services/liveSoraswap';
import { resolveContractAliasForRole } from '@/services/registry';

const originalFetch = globalThis.fetch;

const jsonResponse = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      'Content-Type': 'application/json'
    }
  });

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('live SoraSwap state loaders', () => {
  test('loads launchpad sales from contract-scoped Iroha state paths', async () => {
    const launchpadContractAlias = resolveContractAliasForRole('launchpadSaleFactory');
    expect(launchpadContractAlias).toBeTruthy();

    const stateValues: Record<string, unknown> = {
      'SaleAsset/codextokensale20260529152016': '64JNaHdQwttwAUmZkgbTCrW3KUuC',
      'PaymentAsset/codextokensale20260529152016': '6TEAJqbb8oEPmLncoNiMRbLEK6tw',
      'Treasury/codextokensale20260529152016': 'testu1',
      'UnitPrice/codextokensale20260529152016': '1',
      'SoftCap/codextokensale20260529152016': '1',
      'HardCap/codextokensale20260529152016': '1000',
      'Raised/codextokensale20260529152016': '0',
      'Sold/codextokensale20260529152016': '0',
      'SeedInventory/codextokensale20260529152016': '250',
      'SeedPaymentUsed/codextokensale20260529152016': '0',
      'SeedSaleUsed/codextokensale20260529152016': '0',
      'ClaimInventory/codextokensale20260529152016': '1000',
      'ClaimedSupply/codextokensale20260529152016': '0',
      'RefundedPayment/codextokensale20260529152016': '0',
      'Closed/codextokensale20260529152016': '0',
      'Successful/codextokensale20260529152016': '0',
      'Seeded/codextokensale20260529152016': '0',
      'ClaimStartSlot/codextokensale20260529152016': '0',
      'ClaimEndSlot/codextokensale20260529152016': '0'
    };

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      expect(url.pathname).toBe('/v1/contracts/state');
      expect(url.searchParams.get('contract_alias')).toBe(launchpadContractAlias);
      expect(url.searchParams.get('include_value')).toBe('true');
      expect(url.searchParams.get('decode')).toBe('json');

      if (url.searchParams.get('prefix') === 'SaleByIndex') {
        return jsonResponse({
          contract_alias: launchpadContractAlias,
          prefix: 'SaleByIndex',
          entries: [
            {
              path: 'SaleByIndex/2',
              found: true,
              value_json: 'codextokensale20260529152016'
            }
          ],
          offset: 0,
          limit: 1000
        });
      }

      const paths = url.searchParams.get('paths')?.split(',') || [];
      expect(paths).toContain('SaleAsset/codextokensale20260529152016');
      expect(paths).toContain('ClaimInventory/codextokensale20260529152016');
      return jsonResponse({
        contract_alias: launchpadContractAlias,
        paths,
        entries: paths.map((path) => ({
          path,
          found: Object.hasOwn(stateValues, path),
          value_json: stateValues[path]
        })),
        offset: 0,
        limit: paths.length
      });
    });

    globalThis.fetch = fetchMock;

    await expect(loadLaunchpadSales('https://taira.sora.org')).resolves.toEqual([
      {
        id: 'codextokensale20260529152016',
        saleAssetId: '64JNaHdQwttwAUmZkgbTCrW3KUuC',
        paymentAssetId: '6TEAJqbb8oEPmLncoNiMRbLEK6tw',
        treasuryAccountId: 'testu1',
        unitPrice: '1',
        softCap: '1',
        hardCap: '1000',
        raised: '0',
        sold: '0',
        seedInventory: '250',
        seededPaymentUsed: '0',
        seededSaleUsed: '0',
        claimInventory: '1000',
        claimedSupply: '0',
        refundedPayment: '0',
        closed: false,
        successful: false,
        seeded: false,
        claimStartSlot: '0',
        claimEndSlot: '0'
      }
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('loads one launchpad sale directly from contract state paths', async () => {
    const launchpadContractAlias = resolveContractAliasForRole('launchpadSaleFactory');
    const saleId = 'ui_sale_live';
    const stateValues: Record<string, unknown> = {
      [`SaleAsset/${saleId}`]: 'sale-asset-id',
      [`PaymentAsset/${saleId}`]: 'payment-asset-id',
      [`Treasury/${saleId}`]: 'testu1',
      [`UnitPrice/${saleId}`]: '1',
      [`SoftCap/${saleId}`]: '1',
      [`HardCap/${saleId}`]: '1000',
      [`Raised/${saleId}`]: '0',
      [`Sold/${saleId}`]: '0',
      [`SeedInventory/${saleId}`]: '100',
      [`SeedPaymentUsed/${saleId}`]: '0',
      [`SeedSaleUsed/${saleId}`]: '0',
      [`ClaimInventory/${saleId}`]: '1000',
      [`ClaimedSupply/${saleId}`]: '0',
      [`RefundedPayment/${saleId}`]: '0',
      [`Closed/${saleId}`]: '0',
      [`Successful/${saleId}`]: '0',
      [`Seeded/${saleId}`]: '0',
      [`ClaimStartSlot/${saleId}`]: '0',
      [`ClaimEndSlot/${saleId}`]: '0'
    };

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      expect(url.pathname).toBe('/v1/contracts/state');
      expect(url.searchParams.get('contract_alias')).toBe(launchpadContractAlias);
      expect(url.searchParams.get('include_value')).toBe('true');
      expect(url.searchParams.get('decode')).toBe('json');
      const paths = url.searchParams.get('paths')?.split(',') || [];
      return jsonResponse({
        contract_alias: launchpadContractAlias,
        paths,
        entries: paths.map((path) => ({
          path,
          found: Object.hasOwn(stateValues, path),
          value_json: stateValues[path]
        })),
        offset: 0,
        limit: paths.length
      });
    });

    globalThis.fetch = fetchMock;

    await expect(loadLaunchpadSale('https://taira.sora.org', saleId)).resolves.toEqual({
      id: saleId,
      saleAssetId: 'sale-asset-id',
      paymentAssetId: 'payment-asset-id',
      treasuryAccountId: 'testu1',
      unitPrice: '1',
      softCap: '1',
      hardCap: '1000',
      raised: '0',
      sold: '0',
      seedInventory: '100',
      seededPaymentUsed: '0',
      seededSaleUsed: '0',
      claimInventory: '1000',
      claimedSupply: '0',
      refundedPayment: '0',
      closed: false,
      successful: false,
      seeded: false,
      claimStartSlot: '0',
      claimEndSlot: '0'
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
