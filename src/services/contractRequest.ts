import { canonicalContractPayloadJson } from '@iroha/iroha-js/contract-payload';

// Torii requires canonical JSON inside the payload before it accepts a request.
// Keep the SDK's payload size limit off the much larger detached transaction.
export const contractRequestBody = (body: unknown): string => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new TypeError('A contract request must be a JSON object.');
  }
  const { payload, ...fields } = body as Record<string, unknown>;
  const envelope = JSON.stringify(fields);
  const canonical = canonicalContractPayloadJson(payload);
  if (canonical === null) return envelope;
  // Parsing and re-stringifying here would reorder integer-like object keys.
  const prefix = envelope === '{}' ? '{' : envelope.slice(0, -1) + ',';
  return `${prefix}"payload":${canonical}}`;
};
