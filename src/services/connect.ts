import {
  NetworkId,
  TORII_CANONICAL_REQUEST_DOMAIN_TAG,
  createConnectAppSession,
  createConnectCanonicalRequestAuth,
  createConnectSessionPreview,
  registerConnectSession as registerConnectSessionBase,
  resolveConnectLaunchUriForProtocol,
  toHex
} from '@iroha/iroha-js/connect-browser';
import type {
  BrowserConnectSessionPreview,
  BrowserConnectSessionResponse
} from '@iroha/iroha-js/connect-browser';
import type { ConnectPreview, ConnectSessionResponse } from '@/types';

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

export const shouldAllowInsecureConnectWebSocket = (baseUrl: string) => {
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'http:') return false;
    const host = url.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  } catch {
    return false;
  }
};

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
  networkIdLiteral: string,
  node?: string
): Promise<RegisteredConnectSession> => {
  const normalizedNode = node?.trim() || null;
  const sdkPreview = createConnectSessionPreview({
    networkId: NetworkId.parse(networkIdLiteral.trim()),
    node: normalizedNode
  });
  const sdkResponse = await registerConnectSessionBase(toriiUrl, sdkPreview, {
    node: normalizedNode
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
) => resolveConnectLaunchUriForProtocol('wallet', preview, session);
