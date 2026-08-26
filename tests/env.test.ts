import { describe, expect, test } from 'vitest';
import {
  SORASWAP_DATASPACE_ALIAS,
  SORASWAP_DATASPACE_ID,
  normalizeRuntimeConfig,
  resolveRuntimePreset
} from '@/services/env';

describe('runtime config helpers', () => {
  test('normalizeRuntimeConfig trims urls and restores sane defaults', () => {
    const config = normalizeRuntimeConfig({
      toriiUrl: 'https://taira.sora.org///',
      connectAppName: '  SoraSwap  ',
      connectAppUrl: ' https://app.example/ipfs/soraswap ',
      refreshMs: 0
    });

    expect(config).toMatchObject({
      toriiUrl: 'https://taira.sora.org',
      connectAppName: 'SoraSwap',
      connectAppUrl: 'https://app.example/ipfs/soraswap'
    });
    expect(config.refreshMs).toBeGreaterThan(0);
  });

  test('resolveRuntimePreset detects the built-in TAIRA and local presets', () => {
    expect(
      resolveRuntimePreset({
        toriiUrl: 'https://taira.sora.org/'
      })?.id
    ).toBe('taira');

    expect(
      resolveRuntimePreset({
        toriiUrl: 'http://127.0.0.1:8080/'
      })?.id
    ).toBe('local');
  });

  test('keeps the canonical dataspace alias distinct from its numeric id', () => {
    expect(SORASWAP_DATASPACE_ALIAS).toBe('universal');
    expect(SORASWAP_DATASPACE_ID).toBe('0');
    expect(SORASWAP_DATASPACE_ALIAS).not.toBe(SORASWAP_DATASPACE_ID);
  });
});
