import { buildCanonicalJsonRequest } from '@iroha/iroha-js/canonical-request';
import { browserTransactionPayloadHashHex } from '@iroha/iroha-js/browser';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { effectScope, ref } from 'vue';
import {
  createConnectSessionPreview,
  NetworkId,
  type BrowserConnectApproval,
  type BrowserConnectAppSession
} from '@iroha/iroha-js/connect-browser';
import { useLiveConnectSession } from '@/composables/useLiveConnectSession';
import {
  createConnectAppSession,
  createConnectCanonicalRequestAuth,
  retireConnectSession,
  TORII_CANONICAL_REQUEST_DOMAIN_TAG,
  type RegisteredConnectSession
} from '@/services/connect';
import { permissionBytes } from './fixtures/connect';

vi.mock('@iroha/iroha-js/canonical-request', { spy: true });

vi.mock('@/services/connect', async (original) => ({
  ...(await original<typeof import('@/services/connect')>()),
  createConnectAppSession: vi.fn(),
  createConnectCanonicalRequestAuth: vi.fn(),
  retireConnectSession: vi.fn(async () => {})
}));
const networkId = NetworkId.parse(
  'hash:5C3E66C94E079079FF4FC46F59810B9C4EC7B2646DD45CE937831C0FDCE20C9B#44D9'
);
const node = 'https://taira.sora.org';
const scopes: ReturnType<typeof effectScope>[] = [];
afterEach(() => {
  scopes.splice(0).forEach((scope) => scope.stop());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function register() {
  const preview = createConnectSessionPreview({ networkId, node });
  const sid = preview.sidBase64Url;
  const wallet_uri = preview.walletUri;
  return {
    sdkPreview: preview,
    sdkResponse: {
      sid,
      wallet_uri,
      app_uri: preview.appUri,
      network_id: networkId.toString(),
      token_management: 'management',
      app_pk: 'pk',
      nonce: 'nonce',
      token_app: 'app',
      token_wallet: 'wallet',
      token_relay: 'relay'
    },
    preview: {
      sid,
      walletUri: wallet_uri,
      publicKeyHex: '11',
      wsUrl: preview.wsUrl,
      createdAt: preview.createdAt
    },
    response: { sid, wallet_uri }
  } satisfies RegisteredConnectSession;
}
function makeSession() {
  let approve!: (value: BrowserConnectApproval) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<BrowserConnectApproval>((resolve, fail) => {
    approve = resolve;
    reject = fail;
  });
  const socket = Object.assign(new EventTarget(), { readyState: 1, close: vi.fn() });
  const session = {
    socket: socket as unknown as WebSocket,
    waitForApproval: () => promise,
    accountSigningKey: vi.fn(),
    approvedAccountId: null,
    signRaw: vi.fn(),
    signTransaction: vi.fn(),
    close: vi.fn(async () => {})
  } satisfies BrowserConnectAppSession;
  vi.mocked(createConnectAppSession).mockReturnValueOnce(session);
  return {
    socket,
    session,
    reject,
    approve: (permissions: Uint8Array) =>
      approve({
        networkId,
        accountId: 'test-account',
        signingPublicKey: new Uint8Array(32),
        walletPublicKey: new Uint8Array(32),
        signature: new Uint8Array(64),
        permissionBytes: permissions
      })
  };
}
function setup() {
  const scope = effectScope();
  scopes.push(scope);
  const endpoint = ref(node);
  const live = scope.run(() =>
    useLiveConnectSession(endpoint, { appName: 'Swap', appUrl: 'https://test.soraswap.org' })
  )!;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        schema_version: 1,
        network_id: networkId.toString(),
        network_prefix: 369,
        allowed_signing: ['ed25519'],
        default_signing: 'ed25519'
      })
    )
  );
  vi.mocked(createConnectCanonicalRequestAuth).mockResolvedValue({
    authAccountId: 'test-account',
    sign: vi.fn()
  });
  const wallet = makeSession();
  const registered = register();
  live.start(registered);
  return { live, registered, scope, endpoint, ...wallet };
}
describe('wallet-signed Connect grants', () => {
  test.each([
    ['account only', Uint8Array.of(0), false, false],
    ['empty', permissionBytes([]), false, false],
    ['transaction only', permissionBytes(['sign_transaction']), true, false],
    ['wrong resource', permissionBytes(['sign_raw'], ['other']), false, false],
    [
      'canonical HTTP only',
      permissionBytes(['sign_raw'], [TORII_CANONICAL_REQUEST_DOMAIN_TAG]),
      false,
      true
    ],
    [
      'swap',
      permissionBytes(['sign_raw', 'sign_transaction'], [TORII_CANONICAL_REQUEST_DOMAIN_TAG]),
      true,
      true
    ]
  ] as const)('%s', async (_label, bytes, canSign, canAuthorize) => {
    const { live, approve, session } = setup();
    approve(bytes);
    await vi.waitFor(() => expect(live.state.phase).toBe('approved'));
    expect(live.state).toMatchObject({
      approvedAccountId: 'test-account',
      canSignTransactions: canSign,
      canAuthorizeTorii: canAuthorize
    });
    if (!canSign)
      await expect(live.signPreparedTransaction({}, 'test-account')).rejects.toThrow('not ready');
    if (!canAuthorize)
      await expect(
        live.postCanonicalJson({ path: '/v1/contracts/view', authority: 'test-account', body: {} })
      ).rejects.toThrow('not ready');
    expect(session.signRaw).not.toHaveBeenCalled();
    expect(session.signTransaction).not.toHaveBeenCalled();
  });
  test('blocks overlapping requests and binds signing to the live approved authority', async () => {
    const { live, approve, session, socket } = setup();
    approve(permissionBytes(['sign_transaction']));
    await vi.waitFor(() => expect(live.state.canSignTransactions).toBe(true));
    const payload = Uint8Array.of(1, 2, 3);
    const draft = {
      transaction_payload_b64: Buffer.from(payload).toString('base64'),
      signing_message_b64: Buffer.from(browserTransactionPayloadHashHex(payload, 369), 'hex').toString('base64')
    };
    await expect(live.signPreparedTransaction(draft, 'someone-else')).rejects.toThrow('authorized by');
    let reject!: (err: Error) => void;
    session.signTransaction.mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }));
    const signing = live.signPreparedTransaction(draft, 'test-account');
    expect(session.signTransaction).toHaveBeenCalledWith(payload);
    await expect(live.signPreparedTransaction(draft, 'test-account')).rejects.toThrow('in flight');
    socket.dispatchEvent(new Event('close'));
    reject(new Error('disconnected'));
    await expect(signing).rejects.toThrow('disconnected');
    expect(live.state).toMatchObject({pendingRequest: false, approvedAccountId: null});
  });

  test('discards a canonical request cancelled while the wallet is signing', async () => {
    const { live, approve } = setup();
    approve(permissionBytes(['sign_raw'], [TORII_CANONICAL_REQUEST_DOMAIN_TAG]));
    await vi.waitFor(() => expect(live.state.canAuthorizeTorii).toBe(true));
    const controller = new AbortController();
    let finish!: (request: Awaited<ReturnType<typeof buildCanonicalJsonRequest>>) => void;
    vi.mocked(buildCanonicalJsonRequest).mockImplementationOnce(() =>
      new Promise((resolve) => { finish = resolve; })
    );
    const post = live.postCanonicalJson({
      path: '/v1/contracts/call',
      authority: 'test-account',
      body: {},
      signal: controller.signal
    });
    controller.abort();
    finish({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    } as Awaited<ReturnType<typeof buildCanonicalJsonRequest>>);
    await expect(post).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).not.toHaveBeenCalled();
    expect(live.state.pendingRequest).toBe(false);
  });

  test('rejects malformed or trailing authenticated permission bytes', async () => {
    const { live, approve } = setup();
    approve(Uint8Array.of(0, 255));
    await vi.waitFor(() => expect(live.state.phase).toBe('error'));
    expect(live.state.approvedAccountId).toBeNull();
  });
  test('keeps transaction and account consent if the separate Torii signer is unavailable', async () => {
    const { live, approve } = setup();
    vi.mocked(createConnectCanonicalRequestAuth).mockRejectedValueOnce(
      new Error('SIGNING_KEY_REQUIRED')
    );
    approve(permissionBytes(['sign_raw', 'sign_transaction']));
    await vi.waitFor(() => expect(live.state.phase).toBe('approved'));
    expect(live.state).toMatchObject({
      canSignTransactions: true,
      canAuthorizeTorii: false,
      lastError: 'SIGNING_KEY_REQUIRED'
    });
  });
  test('revokes grants on close and ignores a later approval', async () => {
    const { live, approve, socket } = setup();
    socket.dispatchEvent(new Event('close'));
    approve(permissionBytes(['sign_transaction']));
    await Promise.resolve();
    expect(live.state).toMatchObject({
      phase: 'closed',
      approvedAccountId: null,
      canSignTransactions: false
    });
  });
  test('retires the replaced session, ignores its events, and closes on disposal', async () => {
    const { live, registered, socket, session, approve, scope } = setup();
    const next = makeSession();
    const replacement = register();
    live.start(replacement);
    approve(permissionBytes(['sign_transaction']));
    socket.dispatchEvent(new Event('close'));
    next.approve(Uint8Array.of(0));
    await vi.waitFor(() => expect(live.state.phase).toBe('approved'));
    expect(live.state.sessionId).toBe(replacement.preview.sid);
    expect(live.state.canSignTransactions).toBe(false);
    expect(session.close).toHaveBeenCalledOnce();
    expect(retireConnectSession).toHaveBeenCalledWith(node, registered);
    scope.stop();
    await vi.waitFor(() => expect(retireConnectSession).toHaveBeenCalledWith(node, replacement));
  });
});
