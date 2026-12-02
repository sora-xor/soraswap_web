import type { AppRuntimeConfig, RuntimePreset } from '@/types';

export const TAIRA_TORII_URL = 'https://taira.sora.org';
export const TAIRA_CONNECT_NETWORK = 'hash:4978D0BD15FC32B834672B27BBD8A03653B1DF060A1EEE7E9374D29AF3886D91#6774';
const canonicalTorii = (url: string) => url === 'https://test.soraswap.org' ? TAIRA_TORII_URL : url;

export const SORASWAP_DATASPACE_ALIAS = 'universal' as const;
export const SORASWAP_DATASPACE_ID = '0' as const;

const parsePositiveInt = (value: string | number | undefined, fallback: number) => {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export const trimTrailingSlash = (value: string) => value.replace(/\/+$/, '');

const fallbackAppUrl = () => {
  if (typeof window === 'undefined') return '';
  return `${window.location.origin}${window.location.pathname}`;
};

export const DEFAULT_RUNTIME_CONFIG = (): AppRuntimeConfig => ({
  toriiUrl: trimTrailingSlash(import.meta.env.VITE_TORII_URL || 'https://taira.sora.org'),
  connectAppName: (import.meta.env.VITE_CONNECT_APP_NAME || 'SoraSwap').trim(),
  connectAppUrl: (import.meta.env.VITE_CONNECT_APP_URL || fallbackAppUrl()).trim(),
  refreshMs: parsePositiveInt(import.meta.env.VITE_REFRESH_MS, 15000)
});

export const normalizeRuntimeConfig = (
  input: Partial<AppRuntimeConfig> | null | undefined
): AppRuntimeConfig => {
  const defaults = DEFAULT_RUNTIME_CONFIG();
  return {
    toriiUrl: canonicalTorii(trimTrailingSlash((input?.toriiUrl || defaults.toriiUrl).trim())) || defaults.toriiUrl,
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
      toriiUrl: 'https://taira.sora.org'
    }
  },
  {
    id: 'local',
    label: 'Local sibling stack',
    description: 'Sibling ../soraswap localnet on http://127.0.0.1:8080.',
    config: {
      toriiUrl: 'http://127.0.0.1:8080'
    }
  }
];

export const resolveRuntimePreset = (
  config: Pick<AppRuntimeConfig, 'toriiUrl'>
) =>
  RUNTIME_PRESETS.find(
    (preset) => preset.config.toriiUrl === trimTrailingSlash(config.toriiUrl)
  ) || null;

export const STORAGE_KEYS = {
  theme: 'soraswap.theme',
  watchAccount: 'soraswap.watch-account',
  runtimeConfig: 'soraswap.runtime-config.v5',
  bridgeLookups: 'soraswap.bridge-lookups.v2'
} as const;
