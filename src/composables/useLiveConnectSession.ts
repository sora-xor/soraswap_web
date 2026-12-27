import { readConnectPermissions } from '@/services/connectPermissions';
import { contractRequestBody } from '@/services/contractRequest';
import { ToriiBrowserClient } from '@iroha/iroha-js/torii-browser';
import { buildCanonicalJsonRequest } from '@iroha/iroha-js/canonical-request';
import {
  ConnectApprovalRejectedError,
  ConnectSessionClosedError,
  ConnectSignRequestError
} from '@iroha/iroha-js/connect-browser';
import type {
  BrowserConnectAppSession,
  BrowserConnectCanonicalRequestAuth,
  BrowserConnectSessionPreview
} from '@iroha/iroha-js/connect-browser';
import { computed, onScopeDispose, reactive, toValue, watch, type MaybeRefOrGetter } from 'vue';
import {
  createConnectAppSession,
  createConnectCanonicalRequestAuth,
  retireConnectSession,
  TORII_CANONICAL_REQUEST_DOMAIN_TAG,
  SORASWAP_CONNECT_PERMISSIONS,
  connectFetch,
  toHex,
  type RegisteredConnectSession
} from '@/services/connect';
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
  canSignTransactions: false,
  canRetryWithApproval: false,
  transactionSigningBlocker: null,
  canAuthorizeTorii: false,
  pendingRequest: false,
  lastError: null,
  lastUpdatedAt: null
});

const touch = (state: LiveConnectState) => {
  state.lastUpdatedAt = Date.now();
};

const waitForViewRetry = async (response: Response, signal?: AbortSignal) => {
  // Leave the original error readable by the caller when Torii did not request a short wait.
  const error = await response.clone().json().catch(() => null);
  signal?.throwIfAborted();
  const seconds = error?.details?.retry_after_seconds;
  if (error?.code !== 'proof_rate_limited' || error.details?.endpoint !== 'v1/contracts/view' ||
      !Number.isSafeInteger(seconds) || seconds < 1 || seconds > 5) return false;
  await new Promise<void>((resolve, reject) => {
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, seconds * 1000);
    const cancel = () => {
      globalThis.clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', cancel, { once: true });
  });
  return true;
};

export const useLiveConnectSession = (
  toriiUrl: MaybeRefOrGetter<string>,
  input: {
    appName: MaybeRefOrGetter<string>;
    appUrl: MaybeRefOrGetter<string>;
  }
) => {
  const state = reactive<LiveConnectState>(createInitialState());
  // An approved account can recover its receipts without granting new signatures.
  const approvedAccount = computed(() => state.phase === 'approved' ? state.approvedAccountId : null);
  const mutationAuthority = computed(() =>
    state.canSignTransactions && state.canAuthorizeTorii ? approvedAccount.value : null
  );
  let appSession: BrowserConnectAppSession | null = null;
  let canonicalRequestAuth: BrowserConnectCanonicalRequestAuth | null = null;
  let canonicalRequestNetworkId: BrowserConnectSessionPreview['networkId'] | null = null;
  let approvedSigningPublicKey: Uint8Array | null = null;
  let approvedAccountId: string | null = null;
  let networkPrefix: number | null = null;
  let generation = 0;
  let registeredSession: { baseUrl: string; session: RegisteredConnectSession } | null = null;
  const retire = (previous = registeredSession) => {
    if (registeredSession === previous) registeredSession = null;
    if (previous) void retireConnectSession(previous.baseUrl, previous.session).catch(() => {});
  };

  const resetSession = () => {
    appSession = null;
    canonicalRequestAuth = null;
    canonicalRequestNetworkId = null;
    approvedSigningPublicKey = null;
    approvedAccountId = null;
    networkPrefix = null;
  };

  const close = (reason = 'app closed connect session') => {
    generation += 1;
    const session = appSession;
    resetSession();
    const previous = registeredSession;
    registeredSession = null;
    void Promise.resolve(session?.close(reason)).catch(() => {}).finally(() => retire(previous));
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
    const previousRegistration = registeredSession;
    registeredSession = null;
    void Promise.resolve(previousSession?.close('replaced by newer connect session')).catch(() => {}).finally(() => retire(previousRegistration));
    const baseUrl = toValue(toriiUrl);
    registeredSession = { baseUrl, session: registered };
    const torii = new ToriiBrowserClient(baseUrl, {
      networkId: registered.sdkPreview.networkId, timeoutMs: 15000, fetchImpl: connectFetch
    });
    Object.assign(state, createInitialState(), {
      phase: 'registered',
      socketState: 'opening',
      sessionId: registered.preview.sid,
      lastUpdatedAt: Date.now()
    });

    const nextSession = createConnectAppSession({
      baseUrl,
      inspectAccountIdentity: (account, options) => torii.inspectAccountIdentity(account, options),
      preview: registered.sdkPreview,
      session: registered.sdkResponse,
      permissions: SORASWAP_CONNECT_PERMISSIONS,
      appMeta: {
        name: toValue(input.appName),
        url: toValue(input.appUrl) || null
      },
      fetchImpl: connectFetch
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
      // Invalidate a pending approval immediately, including one that is
      // still verifying its permissions when the socket fails.
      close('Wallet connection failed');
      state.phase = 'error';
      state.lastError = 'The wallet connection failed. Check your connection and try again.';
      touch(state);
    });
    nextSession.socket.addEventListener('close', (event) => {
      if (currentGeneration !== generation) return;
      generation += 1;
      retire();
      resetSession();
      state.approvedAccountId = null;
      state.signingPublicKeyHex = null;
      state.pendingRequest = false;
      state.canSignTransactions = false;
      state.canRetryWithApproval = false;
      state.transactionSigningBlocker = null;
      state.canAuthorizeTorii = false;
      state.socketState = 'closed';
      if (state.phase !== 'rejected' && state.phase !== 'error') state.phase = 'closed';
      if (event.reason) state.lastError ||= event.reason;
      touch(state);
    });

    void nextSession.waitForApproval().then(
      async (approval) => {
        if (currentGeneration !== generation) return;
        try {
          const grants = readConnectPermissions(approval.permissionBytes);
          const authGranted = grants?.methods.includes('sign_raw') &&
            (grants.resources === null || grants.resources.includes(TORII_CANONICAL_REQUEST_DOMAIN_TAG));
          let nextCanonicalRequestAuth: BrowserConnectCanonicalRequestAuth | null = null;
          if (authGranted) {
            try {
              nextCanonicalRequestAuth = await createConnectCanonicalRequestAuth(nextSession);
            } catch (error) {
              if (currentGeneration !== generation || appSession !== nextSession) return;
              // A wallet without a registered off-chain key can still share its account.
              if (error instanceof ConnectSignRequestError && error.code === 'SIGNING_KEY_REQUIRED') {
                state.lastError = 'This account needs a registered off-chain signing key for Torii requests. Reconnect after wallet setup to trade. You can still check balances and transaction status.';
              } else {
                state.lastError = error instanceof Error && error.name === 'TimeoutError'
                  ? 'Torii took too long to verify your signing key. You can still view your account.'
                  : error instanceof Error ? error.message : String(error);
              }
            }
          }
          if (currentGeneration !== generation || appSession !== nextSession) return;
          if (nextCanonicalRequestAuth && nextCanonicalRequestAuth.authAccountId !== approval.accountId) {
            throw new Error(
              'Connect canonical-request signer is bound to a different approved account.'
            );
          }
          // Connect accepts multiple controllers, but /v1/contracts/call decodes
          // detached signatures strictly as Ed25519. Keep sign_raw independent.
          let transactionSigningBlocker: string | null = null;
          const transactionGranted = grants?.methods.includes('sign_transaction');
          if (approval.signingAlgorithm !== 'ed25519') {
            transactionSigningBlocker = 'Trading requires an Ed25519 account. You can still view this account in Wallet.';
          } else if (!transactionGranted) {
            transactionSigningBlocker = 'This wallet has not granted transaction signing.';
          } else {
            const capabilities = await torii.getAccountCapabilities();
            if (currentGeneration !== generation || appSession !== nextSession) return;
            if (capabilities.network_id !== registered.sdkPreview.networkId.toString()) throw new Error('Wallet signer network changed.');
            if (capabilities.allowed_signing.includes('ed25519')) {
              networkPrefix = capabilities.network_prefix;
            } else {
              transactionSigningBlocker = 'This network does not allow Ed25519 transaction signing.';
            }
          }
          canonicalRequestAuth = nextCanonicalRequestAuth;
          state.transactionSigningBlocker = transactionSigningBlocker;
          state.canSignTransactions = networkPrefix !== null;
          state.canAuthorizeTorii = !!nextCanonicalRequestAuth;
          // A new grant cannot fix an incompatible controller or network.
          state.canRetryWithApproval = approval.signingAlgorithm === 'ed25519' &&
            (!transactionGranted || (state.canSignTransactions && !state.canAuthorizeTorii));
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
          nextSession.socket.readyState === 1 ? 'open' : state.socketState;
        state.approvedAccountId = approval.accountId;
        state.signingPublicKeyHex = toHex(approval.signingPublicKey);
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
    },
    { flush: 'sync' }
  );

  onScopeDispose(() => close('Connect component disposed'));

  const signPreparedTransaction = async (draft: DetachedSignablePayload, authority: string) => {
    if (!appSession || appSession.socket.readyState !== 1 || state.phase !== 'approved' || !state.canSignTransactions || networkPrefix === null) {
      throw new Error(`Connect session is not ready for signing (${state.phase}).`);
    }
    if (!approvedSigningPublicKey || approvedAccountId !== authority) {
      throw new Error(
        `Connect approved ${approvedAccountId || 'no account'}, but this transaction is authorized by ${authority}.`
      );
    }
    const signingSession = appSession;
    const signingGeneration = generation;
    const prefix = networkPrefix;
    const signingKey = Uint8Array.from(approvedSigningPublicKey);
    if (state.pendingRequest) {
      throw new Error('another wallet signature request is already in flight');
    }
    state.pendingRequest = true;
    state.lastError = null;
    touch(state);
    try {
      const { validatedTransactionPayloadBytes, verifyPreparedTransactionSignature } = await import('@/services/connectSignature');
      if (signingGeneration !== generation || appSession !== signingSession || signingSession.socket.readyState !== 1) {
        throw new Error('Connect session changed before signing.');
      }
      const signature = await signingSession.signTransaction(
        validatedTransactionPayloadBytes(draft, prefix)
      );
      const verified = await verifyPreparedTransactionSignature(draft, signature, signingKey, prefix);
      if (
        signingGeneration !== generation ||
        appSession !== signingSession ||
        signingSession.socket.readyState !== 1 ||
        state.phase !== 'approved'
      ) {
        throw new Error('Connect session changed before the wallet signature could be verified.');
      }
      return verified;
    } catch (error) {
      if (signingGeneration === generation) state.lastError = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      if (signingGeneration === generation) { state.pendingRequest = false; touch(state); }
    }
  };

  const postCanonicalJson: ToriiCanonicalJsonPost = async ({ path, authority, body, signal, beforeDispatch }) => {
    signal?.throwIfAborted();
    if (
      !appSession ||
      appSession.socket.readyState !== 1 ||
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
    const baseUrl = toValue(toriiUrl);
    const origin = new URL(baseUrl).origin;
    const target = new URL(path, origin);
    if (target.origin !== origin || target.pathname !== path || target.search || target.hash) {
      throw new Error(
        'Canonical Torii JSON POST path must be an exact root-relative path without query or fragment.'
      );
    }
    const signingSession = appSession;
    const signingAuth = canonicalRequestAuth;
    const signingNetworkId = canonicalRequestNetworkId;
    const signingGeneration = generation;
    if (state.pendingRequest) {
      throw new Error('another wallet signature request is already in flight');
    }
    state.pendingRequest = true;
    state.lastError = null;
    touch(state);
    try {
      const bodyText = contractRequestBody(body);
      const assertCurrent = () => {
        signal?.throwIfAborted();
        if (
          signingGeneration !== generation ||
          appSession !== signingSession ||
          signingSession.socket.readyState !== 1 ||
          canonicalRequestAuth !== signingAuth ||
          canonicalRequestNetworkId !== signingNetworkId ||
          state.phase !== 'approved'
        ) {
          throw new Error('Connect session changed before the canonical request signature could be used.');
        }
      };
      const signAndPost = async () => {
        assertCurrent();
        const request = await buildCanonicalJsonRequest({
          accountId: authority,
          networkId: signingNetworkId,
          baseUrl,
          nativeIdentity: signingAuth.nativeIdentity,
          // Torii verifies sign_raw against the registered off-chain key.
          // The wallet approval key separately signs the transaction itself.
          publicKey: signingAuth.publicKey,
          method: 'POST',
          path,
          bodyText,
          sign: signingAuth.sign
        });
        assertCurrent();
        // Bound the HTTP round trip, including response body reads, without
        // consuming this budget while the wallet is waiting for approval.
        const timeout = AbortSignal.timeout(15_000);
        const transport = signal ? AbortSignal.any([signal, timeout]) : timeout;
        beforeDispatch?.();
        try {
          return await fetch(target, { ...request, signal: transport, redirect: 'error' });
        } catch (error) {
          signal?.throwIfAborted();
          if (timeout.aborted) throw new Error('Torii did not respond within 15 seconds.', { cause: error });
          throw error;
        }
      };
      const response = await signAndPost();
      if (path === '/v1/contracts/view' && response.status === 429 && await waitForViewRetry(response, signal)) {
        return await signAndPost();
      }
      return response;
    } catch (error) {
      if (signingGeneration === generation) state.lastError = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      if (signingGeneration === generation) { state.pendingRequest = false; touch(state); }
    }
  };

  return { state, approvedAccount, mutationAuthority, start, close, signPreparedTransaction, postCanonicalJson };
};
