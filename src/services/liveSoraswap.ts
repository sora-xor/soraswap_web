import { decodeContractStateKey } from '@iroha/iroha-js/browser';
import { fetchContractState } from '@/services/contracts';
import type {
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
const CANONICAL_INTEGER = /^(?:0|-?[1-9]\d*)$/;
const CANONICAL_DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.[0-9]*[1-9])?$/u;
const CANONICAL_QUANTITY = /^(?:0|[1-9]\d*)(?:\.[0-9]*[1-9])?$/u;
const PREFIX_RESPONSE_FIELDS = new Set([
  'contract_address',
  'prefix',
  'entries',
  'offset',
  'limit',
  'next_offset'
]);
const DECODED_ENTRY_FIELDS = new Set(['path', 'found', 'value_json', 'key_json']);

type LogicalStateMap = Map<string, unknown>;

const logicalKeySuffix = (path: string, prefix: string) => {
  const expectedPrefix = `${prefix}/`;
  if (path.startsWith(expectedPrefix)) {
    return path.slice(expectedPrefix.length);
  }
  return null;
};

const requireStateValue = (map: LogicalStateMap, field: string, entityId: string) => {
  if (!map.has(entityId)) {
    throw new Error(`Contract state ${field}/${entityId} is missing.`);
  }
  return map.get(entityId);
};

const requireCanonicalIdentifier = (
  map: LogicalStateMap,
  field: string,
  entityId: string
) => {
  const value = requireStateValue(map, field, entityId);
  if (typeof value !== 'string' || value.length === 0 || value !== value.trim()) {
    throw new Error(`Contract state ${field}/${entityId} is not a canonical identifier.`);
  }
  return value;
};

const optionalCanonicalIdentifier = (
  map: LogicalStateMap,
  field: string,
  entityId: string
) => (map.has(entityId) ? requireCanonicalIdentifier(map, field, entityId) : null);

const requireCanonicalNumericString = (
  map: LogicalStateMap,
  field: string,
  entityId: string,
  pattern: RegExp,
  type: string
) => {
  const value = requireStateValue(map, field, entityId);
  if (
    typeof value !== 'string' ||
    value === '-0' ||
    !pattern.test(value) ||
    (value.includes('.') && value.length - value.indexOf('.') - 1 > 28)
  ) {
    throw new Error(`Contract state ${field}/${entityId} is not a canonical ${type}.`);
  }
  return value;
};

const requireCanonicalInteger = (map: LogicalStateMap, field: string, entityId: string) =>
  requireCanonicalNumericString(map, field, entityId, CANONICAL_INTEGER, 'integer');

const requireCanonicalUnsignedInteger = (
  map: LogicalStateMap,
  field: string,
  entityId: string
) => {
  const value = requireCanonicalInteger(map, field, entityId);
  if (value.startsWith('-')) {
    throw new Error(`Contract state ${field}/${entityId} is not a non-negative integer.`);
  }
  return value;
};

const requireCanonicalDecimal = (map: LogicalStateMap, field: string, entityId: string) =>
  requireCanonicalNumericString(map, field, entityId, CANONICAL_DECIMAL, 'decimal');

const requireCanonicalQuantity = (map: LogicalStateMap, field: string, entityId: string) =>
  requireCanonicalNumericString(map, field, entityId, CANONICAL_QUANTITY, 'quantity');

const requireCanonicalFlag = (map: LogicalStateMap, field: string, entityId: string) => {
  const value = requireCanonicalInteger(map, field, entityId);
  if (value !== '0' && value !== '1') {
    throw new Error(`Contract state ${field}/${entityId} is not a canonical 0/1 flag.`);
  }
  return value === '1';
};

const requireNameEntityId = (entityId: string, field: string) => {
  if (entityId.length === 0 || entityId !== entityId.trim()) {
    throw new Error(`Contract state ${field} contains a malformed entity identifier.`);
  }
  return entityId;
};

const requireIntegerEntityId = (entityId: string, field: string) => {
  if (!CANONICAL_INTEGER.test(entityId) || entityId.startsWith('-')) {
    throw new Error(`Contract state ${field} contains a malformed integer entity identifier.`);
  }
  return entityId;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const rejectUnknownFields = (
  record: Record<string, unknown>,
  supported: Set<string>,
  label: string
) => {
  const unknown = Object.keys(record).filter((field) => !supported.has(field));
  if (unknown.length > 0) {
    throw new Error(`${label} contains unsupported fields: ${unknown.join(', ')}.`);
  }
};

const sortByKey = <T extends { id: string }>(items: T[]) =>
  [...items].sort((left, right) => left.id.localeCompare(right.id));

type MapKeyType = 'Name' | 'int';

export const decodeMapEntry = (entry: unknown, prefix: string, keyType: MapKeyType): LogicalStateEntry => {
  if (!isRecord(entry) || typeof entry.path !== 'string') {
    throw new Error(`Contract state ${prefix} returned a malformed entry.`);
  }
  rejectUnknownFields(entry, DECODED_ENTRY_FIELDS, `Contract state ${entry.path} entry`);
  const suffix = logicalKeySuffix(entry.path, prefix);
  if (!suffix) {
    throw new Error(`Contract state ${prefix} returned an out-of-scope entry path.`);
  }
  if (typeof entry.key_json !== 'string') {
    throw new Error(`Contract state ${prefix} requires a decoded key_json string.`);
  }
  let recordKey: string;
  try {
    recordKey = decodeContractStateKey(suffix, keyType);
  } catch (cause) {
    throw new Error(`Contract state ${prefix} returned an invalid ${keyType} record key.`, { cause });
  }
  if (entry.key_json !== recordKey) {
    throw new Error(`Contract state ${prefix} key_json conflicts with the record key.`);
  }
  if (entry.found !== true) throw new Error(`Contract state ${entry.path} was reported as missing.`);
  if (!Object.prototype.hasOwnProperty.call(entry, 'value_json')) {
    throw new Error(`Contract state ${entry.path} did not include decoded JSON.`);
  }
  return { key: entry.key_json, value: entry.value_json };
};

const fetchLogicalMapEntries = async (
  baseUrl: string,
  contractAddress: string,
  prefix: string
): Promise<LogicalStateEntry[]> => {
  let offset = 0;
  const entries: LogicalStateEntry[] = [];
  const observedKeys = new Set<string>();

  while (true) {
    const response: unknown = await fetchContractState(baseUrl, {
      contract_address: contractAddress,
      prefix,
      offset,
      limit: DEFAULT_PREFIX_LIMIT,
      include_value: false,
      decode: 'json'
    });

    if (!isRecord(response)) {
      throw new Error(`Contract state ${prefix} returned a malformed response.`);
    }
    rejectUnknownFields(response, PREFIX_RESPONSE_FIELDS, `Contract state ${prefix} response`);
    if (response.contract_address !== contractAddress) {
      throw new Error(`Contract state ${prefix} returned an unexpected contract address.`);
    }
    if (response.prefix !== prefix) {
      throw new Error(`Contract state ${prefix} returned an unexpected prefix.`);
    }
    if (response.offset !== offset || response.limit !== DEFAULT_PREFIX_LIMIT) {
      throw new Error(`Contract state ${prefix} returned unexpected pagination metadata.`);
    }
    if (!Array.isArray(response.entries)) {
      throw new Error(`Contract state ${prefix} returned malformed entries.`);
    }
    if (response.entries.length > DEFAULT_PREFIX_LIMIT) {
      throw new Error(`Contract state ${prefix} exceeded the requested page limit.`);
    }

    response.entries.forEach((entry: unknown) => {
      if (!isRecord(entry) || typeof entry.path !== 'string') {
        throw new Error(`Contract state ${prefix} returned a malformed entry.`);
      }
      rejectUnknownFields(entry, DECODED_ENTRY_FIELDS, `Contract state ${entry.path} entry`);
      const key = logicalKeySuffix(entry.path, prefix);
      if (key === null || key.length === 0) {
        throw new Error(`Contract state ${prefix} returned an out-of-scope entry path.`);
      }
      if (entry.found !== true) {
        throw new Error(`Contract state ${entry.path} was reported as missing.`);
      }
      if (!Object.prototype.hasOwnProperty.call(entry, 'value_json')) {
        throw new Error(`Contract state ${entry.path} did not include decoded JSON.`);
      }
      if (observedKeys.has(key)) {
        throw new Error(`Contract state ${prefix} returned duplicate entity ${key}.`);
      }
      observedKeys.add(key);
      entries.push({
        key,
        value: entry.value_json
      });
    });

    if (!Object.prototype.hasOwnProperty.call(response, 'next_offset')) {
      break;
    }
    const nextOffset = response.next_offset;
    if (
      !Number.isSafeInteger(nextOffset) ||
      nextOffset !== offset + response.entries.length
    ) {
      throw new Error(`Contract state ${prefix} returned an invalid next offset.`);
    }
    if (response.entries.length === 0) {
      throw new Error(`Contract state ${prefix} returned an empty paginated page.`);
    }
    offset = nextOffset as number;
  }

  return entries;
};

const createLogicalMapReader = (baseUrl: string, contractAddress: string) => {
  if (!contractAddress || contractAddress.trim() !== contractAddress) {
    throw new Error('Live contract-state reads require an exact deployed contract address.');
  }
  return async (prefix: string) =>
    new Map(
      (await fetchLogicalMapEntries(baseUrl, contractAddress, prefix)).map((entry) => [
        entry.key,
        entry.value
      ])
    );
};

const fetchLogicalSingleton = async (
  baseUrl: string,
  contractAddress: string,
  path: string
) => {
  if (!contractAddress || contractAddress.trim() !== contractAddress) {
    throw new Error('Live contract-state reads require an exact deployed contract address.');
  }
  const response = await fetchContractState(baseUrl, {
    contract_address: contractAddress,
    path,
    include_value: false,
    decode: 'json'
  });
  const entry = response.entries[0];
  if (
    !entry ||
    entry.path !== path ||
    entry.found !== true ||
    !Object.prototype.hasOwnProperty.call(entry, 'value_json')
  ) {
    throw new Error(`Contract state ${path} is missing.`);
  }
  return entry.value_json;
};

const SALE_FIELDS = [
  'SaleOwner',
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

export const loadLaunchpadSales = async (
  baseUrl: string,
  contractAddress: string
): Promise<LiveLaunchpadSale[]> => {
  const index = await fetchLogicalMapEntries(baseUrl, contractAddress, 'SaleByIndex');
  const ids = index.map(({ key, value }) => {
    requireIntegerEntityId(key, 'SaleByIndex');
    if (typeof value !== 'string') throw new Error('SaleByIndex must contain sale names.');
    return { index: BigInt(key), name: requireNameEntityId(value, 'SaleByIndex') };
  }).sort((a, b) => a.index < b.index ? -1 : a.index > b.index ? 1 : 0);
  if (new Set(ids.map((sale) => sale.name)).size !== ids.length) {
    throw new Error('SaleByIndex contains a duplicate sale name.');
  }

  // Batch four sales (80 exact map reads) per request.
  const sales: LiveLaunchpadSale[] = [];
  for (let offset = 0; offset < ids.length; offset += 4) {
    const batch = ids.slice(offset, offset + 4);
    const paths = batch.flatMap(({ name }) => SALE_FIELDS.map((field) => `${field}/json-${JSON.stringify(name)}`));
    const response = await fetchContractState(baseUrl, {
      contract_address: contractAddress, paths, include_value: false, decode: 'json'
    });
    const state = Object.fromEntries(SALE_FIELDS.map((field) => [field, new Map<string, unknown>()]));
    for (const [position, { name: id }] of batch.entries()) {
      for (const [i, field] of SALE_FIELDS.entries()) {
        const entry = response.entries[position * SALE_FIELDS.length + i];
        if (!entry.found) throw new Error(`Contract state ${entry.path} is missing.`);
        state[field].set(id, entry.value_json);
      }
      sales.push({
        id,
        ownerAccountId: requireCanonicalIdentifier(state.SaleOwner, 'SaleOwner', id),
        saleAssetId: requireCanonicalIdentifier(state.SaleAsset, 'SaleAsset', id),
        paymentAssetId: requireCanonicalIdentifier(state.PaymentAsset, 'PaymentAsset', id),
        treasuryAccountId: requireCanonicalIdentifier(state.Treasury, 'Treasury', id),
        unitPrice: requireCanonicalDecimal(state.UnitPrice, 'UnitPrice', id),
        softCap: requireCanonicalQuantity(state.SoftCap, 'SoftCap', id),
        hardCap: requireCanonicalQuantity(state.HardCap, 'HardCap', id),
        raised: requireCanonicalQuantity(state.Raised, 'Raised', id),
        sold: requireCanonicalQuantity(state.Sold, 'Sold', id),
        seedInventory: requireCanonicalQuantity(state.SeedInventory, 'SeedInventory', id),
        seededPaymentUsed: requireCanonicalQuantity(state.SeedPaymentUsed, 'SeedPaymentUsed', id),
        seededSaleUsed: requireCanonicalQuantity(state.SeedSaleUsed, 'SeedSaleUsed', id),
        claimInventory: requireCanonicalQuantity(state.ClaimInventory, 'ClaimInventory', id),
        claimedSupply: requireCanonicalQuantity(state.ClaimedSupply, 'ClaimedSupply', id),
        refundedPayment: requireCanonicalQuantity(state.RefundedPayment, 'RefundedPayment', id),
        closed: requireCanonicalFlag(state.Closed, 'Closed', id),
        successful: requireCanonicalFlag(state.Successful, 'Successful', id),
        seeded: requireCanonicalFlag(state.Seeded, 'Seeded', id),
        claimStartSlot: requireCanonicalUnsignedInteger(state.ClaimStartSlot, 'ClaimStartSlot', id),
        claimEndSlot: requireCanonicalUnsignedInteger(state.ClaimEndSlot, 'ClaimEndSlot', id)
      });
    }
  }
  return sales;
};

export const loadLaunchpadAllocations = async (
  baseUrl: string,
  contractAddress: string,
  buyerAccountId: string
): Promise<LiveLaunchpadAllocation[]> => {
  const fetchLogicalMap = createLogicalMapReader(baseUrl, contractAddress);
  const [
    allocationBuyer,
    allocationSale,
    allocationPaymentAmount,
    allocationSaleAmount,
    allocationClaimed,
    allocationRefunded
  ] = await Promise.all([
    fetchLogicalMap('AllocationBuyer'),
    fetchLogicalMap('AllocationSale'),
    fetchLogicalMap('AllocationPaymentAmount'),
    fetchLogicalMap('AllocationSaleAmount'),
    fetchLogicalMap('AllocationClaimed'),
    fetchLogicalMap('AllocationRefunded')
  ]);

  const allocations = Array.from(allocationBuyer.keys())
    .map((candidateId) => {
      const id = requireNameEntityId(candidateId, 'AllocationBuyer');
      return {
        id,
        saleId: requireCanonicalIdentifier(allocationSale, 'AllocationSale', id),
        buyerAccountId: requireCanonicalIdentifier(allocationBuyer, 'AllocationBuyer', id),
        paymentAmount: requireCanonicalQuantity(
          allocationPaymentAmount,
          'AllocationPaymentAmount',
          id
        ),
        saleAmount: requireCanonicalQuantity(allocationSaleAmount, 'AllocationSaleAmount', id),
        claimedAmount: requireCanonicalQuantity(allocationClaimed, 'AllocationClaimed', id),
        refunded: requireCanonicalFlag(allocationRefunded, 'AllocationRefunded', id)
      };
    })
    .filter((allocation) => allocation.buyerAccountId === buyerAccountId);

  return sortByKey(allocations);
};

export const loadOptionSeries = async (
  baseUrl: string,
  contractAddress: string
): Promise<LiveOptionSeries[]> => {
  const fetchFactoryMap = createLogicalMapReader(baseUrl, contractAddress);
  const [
    settlementAsset,
    factoryKind,
    factoryStatus,
    maxNotional,
    premiumBps,
    strikeBps,
    collateralMultiplierBps,
    expirySlot,
    openNotional,
    utilisationBps,
    settlementReady
  ] = await Promise.all([
    fetchLogicalSingleton(baseUrl, contractAddress, 'OptFactorySettlementAsset'),
    fetchFactoryMap('OptFactorySeriesKind'),
    fetchFactoryMap('OptFactorySeriesStatus'),
    fetchFactoryMap('OptFactorySeriesMaxNotional'),
    fetchFactoryMap('OptFactorySeriesPremiumBps'),
    fetchFactoryMap('OptFactorySeriesStrikeBps'),
    fetchFactoryMap('OptFactorySeriesCollateralMultiplierBps'),
    fetchFactoryMap('OptFactorySeriesExpirySlot'),
    fetchFactoryMap('OptFactorySeriesOpenNotional'),
    fetchFactoryMap('OptFactorySeriesUtilisationBps'),
    fetchFactoryMap('OptFactorySeriesSettlementReady')
  ]);

  if (
    typeof settlementAsset !== 'string' ||
    settlementAsset.length === 0 ||
    settlementAsset.trim() !== settlementAsset
  ) {
    throw new Error('Contract state OptFactorySettlementAsset is not a canonical identifier.');
  }

  const series = Array.from(factoryKind.keys()).map((candidateId) => {
    const id = requireIntegerEntityId(candidateId, 'option series');
    const status = requireCanonicalUnsignedInteger(
      factoryStatus,
      'OptFactorySeriesStatus',
      id
    );
    const active = status === '1';
    return {
      id,
      settlementAssetId: settlementAsset,
      kind: requireCanonicalUnsignedInteger(factoryKind, 'OptFactorySeriesKind', id),
      maxNotional: requireCanonicalQuantity(maxNotional, 'OptFactorySeriesMaxNotional', id),
      openNotional: requireCanonicalQuantity(openNotional, 'OptFactorySeriesOpenNotional', id),
      utilisationBps: requireCanonicalUnsignedInteger(
        utilisationBps,
        'OptFactorySeriesUtilisationBps',
        id
      ),
      collateralMultiplierBps: requireCanonicalUnsignedInteger(
        collateralMultiplierBps,
        'OptFactorySeriesCollateralMultiplierBps',
        id
      ),
      status,
      settlementReady: requireCanonicalFlag(
        settlementReady,
        'OptFactorySeriesSettlementReady',
        id
      ),
      strikeBps: requireCanonicalUnsignedInteger(strikeBps, 'OptFactorySeriesStrikeBps', id),
      premiumBps: requireCanonicalUnsignedInteger(premiumBps, 'OptFactorySeriesPremiumBps', id),
      expirySlot: requireCanonicalUnsignedInteger(expirySlot, 'OptFactorySeriesExpirySlot', id),
      active
    };
  });

  return sortByKey(series);
};

export const loadOptionTickets = async (
  baseUrl: string,
  contractAddress: string,
  ownerAccountId: string
): Promise<LiveOptionTicket[]> => {
  const fetchLogicalMap = createLogicalMapReader(baseUrl, contractAddress);
  const [
    positionOwner,
    positionSeries,
    positionKind,
    positionNotional,
    positionPremiumPaid,
    positionCollateralLocked,
    positionStatus,
    positionRecordedPayout,
    positionSettlementReady,
    positionLastOracleMarkBps,
    positionLastOracleSlot,
    positionLastAttestationHash
  ] = await Promise.all([
    fetchLogicalMap('OptFactoryPositionOwner'),
    fetchLogicalMap('OptFactoryPositionSeriesId'),
    fetchLogicalMap('OptFactoryPositionKind'),
    fetchLogicalMap('OptFactoryPositionNotional'),
    fetchLogicalMap('OptFactoryPositionPremiumPaid'),
    fetchLogicalMap('OptFactoryPositionCollateralLocked'),
    fetchLogicalMap('OptFactoryPositionStatus'),
    fetchLogicalMap('OptFactoryPositionRecordedPayout'),
    fetchLogicalMap('OptFactoryPositionSettlementReady'),
    fetchLogicalMap('OptFactoryPositionLastOracleMarkBps'),
    fetchLogicalMap('OptFactoryPositionLastOracleSlot'),
    fetchLogicalMap('OptFactoryPositionLastAttestationHash')
  ]);

  const tickets = Array.from(positionOwner.keys())
    .map((candidateId) => {
      const id = requireIntegerEntityId(candidateId, 'OptFactoryPositionOwner');
      const status = requireCanonicalUnsignedInteger(
        positionStatus,
        'OptFactoryPositionStatus',
        id
      );
      return {
        id,
        ownerAccountId: requireCanonicalIdentifier(
          positionOwner,
          'OptFactoryPositionOwner',
          id
        ),
        seriesId: requireCanonicalUnsignedInteger(
          positionSeries,
          'OptFactoryPositionSeriesId',
          id
        ),
        kind: requireCanonicalUnsignedInteger(positionKind, 'OptFactoryPositionKind', id),
        status,
        active: status === '1',
        premiumPaid: requireCanonicalQuantity(
          positionPremiumPaid,
          'OptFactoryPositionPremiumPaid',
          id
        ),
        notional: requireCanonicalQuantity(positionNotional, 'OptFactoryPositionNotional', id),
        collateralLocked: requireCanonicalQuantity(
          positionCollateralLocked,
          'OptFactoryPositionCollateralLocked',
          id
        ),
        recordedPayout: requireCanonicalQuantity(
          positionRecordedPayout,
          'OptFactoryPositionRecordedPayout',
          id
        ),
        settlementReady: requireCanonicalFlag(
          positionSettlementReady,
          'OptFactoryPositionSettlementReady',
          id
        ),
        lastOracleMarkBps: requireCanonicalUnsignedInteger(
          positionLastOracleMarkBps,
          'OptFactoryPositionLastOracleMarkBps',
          id
        ),
        lastOracleSlot: requireCanonicalInteger(
          positionLastOracleSlot,
          'OptFactoryPositionLastOracleSlot',
          id
        ),
        lastAttestationHash: requireCanonicalUnsignedInteger(
          positionLastAttestationHash,
          'OptFactoryPositionLastAttestationHash',
          id
        )
      };
    })
    .filter((ticket) => ticket.ownerAccountId === ownerAccountId);

  return sortByKey(tickets);
};

export const loadPerpsPositions = async (
  baseUrl: string,
  contractAddress: string,
  ownerAccountId: string
): Promise<LivePerpsPosition[]> => {
  const fetchLogicalMap = createLogicalMapReader(baseUrl, contractAddress);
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
    fetchLogicalMap('PerpsPositionOwner'),
    fetchLogicalMap('PerpsPositionMarketId'),
    fetchLogicalMap('PerpsPositionSize'),
    fetchLogicalMap('PerpsPositionMargin'),
    fetchLogicalMap('PerpsPositionEntryPrice'),
    fetchLogicalMap('PerpsPositionMarkPrice'),
    fetchLogicalMap('PerpsPositionIndexPrice'),
    fetchLogicalMap('PerpsPositionFundingAccrued'),
    fetchLogicalMap('PerpsPositionRealizedPnl'),
    fetchLogicalMap('PerpsPositionStatus'),
    fetchLogicalMap('PerpsPositionActiveSlot'),
    fetchLogicalMap('PerpsPositionQueuedSlot')
  ]);

  const positions = Array.from(positionOwner.keys())
    .map((candidateId) => {
      const id = requireIntegerEntityId(candidateId, 'PerpsPositionOwner');
      const margin = requireCanonicalUnsignedInteger(positionMargin, 'PerpsPositionMargin', id);
      const positionStatus = requireCanonicalUnsignedInteger(status, 'PerpsPositionStatus', id);
      return {
        id,
        ownerAccountId: requireCanonicalIdentifier(positionOwner, 'PerpsPositionOwner', id),
        marketId: requireCanonicalUnsignedInteger(positionMarketId, 'PerpsPositionMarketId', id),
        size: requireCanonicalInteger(positionSize, 'PerpsPositionSize', id),
        margin,
        entryPrice: requireCanonicalUnsignedInteger(entryPrice, 'PerpsPositionEntryPrice', id),
        markPrice: requireCanonicalUnsignedInteger(markPrice, 'PerpsPositionMarkPrice', id),
        indexPrice: requireCanonicalUnsignedInteger(indexPrice, 'PerpsPositionIndexPrice', id),
        fundingAccrued: requireCanonicalInteger(
          fundingAccrued,
          'PerpsPositionFundingAccrued',
          id
        ),
        realizedPnl: requireCanonicalInteger(realizedPnl, 'PerpsPositionRealizedPnl', id),
        status: positionStatus,
        activeSlot: requireCanonicalInteger(activeSlot, 'PerpsPositionActiveSlot', id),
        queuedSlot: requireCanonicalUnsignedInteger(queuedSlot, 'PerpsPositionQueuedSlot', id),
        liquidated: positionStatus === '4'
      };
    })
    .filter((position) => position.ownerAccountId === ownerAccountId);

  return sortByKey(positions);
};

export const loadFarmPositions = async (
  baseUrl: string,
  contractAddress: string,
  ownerAccountId: string
): Promise<LiveFarmPosition[]> => {
  const fetchLogicalMap = createLogicalMapReader(baseUrl, contractAddress);
  const [positionOwner, stakeOf, accrued, claimed] = await Promise.all([
    fetchLogicalMap('PositionOwner'),
    fetchLogicalMap('StakeOf'),
    fetchLogicalMap('Accrued'),
    fetchLogicalMap('PositionClaimed')
  ]);

  const positions = Array.from(positionOwner.keys())
    .map((candidateId) => {
      const id = requireNameEntityId(candidateId, 'PositionOwner');
      return {
        id,
        ownerAccountId: requireCanonicalIdentifier(positionOwner, 'PositionOwner', id),
        stakeAmount: requireCanonicalQuantity(stakeOf, 'StakeOf', id),
        accruedRewards: requireCanonicalQuantity(accrued, 'Accrued', id),
        claimedRewards: requireCanonicalQuantity(claimed, 'PositionClaimed', id)
      };
    })
    .filter((position) => position.ownerAccountId === ownerAccountId);

  return sortByKey(positions);
};

export const loadCoverPolicies = async (
  baseUrl: string,
  contractAddress: string
): Promise<LiveCoverPolicy[]> => {
  const fetchLogicalMap = createLogicalMapReader(baseUrl, contractAddress);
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
    lastOracleSlot,
    lastObservedPrice,
    claimPayout
  ] = await Promise.all([
    fetchLogicalMap('CoverPolicyOwner'),
    fetchLogicalMap('CoverPolicyLowerBound'),
    fetchLogicalMap('CoverPolicyUpperBound'),
    fetchLogicalMap('CoverPolicyPayoutAmount'),
    fetchLogicalMap('CoverPolicyMonitoringWindowSlots'),
    fetchLogicalMap('CoverPolicyRequiredObservations'),
    fetchLogicalMap('CoverPolicyCoveredNotional'),
    fetchLogicalMap('CoverPolicyPremiumPaid'),
    fetchLogicalMap('CoverPolicyStatus'),
    fetchLogicalMap('CoverPolicyRegistrationSlot'),
    fetchLogicalMap('CoverPolicyBreachElapsedSlots'),
    fetchLogicalMap('CoverPolicyObservationCount'),
    fetchLogicalMap('CoverPolicyLastOracleSlot'),
    fetchLogicalMap('CoverPolicyLastObservedPrice'),
    fetchLogicalMap('CoverPolicyClaimPayout')
  ]);

  const policies = Array.from(policyOwner.keys()).map((candidateId) => {
    const id = requireIntegerEntityId(candidateId, 'CoverPolicyOwner');
    const policyStatus = requireCanonicalUnsignedInteger(status, 'CoverPolicyStatus', id);
    return {
      id,
      ownerAccountId: requireCanonicalIdentifier(policyOwner, 'CoverPolicyOwner', id),
      lowerBound: requireCanonicalDecimal(lowerBound, 'CoverPolicyLowerBound', id),
      upperBound: requireCanonicalDecimal(upperBound, 'CoverPolicyUpperBound', id),
      payoutAmount: requireCanonicalQuantity(payoutAmount, 'CoverPolicyPayoutAmount', id),
      monitoringWindowSlots: requireCanonicalUnsignedInteger(
        monitoringWindowSlots,
        'CoverPolicyMonitoringWindowSlots',
        id
      ),
      requiredObservations: requireCanonicalUnsignedInteger(
        requiredObservations,
        'CoverPolicyRequiredObservations',
        id
      ),
      coveredNotional: requireCanonicalQuantity(
        coveredNotional,
        'CoverPolicyCoveredNotional',
        id
      ),
      premiumPaid: requireCanonicalQuantity(premiumPaid, 'CoverPolicyPremiumPaid', id),
      registrationSlot: requireCanonicalUnsignedInteger(
        registrationSlot,
        'CoverPolicyRegistrationSlot',
        id
      ),
      breachElapsed: requireCanonicalUnsignedInteger(
        breachElapsed,
        'CoverPolicyBreachElapsedSlots',
        id
      ),
      observationCount: requireCanonicalUnsignedInteger(
        observationCount,
        'CoverPolicyObservationCount',
        id
      ),
      lastOracleSlot: requireCanonicalInteger(lastOracleSlot, 'CoverPolicyLastOracleSlot', id),
      lastObservedPrice: requireCanonicalDecimal(
        lastObservedPrice,
        'CoverPolicyLastObservedPrice',
        id
      ),
      claimPayout: requireCanonicalQuantity(claimPayout, 'CoverPolicyClaimPayout', id),
      status: policyStatus,
      active: policyStatus === '1',
      expired: policyStatus === '4'
    };
  });

  return sortByKey(policies);
};

export const loadOwnedCoverPolicies = async (
  baseUrl: string,
  contractAddress: string,
  ownerAccountId: string
): Promise<LiveCoverPolicy[]> => {
  const policies = await loadCoverPolicies(baseUrl, contractAddress);
  return policies.filter((policy) => policy.ownerAccountId === ownerAccountId);
};

export const loadAutomationJobs = async (
  baseUrl: string,
  contractAddress: string,
  ownerAccountId: string
): Promise<LiveAutomationJob[]> => {
  const fetchLogicalMap = createLogicalMapReader(baseUrl, contractAddress);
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
    fetchLogicalMap('JobOwner'),
    fetchLogicalMap('JobExecutor'),
    fetchLogicalMap('JobPayloadHash'),
    fetchLogicalMap('JobStatus'),
    fetchLogicalMap('RetryCount'),
    fetchLogicalMap('JobNextSlot'),
    fetchLogicalMap('JobCronIntervalSlots'),
    fetchLogicalMap('JobMaxRetries'),
    fetchLogicalMap('JobRetryDelaySlots'),
    fetchLogicalMap('JobLastRunSlot'),
    fetchLogicalMap('JobRunCount')
  ]);

  const jobs = Array.from(jobOwner.keys())
    .map((candidateId) => {
      const id = requireNameEntityId(candidateId, 'JobOwner');
      return {
        id,
        ownerAccountId: requireCanonicalIdentifier(jobOwner, 'JobOwner', id),
        executorAccountId: optionalCanonicalIdentifier(jobExecutor, 'JobExecutor', id),
        payloadHash: requireCanonicalInteger(payloadHash, 'JobPayloadHash', id),
        status: requireCanonicalUnsignedInteger(status, 'JobStatus', id),
        retryCount: requireCanonicalUnsignedInteger(retryCount, 'RetryCount', id),
        nextSlot: requireCanonicalUnsignedInteger(nextSlot, 'JobNextSlot', id),
        cronIntervalSlots: requireCanonicalUnsignedInteger(
          cronIntervalSlots,
          'JobCronIntervalSlots',
          id
        ),
        maxRetries: requireCanonicalUnsignedInteger(maxRetries, 'JobMaxRetries', id),
        retryDelaySlots: requireCanonicalUnsignedInteger(
          retryDelaySlots,
          'JobRetryDelaySlots',
          id
        ),
        lastRunSlot: requireCanonicalUnsignedInteger(lastRunSlot, 'JobLastRunSlot', id),
        runCount: requireCanonicalUnsignedInteger(runCount, 'JobRunCount', id)
      };
    })
    .filter((job) => job.ownerAccountId === ownerAccountId);

  return sortByKey(jobs);
};
