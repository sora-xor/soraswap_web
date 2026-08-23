import {
  ConnectApprovalRejectedError,
  ConnectSessionClosedError,
  createConnectAppSession,
  toHex,
} from '@iroha/iroha-js/connect-browser';
import type { BrowserConnectAppSession } from '@iroha/iroha-js/connect-browser';
import { reactive, toValue, type MaybeRefOrGetter } from 'vue';
import {
  shouldAllowInsecureConnectWebSocket,
  type RegisteredConnectSession,
} from '@/services/connect';
import {
  CONTRACT_CALL_SIGNING_DOMAIN,
  type ConnectWalletSignatureRequest,
} from '@/services/connectSignature';
import type { ConnectWalletSignature, LiveConnectState } from '@/types';

const DEFAULT_PERMISSIONS = {
  methods: ['sign_raw'],
  events: [],
  resources: [CONTRACT_CALL_SIGNING_DOMAIN],
} as const;

const createInitialState = (): LiveConnectState => ({
  phase: 'idle',
  socketState: 'closed',
  sessionId: null,
  approvedAccountId: null,
  signingPublicKeyHex: null,
  pendingRequest: false,
  lastError: null,
  lastUpdatedAt: null,
});

const base64ToBytes = (value: string) => {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
};

const bytesToBase64 = (value: Uint8Array) => btoa(String.fromCharCode(...value));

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
  let activeSession: BrowserConnectAppSession | null = null;
  let sessionGeneration = 0;

  const reset = () => {
    Object.assign(state, createInitialState());
  };

  const close = (reason = 'app closed connect session') => {
    sessionGeneration += 1;
    const session = activeSession;
    activeSession = null;
    session?.close(reason);
    reset();
    state.phase = 'closed';
    touch(state);
  };

  const start = (registered: RegisteredConnectSession) => {
    sessionGeneration += 1;
    const generation = sessionGeneration;
    activeSession?.close('replaced by newer connect session');
    activeSession = null;
    reset();
    state.phase = 'registered';
    state.socketState = 'opening';
    state.sessionId = registered.preview.sid;
    touch(state);

    const session = createConnectAppSession({
      baseUrl: toValue(toriiUrl),
      preview: registered.sdkPreview,
      session: registered.sdkResponse,
      permissions: DEFAULT_PERMISSIONS,
      appMeta: {
        name: toValue(input.appName),
        url: toValue(input.appUrl) || null,
      },
      allowInsecure: shouldAllowInsecureConnectWebSocket(toValue(toriiUrl)),
    });
    activeSession = session;

    session.socket.addEventListener('open', () => {
      if (generation !== sessionGeneration) return;
      state.phase = 'awaiting_approval';
      state.socketState = 'open';
      touch(state);
    });
    session.socket.addEventListener('close', () => {
      if (generation !== sessionGeneration) return;
      activeSession = null;
      state.socketState = 'closed';
      if (state.phase !== 'rejected' && state.phase !== 'error') {
        state.phase = 'closed';
      }
      touch(state);
    });

    void session.waitForApproval().then(
      (approval) => {
        if (generation !== sessionGeneration) return;
        state.phase = 'approved';
        state.socketState = 'open';
        state.approvedAccountId = approval.accountId;
        state.signingPublicKeyHex = toHex(approval.signingPublicKey);
        touch(state);
      },
      (error: unknown) => {
        if (generation !== sessionGeneration) return;
        state.socketState = 'closed';
        state.phase = error instanceof ConnectApprovalRejectedError
          ? 'rejected'
          : error instanceof ConnectSessionClosedError
            ? 'closed'
            : 'error';
        state.lastError = error instanceof Error ? error.message : String(error);
        touch(state);
      }
    );
  };

  const requestWalletSignature = async (
    request: ConnectWalletSignatureRequest
  ): Promise<ConnectWalletSignature> => {
    const session = activeSession;
    if (!session || state.phase !== 'approved') {
      throw new Error(`Connect session is not ready for signing (${state.phase}).`);
    }
    if (state.pendingRequest) {
      throw new Error('another wallet signature request is already in flight');
    }

    state.pendingRequest = true;
    state.lastError = null;
    touch(state);
    try {
      const signature = await session.signRaw(
        request.domainTag,
        base64ToBytes(request.bytesBase64)
      );
      return {
        algorithmCode: 0,
        algorithmLabel: 'Ed25519',
        signatureHex: toHex(signature),
        signatureBase64: bytesToBase64(signature),
      };
    } catch (error) {
      state.lastError = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      state.pendingRequest = false;
      touch(state);
    }
  };

  return {
    state,
    start,
    close,
    requestWalletSignature,
  };
};
