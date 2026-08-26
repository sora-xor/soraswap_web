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
  FarmConfig,
  ToriiCanonicalJsonPost
} from '@/types';
import { contractPayloadDigestHex } from '@iroha/iroha-js/contract-payload';
import type { CanonicalContractPayloadValue } from '@iroha/iroha-js/contract-payload';
import { readResponseMessage } from '@/services/norito';
import { validatedTransactionPayloadBytes } from '@/services/connectSignature';
import { normalizePipelineTransactionStatus } from '@/services/torii';
import { requireCompleteRoutedRead } from '@/services/routedRead';

export const authorityFeePayment = (gasLimit: number) => {
  if (!Number.isSafeInteger(gasLimit) || gasLimit <= 0) {
    throw new Error('gas limit must be a positive safe integer');
  }
  return {
    payer: 'authority' as const,
    value: {
      charge_limits: [],
      gas_limit: gasLimit
    }
  };
};

const fetchJson = async <T>(url: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.headers || {})
    }
  });
  requireCompleteRoutedRead(response);
  if (!response.ok) {
    const message = await readResponseMessage(response);
    throw new Error(`${response.status} ${response.statusText}: ${message || 'request failed'}`);
  }
  return (await response.json()) as T;
};

const CONTRACT_CALL_RESPONSE_FIELDS = new Set([
  'ok',
  'submitted',
  'dataspace',
  'contract_address',
  'code_hash_hex',
  'abi_hash_hex',
  'creation_time_ms',
  'transaction_ttl_ms',
  'tx_hash_hex',
  'pipeline_status',
  'entrypoint_hash_hex',
  'transaction_payload_b64',
  'signing_message_b64',
  'entrypoint',
  'operation_receipt'
]);
const CONTRACT_OPERATION_RECEIPT_FIELDS = new Set([
  'operation_kind',
  'status',
  'transport',
  'dataspace',
  'contract_alias',
  'contract_address',
  'code_hash_hex',
  'abi_hash_hex',
  'tx_hash_hex',
  'entrypoint',
  'entrypoint_hash_hex',
  'gas_limit',
  'gas_used',
  'fee_payment',
  'payload_digest_hex'
]);
const AUTHORITY_FEE_PAYMENT_FIELDS = new Set(['payer', 'value']);
const AUTHORITY_FEE_PAYMENT_VALUE_FIELDS = new Set(['charge_limits', 'gas_limit']);
const FEE_CHARGE_LIMIT_FIELDS = new Set(['kind', 'asset_definition_id', 'max_amount']);
const FEE_CHARGE_KIND_FIELDS = new Set(['kind', 'value']);
const FEE_CHARGE_KIND_ORDER = new Map([
  ['nexus', 0],
  ['pipeline_gas', 1]
]);
const CONTRACT_VIEW_RESPONSE_FIELDS = new Set([
  'ok',
  'dataspace',
  'contract_address',
  'code_hash_hex',
  'abi_hash_hex',
  'entrypoint',
  'result'
]);
const CONTRACT_STATE_ENTRY_FIELDS = new Set([
  'path',
  'found',
  'value_b64',
  'value_len',
  'value_json'
]);

const asRecord = (value: unknown, label: string): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
};

const requireNonEmptyString = (value: unknown, label: string) => {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new Error(`${label} must be a non-empty exact string.`);
  }
  return value;
};

const contractAliasDataspaceAlias = (value: string, label: string) => {
  const contractAlias = requireNonEmptyString(value, label);
  const separator = contractAlias.indexOf('::');
  if (separator <= 0 || separator !== contractAlias.lastIndexOf('::')) {
    throw new Error(`${label} must contain one canonical :: separator.`);
  }
  const dataspaceAlias = contractAlias.slice(separator + 2).split('.').at(-1) || '';
  if (!dataspaceAlias) {
    throw new Error(`${label} must contain a dataspace alias.`);
  }
  return dataspaceAlias;
};

const requireHashOrNull = (value: unknown, label: string) => {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/u.test(value)) {
    throw new Error(`${label} must be a lowercase 32-byte hash or null.`);
  }
  return value;
};

const requireSafeUnsignedInteger = (value: unknown, label: string, allowZero = true) => {
  if (!Number.isSafeInteger(value) || (value as number) < (allowZero ? 0 : 1)) {
    throw new Error(`${label} must be ${allowZero ? 'a non-negative' : 'a positive'} safe integer.`);
  }
  return value as number;
};

const requireExactFields = (record: Record<string, unknown>, fields: Set<string>, label: string) => {
  const actual = Object.keys(record);
  const unexpected = actual.filter((field) => !fields.has(field));
  const missing = [...fields].filter((field) => !Object.hasOwn(record, field));
  if (unexpected.length > 0 || missing.length > 0) {
    throw new Error(
      `${label} must use the exact current fields` +
        `${missing.length > 0 ? `; missing: ${missing.join(', ')}` : ''}` +
        `${unexpected.length > 0 ? `; unsupported: ${unexpected.join(', ')}` : ''}.`
    );
  }
};

const requireCanonicalPositiveQuantity = (value: unknown, label: string) => {
  if (
    typeof value !== 'string' ||
    value.length > 155 ||
    !/^(?:[1-9]\d*(?:\.\d*[1-9])?|0\.\d*[1-9])$/u.test(value) ||
    (value.includes('.') && value.length - value.indexOf('.') - 1 > 28)
  ) {
    throw new Error(`${label} must be a positive canonical Quantity string.`);
  }
  return value;
};

const validateAuthorityFeePayment = (
  value: unknown,
  expectedGasLimit: number,
  allowQuotedChargeLimits: boolean,
  label: string
) => {
  const payment = asRecord(value, label);
  requireExactFields(payment, AUTHORITY_FEE_PAYMENT_FIELDS, label);
  if (payment.payer !== 'authority') {
    throw new Error(`${label} must use the authority payer.`);
  }
  const details = asRecord(payment.value, `${label} value`);
  requireExactFields(details, AUTHORITY_FEE_PAYMENT_VALUE_FIELDS, `${label} value`);
  if (details.gas_limit !== expectedGasLimit) {
    throw new Error(`${label} gas_limit is not bound to the requested gas limit.`);
  }
  if (!Array.isArray(details.charge_limits)) {
    throw new Error(`${label} charge_limits must be an array.`);
  }
  if (
    details.charge_limits.length > (allowQuotedChargeLimits ? FEE_CHARGE_KIND_ORDER.size : 0)
  ) {
    throw new Error(
      allowQuotedChargeLimits
        ? `${label} contains too many quoted charge limits.`
        : `${label} request charge_limits must be empty so Torii can supply the authoritative quote.`
    );
  }

  let previousKindOrder = -1;
  for (const [index, rawLimit] of details.charge_limits.entries()) {
    const limitLabel = `${label} charge_limits[${index}]`;
    const limit = asRecord(rawLimit, limitLabel);
    requireExactFields(limit, FEE_CHARGE_LIMIT_FIELDS, limitLabel);
    const kind = asRecord(limit.kind, `${limitLabel} kind`);
    requireExactFields(kind, FEE_CHARGE_KIND_FIELDS, `${limitLabel} kind`);
    if (kind.value !== null || typeof kind.kind !== 'string') {
      throw new Error(`${limitLabel} kind must use the current tagged-unit shape.`);
    }
    const kindOrder = FEE_CHARGE_KIND_ORDER.get(kind.kind);
    if (kindOrder === undefined || kindOrder <= previousKindOrder) {
      throw new Error(`${label} charge_limits must use unique canonical nexus/pipeline_gas order.`);
    }
    previousKindOrder = kindOrder;
    requireNonEmptyString(limit.asset_definition_id, `${limitLabel} asset_definition_id`);
    requireCanonicalPositiveQuantity(limit.max_amount, `${limitLabel} max_amount`);
  }
};

const validateContractCallRequestFeePayment = (request: ContractCallDraftRequest) => {
  const requestFeePayment = asRecord(request.fee_payment, 'contract-call request fee_payment');
  const requestFeePaymentValue = asRecord(
    requestFeePayment.value,
    'contract-call request fee_payment value'
  );
  const requestedGasLimit = requireSafeUnsignedInteger(
    requestFeePaymentValue.gas_limit,
    'contract-call request fee_payment gas_limit',
    false
  );
  validateAuthorityFeePayment(
    request.fee_payment,
    requestedGasLimit,
    false,
    'contract-call request fee_payment'
  );
  return requestedGasLimit;
};

const validateContractViewResponse = (
  payload: unknown,
  request: ContractViewRequest
): ContractViewResponse => {
  const response = asRecord(payload, 'Torii contract-view response');
  requireExactFields(response, CONTRACT_VIEW_RESPONSE_FIELDS, 'Torii contract-view response');
  if (response.ok !== true) {
    throw new Error('Torii contract-view response was not successful.');
  }
  const expectedDataspaceAlias = contractAliasDataspaceAlias(
    request.contract_alias,
    'contract-view request contract_alias'
  );
  if (response.dataspace !== expectedDataspaceAlias) {
    throw new Error('Torii contract-view response dataspace alias does not match the requested contract.');
  }
  requireNonEmptyString(
    response.contract_address,
    'Torii contract-view response contract_address'
  );
  if (requireHashOrNull(response.code_hash_hex, 'Torii contract-view response code_hash_hex') === null) {
    throw new Error('Torii contract-view response code_hash_hex is required.');
  }
  if (requireHashOrNull(response.abi_hash_hex, 'Torii contract-view response abi_hash_hex') === null) {
    throw new Error('Torii contract-view response abi_hash_hex is required.');
  }
  if (response.entrypoint !== request.entrypoint) {
    throw new Error('Torii contract-view response is not bound to the requested entrypoint.');
  }
  return response as unknown as ContractViewResponse;
};

const validateContractStateResponse = (
  payload: unknown,
  query: ContractStateQuery
): ContractStateResponse => {
  const response = asRecord(payload, 'Torii contract-state response');
  const selectors = [query.path, query.paths, query.prefix].filter(
    (value): value is string => typeof value === 'string' && value.length > 0
  );
  if (selectors.length !== 1) {
    throw new Error('contract-state request requires exactly one current path, paths, or prefix selector.');
  }
  requireNonEmptyString(query.contract_alias, 'contract-state request contract_alias');

  const selectorField = query.path ? 'path' : query.paths ? 'paths' : 'prefix';
  const requiredFields = new Set([
    'contract_address',
    'contract_alias',
    selectorField,
    'entries',
    'offset',
    'limit'
  ]);
  const allowedFields = new Set(requiredFields);
  if (selectorField === 'prefix') allowedFields.add('next_offset');
  const unexpected = Object.keys(response).filter((field) => !allowedFields.has(field));
  const missing = [...requiredFields].filter((field) => !Object.hasOwn(response, field));
  if (unexpected.length > 0 || missing.length > 0) {
    throw new Error(
      `Torii contract-state response does not match the exact current selector DTO` +
        `${missing.length > 0 ? `; missing: ${missing.join(', ')}` : ''}` +
        `${unexpected.length > 0 ? `; unsupported: ${unexpected.join(', ')}` : ''}.`
    );
  }
  if (response.contract_alias !== query.contract_alias) {
    throw new Error('Torii contract-state response is not bound to the requested contract alias.');
  }
  requireNonEmptyString(response.contract_address, 'Torii contract-state response contract_address');
  if (!Array.isArray(response.entries)) {
    throw new Error('Torii contract-state response entries must be an array.');
  }

  const requestedPaths = query.paths
    ? query.paths.split(',').map((path) => path.trim()).filter(Boolean)
    : [];
  const expectedOffset = selectorField === 'prefix' ? (query.offset ?? 0) : 0;
  const expectedLimit =
    selectorField === 'path'
      ? 1
      : selectorField === 'paths'
        ? requestedPaths.length
        : Math.min(query.limit ?? 1000, 10_000);
  requireSafeUnsignedInteger(expectedOffset, 'contract-state request offset');
  requireSafeUnsignedInteger(expectedLimit, 'contract-state request limit');
  if (response.offset !== expectedOffset || response.limit !== expectedLimit) {
    throw new Error('Torii contract-state response pagination is not bound to the exact request.');
  }

  const expectedSelector =
    selectorField === 'paths' ? requestedPaths : selectorField === 'path' ? query.path : query.prefix;
  if (
    (selectorField === 'paths' &&
      (!Array.isArray(response.paths) ||
        response.paths.length !== requestedPaths.length ||
        response.paths.some((path, index) => path !== requestedPaths[index]))) ||
    (selectorField !== 'paths' && response[selectorField] !== expectedSelector)
  ) {
    throw new Error('Torii contract-state response selector is not bound to the exact request.');
  }
  if (
    (selectorField === 'path' && response.entries.length !== 1) ||
    (selectorField === 'paths' && response.entries.length !== requestedPaths.length) ||
    (selectorField === 'prefix' && response.entries.length > expectedLimit)
  ) {
    throw new Error('Torii contract-state response entry count is not bound to the exact request.');
  }

  response.entries.forEach((rawEntry, index) => {
    const label = `Torii contract-state response entries[${index}]`;
    const entry = asRecord(rawEntry, label);
    const entryFields = Object.keys(entry);
    const unexpectedEntryFields = entryFields.filter((field) => !CONTRACT_STATE_ENTRY_FIELDS.has(field));
    if (
      unexpectedEntryFields.length > 0 ||
      !Object.hasOwn(entry, 'path') ||
      !Object.hasOwn(entry, 'found')
    ) {
      throw new Error(`${label} does not match the current entry DTO.`);
    }
    const path = requireNonEmptyString(entry.path, `${label}.path`);
    if (typeof entry.found !== 'boolean') {
      throw new Error(`${label}.found must be boolean.`);
    }
    if (
      (selectorField === 'path' && path !== query.path) ||
      (selectorField === 'paths' && path !== requestedPaths[index]) ||
      (selectorField === 'prefix' && path !== query.prefix && !path.startsWith(`${query.prefix}/`))
    ) {
      throw new Error(`${label}.path is not bound to the exact request selector.`);
    }
    if (query.include_value === false && (Object.hasOwn(entry, 'value_b64') || Object.hasOwn(entry, 'value_len'))) {
      throw new Error(`${label} returned raw value fields when include_value=false.`);
    }
    if (Object.hasOwn(entry, 'value_b64')) {
      if (
        typeof entry.value_b64 !== 'string' ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(entry.value_b64)
      ) {
        throw new Error(`${label}.value_b64 must be canonical padded base64.`);
      }
    }
    if (Object.hasOwn(entry, 'value_len')) {
      requireSafeUnsignedInteger(entry.value_len, `${label}.value_len`);
    }
    if (Object.hasOwn(entry, 'value_json') && query.decode !== 'json') {
      throw new Error(`${label}.value_json requires the current decode=json request.`);
    }
  });

  if (Object.hasOwn(response, 'next_offset')) {
    const nextOffset = requireSafeUnsignedInteger(
      response.next_offset,
      'Torii contract-state response next_offset',
      false
    );
    if (nextOffset !== expectedOffset + response.entries.length) {
      throw new Error('Torii contract-state response next_offset is not canonical for this page.');
    }
  }
  return response as unknown as ContractStateResponse;
};

const validateContractCallResponseShape = (
  payload: unknown,
  request: ContractCallDraftRequest
): ContractCallResponse => {
  const response = asRecord(payload, 'Torii contract-call response');
  const unexpected = Object.keys(response).filter((field) => !CONTRACT_CALL_RESPONSE_FIELDS.has(field));
  if (unexpected.length > 0) {
    throw new Error(`Torii contract-call response contains unsupported fields: ${unexpected.join(', ')}.`);
  }
  if (response.ok !== true) {
    throw new Error('Torii contract-call response was not successful.');
  }
  if (typeof response.submitted !== 'boolean') {
    throw new Error('Torii contract-call response submitted flag must be boolean.');
  }
  const dataspace = requireNonEmptyString(response.dataspace, 'Torii response dataspace');
  const expectedDataspaceAlias = contractAliasDataspaceAlias(
    request.contract_alias,
    'contract-call request contract_alias'
  );
  if (dataspace !== expectedDataspaceAlias) {
    throw new Error('Torii contract-call response dataspace alias does not match the requested contract.');
  }
  if (requireHashOrNull(response.code_hash_hex, 'Torii response code_hash_hex') === null) {
    throw new Error('Torii response code_hash_hex is required.');
  }
  if (requireHashOrNull(response.abi_hash_hex, 'Torii response abi_hash_hex') === null) {
    throw new Error('Torii response abi_hash_hex is required.');
  }
  requireSafeUnsignedInteger(response.creation_time_ms, 'Torii response creation_time_ms');
  if (response.transaction_ttl_ms !== null && response.transaction_ttl_ms !== undefined) {
    requireSafeUnsignedInteger(response.transaction_ttl_ms, 'Torii response transaction_ttl_ms', false);
  }
  if (response.entrypoint !== request.entrypoint) {
    throw new Error('Torii contract-call response is not bound to the requested entrypoint.');
  }
  const contractAddress = requireNonEmptyString(
    response.contract_address,
    'Torii response contract_address'
  );

  const receipt = asRecord(response.operation_receipt, 'Torii contract-call operation_receipt');
  const unexpectedReceiptFields = Object.keys(receipt).filter(
    (field) => !CONTRACT_OPERATION_RECEIPT_FIELDS.has(field)
  );
  if (unexpectedReceiptFields.length > 0) {
    throw new Error(
      `Torii contract-call receipt contains unsupported fields: ${unexpectedReceiptFields.join(', ')}.`
    );
  }
  if (
    receipt.operation_kind !== 'contract_call' ||
    typeof receipt.status !== 'string' ||
    receipt.transport !== 'torii' ||
    receipt.dataspace !== dataspace ||
    receipt.contract_alias !== request.contract_alias ||
    receipt.contract_address !== contractAddress ||
    receipt.code_hash_hex !== response.code_hash_hex ||
    receipt.abi_hash_hex !== response.abi_hash_hex ||
    receipt.entrypoint !== request.entrypoint
  ) {
    throw new Error('Torii contract-call receipt is not bound to the requested alias and entrypoint.');
  }
  const requestedGasLimit = validateContractCallRequestFeePayment(request);
  if (receipt.gas_limit !== requestedGasLimit || receipt.gas_used != null) {
    throw new Error('Torii contract-call receipt gas fields are not bound to the exact request.');
  }
  validateAuthorityFeePayment(
    receipt.fee_payment,
    requestedGasLimit,
    true,
    'Torii contract-call receipt fee_payment'
  );
  const payloadDigest = requireHashOrNull(
    receipt.payload_digest_hex,
    'Torii contract-call receipt payload_digest_hex'
  );
  if (payloadDigest === null) {
    throw new Error('Torii contract-call receipt payload_digest_hex is required.');
  }
  if (
    payloadDigest !==
    contractPayloadDigestHex(request.payload as CanonicalContractPayloadValue | null | undefined)
  ) {
    throw new Error('Torii contract-call receipt payload_digest_hex is not bound to the exact request payload.');
  }
  return response as unknown as ContractCallResponse;
};

const validatePreparedContractCallResponse = (
  payload: unknown,
  request: ContractCallDraftRequest
): ContractCallResponse => {
  const response = validateContractCallResponseShape(payload, request);
  if (
    response.submitted ||
    response.tx_hash_hex !== null ||
    response.entrypoint_hash_hex !== null ||
    response.pipeline_status != null ||
    response.operation_receipt.status !== 'pending_signature' ||
    response.operation_receipt.tx_hash_hex != null ||
    response.operation_receipt.entrypoint_hash_hex != null
  ) {
    throw new Error('Torii contract-call draft contains submission state.');
  }
  validatedTransactionPayloadBytes(response);
  return response;
};

const validateSubmittedContractCallResponse = (
  payload: unknown,
  request: ContractCallSubmitRequest
): ContractCallResponse => {
  const response = validateContractCallResponseShape(payload, request);
  const transactionHash = requireHashOrNull(response.tx_hash_hex, 'Torii response tx_hash_hex');
  if (
    !response.submitted ||
    transactionHash === null ||
    requireHashOrNull(response.entrypoint_hash_hex, 'Torii response entrypoint_hash_hex') === null ||
    response.pipeline_status == null ||
    response.transaction_payload_b64 !== null ||
    response.signing_message_b64 !== null ||
    response.operation_receipt.status !== 'submitted' ||
    response.operation_receipt.tx_hash_hex !== response.tx_hash_hex ||
    response.operation_receipt.entrypoint_hash_hex !== response.entrypoint_hash_hex
  ) {
    throw new Error('Torii signed contract-call response does not contain canonical submission state.');
  }
  response.pipeline_status = normalizePipelineTransactionStatus(
    response.pipeline_status,
    transactionHash
  );
  return response;
};

const readCanonicalJsonResponse = async <T>(response: Response): Promise<T> => {
  requireCompleteRoutedRead(response);
  if (!response.ok) {
    const message = await readResponseMessage(response);
    throw new Error(`${response.status} ${response.statusText}: ${message || 'request failed'}`);
  }
  return (await response.json()) as T;
};

const postContractCall = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  request: ContractCallDraftRequest
) => {
  validateContractCallRequestFeePayment(request);
  const response = await postCanonicalJson({
    path: '/v1/contracts/call',
    authority: request.authority,
    body: request
  });
  return readCanonicalJsonResponse<unknown>(response);
};

export const prepareContractCallDraft = (
  postCanonicalJson: ToriiCanonicalJsonPost,
  request: ContractCallDraftRequest
) =>
  postContractCall(postCanonicalJson, request).then((response) =>
    validatePreparedContractCallResponse(response, request)
  );

export const submitContractCallDetached = (
  postCanonicalJson: ToriiCanonicalJsonPost,
  request: ContractCallSubmitRequest
) =>
  postContractCall(postCanonicalJson, request).then((response) =>
    validateSubmittedContractCallResponse(response, request)
  );

export const viewContract = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  request: ContractViewRequest
) => {
  requireNonEmptyString(request.authority, 'contract-view request authority');
  requireNonEmptyString(request.contract_alias, 'contract-view request contract_alias');
  requireNonEmptyString(request.entrypoint, 'contract-view request entrypoint');
  requireSafeUnsignedInteger(request.gas_limit, 'contract-view request gas_limit', false);
  const response = await postCanonicalJson({
    path: '/v1/contracts/view',
    authority: request.authority,
    body: request
  });
  return validateContractViewResponse(await readCanonicalJsonResponse<unknown>(response), request);
};

export const fetchContractState = async (baseUrl: string, query: ContractStateQuery) => {
  const url = new URL('/v1/contracts/state', `${baseUrl}/`);
  Object.entries(query).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    url.searchParams.set(key, String(value));
  });
  return validateContractStateResponse(await fetchJson<unknown>(url.toString()), query);
};

const CANONICAL_INTEGER_PATTERN = /^(?:0|-?[1-9]\d*)$/;
const CANONICAL_NON_NEGATIVE_DECIMAL_PATTERN = /^(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/;

const asIntegerString = (label: string, value: unknown) => {
  if (typeof value !== 'string' || !CANONICAL_INTEGER_PATTERN.test(value)) {
    throw new Error(`${label} returned an unexpected canonical integer string.`);
  }
  return value;
};

const asSafeIntegerNumber = (label: string, value: unknown) => {
  const canonical = asIntegerString(label, value);
  const parsed = Number(canonical);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`${label} exceeded the safe UI integer range.`);
  }
  return parsed;
};

const asQuantityString = (label: string, value: unknown) => {
  if (typeof value !== 'string' || !CANONICAL_NON_NEGATIVE_DECIMAL_PATTERN.test(value)) {
    throw new Error(`${label} returned an unexpected canonical quantity string.`);
  }
  return value;
};

export const fetchDlmmPoolConfig = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  authority: string,
  contractAlias: string,
  gasLimit = 5000
): Promise<DlmmPoolConfig> => {
  const response = await viewContract(postCanonicalJson, {
    authority,
    contract_alias: contractAlias,
    entrypoint: 'pool_config',
    gas_limit: gasLimit
  });

  if (!Array.isArray(response.result) || response.result.length < 6) {
    throw new Error('DLMM pool_config returned an unexpected tuple shape.');
  }

  const [baseAssetId, quoteAssetId, vaultAccountId, feePips, binStep, activeBin] = response.result;
  if (
    typeof baseAssetId !== 'string' ||
    typeof quoteAssetId !== 'string' ||
    typeof vaultAccountId !== 'string'
  ) {
    throw new Error('DLMM pool_config returned unexpected asset or vault identifiers.');
  }

  return {
    baseAssetId,
    quoteAssetId,
    vaultAccountId,
    feePips: asSafeIntegerNumber('fee_pips', feePips),
    binStep: asSafeIntegerNumber('bin_step', binStep),
    activeBin: asSafeIntegerNumber('active_bin', activeBin)
  };
};

export const fetchDlmmMirrorState = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  authority: string,
  contractAlias: string,
  gasLimit = 5000
): Promise<DlmmMirrorState> => {
  const response = await viewContract(postCanonicalJson, {
    authority,
    contract_alias: contractAlias,
    entrypoint: 'mirror_state',
    gas_limit: gasLimit
  });

  if (!Array.isArray(response.result) || response.result.length < 13) {
    throw new Error('DLMM mirror_state returned an unexpected tuple shape.');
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

  return {
    poolInitialized: asIntegerString('pool_initialized', poolInitialized) === '1',
    activeBin: asSafeIntegerNumber('active_bin', activeBin),
    feePips: asSafeIntegerNumber('fee_pips', feePips),
    binStep: asSafeIntegerNumber('bin_step', binStep),
    reserveBase: asQuantityString('reserve_base', reserveBase),
    reserveQuote: asQuantityString('reserve_quote', reserveQuote),
    totalReserves: asQuantityString('total_reserves', totalReserves),
    binShareSupply: asQuantityString('bin_share_supply', binShareSupply),
    impactCapBps: asIntegerString('impact_cap_bps', impactCapBps),
    minReserveBase: asQuantityString('min_reserve_base', minReserveBase),
    minReserveQuote: asQuantityString('min_reserve_quote', minReserveQuote),
    maxBinsPerSwap: asIntegerString('max_bins_per_swap', maxBinsPerSwap),
    binLiquidityCap: asQuantityString('bin_liquidity_cap', binLiquidityCap)
  };
};

export const quoteDlmmActiveBin = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  authority: string,
  contractAlias: string,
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
  gasLimit = 5000
) => {
  const response = await viewContract(postCanonicalJson, {
    authority,
    contract_alias: contractAlias,
    entrypoint: 'quote_bin',
    payload: {
      reserve_base: input.reserveBase,
      reserve_quote: input.reserveQuote,
      amount_in: input.amountIn,
      fee_pips: String(input.feePips),
      bin_id: String(input.activeBin),
      bin_step: String(input.binStep),
      input_is_base: input.inputIsBase ? '1' : '0',
      min_reserve_base: input.minReserveBase,
      min_reserve_quote: input.minReserveQuote
    },
    gas_limit: gasLimit
  });

  return asQuantityString('quote_bin', response.result);
};

export const fetchFarmConfig = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  authority: string,
  contractAlias: string,
  gasLimit = 5000
): Promise<FarmConfig> => {
  const response = await viewContract(postCanonicalJson, {
    authority,
    contract_alias: contractAlias,
    entrypoint: 'farm_config',
    gas_limit: gasLimit
  });

  if (!Array.isArray(response.result) || response.result.length < 4) {
    throw new Error('Farm config returned an unexpected tuple shape.');
  }

  const [stakeAssetId, rewardAssetId, treasuryAccountId, rewardRate] = response.result;
  if (
    typeof stakeAssetId !== 'string' ||
    typeof rewardAssetId !== 'string' ||
    typeof treasuryAccountId !== 'string'
  ) {
    throw new Error('Farm config returned unexpected asset or treasury identifiers.');
  }

  return {
    stakeAssetId,
    rewardAssetId,
    treasuryAccountId,
    rewardRate: asQuantityString('reward_rate', rewardRate)
  };
};

export const fetchCoverManagerConfig = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  authority: string,
  contractAlias: string,
  gasLimit = 5000
): Promise<CoverManagerConfig> => {
  const response = await viewContract(postCanonicalJson, {
    authority,
    contract_alias: contractAlias,
    entrypoint: 'manager_config',
    gas_limit: gasLimit
  });

  if (!Array.isArray(response.result) || response.result.length < 9) {
    throw new Error('Cover manager_config returned an unexpected tuple shape.');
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
  if (
    typeof settlementAssetId !== 'string' ||
    typeof coverAccountId !== 'string' ||
    typeof oracleAuthorityAccountId !== 'string'
  ) {
    throw new Error('Cover manager_config returned unexpected asset or account identifiers.');
  }

  return {
    settlementAssetId,
    coverAccountId,
    oracleAuthorityAccountId,
    withdrawalOnly: asIntegerString('cover_withdrawal_only', withdrawalOnly) !== '0',
    defaultRequiredObservations: asIntegerString('cover_default_required_observations', defaultRequiredObservations),
    oracleStaleSlots: asIntegerString('cover_oracle_stale_slots', oracleStaleSlots),
    observationJobId: asIntegerString('cover_observation_job_id', observationJobId),
    automationCadence: asIntegerString('cover_automation_cadence', automationCadence),
    automationBacklogCap: asIntegerString('cover_automation_backlog_cap', automationBacklogCap)
  };
};
