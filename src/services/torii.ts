import { normalizeSccpMessageBundle, normalizeSccpProofRequest } from '@iroha/iroha-js/sccp';
import type {
  AccountAssetPage,
  AccountTransactionPage,
  ApiVersion,
  BridgeFinalityBundleResponse,
  BridgeFinalityProofResponse,
  ContractInstancesResponse,
  ExplorerMetrics,
  PipelineStatusPollResult,
  PipelineStatusScope,
  PipelineTransactionKind,
  PipelineTransactionStatusResponse,
  SccpMessageBundleResponse,
  SccpProofRequestResponse
} from '@/types';
import { readResponseMessage } from '@/services/norito';
import { getSoraswapRegistry } from '@/services/registry';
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

const sleep = (ms: number) => new Promise((resolve) => globalThis.setTimeout(resolve, ms));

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
  const header = exactOptionalRecord(
    value,
    [
      'height',
      'prev_block_hash',
      'merkle_root',
      'result_merkle_root',
      'da_proof_policies_hash',
      'da_commitments_hash',
      'da_pin_intents_hash',
      'sccp_commitment_root',
      'creation_time_ms',
      'view_change_index',
      'confidential_features'
    ],
    ['npos_effects_hash', 'execution_context_hash'],
    'Torii bridge finality block_header'
  );
  const height = unsignedSafeInteger(header.height, 'Torii bridge finality block_header.height', false);
  for (const field of [
    'prev_block_hash',
    'merkle_root',
    'result_merkle_root',
    'da_proof_policies_hash',
    'da_commitments_hash',
    'da_pin_intents_hash'
  ] as const) {
    nullableHashLiteral(header[field], `Torii bridge finality block_header.${field}`);
  }
  for (const field of ['npos_effects_hash', 'execution_context_hash'] as const) {
    if (Object.hasOwn(header, field)) {
      canonicalHashLiteral(header[field], `Torii bridge finality block_header.${field}`);
    }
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
  const subject = exactOptionalRecord(
    artifact.subject,
    ['block_hash', 'payload_hash'],
    ['parent_block_hash'],
    'Torii bridge finality artifact.subject'
  );
  if (canonicalHashLiteral(subject.block_hash, 'Torii bridge finality artifact.subject.block_hash') !== blockHash) {
    throw new TypeError('Torii bridge finality artifact subject does not match block_hash.');
  }
  canonicalHashLiteral(subject.payload_hash, 'Torii bridge finality artifact.subject.payload_hash');
  if (Object.hasOwn(subject, 'parent_block_hash')) {
    canonicalHashLiteral(subject.parent_block_hash, 'Torii bridge finality artifact.subject.parent_block_hash');
  }

  const context = exactOptionalRecord(
    artifact.height_context,
    [
      'network_id',
      'protocol_version',
      'height',
      'epoch',
      'epoch_end_height',
      'mode',
      'roster',
      'quorum',
      'nexus_amx_context_hash',
      'execution_policy_hash',
      'da_layout',
      'leader_seed'
    ],
    ['next_epoch_snapshot', 'parent_commit_qc', 'snapshot_bootstrap'],
    'Torii bridge finality artifact.height_context'
  );
  canonicalHashLiteral(context.network_id, 'Torii bridge finality height_context.network_id');
  if (
    context.protocol_version !== 4 ||
    unsignedSafeInteger(context.height, 'Torii bridge finality height_context.height', false) !== height
  ) {
    throw new TypeError('Torii bridge finality height_context does not match the current artifact.');
  }
  unsignedSafeInteger(context.epoch, 'Torii bridge finality height_context.epoch');
  unsignedSafeInteger(context.epoch_end_height, 'Torii bridge finality height_context.epoch_end_height', false);
  canonicalHashLiteral(context.nexus_amx_context_hash, 'Torii bridge finality height_context.nexus_amx_context_hash');
  canonicalHashLiteral(context.execution_policy_hash, 'Torii bridge finality height_context.execution_policy_hash');
  if (!Array.isArray(context.roster) || context.roster.length === 0) {
    throw new TypeError('Torii bridge finality height_context.roster must be a non-empty array.');
  }
  fixedByteArray(context.leader_seed, 32, 'Torii bridge finality height_context.leader_seed');

  const commitQc = exactRecord(
    artifact.commit_qc,
    ['round', 'phase', 'subject', 'execution_commitment', 'signers', 'aggregate_signature'],
    'Torii bridge finality artifact.commit_qc'
  );
  const round = exactRecord(
    commitQc.round,
    ['context_id', 'height', 'view'],
    'Torii bridge finality artifact.commit_qc.round'
  );
  normalizeHeightContextId(
    round.context_id,
    'Torii bridge finality artifact.commit_qc.round.context_id'
  );
  if (unsignedSafeInteger(round.height, 'Torii bridge finality commit_qc.round.height', false) !== height) {
    throw new TypeError('Torii bridge finality commit_qc round height does not match its artifact.');
  }
  unsignedSafeInteger(round.view, 'Torii bridge finality commit_qc.round.view');
  if (!Array.isArray(artifact.validator_set_pops) || artifact.validator_set_pops.length !== context.roster.length) {
    throw new TypeError('Torii bridge finality validator proofs must align with the frozen roster.');
  }
  artifact.validator_set_pops.forEach((pop, index) => {
    if (!Array.isArray(pop) || pop.length === 0 || pop.length > 256 || pop.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
      throw new TypeError(`Torii bridge finality validator_set_pops[${index}] is invalid.`);
    }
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
  const context = artifact.height_context as Record<string, unknown>;
  const round = (artifact.commit_qc.round as Record<string, unknown>);
  if (
    networkId !== context.network_id ||
    contextId[0] !== (round.context_id as unknown[])[0] ||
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
const PIPELINE_STATUS_SCOPES = new Set<PipelineStatusScope>(['local', 'global']);
const PIPELINE_STATUS_SOURCES = new Set(['cache', 'queue', 'state']);

export const normalizePipelineTransactionStatus = (
  payload: unknown,
  expectedHash?: string
): PipelineTransactionStatusResponse => {
  const response = exactRecord(
    payload,
    ['hash', 'status', 'scope', 'resolved_from'],
    'Torii pipeline transaction status'
  );
  if (typeof response.hash !== 'string' || !/^[0-9a-f]{64}$/u.test(response.hash)) {
    throw new TypeError('Torii pipeline transaction status.hash must be a lowercase 32-byte hash.');
  }
  if (expectedHash !== undefined && response.hash !== expectedHash) {
    throw new TypeError('Torii pipeline transaction status.hash does not match the requested transaction.');
  }
  const status = exactRecord(
    response.status,
    Object.prototype.hasOwnProperty.call(response.status as object, 'block_height')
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
) => kind === 'Applied' || kind === 'Rejected' || kind === 'Expired' || (acceptCommitted && kind === 'Committed');

export const toriiClient = {
  async fetchApiVersion(baseUrl: string): Promise<ApiVersion> {
    const response = await fetch(buildUrl(baseUrl, '/v1/api/version'), {
      headers: {
        Accept: 'text/plain'
      }
    });
    requireCompleteRoutedRead(response);
    if (!response.ok) {
      const message = await readResponseMessage(response);
      throw new Error(`${response.status} ${response.statusText}: ${message || 'request failed'}`);
    }
    return { version: (await response.text()).trim() };
  },

  async fetchExplorerMetrics(baseUrl: string) {
    return normalizeExplorerMetrics(
      await fetchJson<unknown>(buildUrl(baseUrl, '/v1/explorer/metrics'))
    );
  },

  async fetchContractInstances(
    baseUrl: string,
    dataspaceAlias: string,
    dataspaceId: string
  ): Promise<ContractInstancesResponse> {
    const registry = getSoraswapRegistry();
    if (
      registry.dataspaceAlias !== dataspaceAlias ||
      registry.dataspaceId !== dataspaceId
    ) {
      throw new Error(
        `SoraSwap registry targets dataspace ${registry.dataspaceAlias} (${registry.dataspaceId}), ` +
          `not ${dataspaceAlias} (${dataspaceId}).`
      );
    }
    const entries = registry.contracts;
    const results = await Promise.all(
      entries.map(async (entry) => {
        const response = await fetch(
          buildUrl(baseUrl, '/v1/contracts/state', {
            contract_alias: entry.contractAlias,
            path: 'Config',
            include_value: false,
            limit: 1
          }),
          { headers: { Accept: 'application/json' } }
        );
        requireCompleteRoutedRead(response);
        if (response.status === 404) return null;
        if (!response.ok) {
          const message = await readResponseMessage(response);
          throw new Error(`${response.status} ${response.statusText}: ${message || 'request failed'}`);
        }
        const state = (await response.json()) as {
          contract_alias?: string;
          contract_address?: string;
          path?: string;
          entries?: unknown[];
          offset?: number;
          limit?: number;
        };
        if (
          Object.keys(state).sort().join(',') !==
            'contract_address,contract_alias,entries,limit,offset,path' ||
          state.contract_alias !== entry.contractAlias ||
          typeof state.contract_address !== 'string' ||
          state.contract_address.length === 0 ||
          state.path !== 'Config' ||
          state.offset !== 0 ||
          state.limit !== 1 ||
          !Array.isArray(state.entries) ||
          state.entries.length !== 1
        ) {
          throw new Error(`current contract-state discovery DTO mismatch for ${entry.contractAlias}`);
        }
        const stateEntry = exactRecord(
          state.entries[0],
          ['path', 'found'],
          `contract-state discovery entry for ${entry.contractAlias}`
        );
        if (stateEntry.path !== 'Config' || stateEntry.found !== true) {
          throw new Error(`current contract-state discovery entry mismatch for ${entry.contractAlias}`);
        }
        return {
          contract_key: entry.contractKey,
          contract_alias: state.contract_alias,
          contract_address: state.contract_address
        };
      })
    );
    const instances = results.filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
    return {
      dataspaceAlias,
      dataspaceId,
      instances,
      total: instances.length,
      offset: 0,
      limit: entries.length
    };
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

  async fetchPipelineTransactionStatus(
    baseUrl: string,
    hash: string,
    scope: PipelineStatusScope = 'global'
  ) {
    const response = await fetch(
      buildUrl(baseUrl, '/v1/pipeline/transactions/status', { hash, scope }),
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
  }
): Promise<PipelineStatusPollResult> => {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? 6);
  const baseDelayMs = Math.max(0, options?.baseDelayMs ?? 250);
  const maxDelayMs = Math.max(baseDelayMs, options?.maxDelayMs ?? 4000);
  const scope = options?.scope ?? 'global';
  const acceptCommitted = options?.acceptCommitted ?? false;
  let latest: PipelineTransactionStatusResponse | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    latest = await toriiClient.fetchPipelineTransactionStatus(baseUrl, hash, scope);
    if (latest && isPipelineStatusComplete(latest.status.kind, acceptCommitted)) {
      return {
        status: latest,
        completed: true,
        attempts: attempt
      };
    }
    if (attempt < maxAttempts) {
      const delayMs = Math.min(baseDelayMs * 2 ** (attempt - 1), maxDelayMs);
      await sleep(delayMs);
    }
  }

  return {
    status: latest,
    completed: latest ? isPipelineStatusComplete(latest.status.kind, acceptCommitted) : false,
    attempts: maxAttempts
  };
};
