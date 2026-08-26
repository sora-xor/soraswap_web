import {
  SCCP_DOMAIN_BSC,
  SCCP_DOMAIN_ETH,
  SCCP_DOMAIN_SOLANA,
  SCCP_DOMAIN_SORA,
  SCCP_DOMAIN_TRON,
  normalizeBridgeProofSubmitPayload,
  parseSccpBridgeSubmitResponseJson
} from '@iroha/iroha-js/sccp';
import { createAuthorityFeePayment } from '@/services/contracts';
import { STORAGE_KEYS } from '@/services/env';
import { readResponseMessage } from '@/services/norito';
import type {
  BridgeDomainDescriptor,
  BridgeLookupRecord,
  BridgeProofSubmitRequest,
  BridgeProofSubmitResponse,
  ToriiCanonicalJsonPost
} from '@/types';

const MAX_HISTORY_ITEMS = 12;

export const BRIDGE_DOMAINS: readonly BridgeDomainDescriptor[] = Object.freeze([
  { id: SCCP_DOMAIN_SORA, key: 'sora', label: 'Sora Taira', family: 'Sora', direction: 'local', shortLabel: 'SORA' },
  { id: SCCP_DOMAIN_ETH, key: 'ethereum', label: 'Ethereum', family: 'EVM', direction: 'remote', shortLabel: 'ETH' },
  { id: SCCP_DOMAIN_BSC, key: 'bsc', label: 'BNB Smart Chain', family: 'EVM', direction: 'remote', shortLabel: 'BSC' },
  { id: SCCP_DOMAIN_SOLANA, key: 'solana', label: 'Solana', family: 'Solana', direction: 'remote', shortLabel: 'SOL' },
  { id: SCCP_DOMAIN_TRON, key: 'tron', label: 'TRON', family: 'TRON', direction: 'remote', shortLabel: 'TRON' }
]);

const safeGetItem = (key: string) => {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const safeSetItem = (key: string, value: string) => {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore unavailable browser storage.
  }
};

export const normalizeBridgeMessageId = (value: string) => {
  const normalized = value.trim();
  if (!/^[0-9a-f]{64}$/.test(normalized) || /^0{64}$/.test(normalized)) {
    throw new Error('Message id must be canonical nonzero 32-byte lowercase hex.');
  }
  return normalized;
};

export const normalizeBridgeHeight = (value: string | number) => {
  const normalized = typeof value === 'number' ? String(value) : value.trim();
  const numeric = /^[1-9]\d*$/u.test(normalized) ? Number(normalized) : Number.NaN;
  if (!Number.isSafeInteger(numeric) || numeric <= 0) {
    throw new Error('Block height must be a positive safe integer.');
  }
  return numeric;
};

export const resolveBridgeDomain = (domainId: number) =>
  BRIDGE_DOMAINS.find((domain) => domain.id === Number(domainId)) || null;

export const bridgeDomainLabel = (domainId: number) =>
  resolveBridgeDomain(domainId)?.label || `Domain ${domainId}`;

export const readBridgeLookupHistory = (): BridgeLookupRecord[] => {
  const raw = safeGetItem(STORAGE_KEYS.bridgeLookups);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as BridgeLookupRecord[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item) =>
          item &&
          (item.kind === 'message' || item.kind === 'proof_request' || item.kind === 'finality') &&
          typeof item.value === 'string' &&
          typeof item.label === 'string' &&
          typeof item.subtitle === 'string' &&
          typeof item.success === 'boolean' &&
          typeof item.lookedUpAt === 'number'
      )
      .slice(0, MAX_HISTORY_ITEMS);
  } catch {
    return [];
  }
};

export const writeBridgeLookupHistory = (items: BridgeLookupRecord[]) => {
  safeSetItem(STORAGE_KEYS.bridgeLookups, JSON.stringify(items.slice(0, MAX_HISTORY_ITEMS)));
};

export const rememberBridgeLookup = (record: BridgeLookupRecord) => {
  const next = [
    record,
    ...readBridgeLookupHistory().filter(
      (item) => !(item.kind === record.kind && item.value === record.value)
    )
  ].slice(0, MAX_HISTORY_ITEMS);
  writeBridgeLookupHistory(next);
  return next;
};

export const buildBridgeProofSubmitRequest = (input: {
  authority: string;
  destinationProofBase64: string;
  gasLimit?: number;
}): BridgeProofSubmitRequest =>
  normalizeBridgeProofSubmitPayload({
    authority: input.authority.trim(),
    fee_payment: createAuthorityFeePayment(input.gasLimit ?? 5000),
    destination_proof_b64: input.destinationProofBase64.trim()
  });

const postBridgeProofSubmit = async (
  postCanonicalJson: ToriiCanonicalJsonPost,
  request: BridgeProofSubmitRequest
): Promise<BridgeProofSubmitResponse> => {
  const payload = normalizeBridgeProofSubmitPayload(request);
  const response = await postCanonicalJson({
    path: '/v1/bridge/proofs/submit',
    authority: payload.authority,
    body: payload
  });
  if (!response.ok) {
    const message = await readResponseMessage(response);
    throw new Error(`${response.status} ${response.statusText}: ${message || 'request failed'}`);
  }
  const submitted = Boolean('signature_b64' in payload && payload.signature_b64);
  return parseSccpBridgeSubmitResponseJson(await response.text(), {
    submitted,
    ...('creation_time_ms' in payload && payload.creation_time_ms
      ? { creation_time_ms: payload.creation_time_ms }
      : {})
  });
};

export const prepareBridgeProofSubmit = (
  postCanonicalJson: ToriiCanonicalJsonPost,
  request: BridgeProofSubmitRequest
) => postBridgeProofSubmit(postCanonicalJson, request);

export const submitBridgeProofDetached = (
  postCanonicalJson: ToriiCanonicalJsonPost,
  request: BridgeProofSubmitRequest
) => postBridgeProofSubmit(postCanonicalJson, request);
