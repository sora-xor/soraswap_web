import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  buildConnectTokenProtocol,
  buildConnectWebSocketUrl,
  createConnectPreview,
  registerConnectSession,
  openConnectAppSession,
  toSdkConnectPreview,
  resolveConnectLaunchUri,
  shouldAllowInsecureConnectWebSocket,
  toBase64Url,
} from '@/services/connect';

import { capabilities, genesis, jsonResponse, makePreview, makeResponse, NETWORK_ID, TORII_URL } from './fixtures/connect';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('connect helpers', () => {
  test('encodes base64url without padding', () => {
    expect(toBase64Url(new Uint8Array([255, 0, 254]))).toBe('_wD-');
  });

  test('builds websocket urls from torii base urls', () => {
    expect(buildConnectWebSocketUrl('https://taira.sora.org', 'sid123', 'app')).toBe(
      'wss://taira.sora.org/v1/connect/ws?sid=sid123&role=app'
    );
  });

  test('only allows insecure connect sockets for loopback dev endpoints', () => {
    expect(shouldAllowInsecureConnectWebSocket('http://127.0.0.1:8080')).toBe(true);
    expect(shouldAllowInsecureConnectWebSocket('http://localhost:8080')).toBe(true);
    expect(shouldAllowInsecureConnectWebSocket('http://[::1]:8080')).toBe(true);
    expect(shouldAllowInsecureConnectWebSocket('https://taira.sora.org')).toBe(false);
    expect(shouldAllowInsecureConnectWebSocket('http://torii.example')).toBe(false);
  });

  test('discovers the exact network identity and maps the canonical preview', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(capabilities))
      .mockResolvedValueOnce(jsonResponse(genesis));
    globalThis.fetch = fetchMock;
    const preview = await createConnectPreview(TORII_URL, NETWORK_ID);

    expect(fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      '/v1/accounts/capabilities', '/v1/explorer/blocks/1'
    ]);
    expect(preview.networkId).toBe(NETWORK_ID);
    expect(preview.sid).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(preview.sidBytesHex).toHaveLength(64);
    expect(preview.nonceHex).toHaveLength(32);
    expect(preview.privateKeyHex).toHaveLength(64);
    expect(preview.publicKeyHex).toHaveLength(64);
    expect(new URL(preview.walletUri).searchParams.get('network_id')).toBe(NETWORK_ID);
    expect(preview.wsUrl).toBe(`wss://taira.sora.org/v1/connect/ws?sid=${preview.sid}&role=app`);
    expect(toSdkConnectPreview(preview).sidBase64Url).toBe(preview.sid);
  });

  test.each([
    'http://127.0.0.1:8080',
    'https://user:password@torii.example',
    'https://torii.example?query=value',
    'https://torii.example#fragment'
  ])('rejects unsupported native inspection endpoints before pairing: %s', async (endpoint) => {
    globalThis.fetch = vi.fn<typeof fetch>();
    const preview = makePreview();
    await expect(createConnectPreview(endpoint)).rejects.toThrow('requires an HTTPS Torii');
    await expect(registerConnectSession(endpoint, preview)).rejects.toThrow('requires an HTTPS Torii');
    expect(() => openConnectAppSession(endpoint, preview, makeResponse(preview), {
      name: 'SoraSwap', url: null
    })).toThrow('requires an HTTPS Torii');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test.each([
    { ...genesis, hash: 'hash:invalid' },
    { ...genesis, height: 2 },
    { ...genesis, prev_block_hash: NETWORK_ID },
    null
  ])('rejects missing or inconsistent genesis identity %#', async (block) => {
    globalThis.fetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(capabilities))
      .mockResolvedValueOnce(jsonResponse(block));
    await expect(createConnectPreview(TORII_URL)).rejects.toThrow('network identity');
  });

  test('rejects an endpoint that differs from an explicit network pin', async () => {
    const { NetworkId } = await import('@iroha/iroha-js/connect-browser');
    const different = NetworkId.fromBytes(new Uint8Array(32).fill(0xa5)).toString();
    globalThis.fetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(capabilities))
      .mockResolvedValueOnce(jsonResponse(genesis));
    await expect(createConnectPreview(TORII_URL, different)).rejects.toThrow('network pin');
  });

  test('rejects a chain label as a network pin before fetching', async () => {
    globalThis.fetch = vi.fn<typeof fetch>();
    await expect(createConnectPreview(TORII_URL, '809574f5-fee7-5e69-bfcf-52451e42d50f')).rejects.toThrow('NetworkId');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test('registers the full session identity and preserves management and relay tokens', async () => {
    const preview = makePreview();
    const expected = makeResponse(preview);
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(expected));
    globalThis.fetch = fetchMock;
    const response = await registerConnectSession(TORII_URL, preview);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]?.toString()).toBe(`${TORII_URL}/v1/connect/session`);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      sid: preview.sid, network_id: NETWORK_ID,
      app_pk: expected.app_pk, nonce: expected.nonce, node: TORII_URL
    });
    expect(response).toEqual(expected);
  });

  test.each(['sid', 'network_id', 'app_pk', 'nonce', 'token_relay'] as const)(
    'rejects a substituted or malformed registration %s', async (field) => {
      const preview = makePreview();
      globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
        ...makeResponse(preview), [field]: 'substituted'
      }));
      await expect(registerConnectSession(TORII_URL, preview)).rejects.toThrow();
    }
  );

  test('rejects a substituted launch URI and a mutated preview', async () => {
    const preview = makePreview();
    const response = makeResponse(preview);
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      ...response, wallet_uri: response.wallet_uri.replace('role=wallet', 'role=app')
    }));
    await expect(registerConnectSession(TORII_URL, preview)).rejects.toThrow();
    expect(() => toSdkConnectPreview({ ...preview, sid: 'other-session' })).toThrow('identity has changed');
    expect(() => openConnectAppSession(TORII_URL, preview, { ...response, sid: 'other-session' }, {
      name: 'SoraSwap', url: null
    })).toThrow('does not match');
  });

  test('prefers canonical session deeplinks over preview deeplinks', () => {
    expect(
      resolveConnectLaunchUri(
        'wallet',
        {
          walletUri: 'iroha://connect?sid=preview',
          appUri: 'iroha://connect/app?sid=preview',
        },
        {
          wallet_uri: 'iroha://connect?sid=session&role=wallet&token=wallet-token',
          app_uri: 'iroha://connect?sid=session&role=app&token=app-token',
        }
      )
    ).toBe('fearless://connect?sid=session&role=wallet&token=wallet-token');

    expect(
      resolveConnectLaunchUri(
        'app',
        {
          walletUri: 'iroha://connect?sid=preview',
          appUri: 'iroha://connect/app?sid=preview',
        },
        {
          wallet_uri: 'iroha://connect?sid=session&role=wallet&token=wallet-token',
          app_uri: 'iroha://connect?sid=session&role=app&token=app-token',
        }
      )
    ).toBe('iroha://connect?sid=session&role=app&token=app-token');
  });

  test('falls back to preview deeplinks when the session response does not provide them', () => {
    expect(
      resolveConnectLaunchUri(
        'wallet',
        {
          walletUri: 'iroha://connect?sid=preview',
          appUri: 'iroha://connect/app?sid=preview',
        },
        null
      )
    ).toBe('iroha://connect?sid=preview');
  });

  test('encodes websocket protocol tokens for browser sockets', () => {
    expect(buildConnectTokenProtocol('token-app')).toBe('iroha-connect.token.v1.dG9rZW4tYXBw');
  });
});
