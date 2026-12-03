import { fetchContractState } from '@/services/contracts';
import { resolveContractAliasForRole } from '@/services/registry';
import type {
  ContractStateEntry,
  LiveAutomationJob,
  LiveCoverPolicy,
  LiveFarmPosition,
  LiveLaunchpadAllocation,
  LiveLaunchpadSale,
  LiveOptionSeries,
  LiveOptionTicket,
  LivePerpsPosition
} from '@/types';

interface LogicalStateEntry {
  key: string;
  value: unknown;
}

const DEFAULT_PREFIX_LIMIT = 1000;
const CONTRACT_STATE_PATH_CHUNK_SIZE = 80;
const LAUNCHPAD_SALE_STATE_FIELDS = [
  'SaleAsset',
  'PaymentAsset',
  'Treasury',
  'UnitPrice',
  'SoftCap',
  'HardCap',
  'Raised',
  'Sold',
  'SeedInventory',
  'SeedPaymentUsed',
  'SeedSaleUsed',
  'ClaimInventory',
  'ClaimedSupply',
  'RefundedPayment',
  'Closed',
  'Successful',
  'Seeded',
  'ClaimStartSlot',
  'ClaimEndSlot'
] as const;

const logicalKeySuffix = (path: string, prefix: string) => {
  const expectedPrefix = `${prefix}/`;
  if (path.startsWith(expectedPrefix)) {
    return path.slice(expectedPrefix.length);
  }
  return null;
};

const normalizeNumberLike = (value: unknown, fallback = '0') => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value === 'string' && value.trim() !== '') {
    return value.trim();
  }
  if (typeof value === 'boolean') {
    return value ? '1' : '0';
  }
  return fallback;
};

const normalizeStringLike = (value: unknown) =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

const normalizeFlag = (value: unknown) => normalizeNumberLike(value) !== '0';

const sortByKey = <T extends { id: string }>(items: T[]) =>
  [...items].sort((left, right) => left.id.localeCompare(right.id));

const requireContractAlias = (role: 'launchpadSaleFactory') => {
  const contractAlias = resolveContractAliasForRole(role);
  if (!contractAlias) {
    throw new Error(`Missing deployed contract alias for ${role}.`);
  }
  return contractAlias;
};

const requireStringLike = (label: string, value: unknown) => {
  const normalized = normalizeStringLike(value);
  if (!normalized) {
    throw new Error(`Missing ${label} in launchpad contract state.`);
  }
  return normalized;
};

const chunkItems = <T>(items: T[], size: number) => {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
};

const fetchLogicalMapEntries = async (
  baseUrl: string,
  prefix: string,
  contractAlias?: string
): Promise<LogicalStateEntry[]> => {
  let offset = 0;
  const entries: LogicalStateEntry[] = [];

  while (true) {
    const response = await fetchContractState(baseUrl, {
      contract_alias: contractAlias,
      prefix,
      offset,
      limit: DEFAULT_PREFIX_LIMIT,
      include_value: true,
      decode: 'json'
    });

    response.entries.forEach((entry: ContractStateEntry) => {
      const key = logicalKeySuffix(entry.path, prefix);
      if (!key) return;
      entries.push({
        key,
        value: entry.value_json
      });
    });

    if (response.next_offset === undefined || response.next_offset === null) {
      break;
    }
    offset = response.next_offset;
  }

  return entries;
};

const fetchLogicalMap = async (baseUrl: string, prefix: string, contractAlias?: string) =>
  new Map((await fetchLogicalMapEntries(baseUrl, prefix, contractAlias)).map((entry) => [entry.key, entry.value]));

const fetchContractStatePaths = async (baseUrl: string, paths: string[], contractAlias: string) => {
  const values = new Map<string, unknown>();

  for (const chunk of chunkItems(paths, CONTRACT_STATE_PATH_CHUNK_SIZE)) {
    const response = await fetchContractState(baseUrl, {
      contract_alias: contractAlias,
      paths: chunk.join(','),
      include_value: true,
      decode: 'json'
    });

    response.entries.forEach((entry: ContractStateEntry) => {
      if (entry.found) {
        values.set(entry.path, entry.value_json);
      }
    });
  }

  return values;
};

const launchpadSaleFromState = (id: string, saleState: Map<string, unknown>): LiveLaunchpadSale | null => {
  if (!saleState.has(`SaleAsset/${id}`) || !saleState.has(`PaymentAsset/${id}`)) {
    return null;
  }
  const getSaleState = (field: (typeof LAUNCHPAD_SALE_STATE_FIELDS)[number]) => saleState.get(`${field}/${id}`);
  return {
    id,
    saleAssetId: requireStringLike(`SaleAsset/${id}`, getSaleState('SaleAsset')),
    paymentAssetId: requireStringLike(`PaymentAsset/${id}`, getSaleState('PaymentAsset')),
    treasuryAccountId: requireStringLike(`Treasury/${id}`, getSaleState('Treasury')),
    unitPrice: normalizeNumberLike(getSaleState('UnitPrice')),
    softCap: normalizeNumberLike(getSaleState('SoftCap')),
    hardCap: normalizeNumberLike(getSaleState('HardCap')),
    raised: normalizeNumberLike(getSaleState('Raised')),
    sold: normalizeNumberLike(getSaleState('Sold')),
    seedInventory: normalizeNumberLike(getSaleState('SeedInventory')),
    seededPaymentUsed: normalizeNumberLike(getSaleState('SeedPaymentUsed')),
    seededSaleUsed: normalizeNumberLike(getSaleState('SeedSaleUsed')),
    claimInventory: normalizeNumberLike(getSaleState('ClaimInventory')),
    claimedSupply: normalizeNumberLike(getSaleState('ClaimedSupply')),
    refundedPayment: normalizeNumberLike(getSaleState('RefundedPayment')),
    closed: normalizeFlag(getSaleState('Closed')),
    successful: normalizeFlag(getSaleState('Successful')),
    seeded: normalizeFlag(getSaleState('Seeded')),
    claimStartSlot: normalizeNumberLike(getSaleState('ClaimStartSlot')),
    claimEndSlot: normalizeNumberLike(getSaleState('ClaimEndSlot'))
  };
};

export const loadLaunchpadSale = async (baseUrl: string, id: string): Promise<LiveLaunchpadSale | null> => {
  const saleId = id.trim();
  if (!saleId) {
    throw new Error('Sale id is required.');
  }
  const launchpadContractAlias = requireContractAlias('launchpadSaleFactory');
  const saleState = await fetchContractStatePaths(
    baseUrl,
    LAUNCHPAD_SALE_STATE_FIELDS.map((field) => `${field}/${saleId}`),
    launchpadContractAlias
  );
  return launchpadSaleFromState(saleId, saleState);
};

export const loadLaunchpadSales = async (baseUrl: string): Promise<LiveLaunchpadSale[]> => {
  const launchpadContractAlias = requireContractAlias('launchpadSaleFactory');
  const saleByIndex = await fetchLogicalMap(baseUrl, 'SaleByIndex', launchpadContractAlias);
  const saleIds = Array.from(saleByIndex.entries())
    .sort(([left], [right]) => Number(left) - Number(right) || left.localeCompare(right))
    .map(([, sale]) => normalizeStringLike(sale))
    .filter((sale): sale is string => Boolean(sale));

  if (saleIds.length === 0) {
    return [];
  }

  const saleState = await fetchContractStatePaths(
    baseUrl,
    saleIds.flatMap((sale) => LAUNCHPAD_SALE_STATE_FIELDS.map((field) => `${field}/${sale}`)),
    launchpadContractAlias
  );
  const sales = saleIds
    .map((id) => launchpadSaleFromState(id, saleState))
    .filter((sale): sale is LiveLaunchpadSale => Boolean(sale));

  return sortByKey(sales);
};

export const loadLaunchpadAllocations = async (
  baseUrl: string,
  buyerAccountId: string
): Promise<LiveLaunchpadAllocation[]> => {
  const launchpadContractAlias = requireContractAlias('launchpadSaleFactory');
  const [
    allocationBuyer,
    allocationSale,
    allocationPaymentAmount,
    allocationSaleAmount,
    allocationClaimed,
    allocationRefunded
  ] = await Promise.all([
    fetchLogicalMap(baseUrl, 'AllocationBuyer', launchpadContractAlias),
    fetchLogicalMap(baseUrl, 'AllocationSale', launchpadContractAlias),
    fetchLogicalMap(baseUrl, 'AllocationPaymentAmount', launchpadContractAlias),
    fetchLogicalMap(baseUrl, 'AllocationSaleAmount', launchpadContractAlias),
    fetchLogicalMap(baseUrl, 'AllocationClaimed', launchpadContractAlias),
    fetchLogicalMap(baseUrl, 'AllocationRefunded', launchpadContractAlias)
  ]);

  const allocations = Array.from(allocationBuyer.entries())
    .filter(([, buyer]) => normalizeStringLike(buyer) === buyerAccountId)
    .map(([id, buyer]) => ({
      id,
      saleId: normalizeStringLike(allocationSale.get(id)) || '',
      buyerAccountId: normalizeStringLike(buyer) || buyerAccountId,
      paymentAmount: normalizeNumberLike(allocationPaymentAmount.get(id)),
      saleAmount: normalizeNumberLike(allocationSaleAmount.get(id)),
      claimedAmount: normalizeNumberLike(allocationClaimed.get(id)),
      refunded: normalizeFlag(allocationRefunded.get(id))
    }));

  return sortByKey(allocations);
};

export const loadOptionSeries = async (baseUrl: string): Promise<LiveOptionSeries[]> => {
  const [
    underlyingAsset,
    quoteAsset,
    managerStatus,
    factoryKind,
    maxNotional,
    premiumBps,
    strikeBps,
    collateralMultiplierBps,
    expirySlot,
    openNotional,
    utilisationBps,
    settlementReady
  ] = await Promise.all([
    fetchLogicalMap(baseUrl, 'OptMgrSeriesUnderlyingAsset'),
    fetchLogicalMap(baseUrl, 'OptMgrSeriesQuoteAsset'),
    fetchLogicalMap(baseUrl, 'OptMgrSeriesStatus'),
    fetchLogicalMap(baseUrl, 'OptFactorySeriesKind'),
    fetchLogicalMap(baseUrl, 'OptFactorySeriesMaxNotional'),
    fetchLogicalMap(baseUrl, 'OptFactorySeriesPremiumBps'),
    fetchLogicalMap(baseUrl, 'OptFactorySeriesStrikeBps'),
    fetchLogicalMap(baseUrl, 'OptFactorySeriesCollateralMultiplierBps'),
    fetchLogicalMap(baseUrl, 'OptFactorySeriesExpirySlot'),
    fetchLogicalMap(baseUrl, 'OptFactorySeriesOpenNotional'),
    fetchLogicalMap(baseUrl, 'OptFactorySeriesUtilisationBps'),
    fetchLogicalMap(baseUrl, 'OptFactorySeriesSettlementReady')
  ]);

  const seriesIds = new Set([...underlyingAsset.keys(), ...factoryKind.keys()]);
  const series = Array.from(seriesIds).map((id) => {
    const status = normalizeNumberLike(managerStatus.get(id), normalizeFlag(factoryKind.get(id)) ? '1' : '0');
    const active = status === '1';
    const notional = normalizeNumberLike(openNotional.get(id));
    return {
    id,
    underlyingAssetId: normalizeStringLike(underlyingAsset.get(id)) || '',
      settlementAssetId: normalizeStringLike(quoteAsset.get(id)) || '',
      treasuryAccountId: null,
      kind: normalizeNumberLike(factoryKind.get(id)),
      maxNotional: normalizeNumberLike(maxNotional.get(id)),
      openNotional: notional,
      utilisationBps: normalizeNumberLike(utilisationBps.get(id)),
      collateralMultiplierBps: normalizeNumberLike(collateralMultiplierBps.get(id)),
      status,
      settlementReady: normalizeFlag(settlementReady.get(id)),
      strikePrice: normalizeNumberLike(strikeBps.get(id)),
      premium: normalizeNumberLike(premiumBps.get(id)),
    expirySlot: normalizeNumberLike(expirySlot.get(id)),
      active,
      ticketsIssued: notional,
      ticketsExercised: '0',
      ticketsVoided: '0',
      collateralInventory: '0',
      collateralReserved: normalizeNumberLike(openNotional.get(id))
    };
  });

  return sortByKey(series);
};

export const loadOptionTickets = async (
  baseUrl: string,
  ownerAccountId: string
): Promise<LiveOptionTicket[]> => {
  const [
    positionOwner,
    positionSeries,
    positionKind,
    positionNotional,
    positionPremiumPaid,
    positionCollateralLocked,
    positionStatus,
    positionRecordedPayout,
    positionSettlementReady
  ] = await Promise.all([
    fetchLogicalMap(baseUrl, 'OptFactoryPositionOwner'),
    fetchLogicalMap(baseUrl, 'OptFactoryPositionSeriesId'),
    fetchLogicalMap(baseUrl, 'OptFactoryPositionKind'),
    fetchLogicalMap(baseUrl, 'OptFactoryPositionNotional'),
    fetchLogicalMap(baseUrl, 'OptFactoryPositionPremiumPaid'),
    fetchLogicalMap(baseUrl, 'OptFactoryPositionCollateralLocked'),
    fetchLogicalMap(baseUrl, 'OptFactoryPositionStatus'),
    fetchLogicalMap(baseUrl, 'OptFactoryPositionRecordedPayout'),
    fetchLogicalMap(baseUrl, 'OptFactoryPositionSettlementReady')
  ]);

  const tickets = Array.from(positionOwner.entries())
    .filter(([, owner]) => normalizeStringLike(owner) === ownerAccountId)
    .map(([id, owner]) => {
      const status = normalizeNumberLike(positionStatus.get(id));
      const notional = normalizeNumberLike(positionNotional.get(id));
      const collateralLocked = normalizeNumberLike(positionCollateralLocked.get(id));
      const recordedPayout = normalizeNumberLike(positionRecordedPayout.get(id));
      return {
      id,
      ownerAccountId: normalizeStringLike(owner) || ownerAccountId,
        seriesId: normalizeNumberLike(positionSeries.get(id)),
        kind: normalizeNumberLike(positionKind.get(id)),
        status,
        active: status === '1',
        premiumPaid: normalizeNumberLike(positionPremiumPaid.get(id)),
        contracts: notional,
        notional,
        collateralReserved: collateralLocked,
        collateralLocked,
        payoutPaid: recordedPayout,
        recordedPayout,
        settlementReady: normalizeFlag(positionSettlementReady.get(id))
      };
    });

  return sortByKey(tickets);
};

export const loadPerpsPositions = async (
  baseUrl: string,
  ownerAccountId: string
): Promise<LivePerpsPosition[]> => {
  const [
    positionOwner,
    positionMarketId,
    positionSize,
    positionMargin,
    entryPrice,
    markPrice,
    indexPrice,
    fundingAccrued,
    realizedPnl,
    status,
    activeSlot,
    queuedSlot
  ] = await Promise.all([
    fetchLogicalMap(baseUrl, 'PerpsPositionOwner'),
    fetchLogicalMap(baseUrl, 'PerpsPositionMarketId'),
    fetchLogicalMap(baseUrl, 'PerpsPositionSize'),
    fetchLogicalMap(baseUrl, 'PerpsPositionMargin'),
    fetchLogicalMap(baseUrl, 'PerpsPositionEntryPrice'),
    fetchLogicalMap(baseUrl, 'PerpsPositionMarkPrice'),
    fetchLogicalMap(baseUrl, 'PerpsPositionIndexPrice'),
    fetchLogicalMap(baseUrl, 'PerpsPositionFundingAccrued'),
    fetchLogicalMap(baseUrl, 'PerpsPositionRealizedPnl'),
    fetchLogicalMap(baseUrl, 'PerpsPositionStatus'),
    fetchLogicalMap(baseUrl, 'PerpsPositionActiveSlot'),
    fetchLogicalMap(baseUrl, 'PerpsPositionQueuedSlot')
  ]);

  const positions = Array.from(positionOwner.entries())
    .filter(([, owner]) => normalizeStringLike(owner) === ownerAccountId)
    .map(([id, owner]) => {
      const margin = normalizeNumberLike(positionMargin.get(id));
      const positionStatus = normalizeNumberLike(status.get(id));
      return {
      id,
      ownerAccountId: normalizeStringLike(owner) || ownerAccountId,
        marketId: normalizeNumberLike(positionMarketId.get(id)),
      size: normalizeNumberLike(positionSize.get(id)),
        collateral: margin,
        margin,
      entryPrice: normalizeNumberLike(entryPrice.get(id)),
      markPrice: normalizeNumberLike(markPrice.get(id)),
      indexPrice: normalizeNumberLike(indexPrice.get(id)),
      fundingAccrued: normalizeNumberLike(fundingAccrued.get(id)),
      realizedPnl: normalizeNumberLike(realizedPnl.get(id)),
        status: positionStatus,
        activeSlot: normalizeNumberLike(activeSlot.get(id)),
        queuedSlot: normalizeNumberLike(queuedSlot.get(id)),
        liquidated: positionStatus === '4'
      };
    });

  return sortByKey(positions);
};

export const loadFarmPositions = async (
  baseUrl: string,
  ownerAccountId: string
): Promise<LiveFarmPosition[]> => {
  const [positionOwner, stakeOf, accrued, claimed] = await Promise.all([
    fetchLogicalMap(baseUrl, 'PositionOwner'),
    fetchLogicalMap(baseUrl, 'StakeOf'),
    fetchLogicalMap(baseUrl, 'Accrued'),
    fetchLogicalMap(baseUrl, 'PositionClaimed')
  ]);

  const positions = Array.from(positionOwner.entries())
    .filter(([, owner]) => normalizeStringLike(owner) === ownerAccountId)
    .map(([id, owner]) => ({
      id,
      ownerAccountId: normalizeStringLike(owner) || ownerAccountId,
      stakeAmount: normalizeNumberLike(stakeOf.get(id)),
      accruedRewards: normalizeNumberLike(accrued.get(id)),
      claimedRewards: normalizeNumberLike(claimed.get(id))
    }));

  return sortByKey(positions);
};

export const loadCoverPolicies = async (baseUrl: string): Promise<LiveCoverPolicy[]> => {
  const [
    policyOwner,
    lowerBound,
    upperBound,
    payoutAmount,
    monitoringWindowSlots,
    requiredObservations,
    coveredNotional,
    premiumPaid,
    status,
    registrationSlot,
    breachElapsed,
    observationCount,
    lastObservationSlot,
    lastObservedPrice,
    claimPayout,
    claimCount
  ] = await Promise.all([
    fetchLogicalMap(baseUrl, 'CoverPolicyOwner'),
    fetchLogicalMap(baseUrl, 'CoverPolicyLowerBound'),
    fetchLogicalMap(baseUrl, 'CoverPolicyUpperBound'),
    fetchLogicalMap(baseUrl, 'CoverPolicyPayoutAmount'),
    fetchLogicalMap(baseUrl, 'CoverPolicyMonitoringWindowSlots'),
    fetchLogicalMap(baseUrl, 'CoverPolicyRequiredObservations'),
    fetchLogicalMap(baseUrl, 'CoverPolicyCoveredNotional'),
    fetchLogicalMap(baseUrl, 'CoverPolicyPremiumPaid'),
    fetchLogicalMap(baseUrl, 'CoverPolicyStatus'),
    fetchLogicalMap(baseUrl, 'CoverPolicyRegistrationSlot'),
    fetchLogicalMap(baseUrl, 'CoverPolicyBreachElapsedSlots'),
    fetchLogicalMap(baseUrl, 'CoverPolicyObservationCount'),
    fetchLogicalMap(baseUrl, 'CoverPolicyLastObservationSlot'),
    fetchLogicalMap(baseUrl, 'CoverPolicyLastObservedPrice'),
    fetchLogicalMap(baseUrl, 'CoverPolicyClaimPayout'),
    fetchLogicalMap(baseUrl, 'CoverPolicyClaimCount')
  ]);

  const policies = Array.from(policyOwner.keys()).map((id) => {
    const policyStatus = normalizeNumberLike(status.get(id));
    const covered = normalizeNumberLike(coveredNotional.get(id));
    const monitoringWindow = normalizeNumberLike(monitoringWindowSlots.get(id));
    const payout = normalizeNumberLike(payoutAmount.get(id));
    const premium = normalizeNumberLike(premiumPaid.get(id));
    return {
    id,
      settlementAssetId: '',
      vaultAccountId: null,
    ownerAccountId: normalizeStringLike(policyOwner.get(id)),
      lowerBound: normalizeNumberLike(lowerBound.get(id)),
      upperBound: normalizeNumberLike(upperBound.get(id)),
      payoutAmount: payout,
      durationSlots: monitoringWindow,
      monitoringWindowSlots: monitoringWindow,
      requiredObservations: normalizeNumberLike(requiredObservations.get(id)),
      payoutBps: '0',
      premium,
      notional: covered,
      coveredNotional: covered,
      premiumPaid: premium,
      registrationSlot: normalizeNumberLike(registrationSlot.get(id)),
    breachElapsed: normalizeNumberLike(breachElapsed.get(id)),
      observationCount: normalizeNumberLike(observationCount.get(id)),
      lastObservationSlot: normalizeNumberLike(lastObservationSlot.get(id)),
      lastObservedPrice: normalizeNumberLike(lastObservedPrice.get(id)),
    claimPayout: normalizeNumberLike(claimPayout.get(id)),
    claimCount: normalizeNumberLike(claimCount.get(id)),
      status: policyStatus,
      active: policyStatus === '1' || policyStatus === '2' || policyStatus === '3',
      expired: policyStatus === '5'
    };
  });

  return sortByKey(policies);
};

export const loadOwnedCoverPolicies = async (
  baseUrl: string,
  ownerAccountId: string
): Promise<LiveCoverPolicy[]> => {
  const policies = await loadCoverPolicies(baseUrl);
  return policies.filter((policy) => policy.ownerAccountId === ownerAccountId);
};

export const loadAutomationJobs = async (
  baseUrl: string,
  ownerAccountId: string
): Promise<LiveAutomationJob[]> => {
  const [
    jobOwner,
    jobExecutor,
    payloadHash,
    status,
    retryCount,
    nextSlot,
    cronIntervalSlots,
    maxRetries,
    retryDelaySlots,
    lastRunSlot,
    runCount
  ] = await Promise.all([
    fetchLogicalMap(baseUrl, 'JobOwner'),
    fetchLogicalMap(baseUrl, 'JobExecutor'),
    fetchLogicalMap(baseUrl, 'JobPayloadHash'),
    fetchLogicalMap(baseUrl, 'JobStatus'),
    fetchLogicalMap(baseUrl, 'RetryCount'),
    fetchLogicalMap(baseUrl, 'JobNextSlot'),
    fetchLogicalMap(baseUrl, 'JobCronIntervalSlots'),
    fetchLogicalMap(baseUrl, 'JobMaxRetries'),
    fetchLogicalMap(baseUrl, 'JobRetryDelaySlots'),
    fetchLogicalMap(baseUrl, 'JobLastRunSlot'),
    fetchLogicalMap(baseUrl, 'JobRunCount')
  ]);

  const jobs = Array.from(jobOwner.entries())
    .filter(([, owner]) => normalizeStringLike(owner) === ownerAccountId)
    .map(([id, owner]) => ({
      id,
      ownerAccountId: normalizeStringLike(owner) || ownerAccountId,
      executorAccountId: normalizeStringLike(jobExecutor.get(id)),
      payloadHash: normalizeNumberLike(payloadHash.get(id)),
      status: normalizeNumberLike(status.get(id)),
      retryCount: normalizeNumberLike(retryCount.get(id)),
      nextSlot: normalizeNumberLike(nextSlot.get(id)),
      cronIntervalSlots: normalizeNumberLike(cronIntervalSlots.get(id)),
      maxRetries: normalizeNumberLike(maxRetries.get(id)),
      retryDelaySlots: normalizeNumberLike(retryDelaySlots.get(id)),
      lastRunSlot: normalizeNumberLike(lastRunSlot.get(id)),
      runCount: normalizeNumberLike(runCount.get(id))
    }));

  return sortByKey(jobs);
};
