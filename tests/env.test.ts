import { afterEach, describe, expect, test, vi } from 'vitest';
import { connectNetworkForRuntime, connectNodeForRuntime, DEFAULT_RUNTIME_CONFIG, normalizeRuntimeConfig, resolveRuntimePreset, TAIRA_CONNECT_NETWORK } from '@/services/env';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('runtime config helpers', () => {
  test('normalizeRuntimeConfig trims urls and restores sane defaults', () => {
    const config = normalizeRuntimeConfig({
      toriiUrl: 'https://taira.sora.org///',
      dataspace: '  soraswap  ',
      connectNetworkId: ' hash:example#checksum ',
      connectAppName: '  SoraSwap  ',
      connectAppUrl: ' https://app.example/ipfs/soraswap ',
      refreshMs: 0
    });

    expect(config).toMatchObject({
      toriiUrl: 'https://taira.sora.org',
      dataspace: 'soraswap',
      connectNetworkId: 'hash:example#checksum',
      connectAppName: 'SoraSwap',
      connectAppUrl: 'https://app.example/ipfs/soraswap'
    });
    expect(config.refreshMs).toBeGreaterThan(0);
  });

  test('resolveRuntimePreset detects the built-in TAIRA and local presets', () => {
    expect(
      resolveRuntimePreset({
        toriiUrl: 'https://taira.sora.org/',
        dataspace: 'universal',
        connectNetworkId: ''
      })?.id
    ).toBe('taira');

    expect(
      resolveRuntimePreset({
        toriiUrl: 'http://127.0.0.1:8080/',
        dataspace: 'universal',
        connectNetworkId: ''
      })?.id
    ).toBe('local');
  });

  test('uses the same-origin Torii proxy on the public test host', () => {
    vi.stubGlobal('window', {
      location: {
        protocol: 'https:',
        hostname: 'test.soraswap.org',
        host: 'test.soraswap.org',
        origin: 'https://test.soraswap.org',
        pathname: '/'
      }
    });

    const readEndpoint = DEFAULT_RUNTIME_CONFIG().toriiUrl;
    expect(readEndpoint).toBe('https://test.soraswap.org');
    expect(connectNodeForRuntime(readEndpoint)).toBe('https://taira.sora.org');
    expect(connectNetworkForRuntime(readEndpoint, 'stale')).toBe(TAIRA_CONNECT_NETWORK);
    expect(connectNetworkForRuntime('https://taira.sora.org', '')).toBe(TAIRA_CONNECT_NETWORK);
    expect(connectNodeForRuntime('https://other.example')).toBe('https://other.example');
    expect(connectNetworkForRuntime('https://other.example', 'other-pin')).toBe('other-pin');
    expect(
      normalizeRuntimeConfig({
        toriiUrl: 'https://taira.sora.org///',
        dataspace: 'universal',
        connectNetworkId: ''
      }).toriiUrl
    ).toBe('https://test.soraswap.org');
    expect(
      resolveRuntimePreset({
        toriiUrl: 'https://test.soraswap.org',
        dataspace: 'universal',
        connectNetworkId: ''
      })?.id
    ).toBe('taira');
  });

  test('preserves explicit non-Taira Torii endpoints on the public test host', () => {
    vi.stubGlobal('window', {
      location: {
        protocol: 'https:',
        hostname: 'test.soraswap.org',
        host: 'test.soraswap.org',
        origin: 'https://test.soraswap.org',
        pathname: '/'
      }
    });

    expect(normalizeRuntimeConfig({ toriiUrl: 'https://taira-validator-1.sora.org///' }).toriiUrl).toBe(
      'https://taira-validator-1.sora.org'
    );
  });
});
