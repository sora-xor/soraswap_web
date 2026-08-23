import {
  normalizeSccpCapabilities,
  normalizeSccpRecentMessages,
  normalizeSccpRegistry
} from '@iroha/iroha-js/sccp';
import { NetworkId } from '@iroha/iroha-js/connect-browser';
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
  if (!response.ok) {
    const message = await readResponseMessage(response);
    throw new Error(`${response.status} ${response.statusText}: ${message || 'request failed'}`);
  }
  return (await response.json()) as T;
};

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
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

export const classifyPipelineStatus = (
  kind: PipelineTransactionKind | null,
  acceptCommitted = false
): PipelineStatusOutcome => {
  if (kind === 'Rejected' || kind === 'Expired') return 'failed';
  if (kind === 'Applied' || (acceptCommitted && kind === 'Committed')) return 'succeeded';
  return 'pending';
};

export const isPipelineStatusComplete = (
  kind: PipelineTransactionKind,
  acceptCommitted = false
) => classifyPipelineStatus(kind, acceptCommitted) !== 'pending';

const PIPELINE_STATUS_KINDS = new Set<PipelineTransactionKind>([
  'Queued',
  'Approved',
  'Committed',
  'Applied',
  'Rejected',
  'Expired'
]);
const PIPELINE_SCOPES = new Set<PipelineStatusScope>(['local', 'auto', 'global']);
const PIPELINE_SOURCES = new Set<PipelineTransactionStatusResponse['resolved_from']>([
  'cache',
  'queue',
  'state'
]);
const LOWER_HEX_32 = /^[0-9a-f]{64}$/;

const decodeHashBytes = (hashHex: string) =>
  Uint8Array.from(
    hashHex.match(/.{2}/gu) ?? [],
    (byte) => Number.parseInt(byte, 16)
  );

const requireRecord = (value: unknown, label: string): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
};

const rejectUnknownFields = (record: Record<string, unknown>, supported: Set<string>, label: string) => {
  const unknown = Object.keys(record).filter((key) => !supported.has(key));
  if (unknown.length > 0) {
    throw new Error(`${label} contains unsupported fields: ${unknown.join(', ')}.`);
  }
};

export const normalizePipelineTransactionStatus = (
  value: unknown,
  expectedHash: string
): PipelineTransactionStatusResponse => {
  if (!LOWER_HEX_32.test(expectedHash)) {
    throw new Error('Pipeline transaction hash must be an exact lowercase 32-byte hex string.');
  }
  const response = requireRecord(value, 'Pipeline transaction status');
  rejectUnknownFields(
    response,
    new Set(['hash', 'status', 'scope', 'resolved_from']),
    'Pipeline transaction status'
  );
  if (response.hash !== expectedHash) {
    throw new Error('Pipeline transaction status hash does not match the requested transaction.');
  }

  const status = requireRecord(response.status, 'Pipeline transaction status payload');
  rejectUnknownFields(status, new Set(['kind', 'block_height']), 'Pipeline transaction status payload');
  if (typeof status.kind !== 'string' || !PIPELINE_STATUS_KINDS.has(status.kind as PipelineTransactionKind)) {
    throw new Error('Pipeline transaction status kind is unsupported.');
  }
  if (
    status.block_height !== undefined &&
    (typeof status.block_height !== 'number' ||
      !Number.isSafeInteger(status.block_height) ||
      status.block_height <= 0)
  ) {
    throw new Error('Pipeline transaction block height must be a positive safe integer.');
  }
  if (typeof response.scope !== 'string' || !PIPELINE_SCOPES.has(response.scope as PipelineStatusScope)) {
    throw new Error('Pipeline transaction status scope is unsupported.');
  }
  if (
    typeof response.resolved_from !== 'string' ||
    !PIPELINE_SOURCES.has(response.resolved_from as PipelineTransactionStatusResponse['resolved_from'])
  ) {
    throw new Error('Pipeline transaction status source is unsupported.');
  }

  return {
    hash: expectedHash,
    status: {
      kind: status.kind as PipelineTransactionKind,
      ...(status.block_height === undefined ? {} : { block_height: status.block_height })
    },
    scope: response.scope as PipelineStatusScope,
    resolved_from: response.resolved_from as PipelineTransactionStatusResponse['resolved_from']
  };
};

export const toriiClient = {
  async probeEndpoint(baseUrl: string) {
    const startedAt = Date.now();
    const probe = async (path: string, expected: string) => {
      const response = await fetch(buildUrl(baseUrl, path), {
        headers: { Accept: 'text/plain' }
      });
      if (!response.ok) {
        const message = await readResponseMessage(response);
        throw new Error(`${response.status} ${response.statusText}: ${message || 'request failed'}`);
      }
      const body = (await response.text()).trim();
      if (body !== expected) {
        throw new Error(`${path} returned ${JSON.stringify(body)} instead of ${JSON.stringify(expected)}.`);
      }
    };
    const [, , genesisValue] = await Promise.all([
      probe('/health', 'Healthy'),
      probe('/readyz', 'Ready'),
      fetchJson<unknown>(buildUrl(baseUrl, '/v1/explorer/blocks/1'))
    ]);
    const genesis = requireRecord(genesisValue, 'Explorer genesis block');
    if (genesis.height !== 1) {
      throw new Error('Explorer genesis block response is not bound to height 1.');
    }
    if (typeof genesis.hash !== 'string' || !LOWER_HEX_32.test(genesis.hash)) {
      throw new Error('Explorer genesis block hash must be an exact lowercase 32-byte hex string.');
    }
    return {
      healthy: true as const,
      ready: true as const,
      latencyMs: Math.max(0, Date.now() - startedAt),
      genesisHashHex: genesis.hash,
      networkId: NetworkId.fromBytes(decodeHashBytes(genesis.hash)).toString()
    };
  },

  fetchExplorerMetrics(baseUrl: string) {
    return fetchJson<ExplorerMetrics>(buildUrl(baseUrl, '/v1/explorer/metrics'));
  },

  fetchAccountAssets(baseUrl: string, accountId: string, limit = 24) {
    return fetchJson<AccountAssetPage>(
      buildUrl(baseUrl, `/v1/accounts/${encodePathSegment(accountId)}/assets`, { limit })
    );
  },

  fetchAccountTransactions(baseUrl: string, accountId: string, limit = 24) {
    return fetchJson<AccountTransactionPage>(
      buildUrl(baseUrl, `/v1/accounts/${encodePathSegment(accountId)}/transactions`, { limit })
    );
  },

  async fetchSccpCapabilities(baseUrl: string) {
    const payload = await fetchJson<unknown>(buildUrl(baseUrl, '/v1/sccp/capabilities'));
    return normalizeSccpCapabilities(payload);
  },

  async fetchSccpRegistry(baseUrl: string) {
    const payload = await fetchJson<unknown>(buildUrl(baseUrl, '/v1/sccp/registry'));
    return normalizeSccpRegistry(payload);
  },

  async fetchSccpRecentMessages(baseUrl: string, limit = 12) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new Error('SCCP recent-message limit must be an integer in 1..50.');
    }
    const payload = await fetchJson<unknown>(
      buildUrl(baseUrl, '/v1/sccp/messages/recent', { limit })
    );
    return normalizeSccpRecentMessages(payload);
  },

  async fetchPipelineTransactionStatus(
    baseUrl: string,
    hash: string,
    scope: PipelineStatusScope = 'auto',
    signal?: AbortSignal
  ) {
    if (!LOWER_HEX_32.test(hash)) {
      throw new Error('Pipeline transaction hash must be an exact lowercase 32-byte hex string.');
    }
    const response = await fetch(
      buildUrl(baseUrl, '/v1/pipeline/transactions/status', { hash, scope }),
      {
        signal,
        headers: {
          Accept: 'application/json'
        }
      }
    );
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
  const scope = options?.scope ?? 'auto';
  const acceptCommitted = options?.acceptCommitted ?? false;
  let latest: PipelineTransactionStatusResponse | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    options?.signal?.throwIfAborted();
    latest = await toriiClient.fetchPipelineTransactionStatus(baseUrl, hash, scope, options?.signal);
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
