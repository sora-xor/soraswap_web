import {
  buildConnectTokenProtocol as buildConnectTokenProtocolBase,
  buildConnectWebSocketUrl as buildConnectWebSocketUrlBase,
  createConnectAppSession,
  deleteConnectSession,
  rewriteConnectUriProtocol,
  createConnectSessionPreview,
  NetworkId,
  openConnectWebSocket as openConnectWebSocketBase,
  registerConnectSession as registerConnectSessionBase,
  toBase64Url,
  toHex,
} from '@iroha/iroha-js/connect-browser';
import { ToriiBrowserClient } from '@iroha/iroha-js/torii-browser';
import type { ConnectPreview, ConnectSessionResponse } from '@/types';

export { toBase64Url };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const normalizeOptionalUri = (value: string | null | undefined) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

const assertConnectToriiUrl = (value: string) => {
  const url = new URL(value);
  if (value.trim() !== value || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Wallet pairing requires an HTTPS Torii URL without credentials, query parameters, or a fragment. Configure it in More.');
  }
};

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

export const buildConnectWebSocketUrl = (
  baseUrl: string,
  sid: string,
  role: 'app' | 'wallet'
) => buildConnectWebSocketUrlBase(baseUrl, sid, role);

export const createConnectPreview = async (
  toriiUrl: string,
  expectedNetworkId = ''
): Promise<ConnectPreview> => {
  assertConnectToriiUrl(toriiUrl);
  // A chain label is not a signing identity. Cross-check the endpoint's exact
  // genesis hash and, when configured, require the application's network pin.
  const expected = expectedNetworkId.trim() ? NetworkId.parse(expectedNetworkId.trim()) : null;
  const torii = new ToriiBrowserClient(toriiUrl, { timeoutMs: 15000 });
  const capabilities = await torii.getAccountCapabilities();
  const networkId = NetworkId.parse(capabilities.network_id);
  const genesis = await torii.getExplorerBlock(1);
  if (!isRecord(genesis)
    || genesis.height !== 1 || genesis.prev_block_hash !== null || genesis.hash !== networkId.toString()) {
    throw new Error('Torii network identity does not match its genesis block.');
  }
  if (expected && !expected.equals(networkId)) {
    throw new Error('Torii network identity does not match the configured Connect network pin.');
  }
  const preview = createConnectSessionPreview({
    networkId,
    node: toriiUrl,
  });

  return {
    networkId: networkId.toString(),
    node: toriiUrl,
    sid: preview.sidBase64Url,
    sidBytesHex: toHex(preview.sidBytes),
    nonceHex: toHex(preview.nonce),
    privateKeyHex: toHex(preview.appKeyPair.privateKey),
    publicKeyHex: toHex(preview.appKeyPair.publicKey),
    walletUri: preview.walletUri,
    appUri: preview.appUri,
    wsUrl: preview.wsUrl,
    createdAt: preview.createdAt,
  };
};

const fromHex = (value: string) => {
  if (!/^(?:[0-9a-f]{2})+$/i.test(value)) throw new Error('Invalid Connect preview bytes.');
  return Uint8Array.from(value.match(/../g)!, (pair) => Number.parseInt(pair, 16));
};

export const toSdkConnectPreview = (preview: ConnectPreview) => {
  // Reconstruct the opaque NetworkId outside Vue's reactive proxy graph.
  const canonical = createConnectSessionPreview({
    networkId: NetworkId.parse(preview.networkId),
    node: preview.node,
    nonce: fromHex(preview.nonceHex),
    appKeyPair: {
      privateKey: fromHex(preview.privateKeyHex),
      publicKey: fromHex(preview.publicKeyHex)
    }
  });
  if (canonical.sidBase64Url !== preview.sid || toHex(canonical.sidBytes) !== preview.sidBytesHex) {
    throw new Error('Connect preview identity has changed. Create a new session.');
  }
  return canonical;
};

export const registerConnectSession = async (
  toriiUrl: string,
  preview: ConnectPreview
): Promise<ConnectSessionResponse> => {
  assertConnectToriiUrl(toriiUrl);
  return registerConnectSessionBase(toriiUrl, toSdkConnectPreview(preview), { node: preview.node });
};

export const openConnectAppSession = (
  toriiUrl: string,
  preview: ConnectPreview,
  session: ConnectSessionResponse,
  appMeta: { name: string; url: string | null }
) => {
  assertConnectToriiUrl(toriiUrl);
  const sdkPreview = toSdkConnectPreview(preview);
  if (session.sid !== preview.sid || session.network_id !== preview.networkId
    || session.app_pk !== toBase64Url(sdkPreview.appKeyPair.publicKey)
    || session.nonce !== toBase64Url(sdkPreview.nonce)) {
    throw new Error('Connect session does not match the registered preview.');
  }
  const torii = new ToriiBrowserClient(toriiUrl, {
    networkId: sdkPreview.networkId,
    timeoutMs: 15000
  });
  return createConnectAppSession({
    baseUrl: toriiUrl,
    preview: sdkPreview,
    session,
    appMeta,
    permissions: { methods: ['sign_transaction', 'sign_raw'], events: [], resources: null },
    inspectAccountIdentity: (accountId, options) => torii.inspectAccountIdentity(accountId, options),
    allowInsecure: shouldAllowInsecureConnectWebSocket(toriiUrl)
  });
};

export const retireConnectSession = (preview: ConnectPreview, session: ConnectSessionResponse) =>
  deleteConnectSession(preview.node, session.sid, { tokenManagement: session.token_management });

export const buildConnectTokenProtocol = (token: string) => buildConnectTokenProtocolBase(token);

export const resolveConnectLaunchUri = (
  role: 'wallet' | 'app',
  preview: Pick<ConnectPreview, 'walletUri' | 'appUri'> | null,
  session: Pick<ConnectSessionResponse, 'wallet_uri' | 'app_uri'> | null
) => {
  const canonical =
    role === 'wallet'
      ? normalizeOptionalUri(session?.wallet_uri)
      : normalizeOptionalUri(session?.app_uri);
  if (canonical && role === 'wallet') return rewriteConnectUriProtocol(canonical, 'fearless');
  if (canonical) return canonical;
  return role === 'wallet'
    ? normalizeOptionalUri(preview?.walletUri) || ''
    : normalizeOptionalUri(preview?.appUri) || '';
};

export const openConnectWebSocket = (
  baseUrl: string,
  sid: string,
  token: string,
  role: 'app' | 'wallet'
) =>
  openConnectWebSocketBase(baseUrl, sid, token, role, {
    allowInsecure: shouldAllowInsecureConnectWebSocket(baseUrl),
  });
