import { buildCanonicalJsonRequest } from '@iroha/iroha-js/canonical-request';
import {
  ConnectApprovalRejectedError,
  ConnectSessionClosedError
} from '@iroha/iroha-js/connect-browser';
import type {
  BrowserConnectAppSession,
  BrowserConnectCanonicalRequestAuth,
  BrowserConnectSessionPreview
} from '@iroha/iroha-js/connect-browser';
import { reactive, toValue, watch, type MaybeRefOrGetter } from 'vue';
import {
  createConnectAppSession,
  createConnectCanonicalRequestAuth,
  SORASWAP_CONNECT_PERMISSIONS,
  shouldAllowInsecureConnectWebSocket,
  toHex,
  type RegisteredConnectSession
} from '@/services/connect';
import {
  validatedTransactionPayloadBytes,
  verifyPreparedTransactionSignature
} from '@/services/connectSignature';
import type {
  DetachedSignablePayload,
  LiveConnectState,
  ToriiCanonicalJsonPost
} from '@/types';

const createInitialState = (): LiveConnectState => ({
  phase: 'idle',
  socketState: 'closed',
  sessionId: null,
  approvedAccountId: null,
  signingPublicKeyHex: null,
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
    appName: MaybeRefOrGetter<string>;
    appUrl: MaybeRefOrGetter<string>;
  }
) => {
  const state = reactive<LiveConnectState>(createInitialState());
  let appSession: BrowserConnectAppSession | null = null;
  let canonicalRequestAuth: BrowserConnectCanonicalRequestAuth | null = null;
  let canonicalRequestNetworkId: BrowserConnectSessionPreview['networkId'] | null = null;
  let approvedSigningPublicKey: Uint8Array | null = null;
  let approvedAccountId: string | null = null;
  let generation = 0;

  const resetSession = () => {
    appSession = null;
    canonicalRequestAuth = null;
    canonicalRequestNetworkId = null;
    approvedSigningPublicKey = null;
    approvedAccountId = null;
  };

  const close = (reason = 'app closed connect session') => {
    generation += 1;
    const session = appSession;
    resetSession();
    session?.close(reason);
    try {
      session?.socket.close();
    } catch {
      // The SDK session may already have closed the browser socket.
    }
    Object.assign(state, createInitialState(), {
      phase: 'closed',
      lastUpdatedAt: Date.now()
    });
  };

  const start = (registered: RegisteredConnectSession) => {
    generation += 1;
    const currentGeneration = generation;
    const previousSession = appSession;
    resetSession();
    previousSession?.close('replaced by newer connect session');
    Object.assign(state, createInitialState(), {
      phase: 'registered',
      socketState: 'opening',
      sessionId: registered.preview.sid,
      lastUpdatedAt: Date.now()
    });

    const nextSession = createConnectAppSession({
      baseUrl: toValue(toriiUrl),
      preview: registered.sdkPreview,
      session: registered.sdkResponse,
      permissions: SORASWAP_CONNECT_PERMISSIONS,
      appMeta: {
        name: toValue(input.appName),
        url: toValue(input.appUrl) || null
      },
      allowInsecure: shouldAllowInsecureConnectWebSocket(toValue(toriiUrl))
    });
    appSession = nextSession;
    canonicalRequestNetworkId = registered.sdkPreview.networkId;

    nextSession.socket.addEventListener('open', () => {
      if (currentGeneration !== generation) return;
      state.phase = 'awaiting_approval';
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
      resetSession();
      state.socketState = 'closed';
      if (state.phase !== 'rejected' && state.phase !== 'error') state.phase = 'closed';
      if (event.reason) state.lastError ||= event.reason;
      touch(state);
    });

    void nextSession.waitForApproval().then(
      async (approval) => {
        if (currentGeneration !== generation) return;
        try {
          const nextCanonicalRequestAuth = await createConnectCanonicalRequestAuth(nextSession);
          if (currentGeneration !== generation || appSession !== nextSession) return;
          if (nextCanonicalRequestAuth.authAccountId !== approval.accountId) {
            throw new Error(
              'Connect canonical-request signer is bound to a different approved account.'
            );
          }
          canonicalRequestAuth = nextCanonicalRequestAuth;
        } catch (error) {
          if (currentGeneration !== generation) return;
          resetSession();
          nextSession.close('wallet approval could not authorize canonical Torii requests');
          state.phase = 'error';
          state.socketState = 'closed';
          state.approvedAccountId = null;
          state.signingPublicKeyHex = null;
          state.lastError = error instanceof Error ? error.message : String(error);
          touch(state);
          return;
        }
        approvedSigningPublicKey = Uint8Array.from(approval.signingPublicKey);
        approvedAccountId = approval.accountId;
        state.phase = 'approved';
        state.socketState =
          nextSession.socket.readyState === WebSocket.OPEN ? 'open' : state.socketState;
        state.approvedAccountId = approval.accountId;
        state.signingPublicKeyHex = toHex(approval.signingPublicKey);
        state.lastError = null;
        touch(state);
      },
      (error: unknown) => {
        if (currentGeneration !== generation) return;
        resetSession();
        try {
          nextSession.socket.close();
        } catch {
          // A rejected/closed SDK session may already have closed the socket.
        }
        state.socketState = 'closed';
        state.phase =
          error instanceof ConnectApprovalRejectedError
            ? 'rejected'
            : error instanceof ConnectSessionClosedError
              ? 'closed'
              : 'error';
        state.lastError = error instanceof Error ? error.message : String(error);
        touch(state);
      }
    );
  };

  watch(
    () => [toValue(toriiUrl), toValue(input.appName), toValue(input.appUrl)] as const,
    () => {
      if (!appSession && state.sessionId === null) return;
      close('runtime settings changed');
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
    const signingSession = appSession;
    const signingGeneration = generation;
    const signingKey = Uint8Array.from(approvedSigningPublicKey);
    if (state.pendingRequest) {
      throw new Error('another wallet signature request is already in flight');
    }
    state.pendingRequest = true;
    state.lastError = null;
    touch(state);
    try {
      const signature = await signingSession.signTransaction(
        validatedTransactionPayloadBytes(draft)
      );
      if (
        signingGeneration !== generation ||
        appSession !== signingSession ||
        state.phase !== 'approved'
      ) {
        throw new Error('Connect session changed before the wallet signature could be verified.');
      }
      return await verifyPreparedTransactionSignature(draft, signature, signingKey);
    } catch (error) {
      state.lastError = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      state.pendingRequest = false;
      touch(state);
    }
  };

  const postCanonicalJson: ToriiCanonicalJsonPost = async ({ path, authority, body }) => {
    if (
      !appSession ||
      !canonicalRequestAuth ||
      !canonicalRequestNetworkId ||
      state.phase !== 'approved'
    ) {
      throw new Error(
        `Connect session is not ready for canonical Torii authorization (${state.phase}).`
      );
    }
    if (!approvedSigningPublicKey || approvedAccountId !== authority) {
      throw new Error(
        `Connect approved ${approvedAccountId || 'no account'}, but this request is authorized by ${authority}.`
      );
    }
    if (!path.startsWith('/') || path.startsWith('//') || path.includes('?') || path.includes('#')) {
      throw new Error(
        'Canonical Torii JSON POST path must be an exact root-relative path without query or fragment.'
      );
    }
    const signingSession = appSession;
    const signingAuth = canonicalRequestAuth;
    const signingNetworkId = canonicalRequestNetworkId;
    const signingGeneration = generation;
    const baseUrl = toValue(toriiUrl);
    if (state.pendingRequest) {
      throw new Error('another wallet signature request is already in flight');
    }
    state.pendingRequest = true;
    state.lastError = null;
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
        throw new Error(
          'Connect session changed before the canonical request signature could be used.'
        );
      }
      return await fetch(new URL(path, `${baseUrl}/`).toString(), request);
    } catch (error) {
      state.lastError = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      state.pendingRequest = false;
      touch(state);
    }
  };

  return { state, start, close, signPreparedTransaction, postCanonicalJson };
};
