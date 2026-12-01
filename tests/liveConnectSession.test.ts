import { effectScope, ref } from 'vue';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { NetworkId, type BrowserConnectAppSession, type BrowserConnectApproval } from '@iroha/iroha-js/connect-browser';
import { useLiveConnectSession } from '@/composables/useLiveConnectSession';
import { openConnectAppSession, retireConnectSession } from '@/services/connect';
import { makePreview, makeResponse, permissionBytes, NETWORK_ID, TORII_URL } from './fixtures/connect';

vi.mock('@/services/connect', () => ({ openConnectAppSession: vi.fn(), retireConnectSession: vi.fn(async () => {}) }));

const scopes: ReturnType<typeof effectScope>[] = [];
afterEach(() => { scopes.splice(0).forEach((scope) => scope.stop()); vi.resetAllMocks(); });

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((accept, deny) => { resolve = accept; reject = deny; });
  return { promise, resolve, reject };
};

const approved: BrowserConnectApproval = {
  permissionBytes: permissionBytes(['sign_raw', 'sign_transaction']),
  networkId: NetworkId.parse(NETWORK_ID),
  accountId: 'approved-account', signingPublicKey: new Uint8Array(32).fill(0x11),
  walletPublicKey: new Uint8Array(32).fill(0x22), signature: new Uint8Array(64).fill(0x33)
};

const sdkSession = () => {
  const approval = deferred<BrowserConnectApproval>();
  const socket = Object.assign(new EventTarget(), { readyState: 1 });
  const session = {
    socket: socket as WebSocket,
    waitForApproval: vi.fn(() => approval.promise),
    signRaw: vi.fn<BrowserConnectAppSession['signRaw']>().mockResolvedValue(new Uint8Array(64).fill(0x44)),
    signTransaction: vi.fn<BrowserConnectAppSession['signTransaction']>().mockResolvedValue(new Uint8Array(64).fill(0x55)),
    accountSigningKey: vi.fn<BrowserConnectAppSession['accountSigningKey']>(),
    close: vi.fn(async () => { socket.dispatchEvent(new Event('close')); }),
    approvedAccountId: null
  } satisfies BrowserConnectAppSession;
  return { session, socket, approval };
};

const setup = () => {
  const scope = effectScope();
  scopes.push(scope);
  const endpoint = ref(TORII_URL);
  const live = scope.run(() => useLiveConnectSession(endpoint, {
    networkId: '', appName: 'SoraSwap', appUrl: 'https://app.example'
  }))!;
  const preview = makePreview();
  const sdk = sdkSession();
  vi.mocked(openConnectAppSession).mockReturnValueOnce(sdk.session);
  live.start(preview, makeResponse(preview));
  sdk.socket.dispatchEvent(new Event('open'));
  return { live, endpoint, preview, scope, ...sdk };
};

describe('canonical Connect session adapter', () => {
  test('requires verified approval and forwards exact raw and transaction bytes', async () => {
    const { live, session, approval } = setup();
    await expect(live.requestWalletSignature({ type: 'raw', domainTag: 'domain', bytesBase64: 'AP8=' })).rejects.toThrow('Approve');
    approval.resolve(approved);
    await vi.waitFor(() => expect(live.state.phase).toBe('approved'));
    expect(live.state.signingPublicKeyHex).toBe('11'.repeat(32));
    expect(live.state.approvalVerified).toBe(true);

    const raw = await live.requestWalletSignature({ type: 'raw', domainTag: 'domain', bytesBase64: 'AP8=' });
    expect(session.signRaw).toHaveBeenCalledWith('domain', new Uint8Array([0, 255]));
    expect(raw.signatureHex).toBe('44'.repeat(64));
    expect(Buffer.from(raw.signatureBase64, 'base64')).toEqual(Buffer.alloc(64, 0x44));
    await live.requestWalletSignature({ type: 'tx', txBytesBase64: 'qrvM' });
    expect(session.signTransaction).toHaveBeenCalledWith(new Uint8Array([0xaa, 0xbb, 0xcc]));
    expect(live.state.pendingRequest).toBe(false);
  });

  test.each([Uint8Array.of(0), permissionBytes([]), permissionBytes(['accounts.read'])])('retains account-only identity and rejects every signing operation before transport', async (bytes) => {
    const { live, session, approval } = setup();
    approval.resolve({ ...approved, permissionBytes: bytes });
    await vi.waitFor(() => expect(live.state.phase).toBe('approved'));
    expect(live.state.approvedAccountId).toBe(approved.accountId);
    await expect(live.requestWalletSignature({ type: 'raw', domainTag: 'test', bytesBase64: 'AA==' })).rejects.toThrow('did not grant');
    await expect(live.requestWalletSignature({ type: 'tx', txBytesBase64: 'AA==' })).rejects.toThrow('did not grant');
    expect(session.signRaw).not.toHaveBeenCalled();
    expect(session.signTransaction).not.toHaveBeenCalled();
  });

  test('honors only the signed method and exact permitted resources', async () => {
    const { live, session, approval } = setup();
    approval.resolve({ ...approved, permissionBytes: permissionBytes(['sign_raw'], ['ALLOWED']) });
    await vi.waitFor(() => expect(live.state.phase).toBe('approved'));
    await expect(live.requestWalletSignature({ type: 'raw', domainTag: 'OTHER', bytesBase64: 'AA==' })).rejects.toThrow('did not grant');
    await expect(live.requestWalletSignature({ type: 'tx', txBytesBase64: 'AA==' })).rejects.toThrow('did not grant');
    await live.requestWalletSignature({ type: 'raw', domainTag: 'ALLOWED', bytesBase64: 'AA==' });
    expect(session.signRaw).toHaveBeenCalledTimes(1);
    expect(session.signTransaction).not.toHaveBeenCalled();
  });

  test('fails closed on malformed signed permissions', async () => {
    const { live, approval } = setup();
    approval.resolve({ ...approved, permissionBytes: Uint8Array.of(0, 1) });
    await vi.waitFor(() => expect(live.state.phase).toBe('error'));
    expect(live.state.approvedAccountId).toBeNull();
    expect(live.state.approvalVerified).toBe(false);
  });

  test('revokes approval and signing eligibility when the socket closes', async () => {
    const { live, socket, approval } = setup();
    approval.resolve(approved);
    await vi.waitFor(() => expect(live.state.phase).toBe('approved'));
    socket.dispatchEvent(new Event('close'));
    expect(live.state.phase).toBe('closed');
    expect(live.state.approvedAccountId).toBeNull();
    expect(live.state.signingPublicKeyHex).toBeNull();
    expect(live.state.approvalVerified).toBe(false);
    await expect(live.requestWalletSignature({ type: 'tx', txBytesBase64: 'AA==' })).rejects.toThrow('Approve');
  });

  test('ignores approval and socket events from a replaced session', async () => {
    const { live, socket, approval } = setup();
    const replacement = sdkSession();
    vi.mocked(openConnectAppSession).mockReturnValueOnce(replacement.session);
    const nextPreview = makePreview();
    live.start(nextPreview, makeResponse(nextPreview));
    replacement.socket.dispatchEvent(new Event('open'));
    approval.resolve(approved);
    socket.dispatchEvent(new Event('close'));
    await Promise.resolve();
    expect(live.state.sessionId).toBe(nextPreview.sid);
    expect(live.state.phase).toBe('awaiting_approval');
    expect(live.state.approvedAccountId).toBeNull();
  });

  test('does not accept an approval that resolves after the socket closes', async () => {
    const { live, socket, approval } = setup();
    socket.dispatchEvent(new Event('close'));
    approval.resolve(approved);
    await Promise.resolve();
    expect(live.state.phase).toBe('closed');
    expect(live.state.approvedAccountId).toBeNull();
  });

  test('blocks overlapping requests and discards signatures from an invalidated session', async () => {
    const { live, session, approval, endpoint } = setup();
    approval.resolve(approved);
    await vi.waitFor(() => expect(live.state.phase).toBe('approved'));
    const signing = deferred<Uint8Array>();
    session.signRaw.mockReturnValueOnce(signing.promise);
    const request = { type: 'raw' as const, domainTag: 'domain', bytesBase64: 'AA==' };
    const pending = live.requestWalletSignature(request);
    await expect(live.requestWalletSignature(request)).rejects.toThrow('already in flight');
    endpoint.value = 'https://another.example';
    expect(session.close).toHaveBeenCalledWith('runtime settings changed');
    signing.resolve(new Uint8Array(64));
    await expect(pending).rejects.toThrow('session changed');
    expect(live.state.pendingRequest).toBe(false);
  });

  test('rejects signatures and new requests as soon as the socket starts closing', async () => {
    const { live, session, socket, approval } = setup();
    approval.resolve(approved);
    await vi.waitFor(() => expect(live.state.phase).toBe('approved'));
    const signing = deferred<Uint8Array>();
    session.signRaw.mockReturnValueOnce(signing.promise);
    const request = { type: 'raw' as const, domainTag: 'domain', bytesBase64: 'AA==' };
    const pending = live.requestWalletSignature(request);
    socket.readyState = 2;
    signing.resolve(new Uint8Array(64));
    await expect(pending).rejects.toThrow('session changed');
    await expect(live.requestWalletSignature(request)).rejects.toThrow('Approve');
    expect(session.signRaw).toHaveBeenCalledTimes(1);
    expect(live.state.pendingRequest).toBe(false);
  });

  test('reports rejection, clears failed signature requests, and closes on disposal', async () => {
    const first = setup();
    first.approval.reject(new Error('identity inspection failed'));
    await vi.waitFor(() => expect(first.live.state.phase).toBe('error'));
    expect(first.live.state.lastError).toBe('identity inspection failed');
    expect(first.live.state.approvalVerified).toBe(false);

    const second = setup();
    second.approval.resolve(approved);
    await vi.waitFor(() => expect(second.live.state.phase).toBe('approved'));
    second.session.signRaw.mockRejectedValueOnce(new Error('wallet declined'));
    await expect(second.live.requestWalletSignature({ type: 'raw', domainTag: 'domain', bytesBase64: 'AA==' })).rejects.toThrow('wallet declined');
    expect(second.live.state.pendingRequest).toBe(false);
    second.scope.stop();
    expect(second.session.close).toHaveBeenCalledWith('connect view disposed');
    expect(second.live.state.phase).toBe('closed');
    await vi.waitFor(() => expect(retireConnectSession).toHaveBeenCalledWith(second.preview, makeResponse(second.preview)));
  });
});
