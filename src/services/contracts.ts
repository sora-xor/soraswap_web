import type {
  ContractCallDraftRequest,
  ContractCallSubmitRequest,
  ContractStateQuery,
  ContractStateResponse,
  ContractViewRequest,
  ContractViewResponse,
  CoverManagerConfig,
  DlmmMirrorState,
  DlmmPoolConfig,
  FeePaymentIntent,
  FarmConfig,
  ToriiCanonicalJsonPost
} from '@/types';
import {
  assertSignedContractCallRequest,
  assertUnsignedContractCallRequest,
  validateContractCallDraft,
  validateContractCallSubmission
} from '@/services/contractDraft';
import { readResponseMessage } from '@/services/norito';
import { getRegistryEntry } from '@/services/registry';
import { requireCompleteRoutedRead } from '@/services/routedRead';

type JsonRecord = Record<string, unknown>;

const VIEW_RESPONSE_FIELDS = new Set([
  'ok',
  'dataspace',
  'contract_address',
  'code_hash_hex',
  'abi_hash_hex',
  'entrypoint',
  'result'
]);
const STATE_ENTRY_FIELDS = new Set([
  'path',
  'found',
  'value_b64',
  'value_len',
  'value_json'
]);
const CANONICAL_INTEGER = /^(?:0|-?[1-9][0-9]*)$/u;
const CANONICAL_QUANTITY = /^(?:0|[1-9][0-9]*)(?:\.[0-9]*[1-9])?$/u;
const STANDARD_BASE64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;

const requireRecord = (value: unknown, label: string): JsonRecord => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as JsonRecord;
};

const requireExactFields = (
  record: JsonRecord,
  required: Set<string>,
  allowed: Set<string>,
  label: string
) => {
  const missing = [...required].filter(
    (field) => !Object.prototype.hasOwnProperty.call(record, field)
  );
  const unsupported = Object.keys(record).filter((field) => !allowed.has(field));
  if (missing.length > 0 || unsupported.length > 0) {
    throw new Error(
      `${label} does not match the exact current fields` +
        (missing.length > 0 ? `; missing: ${missing.join(', ')}` : '') +
        (unsupported.length > 0 ? `; unsupported: ${unsupported.join(', ')}` : '') +
        '.'
    );
  }
};

const requireExactString = (value: unknown, label: string) => {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new Error(`${label} must be an exact non-empty string.`);
  }
  return value;
};

const requireSafeUnsignedInteger = (
  value: unknown,
  label: string,
  { positive = false } = {}
) => {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < (positive ? 1 : 0)
  ) {
    throw new Error(
      `${label} must be a ${positive ? 'positive' : 'non-negative'} safe integer.`
    );
  }
  return value;
};

const requireCanonicalInteger = (value: unknown, label: string) => {
  if (typeof value !== 'string' || !CANONICAL_INTEGER.test(value)) {
    throw new Error(`${label} must be a canonical integer string.`);
  }
  return value;
};

const requireCanonicalQuantity = (value: unknown, label: string) => {
  if (
    typeof value !== 'string' ||
    value.length > 155 ||
    !CANONICAL_QUANTITY.test(value) ||
    (value.includes('.') && value.length - value.indexOf('.') - 1 > 28)
  ) {
    throw new Error(`${label} must be a canonical Quantity string.`);
  }
  return value;
};

const requireSafeIntegerNumber = (value: unknown, label: string) => {
  const canonical = requireCanonicalInteger(value, label);
  const parsed = Number(canonical);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`${label} exceeds the browser-safe integer range.`);
  }
  return parsed;
};

const throwIfAborted = (signal?: AbortSignal) => {
  if (!signal?.aborted) return;
  if (signal.reason !== undefined) throw signal.reason;
  throw new DOMException('The request was aborted.', 'AbortError');
};

const readJsonResponse = async <T>(response: Response): Promise<T> => {
  requireCompleteRoutedRead(response);
  if (!response.ok) {
    const message = await readResponseMessage(response);
    throw new Error(`${response.status} ${response.statusText}: ${message || 'request failed'}`);
  }
  return (await response.json()) as T;
};

const fetchJson = async <T>(url: string, init?: RequestInit): Promise<T> =>
  readJsonResponse<T>(
    await fetch(url, {
      ...init,
      headers: {
        Accept: 'application/json',
        ...(init?.headers || {})
      }
    })
  );

const postContractCall = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  request: ContractCallDraftRequest,
  signal?: AbortSignal
) => {
  throwIfAborted(signal);
  const response = await postCanonicalJson({
    path: '/v1/contracts/call',
    authority: request.authority,
    body: request,
    signal
  });
  throwIfAborted(signal);
  return readJsonResponse<unknown>(response);
};

export const LIVE_CONTRACT_CALL_GAS_LIMIT = 2_000_000;

export const createAuthorityFeePayment = (gasLimit = LIVE_CONTRACT_CALL_GAS_LIMIT): FeePaymentIntent => {
  if (!Number.isSafeInteger(gasLimit) || gasLimit <= 0) {
    throw new Error('Contract call gas limit must be a positive safe integer.');
  }
  return {
    payer: 'authority',
    value: {
      charge_limits: [],
      gas_limit: gasLimit
    }
  };
};

export const prepareContractCallDraft = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  request: ContractCallDraftRequest,
  signal?: AbortSignal
) => {
  const deployment = assertUnsignedContractCallRequest(request);
  const response = await postContractCall(postCanonicalJson, request, signal);
  throwIfAborted(signal);
  return validateContractCallDraft(response, request, deployment);
};

export const submitContractCallDetached = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  request: ContractCallSubmitRequest,
  expectedDraftPayloadDigestHex: string,
  signal?: AbortSignal
) => {
  const deployment = assertSignedContractCallRequest(
    request,
    expectedDraftPayloadDigestHex
  );
  const response = await postContractCall(postCanonicalJson, request, signal);
  throwIfAborted(signal);
  return validateContractCallSubmission(
    response,
    request,
    expectedDraftPayloadDigestHex,
    deployment
  );
};

const validateContractViewResponse = (
  value: unknown,
  request: ContractViewRequest
): ContractViewResponse => {
  const response = requireRecord(value, 'Torii contract-view response');
  requireExactFields(
    response,
    VIEW_RESPONSE_FIELDS,
    VIEW_RESPONSE_FIELDS,
    'Torii contract-view response'
  );
  if (response.ok !== true) {
    throw new Error('Torii contract-view response was not successful.');
  }
  const contractAddress = requireExactString(
    request.contract_address,
    'Contract-view request address'
  );
  const deployment = getRegistryEntry(contractAddress);
  if (!deployment || deployment.contractAddress !== contractAddress) {
    throw new Error('Contract views require an exact address from the generated deployment registry.');
  }
  if (!deployment.entrypoints.includes(request.entrypoint)) {
    throw new Error(
      `${request.entrypoint} is not declared by ${deployment.contractKey} in the generated registry.`
    );
  }
  if (
    response.dataspace !== deployment.dataspaceAlias ||
    response.contract_address !== contractAddress ||
    response.code_hash_hex !== deployment.codeHashHex ||
    response.abi_hash_hex !== deployment.abiHashHex ||
    response.entrypoint !== request.entrypoint
  ) {
    throw new Error('Torii contract-view response is not bound to the exact generated deployment.');
  }
  return response as unknown as ContractViewResponse;
};

export const viewContract = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  request: ContractViewRequest,
  signal?: AbortSignal
) => {
  throwIfAborted(signal);
  const response = await postCanonicalJson({
    path: '/v1/contracts/view',
    authority: request.authority,
    body: request,
    signal
  });
  throwIfAborted(signal);
  const value = await readJsonResponse<unknown>(response);
  throwIfAborted(signal);
  return validateContractViewResponse(value, request);
};

const validateContractStateResponse = (
  value: unknown,
  query: ContractStateQuery
): ContractStateResponse => {
  const response = requireRecord(value, 'Torii contract-state response');
  const selectors = [
    typeof query.path === 'string' && query.path.length > 0 ? 'path' : null,
    query.paths?.length ? 'paths' : null,
    typeof query.prefix === 'string' && query.prefix.length > 0 ? 'prefix' : null
  ].filter((selector): selector is 'path' | 'paths' | 'prefix' => selector !== null);
  if (selectors.length !== 1) {
    throw new Error('Contract-state requests require exactly one path, paths, or prefix selector.');
  }
  const selector = selectors[0];
  const contractAddress = requireExactString(
    query.contract_address,
    'Contract-state request address'
  );
  const deployment = getRegistryEntry(contractAddress);
  if (!deployment || deployment.contractAddress !== contractAddress) {
    throw new Error('Contract-state reads require an exact address from the generated deployment registry.');
  }

  const required = new Set([
    'contract_address',
    selector,
    'entries',
    'offset',
    'limit'
  ]);
  const allowed = new Set(required);
  if (selector === 'prefix') allowed.add('next_offset');
  requireExactFields(response, required, allowed, 'Torii contract-state response');
  if (response.contract_address !== contractAddress) {
    throw new Error('Torii contract-state response is not bound to the requested address.');
  }

  const requestedPaths =
    selector === 'paths'
      ? query.paths!
      : [];
  if (selector === 'paths' && requestedPaths.length === 0) {
    throw new Error('Contract-state paths must contain at least one exact path.');
  }
  const expectedSelector =
    selector === 'paths' ? requestedPaths : selector === 'path' ? query.path : query.prefix;
  if (
    (selector === 'paths' &&
      (!Array.isArray(response.paths) ||
        response.paths.length !== requestedPaths.length ||
        response.paths.some((path, index) => path !== requestedPaths[index]))) ||
    (selector !== 'paths' && response[selector] !== expectedSelector)
  ) {
    throw new Error('Torii contract-state response selector is not bound to the exact request.');
  }

  const expectedOffset = selector === 'prefix' ? query.offset ?? 0 : 0;
  const expectedLimit =
    selector === 'path'
      ? 1
      : selector === 'paths'
        ? requestedPaths.length
        : Math.min(query.limit ?? 1000, 10_000);
  requireSafeUnsignedInteger(expectedOffset, 'Contract-state request offset');
  requireSafeUnsignedInteger(expectedLimit, 'Contract-state request limit', { positive: true });
  if (response.offset !== expectedOffset || response.limit !== expectedLimit) {
    throw new Error('Torii contract-state response pagination is not bound to the exact request.');
  }
  if (!Array.isArray(response.entries)) {
    throw new Error('Torii contract-state response entries must be an array.');
  }
  if (
    (selector === 'path' && response.entries.length !== 1) ||
    (selector === 'paths' && response.entries.length !== requestedPaths.length) ||
    (selector === 'prefix' && response.entries.length > expectedLimit)
  ) {
    throw new Error('Torii contract-state response entry count is not bound to the exact request.');
  }

  response.entries.forEach((rawEntry, index) => {
    const label = `Torii contract-state response entries[${index}]`;
    const entry = requireRecord(rawEntry, label);
    const requiredEntryFields = new Set(['path', 'found']);
    requireExactFields(entry, requiredEntryFields, STATE_ENTRY_FIELDS, label);
    const path = requireExactString(entry.path, `${label}.path`);
    if (typeof entry.found !== 'boolean') {
      throw new Error(`${label}.found must be boolean.`);
    }
    if (
      (selector === 'path' && path !== query.path) ||
      (selector === 'paths' && path !== requestedPaths[index]) ||
      (selector === 'prefix' &&
        path !== query.prefix &&
        !path.startsWith(`${query.prefix}/`))
    ) {
      throw new Error(`${label}.path is outside the exact request selector.`);
    }
    if (
      query.include_value === false &&
      (Object.prototype.hasOwnProperty.call(entry, 'value_b64') ||
        Object.prototype.hasOwnProperty.call(entry, 'value_len'))
    ) {
      throw new Error(`${label} returned raw value fields when include_value=false.`);
    }
    if (Object.prototype.hasOwnProperty.call(entry, 'value_b64')) {
      if (
        typeof entry.value_b64 !== 'string' ||
        entry.value_b64.length % 4 !== 0 ||
        !STANDARD_BASE64.test(entry.value_b64)
      ) {
        throw new Error(`${label}.value_b64 must be canonical standard base64.`);
      }
    }
    if (Object.prototype.hasOwnProperty.call(entry, 'value_len')) {
      requireSafeUnsignedInteger(entry.value_len, `${label}.value_len`);
    }
    if (
      Object.prototype.hasOwnProperty.call(entry, 'value_json') &&
      query.decode !== 'json'
    ) {
      throw new Error(`${label}.value_json requires decode=json.`);
    }
  });

  if (Object.prototype.hasOwnProperty.call(response, 'next_offset')) {
    const nextOffset = requireSafeUnsignedInteger(
      response.next_offset,
      'Torii contract-state response next_offset',
      { positive: true }
    );
    if (
      selector !== 'prefix' ||
      response.entries.length === 0 ||
      nextOffset !== expectedOffset + response.entries.length
    ) {
      throw new Error('Torii contract-state response next_offset is not canonical for this page.');
    }
  }

  return response as unknown as ContractStateResponse;
};

export const fetchContractState = async (
  baseUrl: string,
  query: ContractStateQuery,
  signal?: AbortSignal
) => {
  const url = new URL('/v1/contracts/state', `${baseUrl}/`);
  Object.entries(query).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    url.searchParams.set(key, Array.isArray(value) ? value.join(',') : String(value));
  });
  const response = await fetchJson<unknown>(url.toString(), { signal });
  return validateContractStateResponse(response, query);
};

const LIVE_DLMM_VIEW_GAS_LIMIT = 50_000;

export const fetchDlmmPoolConfig = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  authority: string,
  contractAddress: string,
  gasLimit = LIVE_DLMM_VIEW_GAS_LIMIT,
  signal?: AbortSignal
): Promise<DlmmPoolConfig> => {
  const response = await viewContract(
    postCanonicalJson,
    {
      authority,
      contract_address: contractAddress,
      entrypoint: 'pool_config',
      gas_limit: gasLimit
    },
    signal
  );
  if (!Array.isArray(response.result) || response.result.length !== 6) {
    throw new Error('DLMM pool_config must return its exact six-field tuple.');
  }
  const [baseAssetId, quoteAssetId, vaultAccountId, feePips, binStep, activeBin] =
    response.result;
  return {
    baseAssetId: requireExactString(baseAssetId, 'DLMM base asset'),
    quoteAssetId: requireExactString(quoteAssetId, 'DLMM quote asset'),
    vaultAccountId: requireExactString(vaultAccountId, 'DLMM vault account'),
    feePips: requireSafeIntegerNumber(feePips, 'DLMM fee_pips'),
    binStep: requireSafeIntegerNumber(binStep, 'DLMM bin_step'),
    activeBin: requireSafeIntegerNumber(activeBin, 'DLMM active_bin')
  };
};

export const fetchDlmmMirrorState = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  authority: string,
  contractAddress: string,
  gasLimit = LIVE_DLMM_VIEW_GAS_LIMIT,
  signal?: AbortSignal
): Promise<DlmmMirrorState> => {
  const response = await viewContract(
    postCanonicalJson,
    {
      authority,
      contract_address: contractAddress,
      entrypoint: 'mirror_state',
      gas_limit: gasLimit
    },
    signal
  );
  if (!Array.isArray(response.result) || response.result.length !== 13) {
    throw new Error('DLMM mirror_state must return its exact thirteen-field tuple.');
  }
  const [
    poolInitialized,
    activeBin,
    feePips,
    binStep,
    reserveBase,
    reserveQuote,
    totalReserves,
    binShareSupply,
    impactCapBps,
    minReserveBase,
    minReserveQuote,
    maxBinsPerSwap,
    binLiquidityCap
  ] = response.result;
  const initialized = requireCanonicalInteger(poolInitialized, 'DLMM pool_initialized');
  if (initialized !== '0' && initialized !== '1') {
    throw new Error('DLMM pool_initialized must be a canonical 0/1 flag.');
  }
  return {
    poolInitialized: initialized === '1',
    activeBin: requireSafeIntegerNumber(activeBin, 'DLMM active_bin'),
    feePips: requireSafeIntegerNumber(feePips, 'DLMM fee_pips'),
    binStep: requireSafeIntegerNumber(binStep, 'DLMM bin_step'),
    reserveBase: requireCanonicalQuantity(reserveBase, 'DLMM reserve_base'),
    reserveQuote: requireCanonicalQuantity(reserveQuote, 'DLMM reserve_quote'),
    totalReserves: requireCanonicalQuantity(totalReserves, 'DLMM total_reserves'),
    binShareSupply: requireCanonicalQuantity(binShareSupply, 'DLMM bin_share_supply'),
    impactCapBps: requireCanonicalInteger(impactCapBps, 'DLMM impact_cap_bps'),
    minReserveBase: requireCanonicalQuantity(minReserveBase, 'DLMM min_reserve_base'),
    minReserveQuote: requireCanonicalQuantity(minReserveQuote, 'DLMM min_reserve_quote'),
    maxBinsPerSwap: requireCanonicalInteger(maxBinsPerSwap, 'DLMM max_bins_per_swap'),
    binLiquidityCap: requireCanonicalQuantity(binLiquidityCap, 'DLMM bin_liquidity_cap')
  };
};

export const quoteDlmmActiveBin = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  authority: string,
  contractAddress: string,
  input: {
    reserveBase: string;
    reserveQuote: string;
    amountIn: string;
    feePips: number;
    activeBin: number;
    binStep: number;
    inputIsBase: boolean;
    minReserveBase: string;
    minReserveQuote: string;
  },
  gasLimit = LIVE_DLMM_VIEW_GAS_LIMIT,
  signal?: AbortSignal
) => {
  const response = await viewContract(
    postCanonicalJson,
    {
      authority,
      contract_address: contractAddress,
      entrypoint: 'quote_bin',
      payload: {
        reserve_base: requireCanonicalQuantity(input.reserveBase, 'DLMM reserve base'),
        reserve_quote: requireCanonicalQuantity(input.reserveQuote, 'DLMM reserve quote'),
        amount_in: requireCanonicalQuantity(input.amountIn, 'DLMM amount in'),
        fee_pips: String(input.feePips),
        bin_id: String(input.activeBin),
        bin_step: String(input.binStep),
        input_is_base: input.inputIsBase ? '1' : '0',
        min_reserve_base: requireCanonicalQuantity(
          input.minReserveBase,
          'DLMM minimum base reserve'
        ),
        min_reserve_quote: requireCanonicalQuantity(
          input.minReserveQuote,
          'DLMM minimum quote reserve'
        )
      },
      gas_limit: gasLimit
    },
    signal
  );
  return requireCanonicalQuantity(response.result, 'DLMM quote_bin result');
};

export const fetchFarmConfig = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  authority: string,
  contractAddress: string,
  gasLimit = 5000,
  signal?: AbortSignal
): Promise<FarmConfig> => {
  const response = await viewContract(
    postCanonicalJson,
    {
      authority,
      contract_address: contractAddress,
      entrypoint: 'farm_config',
      gas_limit: gasLimit
    },
    signal
  );
  if (!Array.isArray(response.result) || response.result.length !== 4) {
    throw new Error('Farm farm_config must return its exact four-field tuple.');
  }
  const [stakeAssetId, rewardAssetId, treasuryAccountId, rewardRate] = response.result;
  return {
    stakeAssetId: requireExactString(stakeAssetId, 'Farm stake asset'),
    rewardAssetId: requireExactString(rewardAssetId, 'Farm reward asset'),
    treasuryAccountId: requireExactString(treasuryAccountId, 'Farm treasury account'),
    rewardRate: requireCanonicalQuantity(rewardRate, 'Farm reward_rate')
  };
};

export const fetchCoverManagerConfig = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  authority: string,
  contractAddress: string,
  gasLimit = 5000,
  signal?: AbortSignal
): Promise<CoverManagerConfig> => {
  const response = await viewContract(
    postCanonicalJson,
    {
      authority,
      contract_address: contractAddress,
      entrypoint: 'manager_config',
      gas_limit: gasLimit
    },
    signal
  );
  if (!Array.isArray(response.result) || response.result.length !== 9) {
    throw new Error('Cover manager_config must return its exact nine-field tuple.');
  }
  const [
    settlementAssetId,
    coverAccountId,
    oracleAuthorityAccountId,
    withdrawalOnly,
    defaultRequiredObservations,
    observationJobId,
    automationCadence,
    automationBacklogCap,
    oracleStaleSlots
  ] = response.result;
  const withdrawalFlag = requireCanonicalInteger(
    withdrawalOnly,
    'Cover withdrawal_only'
  );
  if (withdrawalFlag !== '0' && withdrawalFlag !== '1') {
    throw new Error('Cover withdrawal_only must be a canonical 0/1 flag.');
  }
  return {
    settlementAssetId: requireExactString(settlementAssetId, 'Cover settlement asset'),
    coverAccountId: requireExactString(coverAccountId, 'Cover custody account'),
    oracleAuthorityAccountId: requireExactString(
      oracleAuthorityAccountId,
      'Cover oracle authority'
    ),
    withdrawalOnly: withdrawalFlag === '1',
    defaultRequiredObservations: requireCanonicalInteger(
      defaultRequiredObservations,
      'Cover default_required_observations'
    ),
    oracleStaleSlots: requireCanonicalInteger(oracleStaleSlots, 'Cover oracle_stale_slots'),
    observationJobId: requireCanonicalInteger(observationJobId, 'Cover observation_job_id'),
    automationCadence: requireCanonicalInteger(
      automationCadence,
      'Cover automation_cadence'
    ),
    automationBacklogCap: requireCanonicalInteger(
      automationBacklogCap,
      'Cover automation_backlog_cap'
    )
  };
};
