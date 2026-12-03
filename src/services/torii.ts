import type {
  AccountAssetPage,
  AccountAssetItem,
  AccountTransactionItem,
  AccountTransactionPage,
  ApiVersions,
  ContractAliasResolveResponse,
  ConnectStatus,
  ContractInstancesResponse,
  ExplorerMetrics,
  GovernanceContractBindingResponse,
  NodeCapabilities,
  PipelineStatusPollResult,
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

const sleep = (ms: number) => new Promise((resolve) => globalThis.setTimeout(resolve, ms));

const normalizeAccountAssetItem = (item: unknown): AccountAssetItem | null => {
  if (!item || typeof item !== 'object') return null;
  const raw = item as Record<string, unknown>;
  const assetId = raw.asset_id ?? raw.asset ?? raw.asset_definition_id;
  const quantity = raw.quantity;
  if (typeof assetId !== 'string' || !assetId.trim() || typeof quantity !== 'string') {
    return null;
  }

  const assetAlias = raw.asset_alias ?? raw.primary_alias;
  const assetName = raw.asset_name ?? raw.name;
  return {
    asset_id: assetId.trim(),
    quantity,
    ...(typeof assetAlias === 'string' ? { asset_alias: assetAlias } : assetAlias === null ? { asset_alias: null } : {}),
    ...(typeof assetName === 'string' ? { asset_name: assetName } : assetName === null ? { asset_name: null } : {}),
    ...(typeof raw.account_id === 'string' ? { account_id: raw.account_id } : {}),
    ...(typeof raw.scope === 'string' ? { scope: raw.scope } : raw.scope === null ? { scope: null } : {})
  };
};

const normalizeAccountAssetPage = (page: AccountAssetPage): AccountAssetPage => ({
  ...page,
  items: Array.isArray(page.items)
    ? page.items.map((item) => normalizeAccountAssetItem(item)).filter((item): item is AccountAssetItem => Boolean(item))
    : []
});

const parseApiVersionHeaders = (headers: Headers): ApiVersions => {
  const currentVersion = headers.get('x-iroha-api-version')?.trim() || undefined;
  const supportedVersions = headers
    .get('x-iroha-api-supported')
    ?.split(',')
    .map((value) => value.trim())
    .filter(Boolean);

  return {
    current_version: currentVersion,
    default_version: currentVersion,
    supported_versions: supportedVersions?.length ? supportedVersions : currentVersion ? [currentVersion] : undefined
  };
};

export const isPipelineStatusComplete = (
  kind: PipelineTransactionKind,
  acceptCommitted = false
) => kind === 'Applied' || kind === 'Rejected' || kind === 'Expired' || (acceptCommitted && kind === 'Committed');

export const toriiClient = {
  async fetchApiVersions(baseUrl: string) {
    const response = await fetch(buildUrl(baseUrl, '/v1/api/versions'), {
      headers: {
        Accept: 'application/json'
      }
    });
    if (!response.ok) {
      const message = await readResponseMessage(response);
      throw new Error(`${response.status} ${response.statusText}: ${message || 'request failed'}`);
    }

    const contentType = response.headers.get('content-type')?.toLowerCase() || '';
    if (contentType.includes('application/json')) {
      return (await response.json()) as ApiVersions;
    }

    return parseApiVersionHeaders(response.headers);
  },

  fetchConnectStatus(baseUrl: string) {
    return fetchJson<ConnectStatus>(buildUrl(baseUrl, '/v1/connect/status'));
  },

  fetchNodeCapabilities(baseUrl: string) {
    return fetchJson<NodeCapabilities>(buildUrl(baseUrl, '/v1/node/capabilities'));
  },

  fetchExplorerMetrics(baseUrl: string) {
    return fetchJson<ExplorerMetrics>(buildUrl(baseUrl, '/v1/explorer/metrics'));
  },

  fetchContractInstances(baseUrl: string, dataspace: string) {
    return fetchJson<ContractInstancesResponse>(
      buildUrl(baseUrl, `/v1/contracts/instances/${encodePathSegment(dataspace)}`)
    );
  },

  async fetchGovernanceContractBinding(baseUrl: string, contractAddress: string) {
    const response = await fetch(
      buildUrl(baseUrl, `/v1/gov/contracts/${encodePathSegment(contractAddress)}`),
      {
        headers: {
          Accept: 'application/json'
        }
      }
    );
    if (response.status === 404) {
      return {
        found: false,
        contract_address: contractAddress
      } satisfies GovernanceContractBindingResponse;
    }
    if (!response.ok) {
      const message = await readResponseMessage(response);
      throw new Error(`${response.status} ${response.statusText}: ${message || 'request failed'}`);
    }
    return (await response.json()) as GovernanceContractBindingResponse;
  },

  async resolveContractAlias(baseUrl: string, contractAlias: string) {
    const response = await fetch(buildUrl(baseUrl, '/v1/contracts/aliases/resolve'), {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ contract_alias: contractAlias })
    });
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      const message = await readResponseMessage(response);
      throw new Error(`${response.status} ${response.statusText}: ${message || 'request failed'}`);
    }
    return (await response.json()) as ContractAliasResolveResponse;
  },

  fetchAccountAssets(baseUrl: string, accountId: string, limit = 24) {
    return fetchJson<AccountAssetPage>(
      buildUrl(baseUrl, `/v1/accounts/${encodePathSegment(accountId)}/assets`, { limit })
    ).then(normalizeAccountAssetPage);
  },

  fetchAccountTransactions(baseUrl: string, accountId: string, limit = 24) {
    return fetchJson<AccountTransactionPage>(
      buildUrl(baseUrl, `/v1/accounts/${encodePathSegment(accountId)}/transactions`, { limit })
    );
  },

  async fetchPipelineTransactionStatus(
    baseUrl: string,
    hash: string,
    scope: PipelineStatusScope = 'auto'
  ) {
    const response = await fetch(
      buildUrl(baseUrl, '/v1/pipeline/transactions/status', { hash, scope }),
      {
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
    return (await response.json()) as PipelineTransactionStatusResponse;
  }
};

const accountTransactionStatusResponse = (
  item: AccountTransactionItem
): PipelineTransactionStatusResponse => ({
  kind: 'Transaction',
  content: {
    hash: item.entrypoint_hash,
    status: {
      kind: item.result_ok ? 'Committed' : 'Rejected',
      content: item.result_ok ? null : 'Committed account transaction result is not ok'
    },
    scope: 'global',
    resolved_from: 'accounts/transactions'
  }
});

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
  const scope = options?.scope ?? 'auto';
  const acceptCommitted = options?.acceptCommitted ?? false;
  let latest: PipelineTransactionStatusResponse | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    latest = await toriiClient.fetchPipelineTransactionStatus(baseUrl, hash, scope);
    if (latest && isPipelineStatusComplete(latest.content.status.kind, acceptCommitted)) {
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
    completed: latest ? isPipelineStatusComplete(latest.content.status.kind, acceptCommitted) : false,
    attempts: maxAttempts
  };
};

export const waitForAccountTransactionCommit = async (
  baseUrl: string,
  accountId: string,
  options?: {
    afterTimestampMs?: number;
    maxAttempts?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    timestampToleranceMs?: number;
    limit?: number;
  }
): Promise<PipelineStatusPollResult> => {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? 60);
  const baseDelayMs = Math.max(0, options?.baseDelayMs ?? 1000);
  const maxDelayMs = Math.max(baseDelayMs, options?.maxDelayMs ?? 3000);
  const timestampToleranceMs = Math.max(0, options?.timestampToleranceMs ?? 5000);
  const limit = Math.max(1, options?.limit ?? 50);
  const afterTimestampMs = options?.afterTimestampMs;
  const lowerBoundMs =
    typeof afterTimestampMs === 'number' && Number.isFinite(afterTimestampMs)
      ? Math.max(0, afterTimestampMs - timestampToleranceMs)
      : 0;
  let latest: PipelineTransactionStatusResponse | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const page = await toriiClient.fetchAccountTransactions(baseUrl, accountId, limit);
    const committed = page.items
      .filter((item) => typeof item.timestamp_ms !== 'number' || item.timestamp_ms >= lowerBoundMs)
      .sort((left, right) => (right.timestamp_ms ?? 0) - (left.timestamp_ms ?? 0))[0];

    if (committed) {
      latest = accountTransactionStatusResponse(committed);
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
    completed: false,
    attempts: maxAttempts
  };
};
