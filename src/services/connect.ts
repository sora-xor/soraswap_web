import {
  NetworkId,
  TORII_CANONICAL_REQUEST_DOMAIN_TAG,
  buildConnectTokenProtocol,
  buildConnectWebSocketUrl,
  createConnectAppSession,
  createConnectCanonicalRequestAuth,
  createConnectSessionPreview,
  registerConnectSession as registerConnectSessionBase,
  resolveConnectLaunchUri,
  toBase64Url,
  toHex
} from '@iroha/iroha-js/connect-browser';
import type { ConnectPreview, ConnectSessionResponse } from '@/types';

export {
  buildConnectTokenProtocol,
  buildConnectWebSocketUrl,
  createConnectAppSession,
  createConnectCanonicalRequestAuth,
  resolveConnectLaunchUri,
  TORII_CANONICAL_REQUEST_DOMAIN_TAG,
  toBase64Url,
  toHex
};

export const SORASWAP_CONNECT_PERMISSIONS = Object.freeze({
  methods: Object.freeze(['sign_transaction', 'sign_raw'] as const),
  resources: Object.freeze([TORII_CANONICAL_REQUEST_DOMAIN_TAG] as const)
});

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

export const createConnectPreview = (networkId: string, node?: string): ConnectPreview =>
  createConnectSessionPreview({
    networkId: NetworkId.parse(networkId.trim()),
    node: node?.trim() || null
  });

export const registerConnectSession = (
  toriiUrl: string,
  preview: ConnectPreview,
  node?: string
): Promise<ConnectSessionResponse> =>
  registerConnectSessionBase(toriiUrl, preview, {
    node: node?.trim() || null
  });
