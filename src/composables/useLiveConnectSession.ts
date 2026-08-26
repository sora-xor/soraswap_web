import { buildCanonicalJsonRequest } from '@iroha/iroha-js/canonical-request';
import type {
  BrowserConnectAppSession,
  BrowserConnectCanonicalRequestAuth
} from '@iroha/iroha-js/connect-browser';
import { reactive, toValue, watch, type MaybeRefOrGetter } from 'vue';
import { assertSigningPublicKeyControlsAccount } from '@/services/accountAddress';
import {
  createConnectAppSession,
  createConnectCanonicalRequestAuth,
  SORASWAP_CONNECT_PERMISSIONS,
  shouldAllowInsecureConnectWebSocket,
  toHex
} from '@/services/connect';
import {
  validatedTransactionPayloadBytes,
  verifyPreparedTransactionSignature
} from '@/services/connectSignature';
import type {
  ConnectPreview,
  ConnectSessionResponse,
  DetachedSignablePayload,
  LiveConnectState,
  ToriiCanonicalJsonPost
} from '@/types';

const createInitialState = (): LiveConnectState => ({
  phase: 'idle',
  socketState: 'closed',
  sessionId: null,
  approvedAccountId: null,
  approvedSigningPublicKeyHex: null,
  walletPublicKeyHex: null,
  pendingRequest: false,
  lastError: null,
  lastUpdatedAt: null
});

const touch = (state: LiveConnectState) => {
  state.lastUpdatedAt = Date.now();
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
  let appSession: BrowserConnectAppSession | null = null;
  let canonicalRequestAuth: BrowserConnectCanonicalRequestAuth | null = null;
  let canonicalRequestNetworkId: ConnectPreview['networkId'] | null = null;
  let approvedSigningPublicKey: Uint8Array | null = null;
  let approvedAccountId: string | null = null;
  let generation = 0;

  const close = (_code = 1000, reason = 'app closed connect session') => {
    generation += 1;
    appSession?.close(reason);
    appSession = null;
    canonicalRequestAuth = null;
    canonicalRequestNetworkId = null;
    approvedSigningPublicKey = null;
    approvedAccountId = null;
    Object.assign(state, createInitialState(), {
      phase: 'closed',
      lastUpdatedAt: Date.now()
    });
  };

  const start = (preview: ConnectPreview, session: ConnectSessionResponse) => {
    close(1000, 'replaced by newer connect session');
    const currentGeneration = ++generation;
    state.phase = 'opening';
    state.socketState = 'opening';
    state.sessionId = preview.sidBase64Url;
    state.lastError = null;
    touch(state);

    const nextSession = createConnectAppSession({
      baseUrl: toValue(toriiUrl),
      preview,
      session,
      permissions: SORASWAP_CONNECT_PERMISSIONS,
      appMeta: {
        name: toValue(input.appName),
        url: toValue(input.appUrl) || null
      },
      allowInsecure: shouldAllowInsecureConnectWebSocket(toValue(toriiUrl))
    });
    appSession = nextSession;
    canonicalRequestNetworkId = preview.networkId;
    state.phase = 'awaiting_approval';

    nextSession.socket.addEventListener('open', () => {
      if (currentGeneration !== generation) return;
      state.socketState = 'open';
      touch(state);
    });
    nextSession.socket.addEventListener('error', () => {
      if (currentGeneration !== generation) return;
      state.lastError ||= 'Connect WebSocket error';
      if (state.phase !== 'approved') state.phase = 'error';
      touch(state);
    });
    nextSession.socket.addEventListener('close', (event) => {
      if (currentGeneration !== generation) return;
      state.socketState = 'closed';
      if (state.phase !== 'rejected' && state.phase !== 'error') state.phase = 'closed';
      if (event.reason) state.lastError ||= event.reason;
      touch(state);
    });

    void nextSession.waitForApproval().then(
      async (approval) => {
        if (currentGeneration !== generation) return;
        try {
          assertSigningPublicKeyControlsAccount(approval.accountId, approval.signingPublicKey);
          const nextCanonicalRequestAuth = await createConnectCanonicalRequestAuth(nextSession);
          if (currentGeneration !== generation || appSession !== nextSession) return;
          if (nextCanonicalRequestAuth.authAccountId !== approval.accountId) {
            throw new Error('Connect canonical-request signer is bound to a different approved account.');
          }
          canonicalRequestAuth = nextCanonicalRequestAuth;
        } catch (error) {
          approvedSigningPublicKey = null;
          approvedAccountId = null;
          canonicalRequestAuth = null;
          canonicalRequestNetworkId = null;
          appSession = null;
          nextSession.close('wallet approval signing key did not control its account');
          state.phase = 'error';
          state.socketState = 'closed';
          state.approvedAccountId = null;
          state.approvedSigningPublicKeyHex = null;
          state.walletPublicKeyHex = null;
          state.lastError = error instanceof Error ? error.message : String(error);
          touch(state);
          return;
        }
        approvedSigningPublicKey = Uint8Array.from(approval.signingPublicKey);
        approvedAccountId = approval.accountId;
        state.phase = 'approved';
        state.socketState = nextSession.socket.readyState === WebSocket.OPEN ? 'open' : state.socketState;
        state.approvedAccountId = approval.accountId;
        state.approvedSigningPublicKeyHex = toHex(approval.signingPublicKey);
        state.walletPublicKeyHex = toHex(approval.walletPublicKey);
        state.lastError = null;
        touch(state);
      },
      (error: unknown) => {
        if (currentGeneration !== generation) return;
        const message = error instanceof Error ? error.message : String(error);
        state.phase = error instanceof Error && error.name === 'ConnectApprovalRejectedError' ? 'rejected' : 'error';
        state.lastError = message;
        touch(state);
      }
    );
  };

  watch(
    () => [toValue(toriiUrl), toValue(input.networkId), toValue(input.appName), toValue(input.appUrl)] as const,
    () => {
      if (state.phase === 'idle' && !state.sessionId) return;
      close(1000, 'runtime settings changed');
    }
  );

  const signPreparedTransaction = async (draft: DetachedSignablePayload, authority: string) => {
    if (!appSession || state.phase !== 'approved') {
      throw new Error(`Connect session is not ready for signing (${state.phase}).`);
    }
    if (!approvedSigningPublicKey || approvedAccountId !== authority) {
      throw new Error(
        `Connect approved ${approvedAccountId || 'no account'}, but this transaction is authorized by ${authority}.`
      );
    }
    assertSigningPublicKeyControlsAccount(authority, approvedSigningPublicKey);
    const signingSession = appSession;
    const signingGeneration = generation;
    const signingKey = Uint8Array.from(approvedSigningPublicKey);
    if (state.pendingRequest) {
      throw new Error('another wallet signature request is already in flight');
    }
    state.pendingRequest = true;
    touch(state);
    try {
      const signature = await signingSession.signTransaction(validatedTransactionPayloadBytes(draft));
      if (
        signingGeneration !== generation ||
        appSession !== signingSession ||
        state.phase !== 'approved'
      ) {
        throw new Error('Connect session changed before the wallet signature could be verified.');
      }
      return await verifyPreparedTransactionSignature(draft, signature, signingKey);
    } finally {
      state.pendingRequest = false;
      touch(state);
    }
  };

  const postCanonicalJson: ToriiCanonicalJsonPost = async ({ path, authority, body }) => {
    if (!appSession || !canonicalRequestAuth || !canonicalRequestNetworkId || state.phase !== 'approved') {
      throw new Error(`Connect session is not ready for canonical Torii authorization (${state.phase}).`);
    }
    if (!approvedSigningPublicKey || approvedAccountId !== authority) {
      throw new Error(
        `Connect approved ${approvedAccountId || 'no account'}, but this request is authorized by ${authority}.`
      );
    }
    if (!path.startsWith('/') || path.startsWith('//') || path.includes('?') || path.includes('#')) {
      throw new Error('Canonical Torii JSON POST path must be an exact root-relative path without query or fragment.');
    }
    assertSigningPublicKeyControlsAccount(authority, approvedSigningPublicKey);
    const signingSession = appSession;
    const signingAuth = canonicalRequestAuth;
    const signingNetworkId = canonicalRequestNetworkId;
    const signingGeneration = generation;
    const baseUrl = toValue(toriiUrl);
    if (state.pendingRequest) {
      throw new Error('another wallet signature request is already in flight');
    }
    state.pendingRequest = true;
    touch(state);
    try {
      const request = await buildCanonicalJsonRequest({
        accountId: authority,
        networkId: signingNetworkId,
        method: 'POST',
        path,
        body,
        sign: signingAuth.sign
      });
      if (
        signingGeneration !== generation ||
        appSession !== signingSession ||
        canonicalRequestAuth !== signingAuth ||
        canonicalRequestNetworkId !== signingNetworkId ||
        state.phase !== 'approved'
      ) {
        throw new Error('Connect session changed before the canonical request signature could be used.');
      }
      return await fetch(new URL(path, `${baseUrl}/`).toString(), request);
    } finally {
      state.pendingRequest = false;
      touch(state);
    }
  };

  return { state, start, close, signPreparedTransaction, postCanonicalJson };
};
