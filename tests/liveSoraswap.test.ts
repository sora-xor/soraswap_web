import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('@/services/registry', () => ({
  resolveContractAddressForRole: (role: string) => `contract-${role}`
}));

import {
  loadCoverPolicies,
  loadLaunchpadSales,
  loadOptionSeries
} from '@/services/liveSoraswap';

const originalFetch = globalThis.fetch;

interface ContractStateMockOptions {
  entityId?: string;
  responseContractAddress?: string;
  responsePrefix?: string;
  entryPath?: string;
  responseExtras?: Record<string, unknown>;
  entryExtras?: Record<string, unknown>;
}

const mockContractState = (
  values: Record<string, unknown>,
  options: ContractStateMockOptions = {}
) => {
  const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    const url = new URL(String(input));
    const prefix = url.searchParams.get('prefix') || '';
    const hasValue = Object.prototype.hasOwnProperty.call(values, prefix);
    const entityId = options.entityId || '1';
    return new Response(
      JSON.stringify({
        contract_address:
          options.responseContractAddress ?? url.searchParams.get('contract_address'),
        prefix: options.responsePrefix ?? prefix,
        entries: hasValue
          ? [
              {
                path: options.entryPath ?? `${prefix}/${entityId}`,
                found: true,
                value_json: values[prefix],
                ...(options.entryExtras || {})
              }
            ]
          : [],
        offset: Number(url.searchParams.get('offset') || 0),
        limit: Number(url.searchParams.get('limit') || 1000),
        ...(options.responseExtras || {})
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  });
  globalThis.fetch = fetchMock;
  return fetchMock;
};

const launchpadSaleState = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  SaleOwner: 'alice@wonderland',
  SaleAsset: 'sale-asset',
  PaymentAsset: 'payment-asset',
  Treasury: 'treasury@wonderland',
  UnitPrice: '1.00',
  SoftCap: '100',
  HardCap: '1000',
  Raised: '500',
  Sold: '250',
  SeedInventory: '0',
  SeedPaymentUsed: '0',
  SeedSaleUsed: '0',
  ClaimInventory: '250',
  ClaimedSupply: '0',
  RefundedPayment: '0',
  Closed: '0',
  Successful: '0',
  Seeded: '0',
  ClaimStartSlot: '100',
  ClaimEndSlot: '200',
  ...overrides
});

const optionSeriesState = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  OptMgrSeriesUnderlyingAsset: 'underlying-asset',
  OptMgrSeriesQuoteAsset: 'quote-asset',
  OptMgrSeriesStatus: '1',
  OptFactorySeriesKind: '1',
  OptFactorySeriesMaxNotional: '1000',
  OptFactorySeriesPremiumBps: '100',
  OptFactorySeriesStrikeBps: '11000',
  OptFactorySeriesCollateralMultiplierBps: '10000',
  OptFactorySeriesExpirySlot: '500',
  OptFactorySeriesOpenNotional: '100',
  OptFactorySeriesUtilisationBps: '1000',
  OptFactorySeriesSettlementReady: '0',
  ...overrides
});

const coverPolicyState = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  CoverPolicyOwner: 'alice@wonderland',
  CoverPolicyLowerBound: '0.90',
  CoverPolicyUpperBound: '1.10',
  CoverPolicyPayoutAmount: '10',
  CoverPolicyMonitoringWindowSlots: '100',
  CoverPolicyRequiredObservations: '3',
  CoverPolicyCoveredNotional: '100',
  CoverPolicyPremiumPaid: '1',
  CoverPolicyStatus: '2',
  CoverPolicyRegistrationSlot: '10',
  CoverPolicyBreachElapsedSlots: '0',
  CoverPolicyObservationCount: '0',
  CoverPolicyLastOracleSlot: '42',
  CoverPolicyLastObservedPrice: '1.00',
  CoverPolicyClaimPayout: '0',
  ...overrides
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('live SoraSwap state reads', () => {
  test('scopes launchpad reads and accepts a complete canonical Name-keyed entity', async () => {
    const fetchMock = mockContractState(launchpadSaleState(), { entityId: 'sale/one' });

    await expect(loadLaunchpadSales('https://torii.example')).resolves.toEqual([
      expect.objectContaining({
        id: 'sale/one',
        ownerAccountId: 'alice@wonderland',
        saleAssetId: 'sale-asset',
        paymentAssetId: 'payment-asset',
        closed: false
      })
    ]);

    expect(fetchMock).toHaveBeenCalled();
    for (const [input] of fetchMock.mock.calls) {
      const url = new URL(String(input));
      expect(url.searchParams.get('contract_address')).toBe('contract-launchpadSaleFactory');
    }
  });

  test('uses the manager and factory scopes for their respective options maps', async () => {
    const fetchMock = mockContractState({});

    await expect(loadOptionSeries('https://torii.example')).resolves.toEqual([]);

    for (const [input] of fetchMock.mock.calls) {
      const url = new URL(String(input));
      const prefix = url.searchParams.get('prefix') || '';
      expect(url.searchParams.get('contract_address')).toBe(
        prefix.startsWith('OptMgr') ? 'contract-optionsManager' : 'contract-optionsFactory'
      );
    }
  });

  test('rejects an entity when a canonical field is missing', async () => {
    const state = launchpadSaleState();
    delete state.PaymentAsset;
    mockContractState(state);

    await expect(loadLaunchpadSales('https://torii.example')).rejects.toThrow(
      'Contract state PaymentAsset/1 is missing.'
    );
  });

  test('rejects a JSON number where canonical numeric state is a string', async () => {
    mockContractState(launchpadSaleState({ Raised: 500 }));

    await expect(loadLaunchpadSales('https://torii.example')).rejects.toThrow(
      'Contract state Raised/1 is not a canonical quantity.'
    );
  });

  test('rejects a boolean instead of coercing it into a numeric state flag', async () => {
    mockContractState(launchpadSaleState({ Closed: false }));

    await expect(loadLaunchpadSales('https://torii.example')).rejects.toThrow(
      'Contract state Closed/1 is not a canonical integer.'
    );
  });

  test('does not synthesize an options manager status from factory state', async () => {
    const state = optionSeriesState();
    delete state.OptMgrSeriesStatus;
    mockContractState(state);

    await expect(loadOptionSeries('https://torii.example')).rejects.toThrow(
      'Contract state OptMgrSeriesStatus/1 is missing.'
    );
  });

  test('rejects responses from an address other than the queried deployment', async () => {
    mockContractState(launchpadSaleState(), { responseContractAddress: 'different-contract' });

    await expect(loadLaunchpadSales('https://torii.example')).rejects.toThrow(
      'returned an unexpected contract address'
    );
  });

  test('rejects responses scoped to a prefix other than the requested state map', async () => {
    mockContractState(launchpadSaleState(), { responsePrefix: 'Other' });

    await expect(loadLaunchpadSales('https://torii.example')).rejects.toThrow(
      'returned an unexpected prefix'
    );
  });

  test('rejects out-of-scope state entry paths', async () => {
    mockContractState(launchpadSaleState(), { entryPath: 'Other/1' });

    await expect(loadLaunchpadSales('https://torii.example')).rejects.toThrow(
      'returned an out-of-scope entry path'
    );
  });

  test('rejects compatibility fields outside the exact decoded prefix response', async () => {
    mockContractState(launchpadSaleState(), {
      entryExtras: { decode_error: null }
    });

    await expect(loadLaunchpadSales('https://torii.example')).rejects.toThrow(
      /unsupported fields: decode_error/i
    );

    mockContractState(launchpadSaleState(), {
      responseExtras: { next_offset: null }
    });

    await expect(loadLaunchpadSales('https://torii.example')).rejects.toThrow(
      /invalid next offset/i
    );
  });

  test('decodes complete current cover state without retired synthetic fields', async () => {
    mockContractState(coverPolicyState());

    const [policy] = await loadCoverPolicies('https://torii.example');

    expect(policy).toMatchObject({
      ownerAccountId: 'alice@wonderland',
      status: '2',
      active: false,
      expired: false,
      lastOracleSlot: '42',
      claimPayout: '0'
    });
    expect(policy).not.toHaveProperty('claimCount');
    expect(policy).not.toHaveProperty('settlementAssetId');
    expect(policy).not.toHaveProperty('payoutBps');
  });

  test('maps cover status 4 to expired', async () => {
    mockContractState(coverPolicyState({ CoverPolicyStatus: '4' }));

    const [policy] = await loadCoverPolicies('https://torii.example');
    expect(policy).toMatchObject({ status: '4', active: false, expired: true });
  });
});
