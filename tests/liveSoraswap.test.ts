import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('@/services/registry', () => ({
  getRegistryEntry: (contractAddress: string) => ({
    moduleId: 'fixture',
    contractKey: 'fixture.contract',
    contractAlias: 'fixture::fixture.universal',
    contractAddress,
    dataspaceAlias: 'universal',
    dataspaceId: '0',
    codeHashHex: '11'.repeat(32),
    abiHashHex: '22'.repeat(32),
    entrypoints: ['main'],
    sourcePath: 'fixture'
  })
}));

import {
  loadCoverPolicies,
  loadLaunchpadSales,
  loadOptionSeries,
  loadOptionTickets,
  loadPerpsPositions
} from '@/services/liveSoraswap';

const originalFetch = globalThis.fetch;
const CONTRACT_ADDRESS = 'fixture-contract-address';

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
    const paths = url.searchParams.get('paths')?.split(',');
    if (paths) {
      return Response.json({
        contract_address: url.searchParams.get('contract_address'), paths, offset: 0, limit: paths.length,
        entries: paths.map((path) => {
          const field = path.split('/')[0];
          return { path, found: Object.hasOwn(values, field), value_json: values[field] };
        })
      });
    }
    const path = url.searchParams.get('path');
    const prefix = url.searchParams.get('prefix');
    const selector = path ?? prefix ?? '';
    const isSaleIndex = selector === 'SaleByIndex';
    const hasValue = isSaleIndex || Object.prototype.hasOwnProperty.call(values, selector);
    const entityId = options.entityId || '1';
    const responseSelector = path
      ? { path }
      : { prefix: options.responsePrefix ?? prefix };
    const entryPath = path ?? `${prefix}/${isSaleIndex ? 0 : entityId}`;
    return new Response(
      JSON.stringify({
        contract_address:
          options.responseContractAddress ?? url.searchParams.get('contract_address'),
        ...responseSelector,
        entries: hasValue
          ? [
              {
                path: options.entryPath ?? entryPath,
                found: true,
                value_json: isSaleIndex ? entityId : values[selector],
                ...(options.entryExtras || {})
              }
            ]
          : [],
        offset: Number(url.searchParams.get('offset') || 0),
        limit: path ? 1 : Number(url.searchParams.get('limit') || 1000),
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
  UnitPrice: '1',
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
  OptFactorySettlementAsset: 'settlement-asset',
  OptFactorySeriesKind: '1',
  OptFactorySeriesStatus: '1',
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

const optionTicketState = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  OptFactoryPositionOwner: 'alice@wonderland',
  OptFactoryPositionSeriesId: '1',
  OptFactoryPositionKind: '1',
  OptFactoryPositionNotional: '5.5',
  OptFactoryPositionPremiumPaid: '0.5',
  OptFactoryPositionCollateralLocked: '5.5',
  OptFactoryPositionStatus: '1',
  OptFactoryPositionRecordedPayout: '0',
  OptFactoryPositionSettlementReady: '0',
  OptFactoryPositionLastOracleMarkBps: '12500',
  OptFactoryPositionLastOracleSlot: '42',
  OptFactoryPositionLastAttestationHash: '77',
  ...overrides
});

const perpsPositionState = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  PerpsPositionOwner: 'alice@wonderland',
  PerpsPositionMarketId: '7',
  PerpsPositionSize: '-2',
  PerpsPositionMargin: '500',
  PerpsPositionEntryPrice: '11000',
  PerpsPositionMarkPrice: '11200',
  PerpsPositionIndexPrice: '11150',
  PerpsPositionFundingAccrued: '-3',
  PerpsPositionRealizedPnl: '4',
  PerpsPositionStatus: '1',
  PerpsPositionActiveSlot: '20',
  PerpsPositionQueuedSlot: '19',
  ...overrides
});

const coverPolicyState = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  CoverPolicyOwner: 'alice@wonderland',
  CoverPolicyLowerBound: '0.9',
  CoverPolicyUpperBound: '1.1',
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
  CoverPolicyLastObservedPrice: '1',
  CoverPolicyClaimPayout: '0',
  ...overrides
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('live SoraSwap state reads', () => {
  test('scopes launchpad state to the caller-proven exact address', async () => {
    const fetchMock = mockContractState(launchpadSaleState(), { entityId: 'sale-one' });

    await expect(
      loadLaunchpadSales('https://torii.example', CONTRACT_ADDRESS)
    ).resolves.toEqual([
      expect.objectContaining({
        id: 'sale-one',
        ownerAccountId: 'alice@wonderland',
        saleAssetId: 'sale-asset',
        paymentAssetId: 'payment-asset',
        closed: false
      })
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [input] of fetchMock.mock.calls) {
      const url = new URL(String(input));
      expect(url.searchParams.get('contract_address')).toBe(CONTRACT_ADDRESS);
    }
  });

  test('reads series only from the self-contained options factory', async () => {
    const fetchMock = mockContractState(optionSeriesState());

    await expect(
      loadOptionSeries('https://torii.example', CONTRACT_ADDRESS)
    ).resolves.toEqual([
      expect.objectContaining({
        id: '1',
        settlementAssetId: 'settlement-asset',
        kind: '1',
        status: '1',
        strikeBps: '11000',
        premiumBps: '100',
        active: true
      })
    ]);
    const [series] = await loadOptionSeries('https://torii.example', CONTRACT_ADDRESS);
    expect(series).not.toHaveProperty('strikePrice');
    expect(series).not.toHaveProperty('premium');

    for (const [input] of fetchMock.mock.calls) {
      const url = new URL(String(input));
      expect(url.searchParams.get('contract_address')).toBe(CONTRACT_ADDRESS);
      expect(url.searchParams.get('prefix') || url.searchParams.get('path')).not.toMatch(
        /^OptMgr/u
      );
    }
  });

  test('exposes the exact Perps margin field without a collateral alias', async () => {
    mockContractState(perpsPositionState());

    const positions = await loadPerpsPositions(
      'https://torii.example',
      CONTRACT_ADDRESS,
      'alice@wonderland'
    );
    expect(positions).toEqual([
      expect.objectContaining({
        id: '1',
        margin: '500',
        size: '-2'
      })
    ]);
    expect(positions[0]).not.toHaveProperty('collateral');
  });

  test('exposes exact shout oracle state without synthesizing readiness', async () => {
    mockContractState(optionTicketState());

    await expect(
      loadOptionTickets('https://torii.example', CONTRACT_ADDRESS, 'alice@wonderland')
    ).resolves.toEqual([
      expect.objectContaining({
        lastOracleMarkBps: '12500',
        lastOracleSlot: '42',
        lastAttestationHash: '77',
        settlementReady: false
      })
    ]);
  });

  test('rejects an entity when a canonical field is missing', async () => {
    const state = launchpadSaleState();
    delete state.PaymentAsset;
    mockContractState(state);

    await expect(
      loadLaunchpadSales('https://torii.example', CONTRACT_ADDRESS)
    ).rejects.toThrow('Contract state PaymentAsset/json-"1" is missing.');
  });

  test('rejects JSON numbers and non-canonical decimal strings', async () => {
    mockContractState(launchpadSaleState({ Raised: 500 }));
    await expect(
      loadLaunchpadSales('https://torii.example', CONTRACT_ADDRESS)
    ).rejects.toThrow('Contract state Raised/1 is not a canonical quantity.');

    mockContractState(launchpadSaleState({ UnitPrice: '1.00' }));
    await expect(
      loadLaunchpadSales('https://torii.example', CONTRACT_ADDRESS)
    ).rejects.toThrow('Contract state UnitPrice/1 is not a canonical decimal.');
  });

  test('rejects a boolean instead of coercing it into a state flag', async () => {
    mockContractState(launchpadSaleState({ Closed: false }));

    await expect(
      loadLaunchpadSales('https://torii.example', CONTRACT_ADDRESS)
    ).rejects.toThrow('Contract state Closed/1 is not a canonical integer.');
  });

  test('requires the factory-native series status map', async () => {
    const state = optionSeriesState();
    delete state.OptFactorySeriesStatus;
    mockContractState(state);

    await expect(
      loadOptionSeries('https://torii.example', CONTRACT_ADDRESS)
    ).rejects.toThrow('Contract state OptFactorySeriesStatus/1 is missing.');
  });

  test('rejects responses from an address other than the queried deployment', async () => {
    mockContractState(launchpadSaleState(), {
      responseContractAddress: 'different-contract'
    });

    await expect(
      loadLaunchpadSales('https://torii.example', CONTRACT_ADDRESS)
    ).rejects.toThrow(/not bound to the requested address/i);
  });

  test('rejects responses scoped to a different prefix', async () => {
    mockContractState(launchpadSaleState(), { responsePrefix: 'Other' });

    await expect(
      loadLaunchpadSales('https://torii.example', CONTRACT_ADDRESS)
    ).rejects.toThrow(/selector is not bound to the exact request/i);
  });

  test('rejects out-of-scope state entry paths', async () => {
    mockContractState(launchpadSaleState(), { entryPath: 'Other/1' });

    await expect(
      loadLaunchpadSales('https://torii.example', CONTRACT_ADDRESS)
    ).rejects.toThrow(/path is outside the exact request selector/i);
  });

  test('rejects compatibility fields outside the exact state response', async () => {
    mockContractState(launchpadSaleState(), {
      entryExtras: { decode_error: null }
    });
    await expect(
      loadLaunchpadSales('https://torii.example', CONTRACT_ADDRESS)
    ).rejects.toThrow(/unsupported: decode_error/i);

    mockContractState(launchpadSaleState(), {
      responseExtras: { next_offset: null }
    });
    await expect(
      loadLaunchpadSales('https://torii.example', CONTRACT_ADDRESS)
    ).rejects.toThrow(/next_offset must be a positive safe integer/i);
  });

  test('decodes current cover state without retired synthetic fields', async () => {
    mockContractState(coverPolicyState());

    const [policy] = await loadCoverPolicies(
      'https://torii.example',
      CONTRACT_ADDRESS
    );

    expect(policy).toMatchObject({
      ownerAccountId: 'alice@wonderland',
      status: '2',
      active: false,
      expired: false,
      lastOracleSlot: '42',
      claimPayout: '0'
    });
    expect(policy).not.toHaveProperty('claimCount');
    expect(policy).not.toHaveProperty('riskVaultContractHex');
    expect(policy).not.toHaveProperty('payoutBps');
  });

  test('maps cover status 4 to expired', async () => {
    mockContractState(coverPolicyState({ CoverPolicyStatus: '4' }));

    const [policy] = await loadCoverPolicies(
      'https://torii.example',
      CONTRACT_ADDRESS
    );
    expect(policy).toMatchObject({ status: '4', active: false, expired: true });
  });
});
