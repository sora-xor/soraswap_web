import { TOKEN_ASSET_ALIASES } from '@/data/soraswap';
import { SORASWAP_DATASPACE_ID } from '@/services/env';
import type {
  AccountAssetItem,
  AssetAliasBinding,
  AssetAliasResolveResponse,
  AssetDefinitionResponse
} from '@/types';
import { readResponseMessage } from '@/services/norito';
import { requireCompleteRoutedRead } from '@/services/routedRead';

const aliasResolutionCache = new Map<string, Promise<AssetAliasResolveResponse>>();
const assetDefinitionCache = new Map<string, Promise<AssetDefinitionResponse>>();

// Share concurrent reads. Only permanent bindings survive a completed read.
// A failed request from the previous network must not evict a newer result.
const readBinding = async <T extends { alias_binding?: AssetAliasBinding }>(
  cache: Map<string, Promise<T>>, key: string, read: () => Promise<T>
) => {
  const existing = cache.get(key);
  if (existing) return existing;
  const pending = read();
  cache.set(key, pending);
  let permanent = false;
  try {
    const result = await pending;
    permanent = result.alias_binding?.status === 'permanent';
    return result;
  } finally {
    if (!permanent && cache.get(key) === pending) cache.delete(key);
  }
};

const CANONICAL_QUANTITY = /^(?:0|[1-9][0-9]*)(?:\.[0-9]*[1-9])?$/u;
const ALIAS_BINDING_STATUSES = new Set([
  'permanent',
  'leased_active',
  'leased_grace',
  'expired_pending_cleanup'
]);
const RESOLVABLE_ALIAS_BINDING_STATUSES = new Set([
  'permanent',
  'leased_active',
  'leased_grace'
]);
const TAIRA_XOR_ALIAS = 'xor#universal';
const TAIRA_XOR_ASSET_DEFINITION_ID = '6TEAJqbb8oEPmLncoNiMRbLEK6tw';
const TAIRA_XOR_SCALE = 9;

const exactRecord = (value: unknown, label: string) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
};

const requireFields = (
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  label: string
) => {
  const allowed = new Set([...required, ...optional]);
  const missing = required.filter((field) => !Object.hasOwn(value, field));
  const unsupported = Object.keys(value).filter((field) => !allowed.has(field));
  if (missing.length || unsupported.length) {
    throw new Error(`${label} does not match the exact current DTO.`);
  }
};

const exactString = (value: unknown, label: string) => {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new Error(`${label} must be a non-empty exact string.`);
  }
  return value;
};

const exactTimestamp = (value: unknown, label: string) => {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new Error(`${label} must be a non-negative safe integer.`);
  }
  return value as number;
};

const validateAliasBinding = (value: unknown, expectedAlias: string): AssetAliasBinding => {
  const binding = exactRecord(value, 'Asset alias binding');
  requireFields(
    binding,
    ['alias', 'status', 'bound_at_ms'],
    ['lease_expiry_ms', 'grace_until_ms'],
    'Asset alias binding'
  );
  if (exactString(binding.alias, 'Asset alias binding.alias') !== expectedAlias) {
    throw new Error('Asset alias binding is not bound to the requested alias.');
  }
  if (typeof binding.status !== 'string' || !ALIAS_BINDING_STATUSES.has(binding.status)) {
    throw new Error('Asset alias binding.status is not current.');
  }
  const boundAt = exactTimestamp(binding.bound_at_ms, 'Asset alias binding.bound_at_ms');
  const leaseExpiry = Object.hasOwn(binding, 'lease_expiry_ms')
    ? exactTimestamp(binding.lease_expiry_ms, 'Asset alias binding.lease_expiry_ms')
    : undefined;
  const graceUntil = Object.hasOwn(binding, 'grace_until_ms')
    ? exactTimestamp(binding.grace_until_ms, 'Asset alias binding.grace_until_ms')
    : undefined;
  if (
    (binding.status === 'permanent' && (leaseExpiry !== undefined || graceUntil !== undefined)) ||
    (binding.status !== 'permanent' && leaseExpiry === undefined) ||
    (leaseExpiry !== undefined && leaseExpiry < boundAt) ||
    (graceUntil !== undefined && (leaseExpiry === undefined || graceUntil < leaseExpiry))
  ) {
    throw new Error('Asset alias binding lease fields are inconsistent with its current status.');
  }
  return binding as unknown as AssetAliasBinding;
};

const validateAliasResolveResponse = (value: unknown, requestedAlias: string) => {
  const response = exactRecord(value, 'Asset alias response');
  requireFields(
    response,
    ['alias', 'alias_binding', 'asset_definition_id', 'asset_name'],
    ['description', 'logo', 'source'],
    'Asset alias response'
  );
  if (exactString(response.alias, 'Asset alias response.alias') !== requestedAlias) {
    throw new Error('Asset alias response is not bound to the requested alias.');
  }
  exactString(response.asset_definition_id, 'Asset alias response.asset_definition_id');
  exactString(response.asset_name, 'Asset alias response.asset_name');
  for (const field of ['description', 'logo', 'source'] as const) {
    if (Object.hasOwn(response, field)) exactString(response[field], `Asset alias response.${field}`);
  }
  const binding = validateAliasBinding(response.alias_binding, requestedAlias);
  if (!RESOLVABLE_ALIAS_BINDING_STATUSES.has(binding.status)) {
    throw new Error('Asset alias binding is not currently resolvable.');
  }
  if (
    requestedAlias === TAIRA_XOR_ALIAS &&
    (response.asset_definition_id !== TAIRA_XOR_ASSET_DEFINITION_ID || binding.status !== 'permanent')
  ) {
    throw new Error('Taira XOR alias resolution does not match its exact permanent asset definition.');
  }
  return response as unknown as AssetAliasResolveResponse;
};

const validateAssetDefinitionResponse = (value: unknown, selector: string) => {
  const response = exactRecord(value, 'Asset definition response');
  requireFields(
    response,
    [
      'alias',
      'balance_scope_policy',
      'confidential_policy',
      'description',
      'id',
      'logo',
      'metadata',
      'mintable',
      'name',
      'owned_by',
      'owning_dataspace',
      'owning_domain',
      'spec',
      'total_quantity'
    ],
    ['alias_binding'],
    'Asset definition response'
  );
  exactString(response.id, 'Asset definition response.id');
  exactString(response.name, 'Asset definition response.name');
  exactString(response.owned_by, 'Asset definition response.owned_by');
  for (const field of ['alias', 'description', 'logo', 'owning_domain'] as const) {
    if (response[field] !== null) exactString(response[field], `Asset definition response.${field}`);
  }
  // Direct dataspace homes are nonzero u64s encoded as decimal text, even above 2^53.
  const dataspace = response.owning_dataspace;
  if (dataspace !== null) {
    if (typeof dataspace !== 'string' || !/^[1-9][0-9]{0,19}$/u.test(dataspace) ||
        BigInt(dataspace) > 0xffff_ffff_ffff_ffffn) {
      throw new Error('Asset definition response.owning_dataspace must be a nonzero u64 decimal string or null.');
    }
    if (response.owning_domain !== null) {
      throw new Error('An asset definition cannot have both an owning domain and an owning dataspace.');
    }
  }
  const spec = exactRecord(response.spec, 'Asset definition response.spec');
  requireFields(spec, ['scale'], [], 'Asset definition response.spec');
  if (
    spec.scale !== null &&
    (!Number.isInteger(spec.scale) || (spec.scale as number) < 0 || (spec.scale as number) > 28)
  ) {
    throw new Error('Asset definition response.spec.scale must be null or an integer from 0 through 28.');
  }
  if (response.balance_scope_policy !== 'Global' && response.balance_scope_policy !== 'DataspaceRestricted') {
    throw new Error('Asset definition response.balance_scope_policy is not current.');
  }
  if (typeof response.total_quantity !== 'string' || !CANONICAL_QUANTITY.test(response.total_quantity)) {
    throw new Error('Asset definition response.total_quantity must be a canonical Quantity string.');
  }
  exactRecord(response.metadata, 'Asset definition response.metadata');
  const confidentialPolicy = exactRecord(
    response.confidential_policy,
    'Asset definition response.confidential_policy'
  );
  requireFields(
    confidentialPolicy,
    ['mode', 'pedersen_params_id', 'pending_transition', 'poseidon_params_id', 'vk_set_hash'],
    [],
    'Asset definition response.confidential_policy'
  );
  if (!['TransparentOnly', 'ShieldedOnly', 'Convertible'].includes(String(confidentialPolicy.mode))) {
    throw new Error('Asset definition response.confidential_policy.mode is not current.');
  }
  if (Object.hasOwn(response, 'alias_binding')) {
    if (typeof response.alias !== 'string') {
      throw new Error('Asset definition alias binding requires an alias.');
    }
    validateAliasBinding(response.alias_binding, response.alias);
  }
  if (selector.includes('#')) {
    if (response.alias !== selector || !Object.hasOwn(response, 'alias_binding')) {
      throw new Error('Asset definition response is not actively bound to the requested alias selector.');
    }
    const binding = validateAliasBinding(response.alias_binding, selector);
    if (!RESOLVABLE_ALIAS_BINDING_STATUSES.has(binding.status)) {
      throw new Error('Asset definition alias binding is not currently resolvable.');
    }
    if (
      selector === TAIRA_XOR_ALIAS &&
      (response.id !== TAIRA_XOR_ASSET_DEFINITION_ID || binding.status !== 'permanent' || spec.scale !== TAIRA_XOR_SCALE)
    ) {
      throw new Error('Taira XOR must resolve to its exact permanent asset definition with scale 9.');
    }
  } else if (response.id !== selector) {
    throw new Error('Torii returned a different asset definition ID than requested.');
  }
  return response as unknown as AssetDefinitionResponse;
};

export interface AssetDefinitionMetadata {
  id: string;
  alias: string | null;
  balanceScopePolicy: AssetDefinitionResponse['balance_scope_policy'];
  scale: number | null;
  name: string;
}

export interface TokenAssetMetadata extends AssetDefinitionMetadata {
  token: string;
}

export const swapBalanceQuantity = (
  assets: readonly AccountAssetItem[],
  authority: string | null,
  definition: AssetDefinitionMetadata
) => {
  // The IVM chooses the execution dataspace for restricted balances, independently of asset ownership.
  const scope = definition.balanceScopePolicy === 'Global' ? 'global' : `dataspace:${SORASWAP_DATASPACE_ID}`;
  return assets.find((row) =>
    row.account_id === authority && row.asset === definition.id && row.scope === scope
  )?.quantity ?? '0';
};

export const requireAssetScale = (metadata: { scale: unknown }, label: string) => {
  if (!Number.isSafeInteger(metadata.scale) || (metadata.scale as number) < 0) {
    throw new Error(
      `${label} does not expose a valid non-negative integer scale on this Torii endpoint.`
    );
  }
  return metadata.scale as number;
};

const fetchAliasResolution = async (baseUrl: string, alias: string): Promise<string> => {
  const resolved = await readBinding(aliasResolutionCache, `${baseUrl}::${alias}`, async () => {
    const response = await fetch(new URL('/v1/assets/aliases/resolve', `${baseUrl}/`).toString(), {
      method: 'POST',
      signal: AbortSignal.timeout?.(15_000),
      redirect: 'error',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ alias })
    });
    requireCompleteRoutedRead(response);

    if (response.status === 404) {
      throw new Error(`Asset alias is not registered on this Torii endpoint: ${alias}`);
    }
    if (!response.ok) {
      const message = await readResponseMessage(response);
      throw new Error(`${response.status} ${response.statusText}: ${message || 'request failed'}`);
    }

    return validateAliasResolveResponse(await response.json(), alias);
  });
  return resolved.asset_definition_id;
};

export const clearAssetAliasCache = () => {
  aliasResolutionCache.clear();
  assetDefinitionCache.clear();
};

export const fetchAssetDefinition = async (
  baseUrl: string,
  selector: string,
  label = 'Asset'
): Promise<AssetDefinitionResponse> => {
  const trimmed = selector.trim();
  if (!trimmed) {
    throw new Error(`${label} is required.`);
  }

  return readBinding(assetDefinitionCache, `${baseUrl}::${trimmed}`, async () => {
    const response = await fetch(
      new URL(`/v1/assets/definitions/${encodeURIComponent(trimmed)}`, `${baseUrl}/`).toString(),
      {
        cache: 'no-store',
        signal: AbortSignal.timeout?.(15_000),
        redirect: 'error',
        headers: {
          Accept: 'application/json'
        }
      }
    );
    requireCompleteRoutedRead(response);

    if (response.status === 404) {
      throw new Error(`${label} is not registered on this Torii endpoint: ${trimmed}`);
    }
    if (!response.ok) {
      const message = await readResponseMessage(response);
      throw new Error(`${response.status} ${response.statusText}: ${message || 'request failed'}`);
    }

    return validateAssetDefinitionResponse(await response.json(), trimmed);
  });
};

export const resolveAssetDefinitionMetadata = async (
  baseUrl: string,
  selector: string,
  label = 'Asset'
): Promise<AssetDefinitionMetadata> => {
  const definition = await fetchAssetDefinition(baseUrl, selector, label);
  return {
    id: definition.id,
    alias: definition.alias,
    balanceScopePolicy: definition.balance_scope_policy,
    scale: definition.spec.scale,
    name: definition.name
  };
};

export const normalizeAssetDefinitionInput = async (
  baseUrl: string,
  value: string,
  label = 'Asset'
) => {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${label} is required.`);
  }
  if (!trimmed.includes('#')) {
    return trimmed;
  }
  return fetchAliasResolution(baseUrl, trimmed);
};

export const resolveTokenAssetDefinitionId = async (
  baseUrl: string,
  token: string
) => {
  const alias = TOKEN_ASSET_ALIASES[token as keyof typeof TOKEN_ASSET_ALIASES];
  if (!alias) {
    throw new Error(`No deployable asset alias is configured for ${token}.`);
  }
  return normalizeAssetDefinitionInput(baseUrl, alias, `${token} asset`);
};

export const resolveTokenAssetMetadata = async (
  baseUrl: string,
  token: string
): Promise<TokenAssetMetadata> => {
  const alias = TOKEN_ASSET_ALIASES[token as keyof typeof TOKEN_ASSET_ALIASES];
  if (!alias) {
    throw new Error(`No deployable asset alias is configured for ${token}.`);
  }

  const definition = await resolveAssetDefinitionMetadata(baseUrl, alias, `${token} asset`);
  return { ...definition, token };
};
