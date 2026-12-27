import type { ContractCallResponse } from '@/types';

// Same signed lifetime as the SoraSwap contract-call scripts.
export const CONTRACT_CALL_TTL_MS = 900_000;
type DraftClock = Partial<Pick<ContractCallResponse, 'creation_time_ms' | 'transaction_ttl_ms'>>;

export class DraftExpiredError extends Error {
  constructor() {
    super('This draft expired. Prepare a new draft to review current amounts and fees.');
  }
}

export const expiresAt = (draft: DraftClock): number => {
  const { creation_time_ms: created, transaction_ttl_ms: ttl } = draft;
  if (typeof created !== 'number' || !Number.isSafeInteger(created) || created <= 0 || ttl !== CONTRACT_CALL_TTL_MS ||
      !Number.isSafeInteger(created + ttl) || created + ttl > 8_640_000_000_000_000) {
    throw new Error('The transaction has no valid signing window. Prepare a new draft.');
  }
  return created + ttl;
};

export const assertDraftLive = (draft: DraftClock) => {
  if (Date.now() >= expiresAt(draft)) throw new DraftExpiredError();
};
