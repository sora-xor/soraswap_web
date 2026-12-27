import { ToriiBrowserClient, ToriiHttpError } from '@iroha/iroha-js/torii-browser';
import { NetworkId, toHex } from '@iroha/iroha-js/connect-browser';
import taira from '@/data/taira.json';
import { TAIRA_TORII_URL } from '@/services/env';
import type {
  AccountAssetPage,
  AccountTransactionPage,
  PipelineStatusPollResult,
  PipelineStatusOutcome,
  PipelineStatusScope,
  PipelineTransactionStatusResponse
} from '@/types';
import { readResponseMessage } from '@/services/norito';
import { createToriiFetch, requireCompleteRoutedRead, requireGlobalPipelineRead } from '@/services/routedRead';

// Treat an incomplete routed read as a failure before the SDK decodes the response.
const readClient = (baseUrl: string, checkRead = requireCompleteRoutedRead) => new ToriiBrowserClient(baseUrl, {
  fetchImpl: createToriiFetch({ checkRead, retryGet: true }),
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

// The global metrics route requires a canonical account request. Explorer health
// exposes committed_height() without prompting a wallet for every slot refresh.
export const committedHeight = (value: unknown): number => {
  const health = objectRecord(value, 'Torii explorer health');
  if (
    Object.keys(health).length !== 3 ||
    (health.head_created_at !== null && typeof health.head_created_at !== 'string') ||
    typeof health.sampled_at !== 'string' || !health.sampled_at
  ) {
    throw new TypeError('Torii explorer health response does not match the current schema.');
  }
  const height = health.head_height;
  if (typeof height !== 'number' || !Number.isSafeInteger(height) || height < 1) {
    throw new TypeError('Torii explorer health head_height must be a positive safe integer.');
  }
  return height;
};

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

export const assertTairaIdentity = (networkId: string, prefix: number) => {
  if (networkId !== taira.networkId) {
    throw new Error('The endpoint does not match the current Taira genesis block. Check your Torii URL.');
  }
  if (prefix !== taira.accountPrefix) {
    throw new Error(`Taira requires account prefix ${taira.accountPrefix}. This endpoint reports ${prefix}.`);
  }
};

export const toriiClient = {
  async probeEndpoint(baseUrl: string, parentSignal?: AbortSignal, signer?: { networkId: string; prefix: number }) {
    const startedAt = Date.now();
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000), ...(parentSignal ? [parentSignal] : [])]);
    const read = createToriiFetch({ retryGet: true });
    const probeText = async (path: string, expected: string) => {
      const response = await read(new URL(path, baseUrl), {
        signal, cache: 'no-store', redirect: 'error',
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
      client.getExplorerBlock(1, { signal }),
      client.getAccountCapabilities({ signal })
    ]).catch(error => {
      controller.abort();
      throw error;
    });
    signal.throwIfAborted();
    const genesis = objectRecord(genesisValue, 'Torii explorer genesis block');
    if (genesis.height !== 1 || genesis.prev_block_hash !== null || typeof genesis.hash !== 'string') {
      throw new Error('Torii explorer genesis must identify block 1 with no predecessor.');
    }
    const network = NetworkId.parse(genesis.hash);
    if (network.toString() !== genesis.hash || network.toString() !== capabilities.network_id) {
      throw new Error('Torii account capabilities do not match the genesis NetworkId.');
    }
    const host = new URL(baseUrl).hostname.replace(/\.$/u, '');
    if (host === new URL(TAIRA_TORII_URL).hostname || genesis.hash === taira.networkId) {
      assertTairaIdentity(genesis.hash, capabilities.network_prefix);
    }
    if (signer && (genesis.hash !== signer.networkId || capabilities.network_prefix !== signer.prefix ||
        !capabilities.allowed_signing.includes('ed25519'))) {
      throw new Error('The endpoint does not match the bot network, account prefix or Ed25519 signing policy.');
    }
    return {
      healthy: true as const,
      ready: true as const,
      latencyMs: Math.max(0, Date.now() - startedAt),
      genesisHashHex: toHex(network.toBytes()),
      networkId: network.toString()
    };
  },

  async fetchCommittedHeight(baseUrl: string) {
    return committedHeight(await readClient(baseUrl).getExplorerHealth());
  },

  fetchRecentBlocks(baseUrl: string, signal?: AbortSignal) {
    return readClient(baseUrl).explorerBlocks.list({
      limit: 64,
      select: ['height', 'created_at', 'transactions_total', 'transactions_rejected']
    }, { signal });
  },

  async fetchAccountAssets(baseUrl: string, accountId: string, limit = 24, signal?: AbortSignal): Promise<AccountAssetPage> {
    // Swap shortcuts need every balance partition. Only publish a complete set.
    const items: AccountAssetPage['items'] = [];
    const cursors = new Set<string>();
    for await (const page of readClient(baseUrl).accountAssets(accountId).pages({ limit }, { signal })) {
      if (page.nextCursor !== null) {
        if (cursors.has(page.nextCursor)) throw new Error('Torii repeated an account asset cursor.');
        cursors.add(page.nextCursor);
      }
      items.push(...page.items);
    }
    return { items, nextCursor: null };
  },

  async fetchAccountTransactions(baseUrl: string, accountId: string, limit = 24, signal?: AbortSignal): Promise<AccountTransactionPage> {
    const history = readClient(baseUrl).accountTransactions(accountId);
    try {
      return await history.list({ limit }, { signal });
    } catch (error) {
      // A sparse account can exceed Torii's read budget before filling a page.
      // Retry only this read, once, with the smallest page and the server's delay.
      if (limit <= 1 || !(error instanceof ToriiHttpError) || error.status !== 429 ||
          error.code !== 'query_validation_failed') throw error;
      const delay = Number(error.details?.retry_after_seconds);
      if (!Number.isInteger(delay) || delay < 1 || delay > 5) throw error;
      await sleep(delay * 1000, signal);
      signal?.throwIfAborted();
      return history.list({ limit: 1 }, { signal });
    }
  },

  async fetchPipelineTransactionStatus(
    baseUrl: string,
    hash: string,
    scope: PipelineStatusScope = 'global',
    signal?: AbortSignal
  ) {
    const client = readClient(baseUrl, scope === 'global' ? requireGlobalPipelineRead : requireCompleteRoutedRead);
    const status = await client.getTransactionStatus(hash, { scope, signal });
    if (status && status.hash !== hash) {
      throw new Error('Torii pipeline transaction status.hash does not match the requested transaction.');
    }
    if (status && status.scope !== scope) {
      throw new Error('Torii pipeline transaction status.scope does not match the requested scope.');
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
