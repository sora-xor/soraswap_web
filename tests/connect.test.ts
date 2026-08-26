import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  buildConnectTokenProtocol,
  buildConnectWebSocketUrl,
  createConnectPreview,
  registerConnectSession,
  resolveConnectLaunchUri,
  SORASWAP_CONNECT_PERMISSIONS,
  shouldAllowInsecureConnectWebSocket,
  toBase64Url
} from '@/services/connect';
import { TAIRA_NETWORK_ID } from '@/services/env';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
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

  test('creates an SDK preview bound to the exact NetworkId', () => {
    const preview = createConnectPreview(TAIRA_NETWORK_ID, 'https://taira.sora.org');

    expect(preview.networkId.toString()).toBe(TAIRA_NETWORK_ID);
    expect(preview.sidBase64Url).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(preview.sidBytes).toHaveLength(32);
    expect(preview.nonce).toHaveLength(16);
    expect(preview.appKeyPair.privateKey).toHaveLength(32);
    expect(preview.appKeyPair.publicKey).toHaveLength(32);
    expect(preview.walletUri).toContain(`sid=${preview.sidBase64Url}`);
    expect(preview.walletUri).toContain('network_id=hash%3A');
    expect(preview.wsUrl).toBe(
      `wss://taira.sora.org/v1/connect/ws?sid=${preview.sidBase64Url}&role=app`
    );
  });

  test('registers the complete canonical preview identity', async () => {
    const preview = createConnectPreview(TAIRA_NETWORK_ID, 'https://taira.sora.org');
    const tokens = {
      app: 'a'.repeat(43),
      wallet: 'b'.repeat(43),
      management: 'c'.repeat(43),
      relay: 'd'.repeat(43)
    };
    const connectUri = (role: 'app' | 'wallet', token: string) => {
      const params = new URLSearchParams({
        sid: preview.sidBase64Url,
        network_id: preview.networkId.toString(),
        app_pk: toBase64Url(preview.appKeyPair.publicKey),
        nonce: toBase64Url(preview.nonce),
        node: 'https://taira.sora.org',
        v: '1',
        role,
        token,
        relay: tokens.relay
      });
      return `iroha://connect?${params}`;
    };
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          sid: preview.sidBase64Url,
          network_id: preview.networkId.toString(),
          app_pk: toBase64Url(preview.appKeyPair.publicKey),
          nonce: toBase64Url(preview.nonce),
          wallet_uri: connectUri('wallet', tokens.wallet),
          app_uri: connectUri('app', tokens.app),
          token_app: tokens.app,
          token_wallet: tokens.wallet,
          token_management: tokens.management,
          token_relay: tokens.relay
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    globalThis.fetch = fetchMock;

    const response = await registerConnectSession(
      'https://taira.sora.org',
      preview,
      'https://taira.sora.org'
    );

    const request = fetchMock.mock.calls[0];
    expect(request?.[0]?.toString()).toBe('https://taira.sora.org/v1/connect/session');
    expect(JSON.parse(String(request?.[1]?.body))).toEqual({
      sid: preview.sidBase64Url,
      network_id: TAIRA_NETWORK_ID,
      app_pk: toBase64Url(preview.appKeyPair.publicKey),
      nonce: toBase64Url(preview.nonce),
      node: 'https://taira.sora.org'
    });
    expect(response.token_app).toBe(tokens.app);
  });

  test('prefers canonical session deeplinks', () => {
    expect(
      resolveConnectLaunchUri(
        'wallet',
        { walletUri: 'iroha://connect?sid=preview', appUri: 'iroha://connect?sid=preview-app' },
        { wallet_uri: 'iroha://connect?sid=session', app_uri: 'iroha://connect?sid=session-app' }
      )
    ).toBe('iroha://connect?sid=session');
  });

  test('encodes websocket protocol tokens for browser sockets', () => {
    expect(buildConnectTokenProtocol('token-app')).toBe('iroha-connect.token.v1.dG9rZW4tYXBw');
  });

  test('requests only transaction signing and canonical Torii raw signing', () => {
    expect(SORASWAP_CONNECT_PERMISSIONS).toEqual({
      methods: ['sign_transaction', 'sign_raw'],
      resources: ['iroha:torii:canonical-request:v1']
    });
  });
});
