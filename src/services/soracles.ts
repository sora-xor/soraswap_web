import { readResponseMessage } from '@/services/norito';
import { requireCompleteRoutedRead } from '@/services/routedRead';

export type SoraSwapOracleDomain = 'perps_market' | 'options_series' | 'options_shout' | 'cover_policy';

const DOMAIN_IDS: Record<SoraSwapOracleDomain, number> = {
  perps_market: 1,
  options_series: 2,
  options_shout: 3,
  cover_policy: 4
};

const DOMAIN_LABELS: Record<number, SoraSwapOracleDomain> = {
  1: 'perps_market',
  2: 'options_series',
  3: 'options_shout',
  4: 'cover_policy'
};

export interface SoraSwapOracleAttestation {
  domain: SoraSwapOracleDomain;
  domainId: number;
  subjectId: string;
  provider: string;
  oracleSlot: string;
  statusFlags: string;
  attestationHash: string;
  oraclePayload: string;
  oracleSignature: string;
  signerPublicKey: string;
  oracleScheme: 1;
  sourceEvents: Array<{
    feedId: string;
    slot: string;
    requestHash: string;
    field: string;
  }>;
}

const buildUrl = (baseUrl: string, path: string, params: Record<string, string | number | undefined>) => {
  const url = new URL(path, `${baseUrl}/`);
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
  });
  return url.toString();
};

const ATTESTATION_FIELDS = new Set([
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
]);
const KEY_FIELDS = new Set(['domain', 'subject_id']);
const SOURCE_EVENT_FIELDS = new Set(['feed_id', 'slot', 'request_hash', 'field']);
const CANONICAL_HASH = /^hash:([0-9A-F]{64})#([0-9A-F]{4})$/u;

const hashLiteralChecksum = (body: string) => {
  let crc = 0xffff;
  for (const byte of new TextEncoder().encode(`hash:${body}`)) {
    crc ^= (byte & 0xff) << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
};

const isCanonicalHashLiteral = (value: string) => {
  const match = CANONICAL_HASH.exec(value);
  return (
    match !== null &&
    (Number.parseInt(match[1].slice(-2), 16) & 1) === 1 &&
    hashLiteralChecksum(match[1]) === match[2]
  );
};

const requireRecord = (value: unknown, label: string): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
};

const rejectUnknownFields = (value: Record<string, unknown>, fields: Set<string>, label: string) => {
  const unknown = Object.keys(value).filter((field) => !fields.has(field));
  if (unknown.length > 0) {
    throw new Error(`${label} contains unsupported fields: ${unknown.join(', ')}.`);
  }
};

const requireString = (value: unknown, label: string) => {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new Error(`${label} must be an exact non-empty string.`);
  }
  return value;
};

const requireSafeUnsignedInteger = (value: unknown, label: string, maximum = Number.MAX_SAFE_INTEGER) => {
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > maximum) {
    throw new Error(`${label} must be a browser-safe unsigned integer.`);
  }
  return value as number;
};

const bytesToHex = (label: string, value: unknown, exactLength?: number) => {
  if (
    !Array.isArray(value) ||
    value.some((item) => !Number.isInteger(item) || item < 0 || item > 255) ||
    (exactLength !== undefined && value.length !== exactLength)
  ) {
    const length = exactLength === undefined ? 'a byte array' : `exactly ${exactLength} bytes`;
    throw new Error(`${label} must be ${length}.`);
  }
  return `0x${value.map((item) => Number(item).toString(16).padStart(2, '0')).join('')}`;
};

const normalizeAttestation = (
  domain: SoraSwapOracleDomain,
  subjectId: string,
  raw: unknown,
  expectedStatus?: number
): SoraSwapOracleAttestation => {
  const source = requireRecord(raw, 'SoraSwap oracle attestation');
  rejectUnknownFields(source, ATTESTATION_FIELDS, 'SoraSwap oracle attestation');
  const key = requireRecord(source.key, 'SoraSwap oracle attestation key');
  rejectUnknownFields(key, KEY_FIELDS, 'SoraSwap oracle attestation key');
  const domainId = requireSafeUnsignedInteger(key.domain, 'SoraSwap oracle domain', 0xffff_ffff);
  const returnedSubjectId = requireSafeUnsignedInteger(
    key.subject_id,
    'SoraSwap oracle subject id'
  ).toString();
  if (domainId !== DOMAIN_IDS[domain] || returnedSubjectId !== subjectId) {
    throw new Error('SoraSwap oracle attestation key does not match the requested domain and subject.');
  }
  const statusFlags = requireSafeUnsignedInteger(
    source.status_flags,
    'SoraSwap oracle status flags',
    0xffff_ffff
  );
  if (expectedStatus !== undefined && statusFlags !== expectedStatus) {
    throw new Error('SoraSwap oracle attestation status does not match the requested filter.');
  }
  const attestationHash = requireSafeUnsignedInteger(
    source.attestation_hash,
    'SoraSwap oracle attestation hash'
  );
  if (attestationHash === 0) {
    throw new Error('SoraSwap oracle attestation hash must be non-zero.');
  }
  if (!Array.isArray(source.source_events)) {
    throw new Error('SoraSwap oracle source_events must be an array.');
  }
  const sourceEvents = source.source_events.map((item, index) => {
    const event = requireRecord(item, `SoraSwap oracle source event ${index}`);
    rejectUnknownFields(event, SOURCE_EVENT_FIELDS, `SoraSwap oracle source event ${index}`);
    const requestHash = requireString(event.request_hash, `SoraSwap oracle source event ${index} request_hash`);
    if (!isCanonicalHashLiteral(requestHash)) {
      throw new Error(`SoraSwap oracle source event ${index} request_hash is not canonical.`);
    }
    return {
      feedId: requireString(event.feed_id, `SoraSwap oracle source event ${index} feed_id`),
      slot: requireSafeUnsignedInteger(event.slot, `SoraSwap oracle source event ${index} slot`).toString(),
      requestHash,
      field: requireString(event.field, `SoraSwap oracle source event ${index} field`)
    };
  });
  if (source.oracle_scheme !== 1) {
    throw new Error('SoraSwap oracle attestation must use the release Ed25519 scheme.');
  }
  const oraclePayload = bytesToHex('SoraSwap oracle payload', source.oracle_payload);
  if (oraclePayload === '0x') {
    throw new Error('SoraSwap oracle payload must not be empty.');
  }

  return {
    domain: DOMAIN_LABELS[domainId],
    domainId,
    subjectId: returnedSubjectId,
    provider: requireString(source.provider, 'SoraSwap oracle provider'),
    oracleSlot: requireSafeUnsignedInteger(source.oracle_slot, 'SoraSwap oracle slot').toString(),
    statusFlags: statusFlags.toString(),
    attestationHash: attestationHash.toString(),
    oraclePayload,
    oracleSignature: bytesToHex('SoraSwap oracle signature', source.oracle_signature, 64),
    signerPublicKey: bytesToHex('SoraSwap oracle signer public key', source.signer_public_key, 32),
    oracleScheme: 1,
    sourceEvents
  };
};

export const getSoraSwapOracleDomainId = (domain: SoraSwapOracleDomain) => DOMAIN_IDS[domain];

const requireU64 = (label: string, value: string) => {
  const normalized = value.trim();
  if (!/^\d+$/.test(normalized)) {
    throw new Error(`${label} must be an unsigned integer.`);
  }
  const parsed = BigInt(normalized);
  if (parsed > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`${label} exceeds the browser-safe integer range.`);
  }
  return parsed.toString();
};

const requireU32 = (label: string, value: number) => {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new Error(`${label} must be a u32 integer.`);
  }
  return value;
};

export const fetchLatestSoraSwapOracleAttestation = async (
  toriiUrl: string,
  domain: SoraSwapOracleDomain,
  subjectId: string,
  status?: number
): Promise<SoraSwapOracleAttestation> => {
  const normalizedSubjectId = requireU64('Soracles subject id', subjectId);
  const response = await fetch(
    buildUrl(toriiUrl, '/v1/soracles/defi/attestations/latest', {
      domain: DOMAIN_IDS[domain],
      subject_id: normalizedSubjectId,
      status: status === undefined ? undefined : requireU32('Soracles status', status)
    }),
    { headers: { Accept: 'application/json' } }
  );
  requireCompleteRoutedRead(response);
  if (!response.ok) {
    const message = await readResponseMessage(response);
    throw new Error(`${response.status} ${response.statusText}: ${message || 'SoraSwap oracle attestation not found'}`);
  }
  return normalizeAttestation(domain, normalizedSubjectId, await response.json(), status);
};
