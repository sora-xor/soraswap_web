import {
  createConnectSessionPreview,
  NetworkId,
  registerConnectSession as registerConnectSessionBase,
  resolveConnectLaunchUriForProtocol as resolveConnectLaunchUriBase,
  toHex,
} from '@iroha/iroha-js/connect-browser';
import type {
  BrowserConnectSessionPreview,
  BrowserConnectSessionResponse,
} from '@iroha/iroha-js/connect-browser';
import type { ConnectPreview, ConnectSessionResponse } from '@/types';

type ConnectPreviewUris = Pick<ConnectPreview, 'walletUri'>;
type ConnectSessionUris = Pick<ConnectSessionResponse, 'wallet_uri'>;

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
  createdAt: preview.createdAt,
});

const toAppSessionResponse = (
  response: BrowserConnectSessionResponse
): ConnectSessionResponse => ({
  sid: response.sid,
  wallet_uri: response.wallet_uri,
});

export const createRegisteredConnectSession = async (
  toriiUrl: string,
  networkIdLiteral: string,
  node?: string
): Promise<RegisteredConnectSession> => {
  const sdkPreview = createConnectSessionPreview({
    networkId: NetworkId.parse(networkIdLiteral),
    node: node || null,
  });
  const sdkResponse = await registerConnectSessionBase(toriiUrl, sdkPreview, {
    node: node || null,
  });
  return {
    preview: toAppPreview(sdkPreview),
    response: toAppSessionResponse(sdkResponse),
    sdkPreview,
    sdkResponse,
  };
};

export const resolveWalletConnectLaunchUri = (
  preview: ConnectPreviewUris | null,
  session: ConnectSessionUris | null
) => resolveConnectLaunchUriBase(
  'wallet',
  preview,
  session
);
