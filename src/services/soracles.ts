import { AccountAddress } from '@iroha/iroha-js/browser';
import { requireCompleteRoutedRead } from '@/services/routedRead';

export type SoraSwapOracleDomain = 'perps_market' | 'options_series' | 'options_shout' | 'cover_policy';

const DOMAIN_IDS: Record<SoraSwapOracleDomain, number> = {
  perps_market: 1,
  options_series: 2,
  options_shout: 3,
  cover_policy: 4
};

export interface DefiOracleAttestationKey {
  readonly domain: number;
  readonly subject_id: number;
}

export interface DefiOracleAttestationSource {
  readonly feed_id: string;
  readonly slot: number;
  readonly request_hash: string;
  readonly field: string;
}

/** Exact JSON projection of Iroha's current `DefiOracleAttestation`. */
export interface DefiOracleAttestation {
  readonly key: DefiOracleAttestationKey;
  readonly provider: string;
  readonly oracle_slot: number;
  readonly status_flags: number;
  readonly attestation_hash: number;
  readonly oracle_payload: readonly number[];
  readonly oracle_signature: readonly number[];
  readonly signer_public_key: readonly number[];
  readonly oracle_scheme: 1;
  readonly source_events: readonly DefiOracleAttestationSource[];
}

const exactRecord = (value: unknown, fields: readonly string[], label: string) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object.`);
  }
  const record = value as Record<string, unknown>;
  const expected = new Set(fields);
  const unexpected = Object.keys(record).filter((field) => !expected.has(field));
  const missing = fields.filter((field) => !Object.prototype.hasOwnProperty.call(record, field));
  if (unexpected.length > 0 || missing.length > 0) {
    throw new TypeError(`${label} must contain only the current required fields.`);
  }
  return record;
};

const exactString = (value: unknown, label: string) => {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new TypeError(`${label} must be a non-empty exact string.`);
  }
  return value;
};

const unsignedSafeInteger = (
  value: unknown,
  label: string,
  { positive = false, maximum = Number.MAX_SAFE_INTEGER } = {}
) => {
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < (positive ? 1 : 0) ||
    (value as number) > maximum
  ) {
    throw new TypeError(`${label} must be ${positive ? 'a positive' : 'a non-negative'} safe integer.`);
  }
  return value as number;
};

const exactBytes = (value: unknown, label: string, expectedLength?: number) => {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)
  ) {
    throw new TypeError(`${label} must be a non-empty JSON byte array.`);
  }
  if (expectedLength !== undefined && value.length !== expectedLength) {
    throw new TypeError(`${label} must contain exactly ${expectedLength} bytes.`);
  }
  return Object.freeze(value.map(Number));
};

const canonicalSubjectId = (value: string) => {
  if (!/^(?:0|[1-9][0-9]*)$/u.test(value)) {
    throw new TypeError('SoraSwap oracle subject id must be a canonical unsigned decimal integer.');
  }
  return unsignedSafeInteger(Number(value), 'SoraSwap oracle subject id');
};

const normalizeSource = (value: unknown, index: number): DefiOracleAttestationSource => {
  const label = `SoraSwap oracle attestation.source_events[${index}]`;
  const source = exactRecord(value, ['feed_id', 'slot', 'request_hash', 'field'], label);
  return Object.freeze({
    feed_id: exactString(source.feed_id, `${label}.feed_id`),
    slot: unsignedSafeInteger(source.slot, `${label}.slot`),
    request_hash: exactString(source.request_hash, `${label}.request_hash`),
    field: exactString(source.field, `${label}.field`)
  });
};

export const normalizeDefiOracleAttestation = (
  payload: unknown,
  expectedDomain: number,
  expectedSubjectId: number,
  expectedStatus: number
): DefiOracleAttestation => {
  const label = 'SoraSwap oracle attestation';
  const attestation = exactRecord(
    payload,
    [
      'key',
      'provider',
      'oracle_slot',
      'status_flags',
      'attestation_hash',
      'oracle_payload',
      'oracle_signature',
      'signer_public_key',
      'oracle_scheme',
      'source_events'
    ],
    label
  );
  const key = exactRecord(attestation.key, ['domain', 'subject_id'], `${label}.key`);
  const domain = unsignedSafeInteger(key.domain, `${label}.key.domain`, { maximum: 0xffff_ffff });
  const subjectId = unsignedSafeInteger(key.subject_id, `${label}.key.subject_id`);
  if (domain !== expectedDomain || subjectId !== expectedSubjectId) {
    throw new TypeError('SoraSwap oracle attestation key is not bound to the requested domain and subject.');
  }
  const provider = exactString(attestation.provider, `${label}.provider`);
  try {
    AccountAddress.fromI105(provider);
  } catch {
    throw new TypeError('SoraSwap oracle attestation.provider must be an exact canonical I105 account.');
  }
  const statusFlags = unsignedSafeInteger(attestation.status_flags, `${label}.status_flags`, {
    maximum: 0xffff_ffff
  });
  if (statusFlags !== expectedStatus) {
    throw new TypeError('SoraSwap oracle attestation.status_flags does not match the requested status.');
  }
  if (attestation.oracle_scheme !== 1) {
    throw new TypeError('SoraSwap oracle attestation.oracle_scheme must be Ed25519 scheme 1.');
  }
  if (!Array.isArray(attestation.source_events)) {
    throw new TypeError('SoraSwap oracle attestation.source_events must be an array.');
  }
  return Object.freeze({
    key: Object.freeze({ domain, subject_id: subjectId }),
    provider,
    oracle_slot: unsignedSafeInteger(attestation.oracle_slot, `${label}.oracle_slot`),
    status_flags: statusFlags,
    attestation_hash: unsignedSafeInteger(attestation.attestation_hash, `${label}.attestation_hash`, {
      positive: true
    }),
    oracle_payload: exactBytes(attestation.oracle_payload, `${label}.oracle_payload`),
    oracle_signature: exactBytes(attestation.oracle_signature, `${label}.oracle_signature`, 64),
    signer_public_key: exactBytes(attestation.signer_public_key, `${label}.signer_public_key`, 32),
    oracle_scheme: 1,
    source_events: Object.freeze(attestation.source_events.map(normalizeSource))
  });
};

export const oracleBytesToHex = (value: readonly number[]) =>
  `0x${value.map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;

export const getSoraSwapOracleDomainId = (domain: SoraSwapOracleDomain) => DOMAIN_IDS[domain];

export const fetchLatestSoraSwapOracleAttestation = async (
  toriiUrl: string,
  domain: SoraSwapOracleDomain,
  subjectId: string,
  status: number
): Promise<DefiOracleAttestation> => {
  const expectedSubjectId = canonicalSubjectId(subjectId);
  const expectedStatus = unsignedSafeInteger(status, 'SoraSwap oracle status', { maximum: 0xffff_ffff });
  const expectedDomain = DOMAIN_IDS[domain];
  const url = new URL('/v1/soracles/defi/attestations/latest', `${toriiUrl}/`);
  url.searchParams.set('domain', String(expectedDomain));
  url.searchParams.set('subject_id', String(expectedSubjectId));
  url.searchParams.set('status', String(expectedStatus));
  const response = await fetch(url.toString(), {
    headers: { Accept: 'application/json' }
  });
  requireCompleteRoutedRead(response);
  if (!response.ok) {
    const message = await response.text().catch(() => response.statusText);
    throw new Error(`${response.status} ${response.statusText}: ${message || 'request failed'}`);
  }
  return normalizeDefiOracleAttestation(
    await response.json(),
    expectedDomain,
    expectedSubjectId,
    expectedStatus
  );
};
