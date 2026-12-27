import type { ContractViews } from '@/generated/contractBindings';
import { assertDraftLive, CONTRACT_CALL_TTL_MS } from './draftLifetime';
import { UnconfirmedSubmissionError } from './submissionError';
import { canonicalContractPayloadJson } from '@iroha/iroha-js/contract-payload';
import type {
  ContractCallDraftRequest,
  ContractCallResponse,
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
  'value_json',
  'key_json'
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
  signal?: AbortSignal,
  beforeDispatch?: () => void
) => {
  throwIfAborted(signal);
  assertDraftLive(request);
  const response = await postCanonicalJson({
    path: '/v1/contracts/call',
    authority: request.authority,
    body: request,
    beforeDispatch() {
      throwIfAborted(signal);
      assertDraftLive(request);
      beforeDispatch?.();
    },
    signal
  });
  throwIfAborted(signal);
  return readJsonResponse<unknown>(response);
};

export const LIVE_CONTRACT_CALL_GAS_LIMIT = 2_000_000;
// The router calls the pool and the sale factory can call its liquidity executor.
// Match the ceiling used by SoraSwap's nested call simulator.
const NESTED_GAS_CEILING = 50_000_000;
const NESTED_CALLS = new Set(['route_swap', 'configure_seed_liquidity', 'finalize_sale_activation']);
const SIMULATION_FIELDS = new Set([
  'ok', 'dataspace', 'contract_address', 'code_hash_hex', 'abi_hash_hex', 'entrypoint',
  'normalized_payload', 'gas_limit', 'gas_used', 'queued_instructions', 'result', 'error',
  'vm_diagnostic', 'fault'
]);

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

export const createAuthorityDraftRequest = async (
  post: ToriiCanonicalJsonPost,
  call: Pick<ContractCallDraftRequest, 'authority' | 'contract_address' | 'entrypoint' | 'payload'>,
  signal?: AbortSignal
): Promise<ContractCallDraftRequest> => {
  throwIfAborted(signal);
  const request = { ...call, fee_payment: createAuthorityFeePayment() };
  const timedRequest = (fee_payment: FeePaymentIntent) => ({
    ...request, fee_payment, creation_time_ms: Date.now(), transaction_ttl_ms: CONTRACT_CALL_TTL_MS
  });
  if (!NESTED_CALLS.has(request.entrypoint)) return timedRequest(request.fee_payment);

  const { assertUnsignedContractCallRequest } = await import('./contractDraft');
  const deployment = assertUnsignedContractCallRequest(request);
  const { authority, contract_address, entrypoint, payload } = request;
  const expectedPayload = canonicalContractPayloadJson(payload);
  const simulate = async (gas_limit: number) => {
    throwIfAborted(signal);
    const response = await post({
      path: '/v1/contracts/call/simulate', authority, signal,
      body: { authority, contract_address, entrypoint, payload, gas_limit }
    });
    const result = requireRecord(await readJsonResponse(response), 'Contract simulation');
    throwIfAborted(signal);
    requireExactFields(result, SIMULATION_FIELDS, SIMULATION_FIELDS, 'Contract simulation');
    if (result.dataspace !== deployment.dataspaceAlias || result.contract_address !== contract_address ||
        result.code_hash_hex !== deployment.codeHashHex || result.abi_hash_hex !== deployment.abiHashHex ||
        result.entrypoint !== entrypoint || result.gas_limit !== gas_limit) {
      throw new Error('Contract simulation does not match the requested deployment, entrypoint or gas limit.');
    }
    if (canonicalContractPayloadJson(result.normalized_payload) !== expectedPayload ||
        canonicalContractPayloadJson(payload) !== expectedPayload) {
      throw new Error('Contract simulation changed the requested payload.');
    }
    if (result.ok === false && result.fault !== null) {
      const fault = requireRecord(result.fault, 'Simulation fault');
      const kind = requireRecord(fault.kind, 'Simulation fault kind').kind;
      if (kind === 'OutOfGas') return null;
      if (kind === 'PermissionDenied' && entrypoint === 'route_swap') {
        throw new Error('Router simulation denied. Check the pool code hash embedded in the router, AssetOps and the exact input transfer grants.');
      }
    }
    if (result.ok !== true || result.error !== null || result.fault !== null || result.vm_diagnostic !== null) {
      throw new Error(`Could not simulate ${entrypoint}. ${typeof result.error === 'string' ? result.error : 'Execution failed.'}`);
    }
    const used = requireSafeUnsignedInteger(result.gas_used, 'Simulated gas usage', { positive: true });
    if (used > gas_limit) throw new Error('Simulated gas usage exceeds its limit.');
    return used;
  };

  const used = await simulate(NESTED_GAS_CEILING);
  const exhausted = () => new Error(`Simulation exhausted the ${NESTED_GAS_CEILING} gas ceiling.`);
  if (used === null) throw exhausted();
  let limit = Math.min(NESTED_GAS_CEILING, Math.max(LIVE_CONTRACT_CALL_GAS_LIMIT, Math.ceil(used * 6 / 5)));
  // Nested calls can temporarily reserve more gas than they consume. Prove
  // execution at the proposed limit before asking for a transaction draft.
  if (limit !== NESTED_GAS_CEILING) {
    while (await simulate(limit) === null) {
      if (limit === NESTED_GAS_CEILING) throw exhausted();
      limit = Math.min(NESTED_GAS_CEILING, Math.ceil(limit * 5 / 4));
    }
  }
  return timedRequest(createAuthorityFeePayment(limit));
};

export const prepareContractCallDraft = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  request: ContractCallDraftRequest,
  signal?: AbortSignal
) => {
  const { assertUnsignedContractCallRequest, validateContractCallDraft } = await import('./contractDraft');
  throwIfAborted(signal);
  const deployment = assertUnsignedContractCallRequest(request);
  const response = await postContractCall(postCanonicalJson, request, signal);
  throwIfAborted(signal);
  const draft = validateContractCallDraft(response, request, deployment);
  assertDraftLive(draft);
  return draft;
};

export const submitReviewedContractCall = async (
  post: ToriiCanonicalJsonPost,
  request: ContractCallDraftRequest,
  draft: ContractCallResponse,
  sign: (authority: string, draft: ContractCallResponse) => Promise<{ publicKeyHex: string; signatureBase64: string }>,
  recordDispatch: (hash: string, entrypoint: string) => () => void,
  signal: AbortSignal
) => {
  const { validateContractCallDraft } = await import('./contractDraft');
  signal.throwIfAborted();
  // Check the reviewed address, payload, fee and timing again before signing.
  validateContractCallDraft(draft, request);
  assertDraftLive(request);
  const { fee_payment, payload_digest_hex } = draft.operation_receipt;
  const transaction_payload_b64 = draft.transaction_payload_b64;
  if (!fee_payment || !transaction_payload_b64) throw new Error('The prepared call is incomplete.');
  const signature = await sign(request.authority, draft);
  signal.throwIfAborted();
  assertDraftLive(draft);
  let dispatched: { hash: string; markUnconfirmed: () => void } | undefined;
  try {
    return await submitContractCallDetached(post, {
      ...request, fee_payment, transaction_payload_b64,
      creation_time_ms: draft.creation_time_ms,
      public_key_hex: signature.publicKeyHex,
      signature_b64: signature.signatureBase64
    }, payload_digest_hex, signal, hash => {
      dispatched = { hash, markUnconfirmed: recordDispatch(hash, request.entrypoint) };
    });
  } catch (error) {
    if (!dispatched) throw error;
    dispatched.markUnconfirmed();
    signal.throwIfAborted();
    throw new UnconfirmedSubmissionError(dispatched.hash, error);
  }
};

const submitContractCallDetached = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  request: ContractCallSubmitRequest,
  expectedDraftPayloadDigestHex: string,
  signal: AbortSignal,
  recordDispatch: (hash: string) => void
) => {
  const { assertSignedContractCallRequest, detachedCallHash, validateContractCallSubmission } = await import('./contractDraft');
  throwIfAborted(signal);
  const deployment = assertSignedContractCallRequest(
    request,
    expectedDraftPayloadDigestHex
  );
  const hash = detachedCallHash(request, deployment);
  const response = await postContractCall(postCanonicalJson, request, signal, () => recordDispatch(hash));
  throwIfAborted(signal);
  return validateContractCallSubmission(
    response,
    request,
    expectedDraftPayloadDigestHex,
    deployment
  );
};

const resolveViewDeployment = (request: ContractViewRequest) => {
  const contractAddress = requireExactString(
    request.contract_address,
    'Contract-view request address'
  );
  const deployment = getRegistryEntry(contractAddress);
  if (!deployment || deployment.contractAddress !== contractAddress) {
    throw new Error('Contract views require an exact address from the generated deployment registry.');
  }
  if (!deployment.entrypoints.views.includes(request.entrypoint)) {
    throw new Error(`${request.entrypoint} is not a view on ${deployment.contractKey}.`);
  }
  return deployment;
};

const validateContractViewResponse = (
  value: unknown,
  request: ContractViewRequest,
  deployment: ReturnType<typeof resolveViewDeployment>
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
  if (
    response.dataspace !== deployment.dataspaceAlias ||
    response.contract_address !== deployment.contractAddress ||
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
  const deployment = resolveViewDeployment(request);
  const response = await postCanonicalJson({
    path: '/v1/contracts/view',
    authority: request.authority,
    body: request,
    signal
  });
  throwIfAborted(signal);
  const value = await readJsonResponse<unknown>(response);
  throwIfAborted(signal);
  return validateContractViewResponse(value, request, deployment);
};

export const validateContractStateResponse = (
  value: unknown,
  query: ContractStateQuery,
  deployment: { contractAddress: string } | null | undefined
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
    if ('key_json' in entry && (selector !== 'prefix' || query.decode !== 'json' || entry.found !== true)) {
      throw new Error(`${label}.key_json requires a decoded prefix row.`);
    }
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
  return validateContractStateResponse(response, query, getRegistryEntry(query.contract_address));
};

// Match Torii's bounded argument materialization budget for contract views.
const LIVE_VIEW_GAS_LIMIT = 1_500_000;

// Connect can authorize one request at a time. Serialize views from the same
// ticket and drop superseded inputs before the next wallet prompt.
export const serializeContractViews = (post: ToriiCanonicalJsonPost): ToriiCanonicalJsonPost => {
  let idle = Promise.resolve();
  return (request) => {
    const result = idle.then(() => {
      if (request.path !== '/v1/contracts/view') throw new Error('Only contract views may be queued.');
      throwIfAborted(request.signal);
      return post(request);
    });
    idle = result.then(() => undefined, () => undefined);
    return result;
  };
};

type BoundViewRequest = Omit<ContractViewRequest, 'entrypoint' | 'payload'> & {
  [K in keyof ContractViews]: { entrypoint: K } & (
    keyof ContractViews[K]['params'] extends never
      ? { payload?: never }
      : { payload: Record<keyof ContractViews[K]['params'], string> }
  )
}[keyof ContractViews];

export const viewProductContract = (
  post: ToriiCanonicalJsonPost, request: BoundViewRequest, signal?: AbortSignal
) => viewContract(post, request, signal);

export const fetchDlmmPoolConfig = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  authority: string,
  contractAddress: string,
  gasLimit = LIVE_VIEW_GAS_LIMIT,
  signal?: AbortSignal
): Promise<DlmmPoolConfig> => {
  const response = await viewProductContract(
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
  gasLimit = LIVE_VIEW_GAS_LIMIT,
  signal?: AbortSignal
): Promise<DlmmMirrorState> => {
  const response = await viewProductContract(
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

export const quoteDlmmDirect = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  authority: string,
  contractAddress: string,
  input: { amountIn: string; inputIsBase: boolean },
  signal?: AbortSignal
) => {
  const response = await viewProductContract(postCanonicalJson, {
    authority,
    contract_address: contractAddress,
    entrypoint: 'quote_direct',
    payload: {
      amount_in: requireCanonicalQuantity(input.amountIn, 'DLMM amount in'),
      input_is_base: input.inputIsBase ? '1' : '0',
      min_out: '0'
    },
    gas_limit: NESTED_GAS_CEILING
  }, signal);
  return requireCanonicalQuantity(response.result, 'DLMM quote_direct result');
};

export const fetchFarmConfig = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  authority: string,
  contractAddress: string,
  gasLimit = LIVE_VIEW_GAS_LIMIT,
  signal?: AbortSignal
): Promise<FarmConfig> => {
  const response = await viewProductContract(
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
  gasLimit = LIVE_VIEW_GAS_LIMIT,
  signal?: AbortSignal
): Promise<CoverManagerConfig> => {
  const response = await viewProductContract(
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
