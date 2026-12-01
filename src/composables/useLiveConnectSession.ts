import {
  ConnectApprovalRejectedError,
  toHex,
  type BrowserConnectAppSession
} from '@iroha/iroha-js/connect-browser';
import { getCurrentScope, onScopeDispose, reactive, toValue, watch, type MaybeRefOrGetter } from 'vue';
import { openConnectAppSession, retireConnectSession } from '@/services/connect';
import type { ConnectPreview, ConnectSessionResponse, ConnectWalletSignature, LiveConnectState } from '@/types';
import { permitsConnectSignature, type ConnectWalletSignatureRequest } from '@/services/connectSignature';
import { decodeSignedConnectPermissions } from '@/services/connectWire';

const createInitialState = (): LiveConnectState => ({
  phase: 'idle',
  socketState: 'closed',
  sessionId: null,
  approvedAccountId: null,
  signingPublicKeyHex: null,
  grantedPermissions: null,
  walletPublicKeyHex: null,
  openSent: false,
  pendingRequest: false,
  approvalVerified: null,
  lastFrame: null,
  lastEnvelope: null,
  lastError: null,
  lastUpdatedAt: null
});

const fromBase64 = (value: string) => Uint8Array.from(atob(value.trim()), (character) => character.charCodeAt(0));
const toBase64 = (value: Uint8Array) => {
  let binary = '';
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary);
};

export const useLiveConnectSession = (
  toriiUrl: MaybeRefOrGetter<string>,
  input: {
    networkId: MaybeRefOrGetter<string>;
    appName: MaybeRefOrGetter<string>;
    appUrl: MaybeRefOrGetter<string>;
  }
) => {
  const state = reactive<LiveConnectState>(createInitialState());
  let active: BrowserConnectAppSession | null = null;
  let release: (() => Promise<void>) | null = null;
  let generation = 0;
  const touch = () => { state.lastUpdatedAt = Date.now(); };
  const clearApproval = () => {
    state.approvedAccountId = null;
    state.signingPublicKeyHex = null;
    state.grantedPermissions = null;
    state.walletPublicKeyHex = null;
    state.approvalVerified = false;
    state.pendingRequest = false;
  };

  const close = (_code = 1000, reason = 'app closed connect session') => {
    generation += 1;
    const previous = active;
    active = null;
    const retire = release;
    release = null;
    // An expired/auto-reaped session is already closed from the user's perspective.
    void Promise.resolve(previous?.close(reason))
      .catch(() => undefined)
      .then(() => retire?.())
      .catch(() => undefined);
    Object.assign(state, createInitialState(), { phase: 'closed' });
    touch();
  };

  const start = (preview: ConnectPreview, response: ConnectSessionResponse) => {
    close(1000, 'replaced by newer connect session');
    const currentGeneration = generation;
    Object.assign(state, createInitialState(), {
      phase: 'opening', socketState: 'opening', sessionId: preview.sid
    });
    touch();
    release = () => retireConnectSession(preview, response);
    let session: BrowserConnectAppSession;
    try {
      session = openConnectAppSession(toValue(toriiUrl), preview, response, {
        name: toValue(input.appName), url: toValue(input.appUrl) || null
      });
      active = session;
    } catch (error) {
      close(1000, 'Connect transport initialization failed');
      state.phase = 'error';
      state.socketState = 'closed';
      state.lastError = error instanceof Error ? error.message : String(error);
      throw error;
    }
    const isCurrent = () => generation === currentGeneration && active === session;
    session.socket.addEventListener('open', () => {
      if (!isCurrent()) return;
      state.socketState = 'open';
      state.openSent = true;
      state.phase = 'awaiting_approval';
      touch();
    });
    session.socket.addEventListener('close', () => {
      if (!isCurrent()) return;
      const retire = release;
      release = null;
      if (retire) void retire().catch(() => undefined);
      clearApproval();
      state.socketState = 'closed';
      state.phase = 'closed';
      touch();
    });
    session.socket.addEventListener('error', () => {
      if (!isCurrent()) return;
      clearApproval();
      state.phase = 'error';
      state.lastError = 'Connect WebSocket error';
      touch();
    });
    void session.waitForApproval().then((approval) => {
      if (!isCurrent() || session.socket.readyState !== 1 || state.phase !== 'awaiting_approval') return;
      state.grantedPermissions = decodeSignedConnectPermissions(approval.permissionBytes);
      state.approvedAccountId = approval.accountId;
      state.signingPublicKeyHex = toHex(approval.signingPublicKey);
      state.walletPublicKeyHex = toHex(approval.walletPublicKey);
      state.approvalVerified = true;
      state.phase = 'approved';
      state.lastError = null;
      touch();
    }).catch((error: unknown) => {
      if (!isCurrent()) return;
      clearApproval();
      state.phase = error instanceof ConnectApprovalRejectedError ? 'rejected' : 'error';
      state.lastError = error instanceof Error ? error.message : String(error);
      touch();
    });
  };

  watch(
    () => [toValue(toriiUrl), toValue(input.networkId), toValue(input.appName), toValue(input.appUrl)],
    () => close(1000, 'runtime settings changed'),
    { flush: 'sync' }
  );
  if (getCurrentScope()) onScopeDispose(() => close(1000, 'connect view disposed'));

  const requestWalletSignature = async (request: ConnectWalletSignatureRequest): Promise<ConnectWalletSignature> => {
    const session = active;
    const currentGeneration = generation;
    if (!session || session.socket.readyState !== 1 || state.phase !== 'approved' || !state.approvalVerified) {
      throw new Error('Approve the Connect session before requesting signatures.');
    }
    if (!permitsConnectSignature(state.grantedPermissions, request.type, request.type === 'raw' ? request.domainTag : undefined)) {
      throw new Error('Wallet did not grant permission for this signing request.');
    }
    if (state.pendingRequest) throw new Error('Another wallet signature request is already in flight.');
    state.pendingRequest = true;
    touch();
    try {
      const signature = request.type === 'tx'
        ? await session.signTransaction(fromBase64(request.txBytesBase64))
        : await session.signRaw(request.domainTag, fromBase64(request.bytesBase64));
      if (generation !== currentGeneration || active !== session || session.socket.readyState !== 1 || state.phase !== 'approved') {
        throw new Error('Connect session changed before signing completed.');
      }
      return {
        algorithmCode: 0,
        algorithmLabel: 'Ed25519',
        signatureHex: toHex(signature),
        signatureBase64: toBase64(signature)
      };
    } finally {
      if (generation === currentGeneration && active === session) {
        state.pendingRequest = false;
        touch();
      }
    }
  };

  return { state, start, close, requestWalletSignature };
};
