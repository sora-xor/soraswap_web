import { ToriiBrowserClient } from '@iroha/iroha-js/torii-browser';
import { NetworkId, toHex } from '@iroha/iroha-js/connect-browser';
import type {
  AccountAssetPage,
  AccountTransactionPage,
  ExplorerMetrics,
  PipelineStatusPollResult,
  PipelineStatusOutcome,
  PipelineStatusScope,
  PipelineTransactionKind,
  PipelineTransactionStatusResponse
} from '@/types';
import { readResponseMessage } from '@/services/norito';
import { requireCompleteRoutedRead } from '@/services/routedRead';

// Treat an incomplete routed read as a failure before the SDK decodes the response.
const readClient = (baseUrl: string) => new ToriiBrowserClient(baseUrl, {
  fetchImpl: async (input, init) => {
    const response = await fetch(input, init);
    requireCompleteRoutedRead(response);
    return response;
  },
  timeoutMs: 15000
});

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

const LOWER_HEX_32_PATTERN = /^[0-9a-f]{64}$/u;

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

const classifyGlobalPipelineStatus = (
  status: PipelineTransactionStatusResponse | null
): PipelineStatusOutcome => {
  if (!status) return 'pending';
  if (status.scope !== 'global') throw new Error('Expected a global pipeline status.');
  if (status.status.kind === 'Rejected' || status.status.kind === 'Expired') return 'failed';
  if (status.status.kind === 'Applied') {
    if (!status.status.block_height) throw new Error('Applied pipeline status must include a positive block height.');
    if (status.resolved_from === 'state') return 'succeeded';
  }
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

export const toriiClient = {
  async probeEndpoint(baseUrl: string) {
    const startedAt = Date.now();
    const probeText = async (path: string, expected: string) => {
      const response = await fetch(new URL(path, baseUrl), {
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
    const client = readClient(baseUrl);
    const [, , genesisValue, capabilities] = await Promise.all([
      probeText('/health', 'Healthy'),
      probeText('/readyz', 'Ready'),
      client.getExplorerBlock(1),
      client.getAccountCapabilities()
    ]);
    const genesis = objectRecord(genesisValue, 'Torii explorer genesis block');
    if (genesis.height !== 1 || genesis.prev_block_hash !== null || typeof genesis.hash !== 'string') {
      throw new Error('Torii explorer genesis must identify block 1 with no predecessor.');
    }
    const network = NetworkId.parse(genesis.hash);
    if (network.toString() !== capabilities.network_id) {
      throw new Error('Torii account capabilities do not match the genesis NetworkId.');
    }
    return {
      healthy: true as const,
      ready: true as const,
      latencyMs: Math.max(0, Date.now() - startedAt),
      genesisHashHex: toHex(network.toBytes()),
      networkId: network.toString()
    };
  },

  async fetchExplorerMetrics(baseUrl: string) {
    return normalizeExplorerMetrics(await readClient(baseUrl).getExplorerMetrics());
  },

  fetchAccountAssets(baseUrl: string, accountId: string, limit = 24): Promise<AccountAssetPage> {
    return readClient(baseUrl).accountAssets(accountId).list({ limit });
  },

  fetchAccountTransactions(baseUrl: string, accountId: string, limit = 24): Promise<AccountTransactionPage> {
    return readClient(baseUrl).accountTransactions(accountId).list({ limit });
  },

  async fetchPipelineTransactionStatus(
    baseUrl: string,
    hash: string,
    scope: PipelineStatusScope = 'global',
    signal?: AbortSignal
  ) {
    const status = await readClient(baseUrl).getTransactionStatus(hash, { scope, signal });
    if (status && status.hash !== hash) {
      throw new Error('Torii pipeline transaction status.hash does not match the requested transaction.');
    }
    return status;
  }
};

export const waitForPipelineTransactionStatus = async (
  baseUrl: string,
  hash: string,
  options?: {
    maxAttempts?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    signal?: AbortSignal;
  }
): Promise<PipelineStatusPollResult> => {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? 6);
  const baseDelayMs = Math.max(0, options?.baseDelayMs ?? 250);
  const maxDelayMs = Math.max(baseDelayMs, options?.maxDelayMs ?? 4000);
  let latest: PipelineTransactionStatusResponse | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    options?.signal?.throwIfAborted();
    latest = await toriiClient.fetchPipelineTransactionStatus(
      baseUrl,
      hash,
      'global',
      options?.signal
    );
    const outcome = classifyGlobalPipelineStatus(latest);
    if (outcome !== 'pending') {
      return {
        status: latest,
        outcome,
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
    outcome: 'pending',
    attempts: maxAttempts
  };
};
