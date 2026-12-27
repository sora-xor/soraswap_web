import { blake2b } from '@noble/hashes/blake2.js';
import { browserTransactionIntentHashHex } from '@iroha/iroha-js/browser';
import { contractPayloadDigestHex } from '@iroha/iroha-js/contract-payload';
import { getRegistryEntry } from '@/services/registry';
import type {
  ContractCallDraftRequest,
  ContractCallResponse,
  ContractCallSubmitRequest,
  ContractCallSubmissionResponse,
  SoraswapRegistryEntry
} from '@/types';

const TRANSACTION_PAYLOAD_MAX_BYTES = 16 * 1024 * 1024;
const LOWER_HEX_32 = /^[0-9a-f]{64}$/;
const STANDARD_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

type JsonRecord = Record<string, unknown>;

const TOP_LEVEL_FIELDS = new Set([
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

const RECEIPT_FIELDS = new Set([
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

const FEE_PAYMENT_FIELDS = new Set(['payer', 'value']);
const AUTHORITY_FEE_VALUE_FIELDS = new Set(['charge_limits', 'gas_limit']);
const SPONSOR_FEE_VALUE_FIELDS = new Set([
  'program_id',
  'program_revision',
  'charge_limits',
  'gas_limit'
]);
const FEE_PROGRAM_FIELDS = new Set(['sponsor', 'name']);
const FEE_CHARGE_LIMIT_FIELDS = new Set(['kind', 'asset_definition_id', 'max_amount']);
const FEE_CHARGE_KIND_FIELDS = new Set(['kind', 'value']);
const MAX_QUANTITY_MANTISSA = (1n << 511n) - 1n;

const requireRecord = (value: unknown, label: string): JsonRecord => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as JsonRecord;
};

const rejectUnknownFields = (record: JsonRecord, supported: Set<string>, label: string) => {
  const unknown = Object.keys(record).filter((key) => !supported.has(key));
  if (unknown.length > 0) {
    throw new Error(`${label} contains unsupported fields: ${unknown.join(', ')}.`);
  }
};

const requireExactString = (value: unknown, label: string) => {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new Error(`${label} must be an exact non-empty string.`);
  }
  return value;
};

const requireHash = (value: unknown, label: string) => {
  const normalized = requireExactString(value, label);
  if (!LOWER_HEX_32.test(normalized)) {
    throw new Error(`${label} must be an exact lowercase 32-byte hex string.`);
  }
  return normalized;
};

const requireSafeInteger = (
  value: unknown,
  label: string,
  options: { allowZero: boolean }
) => {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < (options.allowZero ? 0 : 1)
  ) {
    throw new Error(`${label} must be a ${options.allowZero ? 'non-negative' : 'positive'} safe integer.`);
  }
  return value;
};

const requireExactNull = (value: unknown, label: string) => {
  if (value !== null) {
    throw new Error(`${label} must be exactly null.`);
  }
};

const decodeCanonicalBase64 = (
  value: unknown,
  label: string,
  options: { exactBytes?: number; maximumBytes?: number } = {}
) => {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length % 4 !== 0 ||
    !STANDARD_BASE64.test(value)
  ) {
    throw new Error(`${label} must be exact standard base64.`);
  }
  if (
    options.maximumBytes !== undefined &&
    value.length > Math.ceil(options.maximumBytes / 3) * 4
  ) {
    throw new Error(`${label} exceeds the ${options.maximumBytes}-byte limit.`);
  }

  let binary: string;
  try {
    binary = atob(value);
  } catch {
    throw new Error(`${label} must be exact standard base64.`);
  }
  if (btoa(binary) !== value) {
    throw new Error(`${label} must be canonical standard base64.`);
  }
  if (options.exactBytes !== undefined && binary.length !== options.exactBytes) {
    throw new Error(`${label} must decode to exactly ${options.exactBytes} bytes.`);
  }
  if (options.maximumBytes !== undefined && binary.length > options.maximumBytes) {
    throw new Error(`${label} exceeds the ${options.maximumBytes}-byte limit.`);
  }
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
};

const equalBytes = (left: Uint8Array, right: Uint8Array) =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const equalJson = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => equalJson(value, right[index]));
  }
  if (
    left &&
    right &&
    typeof left === 'object' &&
    typeof right === 'object'
  ) {
    const leftRecord = left as JsonRecord;
    const rightRecord = right as JsonRecord;
    const leftKeys = Object.keys(leftRecord).sort();
    const rightKeys = Object.keys(rightRecord).sort();
    return leftKeys.length === rightKeys.length &&
      leftKeys.every((key, index) =>
        key === rightKeys[index] && equalJson(leftRecord[key], rightRecord[key])
      );
  }
  return false;
};

const requireDenseArray = (value: unknown, label: string) => {
  if (!Array.isArray(value)) {
    throw new Error(`${label} must be an array.`);
  }
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, index)) {
      throw new Error(`${label} must be dense.`);
    }
  }
  return value;
};

const requirePositiveCanonicalQuantity = (value: unknown, label: string) => {
  const quantity = requireExactString(value, label);
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/u.exec(quantity);
  if (!match || match[2]?.endsWith('0') || (match[2]?.length ?? 0) > 28) {
    throw new Error(`${label} must be a canonical Kotodama quantity.`);
  }
  const digits = `${match[1]}${match[2] ?? ''}`.replace(/^0+/u, '') || '0';
  const mantissa = BigInt(digits);
  if (mantissa === 0n || mantissa > MAX_QUANTITY_MANTISSA) {
    throw new Error(`${label} must be a positive canonical Kotodama quantity.`);
  }
  return quantity;
};

interface ValidatedFeePayment {
  payer: 'authority' | 'sponsor';
  gasLimit: number;
  sponsorProgramId: JsonRecord | null;
  sponsorProgramRevision: number | null;
}

const validateFeePayment = (value: unknown, label: string): ValidatedFeePayment => {
  const intent = requireRecord(value, label);
  rejectUnknownFields(intent, FEE_PAYMENT_FIELDS, label);
  if (intent.payer !== 'authority' && intent.payer !== 'sponsor') {
    throw new Error(`${label} payer must be authority or sponsor.`);
  }
  const payer = intent.payer;
  const payment = requireRecord(intent.value, `${label} value`);
  rejectUnknownFields(
    payment,
    payer === 'authority' ? AUTHORITY_FEE_VALUE_FIELDS : SPONSOR_FEE_VALUE_FIELDS,
    `${label} value`
  );
  const gasLimit = requireSafeInteger(payment.gas_limit, `${label} gas limit`, { allowZero: false });
  const limits = requireDenseArray(payment.charge_limits, `${label} charge limits`);
  let previousKind = -1;
  for (let index = 0; index < limits.length; index += 1) {
    const limitLabel = `${label} charge limit ${index}`;
    const limit = requireRecord(limits[index], limitLabel);
    rejectUnknownFields(limit, FEE_CHARGE_LIMIT_FIELDS, limitLabel);
    const kind = requireRecord(limit.kind, `${limitLabel} kind`);
    rejectUnknownFields(kind, FEE_CHARGE_KIND_FIELDS, `${limitLabel} kind`);
    if (kind.value !== null || (kind.kind !== 'nexus' && kind.kind !== 'pipeline_gas')) {
      throw new Error(`${limitLabel} kind must be the exact tagged fee component.`);
    }
    const kindIndex = kind.kind === 'nexus' ? 0 : 1;
    if (kindIndex <= previousKind) {
      throw new Error(`${label} charge limits must be unique and ordered nexus before pipeline_gas.`);
    }
    previousKind = kindIndex;
    requireExactString(limit.asset_definition_id, `${limitLabel} asset definition`);
    requirePositiveCanonicalQuantity(limit.max_amount, `${limitLabel} maximum amount`);
  }

  if (payer === 'authority') {
    return {
      payer,
      gasLimit,
      sponsorProgramId: null,
      sponsorProgramRevision: null
    };
  }

  const programId = requireRecord(payment.program_id, `${label} sponsor program`);
  rejectUnknownFields(programId, FEE_PROGRAM_FIELDS, `${label} sponsor program`);
  requireExactString(programId.sponsor, `${label} sponsor account`);
  requireExactString(programId.name, `${label} sponsor program name`);
  const programRevision = requireSafeInteger(
    payment.program_revision,
    `${label} sponsor program revision`,
    { allowZero: false }
  );
  return {
    payer,
    gasLimit,
    sponsorProgramId: programId,
    sponsorProgramRevision: programRevision
  };
};

const validateQuotedFeePayment = (quoted: unknown, requested: unknown) => {
  const quote = validateFeePayment(quoted, 'Contract call draft quoted fee payment');
  const request = validateFeePayment(requested, 'Contract call requested fee payment');
  if (quote.payer !== request.payer || quote.gasLimit !== request.gasLimit) {
    throw new Error('Contract call draft quote changed the requested fee payer or gas limit.');
  }
  if (
    quote.payer === 'sponsor' &&
    (
      !equalJson(quote.sponsorProgramId, request.sponsorProgramId) ||
      quote.sponsorProgramRevision !== request.sponsorProgramRevision
    )
  ) {
    throw new Error('Contract call draft quote changed the requested sponsor program or revision.');
  }
  return quote;
};

const expectedContractPayloadDigest = (request: ContractCallDraftRequest) => {
  try {
    return contractPayloadDigestHex(request.payload);
  } catch (error) {
    throw new Error(
      `Contract call payload cannot be proven against Torii canonical JSON: ${error instanceof Error ? error.message : String(error)}`
    );
  }
};

const requireValidatedDraftPayloadDigest = (
  request: ContractCallDraftRequest,
  value: string
) => {
  const digest = requireHash(value, 'Validated contract call draft payload digest');
  if (digest !== expectedContractPayloadDigest(request)) {
    throw new Error('The signed contract request payload does not match the validated draft payload digest.');
  }
  return digest;
};

const resolveWriteDeployment = (request: ContractCallDraftRequest): SoraswapRegistryEntry => {
  const entry = getRegistryEntry(request.contract_address);
  if (!entry || entry.contractAddress !== request.contract_address) {
    throw new Error('Contract calls require an exact address from the generated deployment registry.');
  }
  if (!entry.entrypoints.calls.includes(request.entrypoint)) {
    throw new Error(`${request.entrypoint} is not a callable transaction entrypoint on ${entry.contractKey}.`);
  }
  return entry;
};

export const validateContractCallDraft = (
  value: unknown,
  request: ContractCallDraftRequest,
  deployment = resolveWriteDeployment(request)
): ContractCallResponse => {
  const response = requireRecord(value, 'Contract call draft');
  rejectUnknownFields(response, TOP_LEVEL_FIELDS, 'Contract call draft');
  if (response.ok !== true || response.submitted !== false) {
    throw new Error('Contract call draft must be successful and unsigned.');
  }

  const dataspace = requireExactString(response.dataspace, 'Contract call draft dataspace');
  if (dataspace !== deployment.dataspaceAlias) {
    throw new Error('Contract call draft is not bound to the deployment dataspace.');
  }
  if (requireExactString(response.contract_address, 'Contract call draft address') !== request.contract_address) {
    throw new Error('Contract call draft is not bound to the requested address.');
  }
  if (requireExactString(response.entrypoint, 'Contract call draft entrypoint') !== request.entrypoint) {
    throw new Error('Contract call draft is not bound to the requested entrypoint.');
  }
  if (requireHash(response.code_hash_hex, 'Contract call draft code hash') !== deployment.codeHashHex) {
    throw new Error('Contract call draft code hash does not match the generated deployment.');
  }
  if (requireHash(response.abi_hash_hex, 'Contract call draft ABI hash') !== deployment.abiHashHex) {
    throw new Error('Contract call draft ABI hash does not match the generated deployment.');
  }

  const creationTimeMs = requireSafeInteger(
    response.creation_time_ms,
    'Contract call draft creation time',
    { allowZero: true }
  );
  if (request.creation_time_ms !== undefined && creationTimeMs !== request.creation_time_ms) {
    throw new Error('Contract call draft changed the requested creation time.');
  }
  if (request.transaction_ttl_ms === undefined) {
    requireExactNull(response.transaction_ttl_ms, 'Contract call draft TTL');
  } else {
    const transactionTtlMs = requireSafeInteger(
      response.transaction_ttl_ms,
      'Contract call draft TTL',
      { allowZero: false }
    );
    if (transactionTtlMs !== request.transaction_ttl_ms) {
      throw new Error('Contract call draft changed the requested transaction TTL.');
    }
  }
  requireExactNull(response.tx_hash_hex, 'Contract call draft transaction hash');
  requireExactNull(response.entrypoint_hash_hex, 'Contract call draft entrypoint hash');
  requireExactNull(response.pipeline_status, 'Contract call draft pipeline status');

  const transactionPayload = decodeCanonicalBase64(
    response.transaction_payload_b64,
    'Contract call draft transaction payload',
    { maximumBytes: TRANSACTION_PAYLOAD_MAX_BYTES }
  );
  const signingMessage = decodeCanonicalBase64(
    response.signing_message_b64,
    'Contract call draft signing message',
    { exactBytes: 32 }
  );
  const expectedSigningMessage = blake2b(transactionPayload, { dkLen: 32 });
  expectedSigningMessage[expectedSigningMessage.length - 1] |= 1;
  if (!equalBytes(signingMessage, expectedSigningMessage)) {
    throw new Error('Contract call draft signing message is not the canonical transaction-payload prehash.');
  }

  const receipt = requireRecord(response.operation_receipt, 'Contract call draft receipt');
  rejectUnknownFields(receipt, RECEIPT_FIELDS, 'Contract call draft receipt');
  if (
    receipt.operation_kind !== 'contract_call' ||
    receipt.status !== 'pending_signature' ||
    receipt.transport !== 'torii'
  ) {
    throw new Error('Contract call draft receipt is not a pending Torii contract call.');
  }
  if (receipt.dataspace !== dataspace) {
    throw new Error('Contract call draft receipt is not bound to the response dataspace.');
  }
  requireExactNull(
    receipt.contract_alias,
    'Contract call draft receipt alias for an exact address target'
  );
  if (receipt.contract_address !== request.contract_address) {
    throw new Error('Contract call draft receipt is not bound to the requested address.');
  }
  if (receipt.entrypoint !== request.entrypoint) {
    throw new Error('Contract call draft receipt is not bound to the requested entrypoint.');
  }
  if (receipt.code_hash_hex !== deployment.codeHashHex || receipt.abi_hash_hex !== deployment.abiHashHex) {
    throw new Error('Contract call draft receipt does not match the generated deployment hashes.');
  }
  requireExactNull(receipt.tx_hash_hex, 'Contract call draft receipt transaction hash');
  requireExactNull(receipt.entrypoint_hash_hex, 'Contract call draft receipt entrypoint hash');
  requireExactNull(receipt.gas_used, 'Contract call draft receipt gas used');
  const receiptGasLimit = requireSafeInteger(
    receipt.gas_limit,
    'Contract call draft receipt gas limit',
    { allowZero: false }
  );
  const quotedFee = validateQuotedFeePayment(receipt.fee_payment, request.fee_payment);
  if (receiptGasLimit !== quotedFee.gasLimit) {
    throw new Error('Contract call draft receipt gas limit does not match its quoted fee payment.');
  }
  const payloadDigest = requireHash(receipt.payload_digest_hex, 'Contract call draft receipt payload digest');
  if (payloadDigest !== expectedContractPayloadDigest(request)) {
    throw new Error('Contract call draft receipt payload digest is not bound to the requested canonical payload.');
  }

  return response as unknown as ContractCallResponse;
};

const assertRegisteredContractCall = (request: ContractCallDraftRequest) => {
  if (!request.authority.trim()) {
    throw new Error('Contract call authority is required.');
  }
  if (!request.entrypoint.trim()) {
    throw new Error('Contract call entrypoint is required.');
  }
  return resolveWriteDeployment(request);
};

export const assertUnsignedContractCallRequest = (request: ContractCallDraftRequest) => {
  const deployment = assertRegisteredContractCall(request);
  if ('public_key_hex' in request || 'signature_b64' in request || 'transaction_payload_b64' in request) {
    throw new Error('Unsigned contract preparation must not include signature fields.');
  }
  validateFeePayment(request.fee_payment, 'Contract call requested fee payment');
  expectedContractPayloadDigest(request);
  return deployment;
};

export const assertSignedContractCallRequest = (
  request: ContractCallSubmitRequest,
  expectedDraftPayloadDigestHex: string
) => {
  const deployment = assertRegisteredContractCall(request);
  if (!request.public_key_hex || !LOWER_HEX_32.test(request.public_key_hex)) {
    throw new Error('Detached contract submission requires an exact lowercase Ed25519 public key.');
  }
  decodeCanonicalBase64(request.transaction_payload_b64, 'Detached transaction payload', {
    maximumBytes: TRANSACTION_PAYLOAD_MAX_BYTES
  });
  decodeCanonicalBase64(request.signature_b64, 'Detached contract signature', { exactBytes: 64 });
  requireSafeInteger(request.creation_time_ms, 'Detached contract creation time', { allowZero: true });
  if (request.transaction_ttl_ms !== undefined) {
    requireSafeInteger(request.transaction_ttl_ms, 'Detached contract TTL', { allowZero: false });
  }
  validateFeePayment(request.fee_payment, 'Signed contract call fee payment');
  requireValidatedDraftPayloadDigest(request, expectedDraftPayloadDigestHex);
  return deployment;
};

export const detachedCallHash = (request: ContractCallSubmitRequest, deployment: SoraswapRegistryEntry) =>
  browserTransactionIntentHashHex(decodeCanonicalBase64(
    request.transaction_payload_b64, 'Detached transaction payload', { maximumBytes: TRANSACTION_PAYLOAD_MAX_BYTES }
  ), deployment.chainDiscriminant);

export const validateContractCallSubmission = (
  value: unknown,
  request: ContractCallSubmitRequest,
  expectedDraftPayloadDigestHex: string,
  deployment = resolveWriteDeployment(request)
): ContractCallSubmissionResponse => {
  const expectedDraftPayloadDigest = requireValidatedDraftPayloadDigest(
    request,
    expectedDraftPayloadDigestHex
  );
  const response = requireRecord(value, 'Contract call submission');
  rejectUnknownFields(response, TOP_LEVEL_FIELDS, 'Contract call submission');
  if (response.ok !== true || response.submitted !== true) {
    throw new Error('Contract call submission must report a successful submit.');
  }

  const dataspace = requireExactString(response.dataspace, 'Contract call submission dataspace');
  if (dataspace !== deployment.dataspaceAlias) {
    throw new Error('Contract call submission is not bound to the deployment dataspace.');
  }
  if (response.contract_address !== request.contract_address || response.entrypoint !== request.entrypoint) {
    throw new Error('Contract call submission is not bound to the requested contract call.');
  }
  if (response.code_hash_hex !== deployment.codeHashHex || response.abi_hash_hex !== deployment.abiHashHex) {
    throw new Error('Contract call submission does not match the generated deployment hashes.');
  }
  if (response.creation_time_ms !== request.creation_time_ms) {
    throw new Error('Contract call submission changed the signed creation time.');
  }
  if (request.transaction_ttl_ms === undefined) {
    requireExactNull(response.transaction_ttl_ms, 'Contract call submission TTL');
  } else if (response.transaction_ttl_ms !== request.transaction_ttl_ms) {
    throw new Error('Contract call submission changed the signed transaction TTL.');
  }
  const txHash = requireHash(response.tx_hash_hex, 'Contract call submission transaction hash');
  const entrypointHash = requireHash(response.entrypoint_hash_hex, 'Contract call submission entrypoint hash');
  if (txHash !== detachedCallHash(request, deployment) || entrypointHash !== txHash) {
    throw new Error('Contract call submission requires the canonical transaction and entrypoint hash of the signed payload.');
  }
  // Certified admission leaves pipeline status to the separate global status query.
  requireExactNull(response.pipeline_status, 'Contract call submission pipeline status');
  requireExactNull(
    response.transaction_payload_b64,
    'Submitted contract call unsigned transaction payload'
  );
  requireExactNull(response.signing_message_b64, 'Submitted contract call signing message');

  const receipt = requireRecord(response.operation_receipt, 'Contract call submission receipt');
  rejectUnknownFields(receipt, RECEIPT_FIELDS, 'Contract call submission receipt');
  if (
    receipt.operation_kind !== 'contract_call' ||
    receipt.status !== 'submitted' ||
    receipt.transport !== 'torii'
  ) {
    throw new Error('Contract call submission receipt is not a submitted Torii contract call.');
  }
  if (
    receipt.dataspace !== dataspace ||
    receipt.contract_address !== request.contract_address ||
    receipt.entrypoint !== request.entrypoint ||
    receipt.code_hash_hex !== deployment.codeHashHex ||
    receipt.abi_hash_hex !== deployment.abiHashHex ||
    receipt.tx_hash_hex !== txHash ||
    receipt.entrypoint_hash_hex !== entrypointHash
  ) {
    throw new Error('Contract call submission receipt is not bound to the signed request.');
  }
  requireExactNull(
    receipt.contract_alias,
    'Contract call submission receipt alias for an exact address target'
  );
  const receiptGasLimit = requireSafeInteger(
    receipt.gas_limit,
    'Contract call submission receipt gas limit',
    { allowZero: false }
  );
  requireExactNull(receipt.gas_used, 'Contract call submission receipt gas used');
  const payloadDigest = requireHash(
    receipt.payload_digest_hex,
    'Contract call submission receipt payload digest'
  );
  if (payloadDigest !== expectedDraftPayloadDigest) {
    throw new Error('Contract call submission payload digest does not match the validated draft.');
  }
  if (!equalJson(receipt.fee_payment, request.fee_payment)) {
    throw new Error('Contract call submission receipt changed the signed fee payment.');
  }
  const signedFee = validateFeePayment(request.fee_payment, 'Signed contract call fee payment');
  if (receiptGasLimit !== signedFee.gasLimit) {
    throw new Error('Contract call submission receipt gas limit changed the signed fee payment.');
  }

  return response as unknown as ContractCallSubmissionResponse;
};
