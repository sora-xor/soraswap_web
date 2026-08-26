import type { AppRuntimeConfig, RuntimePreset } from '@/types';

export const TAIRA_NETWORK_ID =
  'hash:82531CE8EAE8BFF6BEECA4698BFD13A3BC8BEC5F0EE0D23D428C97FC17AB0F3B#3E94';
export const LOCAL_NETWORK_ID =
  'hash:32C903E5B3497E34C2B844EBFE8A39C19E6CF8F95D44C1FFB8BA9DCB42F91149#A2F0';
export const TAIRA_DATASPACE_ALIAS = 'universal';
export const TAIRA_DATASPACE_ID = '0';

const parsePositiveInt = (value: string | number | undefined, fallback: number) => {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const parseDataspaceId = (value: string | undefined, fallback: string) => {
  const candidate = String(value ?? '').trim();
  return /^(?:0|[1-9][0-9]*)$/u.test(candidate) ? candidate : fallback;
};

export const trimTrailingSlash = (value: string) => value.replace(/\/+$/, '');

const fallbackAppUrl = () => {
  if (typeof window === 'undefined') return '';
  return `${window.location.origin}${window.location.pathname}`;
};

export const DEFAULT_RUNTIME_CONFIG = (): AppRuntimeConfig => ({
  toriiUrl: trimTrailingSlash(import.meta.env.VITE_TORII_URL || 'https://taira.sora.org'),
  dataspaceAlias: (
    import.meta.env.VITE_SORASWAP_DATASPACE_ALIAS || TAIRA_DATASPACE_ALIAS
  ).trim(),
  dataspaceId: parseDataspaceId(import.meta.env.VITE_SORASWAP_DATASPACE_ID, TAIRA_DATASPACE_ID),
  connectNetworkId: (import.meta.env.VITE_CONNECT_NETWORK_ID || TAIRA_NETWORK_ID).trim(),
  connectAppName: (import.meta.env.VITE_CONNECT_APP_NAME || 'SoraSwap').trim(),
  connectAppUrl: (import.meta.env.VITE_CONNECT_APP_URL || fallbackAppUrl()).trim(),
  refreshMs: parsePositiveInt(import.meta.env.VITE_REFRESH_MS, 15000)
});

export const normalizeRuntimeConfig = (
  input: Partial<AppRuntimeConfig> | null | undefined
): AppRuntimeConfig => {
  const defaults = DEFAULT_RUNTIME_CONFIG();
  return {
    toriiUrl: trimTrailingSlash((input?.toriiUrl || defaults.toriiUrl).trim()) || defaults.toriiUrl,
    dataspaceAlias:
      (input?.dataspaceAlias || defaults.dataspaceAlias).trim() || defaults.dataspaceAlias,
    dataspaceId: parseDataspaceId(input?.dataspaceId, defaults.dataspaceId),
    connectNetworkId:
      (input?.connectNetworkId || defaults.connectNetworkId).trim() || defaults.connectNetworkId,
    connectAppName: (input?.connectAppName || defaults.connectAppName).trim() || defaults.connectAppName,
    connectAppUrl: (input?.connectAppUrl || defaults.connectAppUrl).trim() || defaults.connectAppUrl,
    refreshMs: parsePositiveInt(input?.refreshMs, defaults.refreshMs)
  };
};

export const RUNTIME_PRESETS: RuntimePreset[] = [
  {
    id: 'taira',
    label: 'TAIRA testnet',
    description: 'Public Sora Nexus testnet endpoint.',
    config: {
      toriiUrl: 'https://taira.sora.org',
      dataspaceAlias: TAIRA_DATASPACE_ALIAS,
      dataspaceId: TAIRA_DATASPACE_ID,
      connectNetworkId: TAIRA_NETWORK_ID
    }
  },
  {
    id: 'local',
    label: 'Local sibling stack',
    description: 'Sibling ../soraswap localnet on http://127.0.0.1:8080.',
    config: {
      toriiUrl: 'http://127.0.0.1:8080',
      dataspaceAlias: TAIRA_DATASPACE_ALIAS,
      dataspaceId: TAIRA_DATASPACE_ID,
      connectNetworkId: LOCAL_NETWORK_ID
    }
  }
];

export const resolveRuntimePreset = (
  config: Pick<
    AppRuntimeConfig,
    'toriiUrl' | 'dataspaceAlias' | 'dataspaceId' | 'connectNetworkId'
  >
) =>
  RUNTIME_PRESETS.find(
    (preset) =>
      preset.config.toriiUrl === trimTrailingSlash(config.toriiUrl) &&
      preset.config.dataspaceAlias === config.dataspaceAlias &&
      preset.config.dataspaceId === config.dataspaceId &&
      preset.config.connectNetworkId === config.connectNetworkId
  ) || null;

export const STORAGE_KEYS = {
  theme: 'soraswap.theme',
  watchAccount: 'soraswap.watch-account',
  runtimeConfig: 'soraswap.runtime-config.v4',
  bridgeLookups: 'soraswap.bridge-lookups.v2'
} as const;
