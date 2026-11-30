import type { AppRuntimeConfig, RuntimePreset } from '@/types';

const DEFAULT_RUNTIME_DATASPACE = 'universal';
const TAIRA_TORII_URL = 'https://taira.sora.org';
const PUBLIC_TESTNET_HOST = 'test.soraswap.org';
export const TAIRA_CONNECT_NETWORK = 'hash:4978D0BD15FC32B834672B27BBD8A03653B1DF060A1EEE7E9374D29AF3886D91#6774';

export const connectNodeForRuntime = (runtime: string) =>
  runtime === 'https://test.soraswap.org' ? TAIRA_TORII_URL : runtime;

export const connectNetworkForRuntime = (runtime: string, configured: string) =>
  connectNodeForRuntime(runtime) === TAIRA_TORII_URL ? TAIRA_CONNECT_NETWORK : configured;

const parsePositiveInt = (value: string | number | undefined, fallback: number) => {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export const trimTrailingSlash = (value: string) => value.replace(/\/+$/, '');

const publicTestnetToriiProxyUrl = () => {
  if (typeof window === 'undefined') return null;
  const location = window.location;
  if (location.protocol !== 'https:' || location.hostname.toLowerCase() !== PUBLIC_TESTNET_HOST) {
    return null;
  }
  return `${location.protocol}//${location.host}`;
};

const normalizeToriiUrl = (value: string) => {
  const normalized = trimTrailingSlash(value.trim());
  const proxyUrl = publicTestnetToriiProxyUrl();
  if (proxyUrl && (!normalized || normalized === TAIRA_TORII_URL)) {
    return proxyUrl;
  }
  return normalized;
};

const fallbackAppUrl = () => {
  if (typeof window === 'undefined') return '';
  return `${window.location.origin}${window.location.pathname}`;
};

export const DEFAULT_RUNTIME_CONFIG = (): AppRuntimeConfig => ({
  toriiUrl: normalizeToriiUrl(import.meta.env.VITE_TORII_URL || TAIRA_TORII_URL) || TAIRA_TORII_URL,
  dataspace: (import.meta.env.VITE_SORASWAP_DATASPACE || DEFAULT_RUNTIME_DATASPACE).trim(),
  connectNetworkId: (import.meta.env.VITE_CONNECT_NETWORK_ID || '').trim(),
  connectAppName: (import.meta.env.VITE_CONNECT_APP_NAME || 'SoraSwap').trim(),
  connectAppUrl: (import.meta.env.VITE_CONNECT_APP_URL || fallbackAppUrl()).trim(),
  refreshMs: parsePositiveInt(import.meta.env.VITE_REFRESH_MS, 15000)
});

export const normalizeRuntimeConfig = (
  input: Partial<AppRuntimeConfig> | null | undefined
): AppRuntimeConfig => {
  const defaults = DEFAULT_RUNTIME_CONFIG();
  return {
    toriiUrl: normalizeToriiUrl(input?.toriiUrl || defaults.toriiUrl) || defaults.toriiUrl,
    dataspace: (input?.dataspace || defaults.dataspace).trim() || defaults.dataspace,
    connectNetworkId: (input?.connectNetworkId ?? defaults.connectNetworkId).trim(),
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
      toriiUrl: TAIRA_TORII_URL,
      dataspace: DEFAULT_RUNTIME_DATASPACE,
      connectNetworkId: ''
    }
  },
  {
    id: 'local',
    label: 'Local sibling stack',
    description: 'Sibling ../soraswap localnet on http://127.0.0.1:8080.',
    config: {
      toriiUrl: 'http://127.0.0.1:8080',
      dataspace: DEFAULT_RUNTIME_DATASPACE,
      connectNetworkId: ''
    }
  }
];

export const resolveRuntimePreset = (config: Pick<AppRuntimeConfig, 'toriiUrl' | 'dataspace' | 'connectNetworkId'>) =>
  RUNTIME_PRESETS.find(
    (preset) =>
      normalizeToriiUrl(preset.config.toriiUrl) === normalizeToriiUrl(config.toriiUrl) &&
      preset.config.dataspace === config.dataspace &&
      preset.config.connectNetworkId === config.connectNetworkId
  ) || null;

export const STORAGE_KEYS = {
  theme: 'soraswap.theme',
  watchAccount: 'soraswap.watch-account',
  authorityPublicKey: 'soraswap.authority-public-key',
  runtimeConfig: 'soraswap.runtime-config.v2',
  bridgeLookups: 'soraswap.bridge-lookups.v1',
  bridgeDestinations: 'soraswap.bridge-destinations.v1'
} as const;
