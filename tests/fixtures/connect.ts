import { createConnectSessionPreview, NetworkId, toBase64Url, toHex } from '@iroha/iroha-js/connect-browser';
import type { ConnectPreview, ConnectSessionResponse } from '@/types';

export const NETWORK_ID = 'hash:5C3E66C94E079079FF4FC46F59810B9C4EC7B2646DD45CE937831C0FDCE20C9B#44D9';
export const TORII_URL = 'https://taira.sora.org';

export const makePreview = (): ConnectPreview => {
  const sdk = createConnectSessionPreview({ networkId: NetworkId.parse(NETWORK_ID), node: TORII_URL });
  return {
    networkId: NETWORK_ID, node: TORII_URL,
    sid: sdk.sidBase64Url, sidBytesHex: toHex(sdk.sidBytes),
    nonceHex: toHex(sdk.nonce), privateKeyHex: toHex(sdk.appKeyPair.privateKey),
    publicKeyHex: toHex(sdk.appKeyPair.publicKey), walletUri: sdk.walletUri,
    appUri: sdk.appUri, wsUrl: sdk.wsUrl, createdAt: sdk.createdAt
  };
};

export const makeResponse = (preview: ConnectPreview): ConnectSessionResponse => {
  const token = (byte: number) => toBase64Url(new Uint8Array(32).fill(byte));
  const wallet = new URL(preview.walletUri);
  const app = new URL(preview.appUri);
  wallet.searchParams.set('token', token(2));
  app.searchParams.set('token', token(1));
  wallet.searchParams.set('relay', token(4));
  app.searchParams.set('relay', token(4));
  return {
    sid: preview.sid, network_id: preview.networkId,
    app_pk: app.searchParams.get('app_pk')!, nonce: app.searchParams.get('nonce')!,
    wallet_uri: wallet.toString(), app_uri: app.toString(),
    token_app: token(1), token_wallet: token(2), token_management: token(3), token_relay: token(4)
  };
};

export const jsonResponse = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { 'Content-Type': 'application/json' }
});

export const capabilities = {
  schema_version: 1, network_id: NETWORK_ID, network_prefix: 369,
  allowed_signing: ['ed25519'], default_signing: 'ed25519'
};
export const genesis = {
  hash: NETWORK_ID, height: 1, prev_block_hash: null, created_at: '2026-10-01T00:00:00Z',
  transactions_hash: null, transactions_rejected: 0, transactions_total: 3
};

// Canonical Rust Norito framing used by the wallet's authenticated Approve control.
export const permissionBytes = (methods: string[], resources: string[] | null = null) => {
  const length = (n: number) => { const value = Buffer.alloc(8); value.writeBigUInt64LE(BigInt(n)); return value; };
  const field = (bytes: Uint8Array) => Buffer.concat([length(bytes.length), bytes]);
  const list = (items: string[]) => Buffer.concat([length(items.length), ...items.map((item) => field(field(Buffer.from(item))))]);
  const resourceOption = resources === null ? Buffer.from([0]) : Buffer.concat([Buffer.from([1]), field(list(resources))]);
  const payload = Buffer.concat([field(list(methods)), field(list([])), field(resourceOption)]);
  return Uint8Array.from(Buffer.concat([Buffer.from([1]), field(payload)]));
};
