import {
  normalizeSccpCapabilities,
  normalizeSccpMessageBundle,
  normalizeSccpProofRequest,
  normalizeSccpRecentMessages,
  normalizeSccpRegistry
} from '@iroha/iroha-js/sccp';
import { NetworkId } from '@iroha/iroha-js/connect-browser';
import type {
  AccountAssetPage,
  AccountTransactionPage,
  BridgeFinalityBundleResponse,
  BridgeFinalityProofResponse,
  ExplorerMetrics,
  PipelineStatusPollResult,
  PipelineStatusOutcome,
  PipelineStatusScope,
  PipelineTransactionKind,
  PipelineTransactionStatusResponse,
  SccpMessageBundleResponse,
  SccpProofRequestResponse
} from '@/types';
import { readResponseMessage } from '@/services/norito';
import { requireCompleteRoutedRead } from '@/services/routedRead';

const encodePathSegment = (value: string) => encodeURIComponent(value.trim());

const buildUrl = (baseUrl: string, path: string, params?: Record<string, string | number | boolean | undefined>) => {
  const url = new URL(path, `${baseUrl}/`);
  if (params) {
    Object.entries(params).forEach(([key, value]) => {
      if (value === undefined || value === null || value === '') return;
      url.searchParams.set(key, String(value));
    });
  }
  return url.toString();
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

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted();
    const timeout = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', handleAbort);
      resolve();
    }, ms);
    const handleAbort = () => {
      globalThis.clearTimeout(timeout);
      reject(signal?.reason ?? new DOMException('Pipeline polling was cancelled.', 'AbortError'));
    };
    signal?.addEventListener('abort', handleAbort, { once: true });
  });

const objectRecord = (value: unknown, label: string): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
};

const exactRecord = (value: unknown, fields: readonly string[], label: string) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object.`);
  }
  const record = value as Record<string, unknown>;
  const expected = new Set(fields);
  const unexpected = Object.keys(record).filter((field) => !expected.has(field));
  const missing = fields.filter((field) => !Object.prototype.hasOwnProperty.call(record, field));
  if (unexpected.length > 0 || missing.length > 0) {
    throw new TypeError(
      `${label} has ${[
        unexpected.length > 0 ? `unsupported fields: ${unexpected.join(', ')}` : '',
        missing.length > 0 ? `missing fields: ${missing.join(', ')}` : ''
      ].filter(Boolean).join('; ')}.`
    );
  }
  return record;
};

const unsignedSafeInteger = (value: unknown, label: string, allowZero = true) => {
  if (!Number.isSafeInteger(value) || (value as number) < (allowZero ? 0 : 1)) {
    throw new TypeError(`${label} must be ${allowZero ? 'a non-negative' : 'a positive'} safe integer.`);
  }
  return value as number;
};

const explorerDurationMs = (value: unknown, label: string) => {
  if (value === null) return null;
  const duration = exactRecord(value, ['ms'], label);
  return unsignedSafeInteger(duration.ms, `${label}.ms`);
};

const exactOptionalRecord = (
  value: unknown,
  requiredFields: readonly string[],
  optionalFields: readonly string[],
  label: string
) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object.`);
  }
  const record = value as Record<string, unknown>;
  const allowed = new Set([...requiredFields, ...optionalFields]);
  const unexpected = Object.keys(record).filter((field) => !allowed.has(field));
  const missing = requiredFields.filter((field) => !Object.hasOwn(record, field));
  if (unexpected.length || missing.length) {
    throw new TypeError(`${label} does not match the exact current DTO.`);
  }
  return record;
};

const nonEmptyString = (value: unknown, label: string) => {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new TypeError(`${label} must be a non-empty exact string.`);
  }
  return value;
};

const HASH_LITERAL_PATTERN = /^hash:([0-9A-F]{64})#([0-9A-F]{4})$/u;
const BYTES_32_HEX_PATTERN = /^[0-9A-F]{64}$/u;
const LOWER_HEX_32_PATTERN = /^[0-9a-f]{64}$/u;

const decodeHashBytes = (hashHex: string) =>
  Uint8Array.from(hashHex.match(/.{2}/gu) ?? [], (byte) => Number.parseInt(byte, 16));

const hashLiteralChecksum = (body: string) => {
  let crc = 0xffff;
  for (const byte of new TextEncoder().encode(`hash:${body}`)) {
    crc ^= (byte & 0xff) << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
};

const canonicalHashLiteral = (value: unknown, label: string) => {
  if (typeof value !== 'string') {
    throw new TypeError(`${label} must be a canonical Iroha hash literal.`);
  }
  const match = HASH_LITERAL_PATTERN.exec(value);
  if (
    match === null ||
    (Number.parseInt(match[1].slice(-2), 16) & 1) === 0 ||
    hashLiteralChecksum(match[1]) !== match[2]
  ) {
    throw new TypeError(`${label} must be a canonical checksummed Iroha hash literal.`);
  }
  return value;
};

const nullableHashLiteral = (value: unknown, label: string) =>
  value === null ? null : canonicalHashLiteral(value, label);

const fixedByteArray = (value: unknown, length: number, label: string) => {
  if (
    !Array.isArray(value) ||
    value.length !== length ||
    value.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)
  ) {
    throw new TypeError(`${label} must contain exactly ${length} bytes.`);
  }
  return value as number[];
};

const nullableUint32 = (value: unknown, label: string) => {
  if (value === null) return null;
  const parsed = unsignedSafeInteger(value, label);
  if (parsed > 0xffff_ffff) throw new TypeError(`${label} must fit in uint32.`);
  return parsed;
};

const normalizeFinalityHeader = (value: unknown) => {
  const header = exactRecord(
    value,
    [
      'height',
      'prev_block_hash',
      'merkle_root',
      'result_merkle_root',
      'da_proof_policies_hash',
      'da_commitments_hash',
      'da_pin_intents_hash',
      'npos_effects_hash',
      'sccp_commitment_root',
      'creation_time_ms',
      'view_change_index',
      'confidential_features',
      'execution_context_hash'
    ],
    'Torii bridge finality block_header'
  );
  const height = unsignedSafeInteger(header.height, 'Torii bridge finality block_header.height', false);
  for (const field of [
    'prev_block_hash',
    'merkle_root',
    'result_merkle_root',
    'da_proof_policies_hash',
    'da_commitments_hash',
    'da_pin_intents_hash',
    'npos_effects_hash',
    'execution_context_hash'
  ] as const) {
    nullableHashLiteral(header[field], `Torii bridge finality block_header.${field}`);
  }
  if (
    header.sccp_commitment_root !== null &&
    (typeof header.sccp_commitment_root !== 'string' ||
      !BYTES_32_HEX_PATTERN.test(header.sccp_commitment_root))
  ) {
    throw new TypeError('Torii bridge finality block_header.sccp_commitment_root must be uppercase 32-byte hex or null.');
  }
  unsignedSafeInteger(header.creation_time_ms, 'Torii bridge finality block_header.creation_time_ms');
  unsignedSafeInteger(header.view_change_index, 'Torii bridge finality block_header.view_change_index');
  if (header.confidential_features !== null) {
    const confidential = exactRecord(
      header.confidential_features,
      [
        'vk_set_hash',
        'poseidon_params_id',
        'pedersen_params_id',
        'conf_rules_version',
        'zk_policy_hash'
      ],
      'Torii bridge finality block_header.confidential_features'
    );
    if (confidential.vk_set_hash !== null) {
      fixedByteArray(confidential.vk_set_hash, 32, 'Torii bridge finality confidential vk_set_hash');
    }
    nullableUint32(confidential.poseidon_params_id, 'Torii bridge finality confidential poseidon_params_id');
    nullableUint32(confidential.pedersen_params_id, 'Torii bridge finality confidential pedersen_params_id');
    nullableUint32(confidential.conf_rules_version, 'Torii bridge finality confidential conf_rules_version');
    if (confidential.zk_policy_hash !== null) {
      fixedByteArray(confidential.zk_policy_hash, 32, 'Torii bridge finality confidential zk_policy_hash');
    }
  }
  return { header, height };
};

const normalizeHeightContextId = (value: unknown, label: string) => {
  if (!Array.isArray(value) || value.length !== 1) {
    throw new TypeError(`${label} must be the current one-element typed hash tuple.`);
  }
  return [canonicalHashLiteral(value[0], `${label}[0]`)] as [string];
};

const BLS_VALIDATOR_ID_PATTERN = /^ea0130[0-9A-F]{96}$/u;
const NATIVE_AMX_EMPTY_MANIFEST_ROOT =
  'hash:45A5D35A09D284480FBA74A402D7F303B82DA0C153FC1E1083AEFC822ED07C2D#7C0F';
const MAX_FINALITY_VALIDATORS = 31;
const MAX_DA_CHUNK_SIZE_BYTES = 256 * 1024;
const MAX_DA_DATA_SHARDS = 16;
const MAX_DA_PARITY_SHARDS = 16;
const MAX_DA_STRIPE_WIDTH = 32;
const MAX_DA_PAYLOAD_SIZE_BYTES = 16 * 1024 * 1024;
const MAX_DA_ENCODED_PAYLOAD_BYTES = 32 * 1024 * 1024;
const MAX_DA_CHUNK_COUNT = 1024;
const MAX_EXECUTED_BLOCK_WIRE_BYTES = 256 * 1024 * 1024;

const uint32 = (value: unknown, label: string) => {
  const parsed = unsignedSafeInteger(value, label);
  if (parsed > 0xffff_ffff) throw new TypeError(`${label} must fit in uint32.`);
  return parsed;
};

const normalizeConsensusMode = (value: unknown, label: string) => {
  const mode = exactRecord(value, ['mode', 'details'], label);
  if ((mode.mode !== 'npos' && mode.mode !== 'permissioned') || mode.details !== null) {
    throw new TypeError(`${label} must use the current adjacent-tag consensus mode.`);
  }
  return mode as { mode: 'npos' | 'permissioned'; details: null };
};

const normalizeValidatorRoster = (value: unknown, label: string) => {
  if (
    !Array.isArray(value) ||
    value.length < 4 ||
    value.length > MAX_FINALITY_VALIDATORS ||
    (value.length - 1) % 3 !== 0
  ) {
    throw new TypeError(`${label} must contain a current 3f+1 committee of 4 to 31 validators.`);
  }
  const roster = value.map((entry, index) => {
    const validator = exactRecord(entry, ['validator', 'power'], `${label}[${index}]`);
    if (typeof validator.validator !== 'string' || !BLS_VALIDATOR_ID_PATTERN.test(validator.validator)) {
      throw new TypeError(`${label}[${index}].validator must be a canonical BLS-normal validator id.`);
    }
    if (validator.power !== 1) {
      throw new TypeError(`${label}[${index}].power must be exactly 1.`);
    }
    return validator as { validator: string; power: 1 };
  });
  for (let index = 1; index < roster.length; index += 1) {
    if (roster[index - 1].validator >= roster[index].validator) {
      throw new TypeError(`${label} must be strictly ordered with unique validator ids.`);
    }
  }
  return roster;
};

const normalizeDualQuorum = (value: unknown, rosterLength: number, label: string) => {
  const quorum = exactRecord(value, ['min_signers', 'total_power'], label);
  const minSigners = uint32(quorum.min_signers, `${label}.min_signers`);
  const totalPower = unsignedSafeInteger(quorum.total_power, `${label}.total_power`, false);
  const expectedMinSigners = Math.floor((rosterLength * 2) / 3) + 1;
  if (minSigners !== expectedMinSigners || totalPower !== rosterLength) {
    throw new TypeError(`${label} must be the exact 2f+1 equal-vote quorum derived from its roster.`);
  }
  return { minSigners, totalPower };
};

const normalizeDataAvailabilityLayout = (value: unknown, label: string) => {
  const layout = exactRecord(
    value,
    [
      'encoding',
      'chunk_size_bytes',
      'data_shards',
      'parity_shards',
      'max_payload_size_bytes',
      'max_chunk_count'
    ],
    label
  );
  const encoding = exactRecord(layout.encoding, ['encoding', 'details'], `${label}.encoding`);
  if (encoding.encoding !== 'reed_solomon16' || encoding.details !== null) {
    throw new TypeError(`${label}.encoding must be the current reed_solomon16 adjacent tag.`);
  }
  const chunkSize = uint32(layout.chunk_size_bytes, `${label}.chunk_size_bytes`);
  const dataShards = unsignedSafeInteger(layout.data_shards, `${label}.data_shards`, false);
  const parityShards = unsignedSafeInteger(layout.parity_shards, `${label}.parity_shards`, false);
  const maxPayload = unsignedSafeInteger(
    layout.max_payload_size_bytes,
    `${label}.max_payload_size_bytes`,
    false
  );
  const maxChunkCount = uint32(layout.max_chunk_count, `${label}.max_chunk_count`);
  if (
    chunkSize === 0 ||
    chunkSize > MAX_DA_CHUNK_SIZE_BYTES ||
    chunkSize % 2 !== 0 ||
    dataShards > MAX_DA_DATA_SHARDS ||
    parityShards > MAX_DA_PARITY_SHARDS ||
    dataShards + parityShards > MAX_DA_STRIPE_WIDTH ||
    maxPayload > MAX_DA_PAYLOAD_SIZE_BYTES ||
    maxChunkCount === 0 ||
    maxChunkCount > MAX_DA_CHUNK_COUNT
  ) {
    throw new TypeError(`${label} exceeds the current bounded RS16 layout.`);
  }
  const stripePayload = chunkSize * dataShards;
  const requiredChunks = Math.ceil(maxPayload / stripePayload) * (dataShards + parityShards);
  if (
    requiredChunks > maxChunkCount ||
    requiredChunks * chunkSize > MAX_DA_ENCODED_PAYLOAD_BYTES
  ) {
    throw new TypeError(`${label} cannot carry its declared maximum payload.`);
  }
  return layout;
};

const normalizeFinalitySubject = (value: unknown, label: string) => {
  const subject = exactRecord(value, ['parent_block_hash', 'block_hash', 'payload_hash'], label);
  return {
    record: subject,
    parentBlockHash: nullableHashLiteral(subject.parent_block_hash, `${label}.parent_block_hash`),
    blockHash: canonicalHashLiteral(subject.block_hash, `${label}.block_hash`),
    payloadHash: canonicalHashLiteral(subject.payload_hash, `${label}.payload_hash`)
  };
};

const normalizeConsensusRound = (value: unknown, expectedHeight: number, label: string) => {
  const round = exactRecord(value, ['context_id', 'height', 'view'], label);
  const contextId = normalizeHeightContextId(round.context_id, `${label}.context_id`);
  if (unsignedSafeInteger(round.height, `${label}.height`, false) !== expectedHeight) {
    throw new TypeError(`${label}.height does not match its finality height.`);
  }
  return {
    record: round,
    contextId,
    height: expectedHeight,
    view: unsignedSafeInteger(round.view, `${label}.view`)
  };
};

const normalizeExecutionCommitment = (value: unknown, label: string) => {
  const commitment = exactOptionalRecord(
    value,
    [
      'parent_state_root',
      'post_state_root',
      'ordinary_writes_root',
      'topup_anchor_root',
      'topup_anchor_count',
      'native_amx_application_manifest_version',
      'native_amx_application_manifest_root',
      'native_amx_application_manifest_count',
      'lane_finality_manifest',
      'merge_carrier',
      'executed_block_wire_len',
      'executed_block_wire_hash'
    ],
    [],
    label
  );
  for (const field of [
    'parent_state_root',
    'post_state_root',
    'ordinary_writes_root',
    'native_amx_application_manifest_root',
    'executed_block_wire_hash'
  ] as const) {
    canonicalHashLiteral(commitment[field], `${label}.${field}`);
  }
  const topupCount = uint32(commitment.topup_anchor_count, `${label}.topup_anchor_count`);
  if (topupCount > 16 || (commitment.topup_anchor_root !== null) !== (topupCount > 0)) {
    throw new TypeError(`${label}.topup_anchor_root must be non-null exactly when its bounded count is non-zero.`);
  }
  if (commitment.topup_anchor_root !== null) {
    canonicalHashLiteral(commitment.topup_anchor_root, `${label}.topup_anchor_root`);
  }
  if (commitment.native_amx_application_manifest_version !== 1) {
    throw new TypeError(`${label}.native_amx_application_manifest_version must be 1.`);
  }
  const manifestCount = uint32(
    commitment.native_amx_application_manifest_count,
    `${label}.native_amx_application_manifest_count`
  );
  if (manifestCount > 1024) {
    throw new TypeError(`${label}.native_amx_application_manifest_count exceeds the current bound.`);
  }
  const manifestRoot = commitment.native_amx_application_manifest_root;
  if ((manifestCount === 0) !== (manifestRoot === NATIVE_AMX_EMPTY_MANIFEST_ROOT)) {
    throw new TypeError(`${label} must bind an empty Native AMX manifest count to its canonical empty root.`);
  }
  if (commitment.lane_finality_manifest !== null) {
    const laneManifest = exactRecord(
      commitment.lane_finality_manifest,
      ['root', 'leaf_count'],
      `${label}.lane_finality_manifest`
    );
    canonicalHashLiteral(laneManifest.root, `${label}.lane_finality_manifest.root`);
    const leafCount = unsignedSafeInteger(
      laneManifest.leaf_count,
      `${label}.lane_finality_manifest.leaf_count`,
      false
    );
    if (leafCount > 1024) {
      throw new TypeError(`${label}.lane_finality_manifest.leaf_count exceeds the current lane bound.`);
    }
  }
  if (commitment.merge_carrier !== null) {
    const mergeCarrier = exactRecord(commitment.merge_carrier, ['version', 'entry_hash'], `${label}.merge_carrier`);
    if (mergeCarrier.version !== 1) {
      throw new TypeError(`${label}.merge_carrier.version must be 1.`);
    }
    canonicalHashLiteral(mergeCarrier.entry_hash, `${label}.merge_carrier.entry_hash`);
  }
  const executedBlockWireLength = unsignedSafeInteger(
    commitment.executed_block_wire_len,
    `${label}.executed_block_wire_len`,
    false
  );
  if (executedBlockWireLength > MAX_EXECUTED_BLOCK_WIRE_BYTES) {
    throw new TypeError(`${label}.executed_block_wire_len exceeds the current 256 MiB bound.`);
  }
  return commitment;
};

const normalizeCommitQuorumCertificate = (
  value: unknown,
  expectedHeight: number,
  label: string,
  expectedSubject?: { parentBlockHash: string | null; blockHash: string; payloadHash: string },
  exactSignerCount?: number,
  rosterLength?: number
) => {
  const qc = exactRecord(
    value,
    [
      'round',
      'proposal_round',
      'phase',
      'subject',
      'execution_commitment',
      'signers',
      'aggregate_signature'
    ],
    label
  );
  const round = normalizeConsensusRound(qc.round, expectedHeight, `${label}.round`);
  const proposalRound = normalizeConsensusRound(qc.proposal_round, expectedHeight, `${label}.proposal_round`);
  if (
    proposalRound.contextId[0] !== round.contextId[0] ||
    proposalRound.height !== round.height ||
    proposalRound.view !== round.view
  ) {
    throw new TypeError(`${label}.proposal_round must exactly equal round.`);
  }
  const phase = exactRecord(qc.phase, ['phase', 'details'], `${label}.phase`);
  if (phase.phase !== 'commit' || phase.details !== null) {
    throw new TypeError(`${label}.phase must be the current Commit adjacent tag.`);
  }
  const subject = normalizeFinalitySubject(qc.subject, `${label}.subject`);
  if (
    expectedSubject !== undefined &&
    (subject.parentBlockHash !== expectedSubject.parentBlockHash ||
      subject.blockHash !== expectedSubject.blockHash ||
      subject.payloadHash !== expectedSubject.payloadHash)
  ) {
    throw new TypeError(`${label}.subject must exactly match the finality artifact subject.`);
  }
  normalizeExecutionCommitment(qc.execution_commitment, `${label}.execution_commitment`);
  if (
    !Array.isArray(qc.signers) ||
    qc.signers.length === 0 ||
    qc.signers.length > MAX_FINALITY_VALIDATORS ||
    (exactSignerCount !== undefined && qc.signers.length !== exactSignerCount)
  ) {
    throw new TypeError(`${label}.signers must contain the exact current quorum.`);
  }
  let previousSigner = -1;
  qc.signers.forEach((value, index) => {
    const signer = uint32(value, `${label}.signers[${index}]`);
    if (signer <= previousSigner || (rosterLength !== undefined && signer >= rosterLength)) {
      throw new TypeError(`${label}.signers must be strictly increasing valid roster indices.`);
    }
    previousSigner = signer;
  });
  fixedByteArray(qc.aggregate_signature, 96, `${label}.aggregate_signature`);
  return { record: qc, round, subject };
};

const normalizeSnapshotBootstrap = (value: unknown, currentHeight: number, label: string) => {
  const anchor = exactRecord(
    value,
    ['snapshot_height', 'snapshot_block_hash', 'snapshot_block_creation_time_ms', 'snapshot_state_hash'],
    label
  );
  const snapshotHeight = unsignedSafeInteger(anchor.snapshot_height, `${label}.snapshot_height`, false);
  if (snapshotHeight + 1 !== currentHeight) {
    throw new TypeError(`${label}.snapshot_height must be the predecessor of its context height.`);
  }
  const blockHash = canonicalHashLiteral(anchor.snapshot_block_hash, `${label}.snapshot_block_hash`);
  unsignedSafeInteger(anchor.snapshot_block_creation_time_ms, `${label}.snapshot_block_creation_time_ms`);
  canonicalHashLiteral(anchor.snapshot_state_hash, `${label}.snapshot_state_hash`);
  return { blockHash };
};

const normalizeNextEpochSnapshot = (
  value: unknown,
  currentEpoch: number,
  currentHeight: number,
  currentMode: 'npos' | 'permissioned',
  label: string
) => {
  const snapshot = exactRecord(
    value,
    ['epoch', 'epoch_end_height', 'mode', 'roster', 'validator_set_pops', 'quorum', 'leader_seed'],
    label
  );
  if (unsignedSafeInteger(snapshot.epoch, `${label}.epoch`) !== currentEpoch + 1) {
    throw new TypeError(`${label}.epoch must be the exact successor epoch.`);
  }
  if (unsignedSafeInteger(snapshot.epoch_end_height, `${label}.epoch_end_height`, false) < currentHeight + 1) {
    throw new TypeError(`${label}.epoch_end_height must cover the successor height.`);
  }
  const mode = normalizeConsensusMode(snapshot.mode, `${label}.mode`);
  if (mode.mode !== currentMode) {
    throw new TypeError(`${label}.mode must remain bound to the current height context mode.`);
  }
  const roster = normalizeValidatorRoster(snapshot.roster, `${label}.roster`);
  normalizeDualQuorum(snapshot.quorum, roster.length, `${label}.quorum`);
  if (!Array.isArray(snapshot.validator_set_pops) || snapshot.validator_set_pops.length !== roster.length) {
    throw new TypeError(`${label}.validator_set_pops must align with its frozen roster.`);
  }
  snapshot.validator_set_pops.forEach((pop, index) => {
    fixedByteArray(pop, 96, `${label}.validator_set_pops[${index}]`);
  });
  fixedByteArray(snapshot.leader_seed, 32, `${label}.leader_seed`);
};

export const normalizeBridgeFinalityProof = (
  payload: unknown,
  expectedHeight?: number
): BridgeFinalityProofResponse => {
  const proof = exactRecord(
    payload,
    ['version', 'block_header', 'finality_artifact'],
    'Torii bridge finality proof'
  );
  if (proof.version !== 2) throw new TypeError('Torii bridge finality proof.version must be 2.');
  const { header, height } = normalizeFinalityHeader(proof.block_header);
  if (expectedHeight !== undefined && height !== expectedHeight) {
    throw new TypeError('Torii bridge finality proof height does not match the requested block.');
  }

  const artifact = exactRecord(
    proof.finality_artifact,
    [
      'format_version',
      'protocol_version',
      'height',
      'height_context',
      'subject',
      'block_hash',
      'commit_qc',
      'validator_set_pops'
    ],
    'Torii bridge finality artifact'
  );
  if (artifact.format_version !== 4 || artifact.protocol_version !== 4) {
    throw new TypeError('Torii bridge finality artifact must use current format/protocol version 4.');
  }
  if (unsignedSafeInteger(artifact.height, 'Torii bridge finality artifact.height', false) !== height) {
    throw new TypeError('Torii bridge finality artifact height does not match its block header.');
  }
  const blockHash = canonicalHashLiteral(artifact.block_hash, 'Torii bridge finality artifact.block_hash');
  const subject = normalizeFinalitySubject(
    artifact.subject,
    'Torii bridge finality artifact.subject'
  );
  if (subject.blockHash !== blockHash) {
    throw new TypeError('Torii bridge finality artifact subject does not match block_hash.');
  }

  const context = exactRecord(
    artifact.height_context,
    [
      'network_id',
      'protocol_version',
      'height',
      'epoch',
      'epoch_end_height',
      'next_epoch_snapshot',
      'mode',
      'parent_commit_qc',
      'snapshot_bootstrap',
      'roster',
      'quorum',
      'nexus_amx_context_hash',
      'execution_policy_hash',
      'da_layout',
      'leader_seed'
    ],
    'Torii bridge finality artifact.height_context'
  );
  canonicalHashLiteral(context.network_id, 'Torii bridge finality height_context.network_id');
  if (
    context.protocol_version !== 4 ||
    unsignedSafeInteger(context.height, 'Torii bridge finality height_context.height', false) !== height
  ) {
    throw new TypeError('Torii bridge finality height_context does not match the current artifact.');
  }
  const epoch = unsignedSafeInteger(context.epoch, 'Torii bridge finality height_context.epoch');
  const epochEndHeight = unsignedSafeInteger(
    context.epoch_end_height,
    'Torii bridge finality height_context.epoch_end_height',
    false
  );
  if (epochEndHeight < height) {
    throw new TypeError('Torii bridge finality height_context epoch ends before its height.');
  }
  canonicalHashLiteral(context.nexus_amx_context_hash, 'Torii bridge finality height_context.nexus_amx_context_hash');
  canonicalHashLiteral(context.execution_policy_hash, 'Torii bridge finality height_context.execution_policy_hash');
  const mode = normalizeConsensusMode(context.mode, 'Torii bridge finality height_context.mode');
  const roster = normalizeValidatorRoster(context.roster, 'Torii bridge finality height_context.roster');
  const quorum = normalizeDualQuorum(
    context.quorum,
    roster.length,
    'Torii bridge finality height_context.quorum'
  );
  normalizeDataAvailabilityLayout(
    context.da_layout,
    'Torii bridge finality height_context.da_layout'
  );
  fixedByteArray(context.leader_seed, 32, 'Torii bridge finality height_context.leader_seed');
  if (context.next_epoch_snapshot !== null) {
    if (height !== epochEndHeight) {
      throw new TypeError('Torii bridge finality next_epoch_snapshot is only valid at an epoch boundary.');
    }
    normalizeNextEpochSnapshot(
      context.next_epoch_snapshot,
      epoch,
      height,
      mode.mode,
      'Torii bridge finality height_context.next_epoch_snapshot'
    );
  } else if (height === epochEndHeight) {
    throw new TypeError('Torii bridge finality epoch boundary must include next_epoch_snapshot.');
  }
  const snapshotBootstrap = context.snapshot_bootstrap === null
    ? null
    : normalizeSnapshotBootstrap(
      context.snapshot_bootstrap,
      height,
      'Torii bridge finality height_context.snapshot_bootstrap'
    );
  const parentCommitQc = context.parent_commit_qc === null
    ? null
    : normalizeCommitQuorumCertificate(
      context.parent_commit_qc,
      height - 1,
      'Torii bridge finality height_context.parent_commit_qc'
    );
  if (parentCommitQc !== null && snapshotBootstrap !== null) {
    throw new TypeError('Torii bridge finality height_context cannot carry both parent_commit_qc and snapshot_bootstrap.');
  }
  if ((height === 1) !== (parentCommitQc === null && snapshotBootstrap === null)) {
    throw new TypeError(
      'Torii bridge finality height_context must carry exactly one authenticated predecessor above genesis.'
    );
  }
  const expectedParentBlockHash = parentCommitQc?.subject.blockHash
    ?? snapshotBootstrap?.blockHash
    ?? null;
  if (
    subject.parentBlockHash !== expectedParentBlockHash ||
    subject.parentBlockHash !== header.prev_block_hash
  ) {
    throw new TypeError('Torii bridge finality subject is not bound to its exact authenticated predecessor.');
  }

  const commitQc = normalizeCommitQuorumCertificate(
    artifact.commit_qc,
    height,
    'Torii bridge finality artifact.commit_qc',
    subject,
    quorum.minSigners,
    roster.length
  );
  if (commitQc.round.view < unsignedSafeInteger(header.view_change_index, 'Torii bridge finality block_header.view_change_index')) {
    throw new TypeError('Torii bridge finality CommitQC round precedes the block header view.');
  }
  if (!Array.isArray(artifact.validator_set_pops) || artifact.validator_set_pops.length !== roster.length) {
    throw new TypeError('Torii bridge finality validator proofs must align with the frozen roster.');
  }
  artifact.validator_set_pops.forEach((pop, index) => {
    fixedByteArray(pop, 96, `Torii bridge finality validator_set_pops[${index}]`);
  });

  return {
    version: 2,
    block_header: header as unknown as BridgeFinalityProofResponse['block_header'],
    finality_artifact: artifact as unknown as BridgeFinalityProofResponse['finality_artifact']
  };
};

export const normalizeBridgeFinalityBundle = (
  payload: unknown,
  expectedHeight?: number
): BridgeFinalityBundleResponse => {
  const bundle = exactRecord(
    payload,
    ['commitment', 'finality_proof'],
    'Torii bridge finality bundle'
  );
  const proof = normalizeBridgeFinalityProof(bundle.finality_proof, expectedHeight);
  const commitment = exactRecord(
    bundle.commitment,
    ['network_id', 'height_context_id', 'block_height', 'block_hash'],
    'Torii bridge finality commitment'
  );
  const networkId = canonicalHashLiteral(commitment.network_id, 'Torii bridge finality commitment.network_id');
  const contextId = normalizeHeightContextId(
    commitment.height_context_id,
    'Torii bridge finality commitment.height_context_id'
  );
  const artifact = proof.finality_artifact;
  const context = artifact.height_context;
  const round = artifact.commit_qc.round;
  if (
    networkId !== context.network_id ||
    contextId[0] !== round.context_id[0] ||
    unsignedSafeInteger(commitment.block_height, 'Torii bridge finality commitment.block_height', false) !== artifact.height ||
    canonicalHashLiteral(commitment.block_hash, 'Torii bridge finality commitment.block_hash') !== artifact.block_hash
  ) {
    throw new TypeError('Torii bridge finality commitment is not bound to its exact proof.');
  }
  return {
    commitment: commitment as unknown as BridgeFinalityBundleResponse['commitment'],
    finality_proof: proof
  };
};

const normalizeBoundedPage = <T>(
  payload: unknown,
  label: string,
  normalizeItem: (value: unknown, index: number) => T
) => {
  const page = exactRecord(payload, ['items', 'has_more', 'count_mode'], label);
  if (!Array.isArray(page.items) || typeof page.has_more !== 'boolean' || page.count_mode !== 'bounded') {
    throw new TypeError(`${label} must use the current bounded page DTO.`);
  }
  return {
    items: page.items.map(normalizeItem),
    has_more: page.has_more,
    count_mode: 'bounded' as const
  };
};

export const normalizeAccountAssetPage = (payload: unknown): AccountAssetPage =>
  normalizeBoundedPage(payload, 'Torii account-assets response', (value, index) => {
    const label = `Torii account-assets response.items[${index}]`;
    const item = exactRecord(
      value,
      [
        'asset',
        'account_id',
        'scope',
        'asset_name',
        'asset_alias',
        'quantity',
        'primary_alias',
        'primary_alias_name',
        'primary_alias_dataspace',
        'primary_alias_domain',
        'has_primary_alias'
      ],
      label
    );
    nonEmptyString(item.asset, `${label}.asset`);
    nonEmptyString(item.account_id, `${label}.account_id`);
    nonEmptyString(item.scope, `${label}.scope`);
    nonEmptyString(item.asset_name, `${label}.asset_name`);
    if (item.asset_alias !== null) nonEmptyString(item.asset_alias, `${label}.asset_alias`);
    if (
      typeof item.quantity !== 'string' ||
      !/^(?:0|[1-9][0-9]*)(?:\.[0-9]*[1-9])?$/u.test(item.quantity)
    ) {
      throw new TypeError(`${label}.quantity must be a canonical Quantity string.`);
    }
    if (
      item.primary_alias !== null ||
      item.primary_alias_name !== null ||
      item.primary_alias_dataspace !== null ||
      item.primary_alias_domain !== null ||
      item.has_primary_alias !== false
    ) {
      throw new TypeError(`${label} contains unsupported primary-alias disclosure.`);
    }
    return item as unknown as AccountAssetPage['items'][number];
  });

export const normalizeAccountTransactionPage = (payload: unknown): AccountTransactionPage =>
  normalizeBoundedPage(payload, 'Torii account-transactions response', (value, index) => {
    const label = `Torii account-transactions response.items[${index}]`;
    const item = exactOptionalRecord(
      value,
      ['entrypoint_hash', 'result_ok'],
      ['authority', 'timestamp_ms', 'memo'],
      label
    );
    if (typeof item.entrypoint_hash !== 'string' || !/^[0-9a-f]{64}$/u.test(item.entrypoint_hash)) {
      throw new TypeError(`${label}.entrypoint_hash must be a lowercase 32-byte hash.`);
    }
    if (typeof item.result_ok !== 'boolean') {
      throw new TypeError(`${label}.result_ok must be boolean.`);
    }
    if (Object.hasOwn(item, 'authority')) nonEmptyString(item.authority, `${label}.authority`);
    if (Object.hasOwn(item, 'memo')) nonEmptyString(item.memo, `${label}.memo`);
    if (Object.hasOwn(item, 'timestamp_ms')) {
      unsignedSafeInteger(item.timestamp_ms, `${label}.timestamp_ms`);
    }
    return item as unknown as AccountTransactionPage['items'][number];
  });

export const normalizeExplorerMetrics = (payload: unknown): ExplorerMetrics => {
  const metrics = exactRecord(
    payload,
    [
      'peers',
      'domains',
      'accounts',
      'assets',
      'transactions_accepted',
      'transactions_rejected',
      'block',
      'block_created_at',
      'finalized_block',
      'avg_commit_time',
      'avg_block_time'
    ],
    'Torii explorer metrics response'
  );
  if (metrics.block_created_at !== null && typeof metrics.block_created_at !== 'string') {
    throw new TypeError('Torii explorer metrics response.block_created_at must be a string or null.');
  }
  return {
    peers: unsignedSafeInteger(metrics.peers, 'Torii explorer metrics response.peers'),
    domains: unsignedSafeInteger(metrics.domains, 'Torii explorer metrics response.domains'),
    accounts: unsignedSafeInteger(metrics.accounts, 'Torii explorer metrics response.accounts'),
    assets: unsignedSafeInteger(metrics.assets, 'Torii explorer metrics response.assets'),
    transactionsAccepted: unsignedSafeInteger(
      metrics.transactions_accepted,
      'Torii explorer metrics response.transactions_accepted'
    ),
    transactionsRejected: unsignedSafeInteger(
      metrics.transactions_rejected,
      'Torii explorer metrics response.transactions_rejected'
    ),
    blockHeight: unsignedSafeInteger(metrics.block, 'Torii explorer metrics response.block'),
    blockCreatedAt: metrics.block_created_at,
    finalizedBlockHeight: unsignedSafeInteger(
      metrics.finalized_block,
      'Torii explorer metrics response.finalized_block'
    ),
    averageCommitTimeMs: explorerDurationMs(
      metrics.avg_commit_time,
      'Torii explorer metrics response.avg_commit_time'
    ),
    averageBlockTimeMs: explorerDurationMs(
      metrics.avg_block_time,
      'Torii explorer metrics response.avg_block_time'
    )
  };
};

const PIPELINE_STATUS_KINDS = new Set<PipelineTransactionKind>([
  'Queued',
  'Approved',
  'Committed',
  'Applied',
  'Rejected',
  'Expired'
]);
const PIPELINE_STATUS_SCOPES = new Set<PipelineStatusScope>(['local', 'auto', 'global']);
const PIPELINE_STATUS_SOURCES = new Set(['cache', 'queue', 'state']);

export const classifyPipelineStatus = (
  kind: PipelineTransactionKind | null,
  acceptCommitted = false
): PipelineStatusOutcome => {
  if (kind === 'Rejected' || kind === 'Expired') return 'failed';
  if (kind === 'Applied' || (acceptCommitted && kind === 'Committed')) return 'succeeded';
  return 'pending';
};

export const normalizePipelineTransactionStatus = (
  payload: unknown,
  expectedHash?: string
): PipelineTransactionStatusResponse => {
  const response = exactRecord(
    payload,
    ['hash', 'status', 'scope', 'resolved_from'],
    'Torii pipeline transaction status'
  );
  if (typeof response.hash !== 'string' || !LOWER_HEX_32_PATTERN.test(response.hash)) {
    throw new TypeError('Torii pipeline transaction status.hash must be a lowercase 32-byte hash.');
  }
  if (expectedHash !== undefined && response.hash !== expectedHash) {
    throw new TypeError('Torii pipeline transaction status.hash does not match the requested transaction.');
  }
  const statusRecord = objectRecord(
    response.status,
    'Torii pipeline transaction status.status'
  );
  const status = exactRecord(
    statusRecord,
    Object.prototype.hasOwnProperty.call(statusRecord, 'block_height')
      ? ['kind', 'block_height']
      : ['kind'],
    'Torii pipeline transaction status.status'
  );
  if (typeof status.kind !== 'string' || !PIPELINE_STATUS_KINDS.has(status.kind as PipelineTransactionKind)) {
    throw new TypeError('Torii pipeline transaction status.status.kind is unsupported.');
  }
  if (status.block_height !== undefined) {
    unsignedSafeInteger(
      status.block_height,
      'Torii pipeline transaction status.status.block_height',
      false
    );
  }
  if (typeof response.scope !== 'string' || !PIPELINE_STATUS_SCOPES.has(response.scope as PipelineStatusScope)) {
    throw new TypeError('Torii pipeline transaction status.scope is unsupported.');
  }
  if (
    typeof response.resolved_from !== 'string' ||
    !PIPELINE_STATUS_SOURCES.has(response.resolved_from)
  ) {
    throw new TypeError('Torii pipeline transaction status.resolved_from is unsupported.');
  }
  return {
    hash: response.hash,
    status: {
      kind: status.kind as PipelineTransactionKind,
      ...(status.block_height === undefined ? {} : { block_height: status.block_height as number })
    },
    scope: response.scope as PipelineStatusScope,
    resolved_from: response.resolved_from as 'cache' | 'queue' | 'state'
  };
};

export const isPipelineStatusComplete = (
  kind: PipelineTransactionKind,
  acceptCommitted = false
) => classifyPipelineStatus(kind, acceptCommitted) !== 'pending';

export const toriiClient = {
  async probeEndpoint(baseUrl: string) {
    const startedAt = Date.now();
    const probeText = async (path: string, expected: string) => {
      const response = await fetch(buildUrl(baseUrl, path), {
        headers: { Accept: 'text/plain' }
      });
      if (!response.ok) {
        const message = await readResponseMessage(response);
        throw new Error(`${response.status} ${response.statusText}: ${message || 'request failed'}`);
      }
      const body = (await response.text()).trim();
      if (body !== expected) {
        throw new Error(
          `${path} returned ${JSON.stringify(body)} instead of ${JSON.stringify(expected)}.`
        );
      }
    };
    const [, , genesisValue] = await Promise.all([
      probeText('/health', 'Healthy'),
      probeText('/readyz', 'Ready'),
      fetchJson<unknown>(buildUrl(baseUrl, '/v1/explorer/blocks/1'))
    ]);
    const genesis = objectRecord(genesisValue, 'Torii explorer genesis block');
    if (genesis.height !== 1) {
      throw new TypeError('Torii explorer genesis block response is not bound to height 1.');
    }
    if (typeof genesis.hash !== 'string') {
      throw new TypeError(
        'Torii explorer genesis block hash must be an exact lowercase 32-byte hash.'
      );
    }
    const tagged = genesis.hash.startsWith('hash:');
    if (!tagged && !LOWER_HEX_32_PATTERN.test(genesis.hash)) {
      throw new TypeError('Torii explorer genesis block hash must be an exact lowercase 32-byte hash or checksummed NetworkId.');
    }
    const network = tagged ? NetworkId.parse(genesis.hash) : NetworkId.fromBytes(decodeHashBytes(genesis.hash));
    if (tagged) {
      const capabilities = objectRecord(await fetchJson<unknown>(buildUrl(baseUrl, '/v1/accounts/capabilities')), 'Torii account capabilities');
      if (genesis.prev_block_hash !== null || network.toString() !== capabilities.network_id) {
        throw new Error('Torii account capabilities do not match the genesis NetworkId.');
      }
    }
    return {
      healthy: true as const,
      ready: true as const,
      latencyMs: Math.max(0, Date.now() - startedAt),
      genesisHashHex: Array.from(network.toBytes(), byte => byte.toString(16).padStart(2, '0')).join(''),
      networkId: network.toString()
    };
  },

  async fetchExplorerMetrics(baseUrl: string) {
    return normalizeExplorerMetrics(
      await fetchJson<unknown>(buildUrl(baseUrl, '/v1/explorer/metrics'))
    );
  },

  async fetchAccountAssets(baseUrl: string, accountId: string, limit = 24) {
    return normalizeAccountAssetPage(await fetchJson<unknown>(
      buildUrl(baseUrl, `/v1/accounts/${encodePathSegment(accountId)}/assets`, {
        limit,
        offset: 0,
        count_mode: 'bounded'
      })
    ));
  },

  async fetchAccountTransactions(baseUrl: string, accountId: string, limit = 24) {
    return normalizeAccountTransactionPage(await fetchJson<unknown>(
      buildUrl(baseUrl, `/v1/accounts/${encodePathSegment(accountId)}/transactions`, {
        limit,
        offset: 0,
        count_mode: 'bounded'
      })
    ));
  },

  async fetchBridgeFinality(baseUrl: string, height: number) {
    const response = await fetch(buildUrl(baseUrl, `/v1/bridge/finality/${height}`), {
      headers: {
        Accept: 'application/json'
      }
    });
    requireCompleteRoutedRead(response);
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      const message = await readResponseMessage(response);
      throw new Error(`${response.status} ${response.statusText}: ${message || 'request failed'}`);
    }
    return normalizeBridgeFinalityProof(await response.json(), height);
  },

  async fetchBridgeFinalityBundle(baseUrl: string, height: number) {
    const response = await fetch(buildUrl(baseUrl, `/v1/bridge/finality/bundle/${height}`), {
      headers: {
        Accept: 'application/json'
      }
    });
    requireCompleteRoutedRead(response);
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      const message = await readResponseMessage(response);
      throw new Error(`${response.status} ${response.statusText}: ${message || 'request failed'}`);
    }
    return normalizeBridgeFinalityBundle(await response.json(), height);
  },

  async fetchSccpMessageBundle(baseUrl: string, messageId: string) {
    const response = await fetch(
      buildUrl(baseUrl, `/v1/sccp/proofs/message/${encodePathSegment(messageId)}`),
      {
        headers: {
          Accept: 'application/json'
        }
      }
    );
    requireCompleteRoutedRead(response);
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      const message = await readResponseMessage(response);
      throw new Error(`${response.status} ${response.statusText}: ${message || 'request failed'}`);
    }
    return normalizeSccpMessageBundle(await response.json()) as SccpMessageBundleResponse;
  },

  async fetchSccpProofRequest(baseUrl: string, messageId: string) {
    const response = await fetch(
      buildUrl(baseUrl, `/v1/sccp/proof-requests/${encodePathSegment(messageId)}`),
      {
        headers: {
          Accept: 'application/json'
        }
      }
    );
    requireCompleteRoutedRead(response);
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      const message = await readResponseMessage(response);
      throw new Error(`${response.status} ${response.statusText}: ${message || 'request failed'}`);
    }
    return normalizeSccpProofRequest(await response.json()) as SccpProofRequestResponse;
  },

  async fetchSccpCapabilities(baseUrl: string) {
    return normalizeSccpCapabilities(
      await fetchJson<unknown>(buildUrl(baseUrl, '/v1/sccp/capabilities'))
    );
  },

  async fetchSccpRegistry(baseUrl: string) {
    return normalizeSccpRegistry(
      await fetchJson<unknown>(buildUrl(baseUrl, '/v1/sccp/registry'))
    );
  },

  async fetchSccpRecentMessages(baseUrl: string, limit = 12) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new TypeError('SCCP recent-message limit must be an integer in 1..50.');
    }
    return normalizeSccpRecentMessages(
      await fetchJson<unknown>(buildUrl(baseUrl, '/v1/sccp/messages/recent', { limit }))
    );
  },

  async fetchPipelineTransactionStatus(
    baseUrl: string,
    hash: string,
    scope: PipelineStatusScope = 'global',
    signal?: AbortSignal
  ) {
    if (!LOWER_HEX_32_PATTERN.test(hash)) {
      throw new TypeError(
        'Pipeline transaction hash must be an exact lowercase 32-byte hex string.'
      );
    }
    const response = await fetch(
      buildUrl(baseUrl, '/v1/pipeline/transactions/status', { hash, scope }),
      {
        ...(signal ? { signal } : {}),
        headers: {
          Accept: 'application/json'
        }
      }
    );
    requireCompleteRoutedRead(response);
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      const message = await readResponseMessage(response);
      throw new Error(`${response.status} ${response.statusText}: ${message || 'request failed'}`);
    }
    return normalizePipelineTransactionStatus(await response.json(), hash);
  }
};

export const waitForPipelineTransactionStatus = async (
  baseUrl: string,
  hash: string,
  options?: {
    scope?: PipelineStatusScope;
    maxAttempts?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    acceptCommitted?: boolean;
    signal?: AbortSignal;
  }
): Promise<PipelineStatusPollResult> => {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? 6);
  const baseDelayMs = Math.max(0, options?.baseDelayMs ?? 250);
  const maxDelayMs = Math.max(baseDelayMs, options?.maxDelayMs ?? 4000);
  const scope = options?.scope ?? 'global';
  const acceptCommitted = options?.acceptCommitted ?? false;
  let latest: PipelineTransactionStatusResponse | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    options?.signal?.throwIfAborted();
    latest = await toriiClient.fetchPipelineTransactionStatus(
      baseUrl,
      hash,
      scope,
      options?.signal
    );
    if (latest && isPipelineStatusComplete(latest.status.kind, acceptCommitted)) {
      return {
        status: latest,
        outcome: classifyPipelineStatus(latest.status.kind, acceptCommitted),
        attempts: attempt
      };
    }
    if (attempt < maxAttempts) {
      const delayMs = Math.min(baseDelayMs * 2 ** (attempt - 1), maxDelayMs);
      await sleep(delayMs, options?.signal);
    }
  }

  return {
    status: latest,
    outcome: classifyPipelineStatus(latest?.status.kind ?? null, acceptCommitted),
    attempts: maxAttempts
  };
};
