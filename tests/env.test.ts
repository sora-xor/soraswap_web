import { describe, expect, test } from 'vitest';
import {
  LOCAL_NETWORK_ID,
  TAIRA_DATASPACE_ALIAS,
  TAIRA_DATASPACE_ID,
  TAIRA_NETWORK_ID,
  normalizeRuntimeConfig,
  resolveRuntimePreset
} from '@/services/env';

describe('runtime config helpers', () => {
  test('normalizeRuntimeConfig trims urls and restores sane defaults', () => {
    const config = normalizeRuntimeConfig({
      toriiUrl: 'https://taira.sora.org///',
      dataspaceAlias: '  soraswap  ',
      dataspaceId: ' 7 ',
      connectNetworkId: ` ${TAIRA_NETWORK_ID} `,
      connectAppName: '  SoraSwap  ',
      connectAppUrl: ' https://app.example/ipfs/soraswap ',
      refreshMs: 0
    });

    expect(config).toMatchObject({
      toriiUrl: 'https://taira.sora.org',
      dataspaceAlias: 'soraswap',
      dataspaceId: '7',
      connectNetworkId: TAIRA_NETWORK_ID,
      connectAppName: 'SoraSwap',
      connectAppUrl: 'https://app.example/ipfs/soraswap'
    });
    expect(config.refreshMs).toBeGreaterThan(0);
  });

  test('resolveRuntimePreset detects the built-in TAIRA and local presets', () => {
    expect(
      resolveRuntimePreset({
        toriiUrl: 'https://taira.sora.org/',
        dataspaceAlias: TAIRA_DATASPACE_ALIAS,
        dataspaceId: TAIRA_DATASPACE_ID,
        connectNetworkId: TAIRA_NETWORK_ID
      })?.id
    ).toBe('taira');

    expect(
      resolveRuntimePreset({
        toriiUrl: 'http://127.0.0.1:8080/',
        dataspaceAlias: TAIRA_DATASPACE_ALIAS,
        dataspaceId: TAIRA_DATASPACE_ID,
        connectNetworkId: LOCAL_NETWORK_ID
      })?.id
    ).toBe('local');
  });

  test('normalizeRuntimeConfig rejects non-canonical numeric dataspace ids', () => {
    expect(normalizeRuntimeConfig({ dataspaceId: '00' }).dataspaceId).toBe(TAIRA_DATASPACE_ID);
  });
});
