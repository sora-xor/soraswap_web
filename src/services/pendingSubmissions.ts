import { blake2b } from '@noble/hashes/blake2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { STORAGE_KEYS } from '@/services/env';

// The tab needs equality checks, never a saved wallet identity or a replayable request.
const fingerprint = (...parts: string[]) =>
  bytesToHex(blake2b(utf8ToBytes(JSON.stringify(parts)), { dkLen: 32 }));

export const operationId = (address: string, entrypoint: string, digest: string) =>
  fingerprint('call', address, entrypoint, digest);

export interface ReceiptScope {
  toriiUrl: string;
  networkId: string | null;
  authority: string | null;
  signingKey: string;
}

export const scopeTags = (scope: ReceiptScope) => ({
  endpoint: fingerprint('endpoint', scope.toriiUrl),
  network: scope.networkId && fingerprint('network', scope.networkId),
  account: scope.authority && fingerprint('account', scope.authority),
  key: scope.signingKey && fingerprint('key', scope.signingKey)
});

export type ReceiptOwner = Record<keyof ReturnType<typeof scopeTags>, string>;
export interface PendingIdentity {
  hash: string;
  operationId: string;
}

const isDigest = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);

// Storage is an untrusted reminder. Discard all other fields, especially
// claimed admission, signer, outcome or block information.
export const restorePending = (): { owner: ReceiptOwner; calls: PendingIdentity[] } | null => {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEYS.pendingSubmissions);
    if (!raw) return null;
    const { owner, calls } = JSON.parse(raw);
    const { endpoint, network, account, key } = owner;
    if (![endpoint, network, account, key].every(isDigest) || !Array.isArray(calls)) return null;
    const unique = new Map<string, PendingIdentity>();
    for (const item of calls) {
      if (!isDigest(item?.hash) || !isDigest(item.operationId) || unique.has(item.hash)) continue;
      unique.set(item.hash, { hash: item.hash, operationId: item.operationId });
    }
    return unique.size ? { owner: { endpoint, network, account, key }, calls: [...unique.values()] } : null;
  } catch {
    return null;
  }
};

export const savePending = (owner: ReceiptOwner | null, pending: PendingIdentity[]) => {
  try {
    if (owner && pending.length) {
      const calls = pending.map(({ hash, operationId }) => ({ hash, operationId }));
      window.sessionStorage.setItem(STORAGE_KEYS.pendingSubmissions, JSON.stringify({ owner, calls }));
    } else {
      window.sessionStorage.removeItem(STORAGE_KEYS.pendingSubmissions);
    }
    return true;
  } catch {
    // A denied storage write must not turn dispatch into a reported failure.
    return false;
  }
};
