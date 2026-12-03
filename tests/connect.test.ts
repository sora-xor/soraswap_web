import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  SORASWAP_CONNECT_PERMISSIONS,
  createRegisteredConnectSession,
  resolveWalletConnectLaunchUri,
  shouldAllowInsecureConnectWebSocket,
} from '@/services/connect';

const originalFetch = globalThis.fetch;
const NETWORK_ID = 'hash:4978D0BD15FC32B834672B27BBD8A03653B1DF060A1EEE7E9374D29AF3886D91#6774';

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('connect helpers', () => {
  test('only allows insecure connect sockets for loopback dev endpoints', () => {
    expect(shouldAllowInsecureConnectWebSocket('http://127.0.0.1:8080')).toBe(true);
    expect(shouldAllowInsecureConnectWebSocket('http://localhost:8080')).toBe(true);
    expect(shouldAllowInsecureConnectWebSocket('http://[::1]:8080')).toBe(true);
    expect(shouldAllowInsecureConnectWebSocket('https://taira.sora.org')).toBe(false);
    expect(shouldAllowInsecureConnectWebSocket('http://torii.example')).toBe(false);
  });

  test('registers one exact-network session without exposing app credentials to UI state', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (_input, init) => {
      const request = JSON.parse(String(init?.body)) as Record<string, string>;
      const tokenApp = 'a'.repeat(43);
      const tokenWallet = 'b'.repeat(43);
      const tokenManagement = 'c'.repeat(43);
      const tokenRelay = 'd'.repeat(43);
      const uri = (role: 'app' | 'wallet', token: string) => {
        const params = new URLSearchParams({
          sid: request.sid,
          network_id: request.network_id,
          app_pk: request.app_pk,
          nonce: request.nonce,
          node: request.node,
          v: '1',
          role,
          token,
          relay: tokenRelay,
        });
        return `iroha://connect?${params.toString()}`;
      };
      return new Response(JSON.stringify({
        sid: request.sid,
        network_id: request.network_id,
        app_pk: request.app_pk,
        nonce: request.nonce,
        wallet_uri: uri('wallet', tokenWallet),
        app_uri: uri('app', tokenApp),
        token_app: tokenApp,
        token_wallet: tokenWallet,
        token_management: tokenManagement,
        token_relay: tokenRelay,
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    globalThis.fetch = fetchMock;

    const registered = await createRegisteredConnectSession('https://taira.sora.org', NETWORK_ID);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]?.toString()).toBe('https://taira.sora.org/v1/connect/session');
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body).toMatchObject({
      network_id: NETWORK_ID,
      node: 'https://taira.sora.org',
    });
    expect(body.sid).toBe(registered.preview.sid);
    expect(body.app_pk).toBe(registered.sdkResponse.app_pk);
    expect(registered.preview.publicKeyHex).toHaveLength(64);
    expect(registered.preview.walletUri).toContain(`sid=${registered.preview.sid}`);
    expect(registered.preview.wsUrl).toBe(
      `wss://taira.sora.org/v1/connect/ws?sid=${registered.preview.sid}&role=app`
    );
    expect(registered.preview).not.toHaveProperty('privateKeyHex');
    expect(registered.response).toEqual({
      sid: registered.preview.sid,
      wallet_uri: expect.stringContaining('role=wallet')
    });
    expect(registered.response).not.toHaveProperty('token_app');
    expect(registered.response).not.toHaveProperty('token_management');
    expect(registered.sdkResponse.token_app).toBe('a'.repeat(43));
  });

  test('rejects retired UUID chain identifiers', async () => {
    await expect(
      createRegisteredConnectSession(
        'https://taira.sora.org',
        '809574f5-fee7-5e69-bfcf-52451e42d50f'
      )
    ).rejects.toThrow(/NetworkId/i);
  });

  test('resolves the wallet launch URI from the registered session', () => {
    expect(
      resolveWalletConnectLaunchUri(
        {
          walletUri: 'iroha://connect?sid=preview'
        },
        {
          wallet_uri: 'iroha://connect?sid=session&role=wallet&token=wallet-token'
        }
      )
    ).toBe('fearless://connect?sid=session&role=wallet&token=wallet-token');
  });

  test.each([
    'http://public.example',
    'https://alice@example.org',
    'https://example.org/prefix',
    'https://example.org/?query=true',
    'https://example.org/#fragment'
  ])('rejects an unsafe or ambiguous pairing endpoint before registration: %s', async (endpoint) => {
    globalThis.fetch = vi.fn();
    await expect(createRegisteredConnectSession(endpoint, NETWORK_ID)).rejects.toThrow();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test('requests only transaction signing and exact canonical Torii signing', () => {
    expect(SORASWAP_CONNECT_PERMISSIONS).toEqual({
      methods: ['sign_transaction', 'sign_raw'],
      events: [],
      resources: ['iroha:torii:canonical-request:v1']
    });
  });
});
