import { buildCanonicalJsonRequest } from '@iroha/iroha-js/canonical-request';
import { browserTransactionPayloadHashHex } from '@iroha/iroha-js/browser';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { effectScope, h, ref } from 'vue';
import { renderToString, type SSRContext } from 'vue/server-renderer';
import IrohaConnectModal from '@/components/IrohaConnectModal.vue';
import {
  ConnectSignRequestError,
  createConnectSessionPreview,
  NetworkId,
  type BrowserConnectApproval,
  type BrowserConnectAppSession
} from '@iroha/iroha-js/connect-browser';
import { useLiveConnectSession } from '@/composables/useLiveConnectSession';
import { useWalletPairing } from '@/composables/useWalletPairing';
import { useSubmissionReceipt } from '@/composables/useSubmissionReceipt';
import {
  createConnectAppSession,
  createConnectCanonicalRequestAuth,
  createRegisteredConnectSession,
  retireConnectSession,
  TORII_CANONICAL_REQUEST_DOMAIN_TAG,
  type RegisteredConnectSession
} from '@/services/connect';
import { permissionBytes } from './fixtures/connect';
import { approvalPublicKeyHex, inspectedAccount } from './fixtures/accountIdentity';

vi.mock('@iroha/iroha-js/canonical-request', { spy: true });

vi.mock('@/services/connect', async (original) => ({
  ...(await original<typeof import('@/services/connect')>()),
  createConnectAppSession: vi.fn(),
  createConnectCanonicalRequestAuth: vi.fn(),
  createRegisteredConnectSession: vi.fn(),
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
function makeSession(accountId = 'test-account') {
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
    approve: (permissions: Uint8Array, signingAlgorithm: 'ed25519' | 'ml-dsa' = 'ed25519') =>
      approve({
        networkId,
        accountId,
        signingAlgorithm,
        signingPublicKey: signingAlgorithm === 'ed25519'
          ? Uint8Array.from(Buffer.from(approvalPublicKeyHex, 'hex'))
          : new Uint8Array(1952),
        walletCiphertext: new Uint8Array(1088),
        signature: new Uint8Array(signingAlgorithm === 'ed25519' ? 64 : 3309),
        permissionBytes: permissions
      })
  };
}
function setup(accountId = 'test-account') {
  const scope = effectScope();
  scopes.push(scope);
  const endpoint = ref(node);
  const live = scope.run(() =>
    useLiveConnectSession(endpoint, { appName: 'Swap', appUrl: 'https://bafyr6ibvmidtxi6gwbvqunahysw2srvwldiqhghauchwstntakt6yijrqu.sorafs.taira.sora.org/' })
  )!;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        schema_version: 1,
        network_id: networkId.toString(),
        network_prefix: 369,
        allowed_signing: ['ml-dsa', 'ed25519']
      })
    )
  );
  const sign = vi.fn(async () => new Uint8Array(64).fill(7));
  const publicKey = new Uint8Array(32).fill(0x27);
  vi.mocked(createConnectCanonicalRequestAuth).mockResolvedValue({ authAccountId: accountId, publicKey, sign });
  const wallet = makeSession(accountId);
  const registered = register();
  live.start(registered);
  return { live, registered, scope, endpoint, sign, publicKey, ...wallet };
}
describe('wallet-signed Connect grants', () => {
  test.each([
    ['account only', Uint8Array.of(0), false, false],
    ['empty', permissionBytes([]), false, false],
    ['transaction only', permissionBytes(['sign_transaction']), true, false],
    ['wrong resource', permissionBytes(['sign_raw'], ['other']), false, false],
    ['prefixed transaction method', permissionBytes(['\uFEFFsign_transaction', 'sign_raw']), false, true],
    ['prefixed request method', permissionBytes(['sign_transaction', '\uFEFFsign_raw']), true, false],
    [
      'prefixed canonical request domain',
      permissionBytes(['sign_transaction', 'sign_raw'], [`\uFEFF${TORII_CANONICAL_REQUEST_DOMAIN_TAG}`]),
      true,
      false
    ],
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
    expect(live.approvedAccount.value).toBeNull();
    expect(live.mutationAuthority.value).toBeNull();
    approve(bytes);
    await vi.waitFor(() => expect(live.state.phase).toBe('approved'));
    expect(live.approvedAccount.value).toBe('test-account');
    expect(live.mutationAuthority.value).toBe(canSign && canAuthorize ? 'test-account' : null);
    expect(live.state.canRetryWithApproval).toBe(!canSign || !canAuthorize);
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
  test('a read-only reconnection recovers the same wallet’s pending hash without signing or polling', async () => {
    const { live, approve, scope, endpoint } = setup();
    const wallet = scope.run(() => useSubmissionReceipt(() => ({
      toriiUrl: endpoint.value, networkId: networkId.toString(),
      authority: live.approvedAccount.value, signingKey: live.state.signingPublicKeyHex ?? ''
    }), vi.fn()))!;
    approve(permissionBytes(['sign_transaction', 'sign_raw']));
    await vi.waitFor(() => expect(live.mutationAuthority.value).toBe('test-account'));
    const hash = 'ab'.repeat(32);
    wallet.recordDispatch(hash, {
      contractAddress: 'pool', entrypoint: 'route_swap', payloadDigest: 'cd'.repeat(32)
    }, new AbortController().signal)();
    const next = makeSession();
    live.start(register());
    expect(wallet.suspended.value).toBe(true);
    vi.mocked(fetch).mockClear();
    next.approve(Uint8Array.of(0));
    await vi.waitFor(() => expect(wallet.receipts.value[0]?.hash).toBe(hash));
    expect(live.mutationAuthority.value).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(next.session.signTransaction).not.toHaveBeenCalled();
    expect(next.session.signRaw).not.toHaveBeenCalled();
  });
  test('keeps raw authorization but blocks ML-DSA detached calls before asking the wallet', async () => {
    const { live, approve, session } = setup();
    approve(permissionBytes(['sign_transaction', 'sign_raw']), 'ml-dsa');
    await vi.waitFor(() => expect(live.state.phase).toBe('approved'));
    expect(live.state).toMatchObject({
      approvedAccountId: 'test-account',
      canSignTransactions: false,
      canRetryWithApproval: false,
      canAuthorizeTorii: true,
      transactionSigningBlocker: expect.stringContaining('Ed25519 account')
    });
    await expect(live.signPreparedTransaction({}, 'test-account')).rejects.toThrow('not ready');
    expect(session.signTransaction).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  test('blocks Ed25519 detached calls when the network only allows ML-DSA', async () => {
    const { live, approve, session } = setup();
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      schema_version: 1, network_id: networkId.toString(), network_prefix: 369,
      allowed_signing: ['ml-dsa']
    }));
    approve(permissionBytes(['sign_transaction']));
    await vi.waitFor(() => expect(live.state.phase).toBe('approved'));
    expect(live.state.canSignTransactions).toBe(false);
    expect(live.state.transactionSigningBlocker).toContain('network does not allow Ed25519');
    expect(live.state.canRetryWithApproval).toBe(false);
    await expect(live.signPreparedTransaction({}, 'test-account')).rejects.toThrow('not ready');
    expect(session.signTransaction).not.toHaveBeenCalled();
    live.close();
    expect(live.state.transactionSigningBlocker).toBeNull();
    expect(live.state.canRetryWithApproval).toBe(false);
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
    await vi.waitFor(() => expect(session.signTransaction).toHaveBeenCalledWith(payload));
    await expect(live.signPreparedTransaction(draft, 'test-account')).rejects.toThrow('in flight');
    socket.dispatchEvent(new Event('close'));
    reject(new Error('disconnected'));
    await expect(signing).rejects.toThrow('disconnected');
    expect(live.state).toMatchObject({pendingRequest: false, approvedAccountId: null});
  });

  test.each(['/v1/contracts/call', '/v1/contracts/view'])(
    'signs and sends identical canonical payload bytes to %s',
    async (path) => {
      const authority = inspectedAccount.account_id;
      const { live, approve, sign, publicKey } = setup(authority);
      const { inspectAccountIdentity } = vi.mocked(createConnectAppSession).mock.calls.at(-1)![0];
      vi.mocked(fetch).mockImplementationOnce(async (_input, init) =>
        Response.json({ ...JSON.parse(String(init?.body)), ...inspectedAccount }));
      const nativeIdentity = await inspectAccountIdentity!(authority, { signal: new AbortController().signal });
      vi.mocked(createConnectCanonicalRequestAuth).mockResolvedValueOnce({
        authAccountId: authority, nativeIdentity, publicKey, sign
      });
      approve(permissionBytes(['sign_raw'], [TORII_CANONICAL_REQUEST_DOMAIN_TAG]));
      await vi.waitFor(() => expect(live.state.canAuthorizeTorii).toBe(true));
      const payload = { slot: '9', health_bps: '0', data: { '2': 'b', '10': 'a' } };
      await live.postCanonicalJson({ path, authority, body: { authority, payload } });
      const body = `{"authority":"${authority}","payload":{"data":{"10":"a","2":"b"},"health_bps":"0","slot":"9"}}`;
      expect(sign).toHaveBeenCalledWith(expect.objectContaining({ path, body }));
      expect(fetch).toHaveBeenCalledWith(new URL(path, node), expect.objectContaining({ body }));
      const headers = new Headers(vi.mocked(fetch).mock.calls.at(-1)![1]?.headers);
      expect(headers.get('X-Iroha-Account')).toBe(inspectedAccount.account_id_hex);
      expect(headers.get('X-Iroha-Public-Key')).toBe(Buffer.from(publicKey).toString('base64'));
      expect(live.state.signingPublicKeyHex).toBe(approvalPublicKeyHex);
    }
  );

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
  test('a signing-key timeout keeps the account visible without authorizing a mutation', async () => {
    const { live, approve, session } = setup();
    vi.mocked(createConnectCanonicalRequestAuth).mockRejectedValueOnce(
      new DOMException('The operation timed out', 'TimeoutError')
    );
    approve(permissionBytes(['sign_raw', 'sign_transaction']));
    await vi.waitFor(() => expect(live.state.phase).toBe('approved'));
    expect(live.approvedAccount.value).toBe('test-account');
    expect(live.mutationAuthority.value).toBeNull();
    expect(live.state).toMatchObject({
      canAuthorizeTorii: false,
      canRetryWithApproval: true,
      lastError: expect.stringMatching(/verify your signing key/i)
    });
    expect(session.signRaw).not.toHaveBeenCalled();
    expect(session.signTransaction).not.toHaveBeenCalled();
  });
  test('explains a missing off-chain key while retaining account and transaction consent', async () => {
    const { live, approve, session } = setup();
    vi.mocked(createConnectCanonicalRequestAuth).mockRejectedValueOnce(
      Object.assign(new ConnectSignRequestError(), { code: 'SIGNING_KEY_REQUIRED' })
    );
    approve(permissionBytes(['sign_raw', 'sign_transaction']));
    await vi.waitFor(() => expect(live.state.phase).toBe('approved'));
    expect(live.state).toMatchObject({
      canSignTransactions: true,
      canAuthorizeTorii: false,
      lastError: expect.stringContaining('registered off-chain signing key')
    });
    const context: SSRContext = {};
    await renderToString(h(IrohaConnectModal, {
      open: true, liveConnect: live.state, connectPreview: null, connectResponse: null,
      connectBusy: false, connectError: null,
      runtimeConfig: { toriiUrl: node, connectAppName: 'Swap', connectAppUrl: '', refreshMs: 15000 }
    }), context);
    const modal = context.teleports?.body ?? '';
    expect(modal).toContain('Reconnect after wallet setup');
    expect(modal).not.toContain('start a new session and approve');
    expect(modal).toContain('View in Wallet');
    expect(live.approvedAccount.value).toBe('test-account');
    expect(live.mutationAuthority.value).toBeNull();
    expect(session.signRaw).not.toHaveBeenCalled();
    expect(session.signTransaction).not.toHaveBeenCalled();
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

describe('wallet pairing lifecycle', () => {
  const registerSession = vi.mocked(createRegisteredConnectSession);
  const pairing = (proven = true) => {
    const scope = effectScope();
    scopes.push(scope);
    const config = ref({ toriiUrl: node, connectAppName: 'Swap', connectAppUrl: '', refreshMs: 15000 });
    const proof = ref<string | null>(proven ? networkId.toString() : null);
    const runtime = { refresh: vi.fn(async () => {}), error: ref<string | null>(null) };
    const controller = scope.run(() => useWalletPairing(config, proof, runtime))!;
    return { ...controller, scope, proof, config, runtime };
  };
  const deferredRegistration = () => {
    let done!: (session: RegisteredConnectSession) => void;
    registerSession.mockReturnValueOnce(new Promise(resolve => { done = resolve; }));
    return done;
  };
  test('only exposes pairing actions for the open, matching session and never for a preview alone', async () => {
    const app = pairing();
    const wallet = makeSession();
    const { preview, response, ...sdk } = register();
    registerSession.mockResolvedValueOnce({ preview, response, ...sdk });
    await app.generateConnect();
    // Keep passing the original link to test the modal even when the owner
    // has already discarded it on cancellation or a socket failure.
    const render = async (session: typeof response | null = response, busy = false) => {
      const context: SSRContext = {};
      await renderToString(h(IrohaConnectModal, {
        open: true, liveConnect: app.liveConnect.state, runtimeConfig: app.config.value,
        connectPreview: preview, connectResponse: session, connectBusy: busy, connectError: null
      }), context);
      return context.teleports?.body ?? '';
    };
    const actions = /Copy pairing link|Open Fearless|fearless:\/\//;
    expect(await render()).not.toMatch(actions);
    wallet.socket.dispatchEvent(new Event('open'));
    expect(await render()).toContain('Copy pairing link');
    expect(await render(null)).not.toMatch(actions);
    expect(await render({ ...response, sid: 'other' })).not.toMatch(actions);
    expect(await render(response, true)).not.toMatch(actions);
    wallet.socket.dispatchEvent(new Event('close'));
    const ended = await render();
    expect(ended).not.toMatch(actions);
    expect(ended).toContain('Try again');
  });
  test('joins initial verification and opens only one session after proof', async () => {
    const app = pairing(false);
    let done!: () => void;
    app.runtime.refresh.mockReturnValueOnce(new Promise<void>(resolve => { done = resolve; }));
    const registration = register();
    registerSession.mockResolvedValueOnce(registration);
    const wallet = makeSession();
    const connect = app.generateConnect();
    app.ensurePairing();
    expect(app.runtime.refresh).toHaveBeenCalledOnce();
    expect(registerSession).not.toHaveBeenCalled();
    app.proof.value = networkId.toString();
    done();
    await connect;
    app.ensurePairing();
    expect(registerSession).toHaveBeenCalledExactlyOnceWith(node, networkId.toString());
    expect(app.connectResponse.value).toBe(registration.response);
    wallet.socket.dispatchEvent(new Event('open'));
    expect(app.liveConnect.state.phase).toBe('awaiting_approval');
    app.config.value = { ...app.config.value, refreshMs: 20000 };
    expect(app.connectResponse.value).toBe(registration.response);
    expect(wallet.session.close).not.toHaveBeenCalled();
  });
  test('a failed probe shows its reason and closing during a retry cannot open a wallet', async () => {
    const app = pairing(false);
    app.runtime.error.value = 'Network verification failed';
    await app.generateConnect();
    expect(app.connectError.value).toBe(app.runtime.error.value);
    const retry = app.generateConnect();
    app.cancelPairing();
    app.proof.value = networkId.toString();
    await retry;
    expect(registerSession).not.toHaveBeenCalled();
    expect(app.connectBusy.value).toBe(false);
  });
  test.each(['cancel', 'endpoint', 'proof', 'metadata', 'unmount'])('retires a late registration on %s', async reason => {
    const app = pairing();
    const resolve = deferredRegistration();
    const registration = register();
    const connect = app.generateConnect();
    if (reason === 'cancel') app.cancelPairing();
    if (reason === 'endpoint') app.config.value.toriiUrl = 'https://other.example';
    if (reason === 'proof') app.proof.value = null;
    if (reason === 'metadata') app.config.value.connectAppUrl = 'https://changed.example';
    if (reason === 'unmount') app.scope.stop();
    resolve(registration);
    await connect;
    expect(retireConnectSession).toHaveBeenCalledExactlyOnceWith(node, registration);
    expect(createConnectAppSession).not.toHaveBeenCalled();
    expect(app.connectResponse.value).toBeNull();
  });
  test('refresh immediately retires the old link and ignores its approval even if replacement fails', async () => {
    const app = pairing();
    const old = makeSession();
    const registration = register();
    registerSession.mockResolvedValueOnce(registration);
    await app.generateConnect();
    registerSession.mockRejectedValueOnce(new DOMException('Timeout', 'TimeoutError'));
    const retry = app.generateConnect();
    expect(app.connectResponse.value).toBeNull();
    expect(old.session.close).toHaveBeenCalledOnce();
    old.approve(Uint8Array.of(0));
    await retry;
    expect(app.liveConnect.approvedAccount.value).toBeNull();
    expect(app.connectError.value).toMatch(/timed out/);
    expect(app.connectPreview.value).toBeNull();
    expect(retireConnectSession).toHaveBeenCalledWith(node, registration);
  });
  test.each(['close', 'error', 'rejection'])('removes the old pairing link on %s', async reason => {
    const app = pairing();
    const wallet = makeSession();
    registerSession.mockResolvedValueOnce(register());
    await app.generateConnect();
    if (reason === 'rejection') wallet.reject(new Error('Declined'));
    else {
      wallet.socket.dispatchEvent(new Event(reason));
      wallet.approve(Uint8Array.of(0));
    }
    await Promise.resolve();
    expect(app.connectPreview.value).toBeNull();
    expect(app.connectResponse.value).toBeNull();
    expect(app.liveConnect.approvedAccount.value).toBeNull();
  });
  test('managing a read-only connection does not replace it until the user asks', async () => {
    const app = pairing();
    const wallet = makeSession();
    registerSession.mockResolvedValueOnce(register());
    await app.generateConnect();
    wallet.approve(Uint8Array.of(0));
    await vi.waitFor(() => expect(app.liveConnect.approvedAccount.value).toBe('test-account'));
    expect(app.connectResponse.value).toBeNull();
    app.ensurePairing();
    expect(registerSession).toHaveBeenCalledOnce();
    expect(wallet.session.close).not.toHaveBeenCalled();
    const next = makeSession();
    registerSession.mockResolvedValueOnce(register());
    await app.generateConnect();
    expect(wallet.session.close).toHaveBeenCalledOnce();
    expect(app.liveConnect.approvedAccount.value).toBeNull();
    next.approve(Uint8Array.of(0));
    await vi.waitFor(() => expect(app.liveConnect.approvedAccount.value).toBe('test-account'));
    expect(app.liveConnect.mutationAuthority.value).toBeNull();
    expect(next.session.signTransaction).not.toHaveBeenCalled();
    expect(next.session.signRaw).not.toHaveBeenCalled();
  });
});

describe('Connect contract view throttling', () => {
  const authority = 'operator@universal';
  const path = '/v1/contracts/view';
  const permissions = permissionBytes(['sign_raw'], [TORII_CANONICAL_REQUEST_DOMAIN_TAG]);
  const throttled = (seconds: unknown = 1, endpoint = 'v1/contracts/view', status = 429) =>
    Response.json({
      code: 'proof_rate_limited',
      details: { retry_after_seconds: seconds, endpoint }
    }, { status });

  const open = async () => {
    const wallet = setup(authority);
    wallet.approve(permissions);
    await vi.waitFor(() => expect(wallet.live.state.canAuthorizeTorii).toBe(true));
    vi.useFakeTimers();
    return { ...wallet, post: wallet.live.postCanonicalJson, send: vi.mocked(fetch) };
  };
  afterEach(() => { vi.useRealTimers(); });

  test.each([path, '/v1/contracts/call/simulate', '/v1/contracts/call'])(
    'a stalled %s releases the wallet after dispatch without replaying the request', async route => {
      const { post, send, sign, live } = await open();
      const deadline = new AbortController();
      const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
      try {
        const beforeDispatch = vi.fn();
        sign.mockImplementationOnce(() => new Promise(resolve =>
          setTimeout(() => resolve(new Uint8Array(64).fill(7)), 20_000)));
        send.mockImplementationOnce((_, init) => new Promise((_, reject) => {
          const signal = init!.signal!;
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }));
        const pending = post({ path: route, authority, body: {}, beforeDispatch });
        await vi.advanceTimersByTimeAsync(16_000);
        expect(timeout).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(4_000);
        expect(timeout).toHaveBeenCalledWith(15_000);
        expect(beforeDispatch).toHaveBeenCalledOnce();
        expect(live.state.pendingRequest).toBe(true);
        deadline.abort(new DOMException('Timeout', 'TimeoutError'));
        await expect(pending).rejects.toThrow('Torii did not respond');
        expect(live.state.pendingRequest).toBe(false);
        expect(sign).toHaveBeenCalledOnce();
        expect(send).toHaveBeenCalledOnce();
      } finally {
        timeout.mockRestore();
      }
    }
  );

  test('stops a call that expires while approving the authenticated HTTP request', async () => {
    const { post, send, sign } = await open();
    await expect(post({
      path: '/v1/contracts/call', authority, body: { authority },
      beforeDispatch() { throw new Error('Draft expired'); }
    })).rejects.toThrow('Draft expired');
    expect(sign).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });

  test('waits once, reauthorizes the original view with a fresh nonce and returns a second throttle', async () => {
    const { post, send, sign, live } = await open();
    const last = throttled();
    send.mockResolvedValueOnce(throttled(5)).mockResolvedValueOnce(last);
    const body = { authority, payload: { amount: '1' } };
    const pending = post({ path, authority, body });
    await vi.advanceTimersByTimeAsync(4999);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(live.state.pendingRequest).toBe(true);
    body.payload.amount = '2';
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toBe(last);
    expect(sign).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledTimes(2);
    const [first, second] = send.mock.calls.map(([, init]) => init!);
    expect(second.body).toBe(first.body);
    expect(new Headers(second.headers).get('X-Iroha-Nonce'))
      .not.toBe(new Headers(first.headers).get('X-Iroha-Nonce'));
    expect(live.state.pendingRequest).toBe(false);
  });

  test('cancels the wait before another wallet prompt', async () => {
    const { post, send, sign, live } = await open();
    const controller = new AbortController();
    send.mockResolvedValueOnce(throttled());
    const pending = post({ path, authority, body: {}, signal: controller.signal });
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await expect(pending).rejects.toBe(controller.signal.reason);
    expect(vi.getTimerCount()).toBe(0);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(live.state.pendingRequest).toBe(false);
  });

  test('refuses a replacement session even for the same authority', async () => {
    const { post, send, sign, live } = await open();
    send.mockResolvedValueOnce(throttled());
    const pending = post({ path, authority, body: {} });
    await vi.advanceTimersByTimeAsync(100);
    const next = makeSession(authority);
    live.start(register());
    next.approve(permissions);
    await vi.advanceTimersByTimeAsync(10);
    expect(live.state.canAuthorizeTorii).toBe(true);
    const failed = expect(pending).rejects.toThrow(/session changed/);
    await vi.advanceTimersByTimeAsync(1000);
    await failed;
    expect(sign).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('leaves mutations, simulations and other errors untouched', async () => {
    const { post, send, sign } = await open();
    const failures: [string, Response][] = [
      ['/v1/contracts/call', throttled()],
      ['/v1/contracts/call/simulate', throttled()],
      [path, throttled(1, 'v1/contracts/call')],
      [path, throttled(1, 'v1/contracts/view', 503)],
      [path, Response.json({ code: 'other' }, { status: 429 })],
      [path, new Response('busy', { status: 429 })],
      ...[0, 6, 1.5, '1'].map((seconds): [string, Response] => [path, throttled(seconds)])
    ];
    for (const [route, response] of failures) {
      send.mockResolvedValueOnce(response);
      expect(await post({ path: route, authority, body: {} })).toBe(response);
      expect(response.bodyUsed).toBe(false);
    }
    expect(sign).toHaveBeenCalledTimes(failures.length);
    expect(send).toHaveBeenCalledTimes(failures.length);
  });
});
