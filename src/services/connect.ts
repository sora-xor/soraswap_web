import {
  NetworkId,
  TORII_CANONICAL_REQUEST_DOMAIN_TAG,
  createConnectAppSession,
  createConnectCanonicalRequestAuth,
  createConnectSessionPreview,
  deleteConnectSession,
  registerConnectSession as registerConnectSessionBase,
  resolveConnectLaunchUriForProtocol,
  toHex
} from '@iroha/iroha-js/connect-browser';
import type {
  BrowserConnectSessionPreview,
  BrowserConnectSessionResponse
} from '@iroha/iroha-js/connect-browser';
import type { ConnectPreview, ConnectSessionResponse } from '@/types';
import { createToriiFetch } from '@/services/routedRead';

export {
  createConnectAppSession,
  createConnectCanonicalRequestAuth,
  TORII_CANONICAL_REQUEST_DOMAIN_TAG,
  toHex
};

export const SORASWAP_CONNECT_PERMISSIONS = Object.freeze({
  methods: Object.freeze(['sign_transaction', 'sign_raw'] as const),
  events: Object.freeze([] as const),
  resources: Object.freeze([TORII_CANONICAL_REQUEST_DOMAIN_TAG] as const)
});

export interface RegisteredConnectSession {
  preview: ConnectPreview;
  response: ConnectSessionResponse;
  sdkPreview: BrowserConnectSessionPreview;
  sdkResponse: BrowserConnectSessionResponse;
}

export const connectFetch = createToriiFetch();

const toAppPreview = (preview: BrowserConnectSessionPreview): ConnectPreview => ({
  sid: preview.sidBase64Url,
  publicKeyHex: toHex(preview.appKeyPair.publicKey),
  walletUri: preview.walletUri,
  wsUrl: preview.wsUrl,
  createdAt: preview.createdAt
});

const toAppSessionResponse = (
  response: BrowserConnectSessionResponse
): ConnectSessionResponse => ({
  sid: response.sid,
  wallet_uri: response.wallet_uri
});

export const createRegisteredConnectSession = async (
  toriiUrl: string,
  networkIdLiteral: string
): Promise<RegisteredConnectSession> => {
  const endpoint = new URL(toriiUrl);
  if (toriiUrl.trim() !== toriiUrl || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || endpoint.pathname !== '/') {
    throw new Error('Wallet pairing requires a Torii origin without credentials, path, query, or fragment.');
  }
  // Even a loopback socket cannot approve a wallet without native account inspection.
  if (endpoint.protocol !== 'https:') {
    throw new Error('Wallet pairing requires an HTTPS Torii endpoint for account verification.');
  }
  const networkId = NetworkId.parse(networkIdLiteral);
  const node = endpoint.origin;
  const sdkPreview = createConnectSessionPreview({ networkId, node });
  const sdkResponse = await registerConnectSessionBase(node, sdkPreview, {
    node,
    async fetchImpl(url, init) {
      const response = await connectFetch(url, init);
      if (response.status === 400) {
        throw new Error(
          'Torii rejected wallet pairing (HTTP 400). Check that the endpoint supports ML-KEM-768 Connect on the selected network.'
        );
      }
      return response;
    }
  });
  return {
    preview: toAppPreview(sdkPreview),
    response: toAppSessionResponse(sdkResponse),
    sdkPreview,
    sdkResponse
  };
};

export const resolveWalletConnectLaunchUri = (
  preview: Pick<ConnectPreview, 'walletUri'> | null,
  session: Pick<ConnectSessionResponse, 'wallet_uri'> | null
) => resolveConnectLaunchUriForProtocol('wallet', preview, session, 'fearless');

export const retireConnectSession = (baseUrl: string, session: RegisteredConnectSession) =>
  deleteConnectSession(baseUrl, session.sdkResponse.sid, {
    tokenManagement: session.sdkResponse.token_management,
    fetchImpl: connectFetch
  });
