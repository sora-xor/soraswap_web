export const DEFAULT_TORII_URL = 'https://taira.sora.org';
export const DEFAULT_IROHA_DIR = '../../iroha';
export const DEFAULT_TAIRA_CID_HOST_SUFFIX = 'sorafs.taira.sora.org';
export const DEFAULT_LIVE_CID_HOST_SUFFIX = 'sorafs.sora.org';

const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
const CANONICAL_DIGEST_HEX_PATTERN = /^(?!0{64}$)[0-9a-f]{64}$/;
const MANIFEST_ROOT_CID_LENGTH = 36;
const MANIFEST_ROOT_CID_PREFIX = [1, 0x71, 0x1f, 32];
const MAX_CID_LOOKUP_LIMIT = 500;
const CID_LOOKUP_REQUIRED_KEYS = [
  'content_cid',
  'manifest_digest_hex',
  'manifest_id_hex',
  'index_document',
  'file_count',
  'returned_file_count',
  'limit',
  'truncated_files',
  'files',
];
const CID_LOOKUP_FILE_REQUIRED_KEYS = ['path', 'offset', 'size', 'first_chunk', 'chunk_count'];
const PIN_MANIFEST_REQUIRED_KEYS = [
  'alias',
  'chunk_digest_sha3_256',
  'chunker',
  'content_length',
  'council_envelope_digest',
  'digest',
  'metadata',
  'policy',
  'por_root',
  'root_cid',
  'status',
  'submitted_by',
  'submitted_epoch',
];
const PIN_MANIFEST_OPTIONAL_KEYS = ['pin_fee_payment', 'retirement_reason', 'successor_of'];

const isJsonObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const requireClosedObject = (value, requiredKeys, optionalKeys, label) => {
  if (!isJsonObject(value)) {
    throw new Error(`${label} must be an object.`);
  }

  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  const unknown = Object.keys(value).filter((key) => !allowed.has(key));
  const missing = requiredKeys.filter((key) => !Object.hasOwn(value, key));
  if (unknown.length || missing.length) {
    throw new Error(
      `${label} has invalid fields (missing=${missing.join(',') || 'none'}, unknown=${unknown.join(',') || 'none'}).`
    );
  }

  return value;
};

const requireBytes32 = (value, label) => {
  if (
    !Array.isArray(value) ||
    value.length !== 32 ||
    value.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)
  ) {
    throw new Error(`${label} must be an exact 32-byte JSON array.`);
  }
  return value;
};

const requireManifestRootCidBytes = (value, label) => {
  if (
    !Array.isArray(value) ||
    value.length !== MANIFEST_ROOT_CID_LENGTH ||
    value.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)
  ) {
    throw new Error(`${label} must be the exact 36-byte current CIDv1 array.`);
  }
  if (MANIFEST_ROOT_CID_PREFIX.some((byte, index) => value[index] !== byte)) {
    throw new Error(`${label} must use the current CIDv1/dag-cbor/BLAKE3-256 header.`);
  }
  if (value.slice(MANIFEST_ROOT_CID_PREFIX.length).every((byte) => byte === 0)) {
    throw new Error(`${label} must carry a non-zero BLAKE3-256 digest.`);
  }
  return value;
};

const requireNonNegativeSafeInteger = (value, label) => {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative safe integer.`);
  }
  return value;
};

const requireExactString = (value, label) => {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new Error(`${label} must be a non-empty exact string.`);
  }
  return value;
};

const bytesToHex = (bytes) => bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('');

const requireCanonicalDigestHex = (value, label) => {
  if (typeof value !== 'string' || !CANONICAL_DIGEST_HEX_PATTERN.test(value)) {
    throw new Error(`${label} must be canonical non-zero lowercase 64-hex.`);
  }
  return value;
};

export const stripTrailingSlashes = (value) => value.replace(/\/+$/, '');

export const deriveHostnameFromToriiUrl = (toriiUrl) => new URL(toriiUrl).hostname;

export const deriveCidHostSuffixFromToriiUrl = (toriiUrl) => {
  const hostname = deriveHostnameFromToriiUrl(toriiUrl);
  if (hostname === 'taira.sora.org') return DEFAULT_TAIRA_CID_HOST_SUFFIX;
  if (hostname === 'sora.org') return DEFAULT_LIVE_CID_HOST_SUFFIX;
  return null;
};

export const sanitizeArtifactSegment = (value) => value.replace(/[^a-z0-9.-]+/gi, '_');

export const encodeBase32Lower = (data) => {
  if (!data.length) return '';

  let accumulator = 0;
  let bits = 0;
  let out = '';

  for (const byte of data) {
    accumulator = (accumulator << 8) | byte;
    bits += 8;

    while (bits >= 5) {
      out += BASE32_ALPHABET[(accumulator >> (bits - 5)) & 0x1f] ?? '';
      bits -= 5;
    }
  }

  if (bits > 0) {
    out += BASE32_ALPHABET[(accumulator << (5 - bits)) & 0x1f] ?? '';
  }

  return out;
};

const decodeBase32Lower = (value, label) => {
  const literal = requireExactString(value, label);
  if (!literal.startsWith('b') || literal.length === 1) {
    throw new Error(`${label} must use lowercase base32 multibase.`);
  }

  let accumulator = 0;
  let bits = 0;
  const out = [];
  for (const character of literal.slice(1)) {
    const index = BASE32_ALPHABET.indexOf(character);
    if (index === -1) {
      throw new Error(`${label} must use lowercase base32 multibase.`);
    }
    accumulator = accumulator * 32 + index;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      const divisor = 2 ** bits;
      out.push(Math.floor(accumulator / divisor) & 0xff);
      accumulator %= divisor;
    }
  }
  if (accumulator !== 0) {
    throw new Error(`${label} has non-canonical base32 padding bits.`);
  }
  return out;
};

const requireCanonicalContentCid = (value, label) => {
  const bytes = requireManifestRootCidBytes(decodeBase32Lower(value, label), label);
  const canonical = `b${encodeBase32Lower(bytes)}`;
  if (value !== canonical) {
    throw new Error(`${label} must be the canonical current content CID.`);
  }
  return canonical;
};

export const resolveContentCidFromManifestValue = (manifestValue) => {
  if (!Object.hasOwn(manifestValue ?? {}, 'root_cid')) {
    throw new Error('manifest JSON is missing `root_cid`.');
  }
  const bytes = requireManifestRootCidBytes(manifestValue.root_cid, 'manifest JSON `root_cid`');

  return `b${encodeBase32Lower(bytes)}`;
};

export const createCidGatewayPath = (contentCid) => `/sorafs/cid/${contentCid.trim()}/`;

export const createCidGatewayUrl = (toriiUrl, contentCid) =>
  new URL(createCidGatewayPath(contentCid), `${stripTrailingSlashes(toriiUrl)}/`).toString();

export const createCidHostUrl = (contentCid, cidHostSuffix) => {
  const normalizedSuffix = stripTrailingSlashes(String(cidHostSuffix ?? '').trim()).replace(/^https?:\/\//i, '');
  if (!normalizedSuffix) return null;
  return `https://${contentCid.trim()}.${normalizedSuffix}/`;
};

export const createPendingProviderIngest = (prepare) => ({
  state: 'awaiting_finalized_provider_assignment',
  queued: false,
  direct_http_ingest: false,
  prepare,
});

export const resolveCanonicalManifestDigest = (submitSummary, proofSummary) => {
  if (!isJsonObject(proofSummary)) {
    throw new Error('proof summary `manifest_digest_hex` source must be an object.');
  }
  const proofDigest = requireCanonicalDigestHex(
    proofSummary.manifest_digest_hex,
    'proof summary `manifest_digest_hex`'
  );
  if (submitSummary === undefined) return proofDigest;
  if (!isJsonObject(submitSummary)) {
    throw new Error('submit summary `manifest_digest_hex` source must be an object.');
  }
  const submitDigest = requireCanonicalDigestHex(
    submitSummary.manifest_digest_hex,
    'submit summary `manifest_digest_hex`'
  );
  if (submitDigest !== proofDigest) {
    throw new Error('submit and proof summary `manifest_digest_hex` values do not match.');
  }
  return submitDigest;
};

export const validateCidLookupRecord = (value, requestedContentCid, requestedManifestDigestHex) => {
  const canonicalRequestedCid = requireCanonicalContentCid(requestedContentCid, 'requested content CID');
  const canonicalRequestedDigest = requireCanonicalDigestHex(
    requestedManifestDigestHex,
    'requested manifest digest'
  );
  const record = requireClosedObject(value, CID_LOOKUP_REQUIRED_KEYS, [], 'SoraFS CID lookup response');

  const returnedCid = requireCanonicalContentCid(record.content_cid, 'SoraFS CID lookup response.content_cid');
  if (returnedCid !== canonicalRequestedCid) {
    throw new Error(
      `SoraFS CID lookup response.content_cid ${returnedCid} does not match requested CID ${canonicalRequestedCid}.`
    );
  }
  const manifestDigestHex = requireCanonicalDigestHex(
    record.manifest_digest_hex,
    'SoraFS CID lookup response.manifest_digest_hex'
  );
  if (manifestDigestHex !== canonicalRequestedDigest) {
    throw new Error(
      `SoraFS CID lookup response.manifest_digest_hex ${manifestDigestHex} does not match requested digest ${canonicalRequestedDigest}.`
    );
  }
  const manifestIdHex = requireCanonicalDigestHex(
    record.manifest_id_hex,
    'SoraFS CID lookup response.manifest_id_hex'
  );
  if (manifestIdHex !== manifestDigestHex) {
    throw new Error('SoraFS CID lookup response.manifest_id_hex must equal manifest_digest_hex.');
  }
  if (record.index_document !== null && record.index_document !== 'index.html') {
    throw new Error('SoraFS CID lookup response.index_document must be `index.html` or explicit null.');
  }

  const fileCount = requireNonNegativeSafeInteger(record.file_count, 'SoraFS CID lookup response.file_count');
  const returnedFileCount = requireNonNegativeSafeInteger(
    record.returned_file_count,
    'SoraFS CID lookup response.returned_file_count'
  );
  const limit = requireNonNegativeSafeInteger(record.limit, 'SoraFS CID lookup response.limit');
  if (limit < 1 || limit > MAX_CID_LOOKUP_LIMIT) {
    throw new Error(`SoraFS CID lookup response.limit must be within 1..=${MAX_CID_LOOKUP_LIMIT}.`);
  }
  if (typeof record.truncated_files !== 'boolean') {
    throw new Error('SoraFS CID lookup response.truncated_files must be a boolean.');
  }
  if (!Array.isArray(record.files)) {
    throw new Error('SoraFS CID lookup response.files must be an array.');
  }
  for (const [index, entryValue] of record.files.entries()) {
    const label = `SoraFS CID lookup response.files[${index}]`;
    const entry = requireClosedObject(entryValue, CID_LOOKUP_FILE_REQUIRED_KEYS, [], label);
    if (!Array.isArray(entry.path) || entry.path.length === 0) {
      throw new Error(`${label}.path must be a non-empty component array.`);
    }
    for (const [pathIndex, component] of entry.path.entries()) {
      const componentLabel = `${label}.path[${pathIndex}]`;
      requireExactString(component, componentLabel);
      if (
        component === '.' ||
        component === '..' ||
        component.includes('/') ||
        component.includes('\\') ||
        /\p{Cc}/u.test(component)
      ) {
        throw new Error(`${componentLabel} must be a portable relative path component.`);
      }
    }
    requireNonNegativeSafeInteger(entry.offset, `${label}.offset`);
    requireNonNegativeSafeInteger(entry.size, `${label}.size`);
    requireNonNegativeSafeInteger(entry.first_chunk, `${label}.first_chunk`);
    requireNonNegativeSafeInteger(entry.chunk_count, `${label}.chunk_count`);
  }

  if (returnedFileCount !== record.files.length) {
    throw new Error('SoraFS CID lookup response.returned_file_count must equal files.length.');
  }
  if (returnedFileCount !== Math.min(fileCount, limit)) {
    throw new Error('SoraFS CID lookup response file counters do not match the current bounded listing contract.');
  }
  if (record.truncated_files !== (fileCount > limit)) {
    throw new Error('SoraFS CID lookup response.truncated_files does not match file_count and limit.');
  }

  return {
    record,
    contentCid: returnedCid,
    manifestDigestHex,
    fileCount,
    returnedFileCount,
  };
};

export const validatePinManifestFinalizedRecord = (value, requestedDigestHex) => {
  const canonicalRequestedDigest = requireCanonicalDigestHex(requestedDigestHex, 'requested manifest digest');
  const record = requireClosedObject(
    value,
    ['finalized_cursor', 'manifest'],
    [],
    'PinManifestFinalizedRecordV1'
  );
  const cursor = requireClosedObject(
    record.finalized_cursor,
    ['block_hash', 'height'],
    [],
    'PinManifestFinalizedCursorV1'
  );
  if (!Number.isSafeInteger(cursor.height) || cursor.height <= 0) {
    throw new Error('PinManifestFinalizedCursorV1.height must be a positive safe integer.');
  }
  const blockHash = requireBytes32(cursor.block_hash, 'PinManifestFinalizedCursorV1.block_hash');
  if (blockHash.every((byte) => byte === 0)) {
    throw new Error('PinManifestFinalizedCursorV1.block_hash must be non-zero.');
  }

  const manifest = requireClosedObject(
    record.manifest,
    PIN_MANIFEST_REQUIRED_KEYS,
    PIN_MANIFEST_OPTIONAL_KEYS,
    'PinManifestRecord'
  );
  const returnedDigestHex = bytesToHex(requireBytes32(manifest.digest, 'PinManifestRecord.digest'));
  if (returnedDigestHex !== canonicalRequestedDigest) {
    throw new Error(
      `PinManifestRecord.digest ${returnedDigestHex} does not match requested digest ${canonicalRequestedDigest}.`
    );
  }

  requireManifestRootCidBytes(manifest.root_cid, 'PinManifestRecord.root_cid');
  const chunker = requireClosedObject(
    manifest.chunker,
    ['profile_id', 'namespace', 'name', 'semver', 'multihash_code'],
    [],
    'PinManifestRecord.chunker'
  );
  if (requireNonNegativeSafeInteger(chunker.profile_id, 'PinManifestRecord.chunker.profile_id') > 0xffff_ffff) {
    throw new Error('PinManifestRecord.chunker.profile_id must fit in uint32.');
  }
  requireExactString(chunker.namespace, 'PinManifestRecord.chunker.namespace');
  requireExactString(chunker.name, 'PinManifestRecord.chunker.name');
  requireExactString(chunker.semver, 'PinManifestRecord.chunker.semver');
  requireNonNegativeSafeInteger(chunker.multihash_code, 'PinManifestRecord.chunker.multihash_code');
  requireBytes32(manifest.chunk_digest_sha3_256, 'PinManifestRecord.chunk_digest_sha3_256');
  requireBytes32(manifest.por_root, 'PinManifestRecord.por_root');
  requireNonNegativeSafeInteger(manifest.content_length, 'PinManifestRecord.content_length');
  const policy = requireClosedObject(
    manifest.policy,
    ['min_replicas', 'storage_class', 'retention_epoch'],
    [],
    'PinManifestRecord.policy'
  );
  if (requireNonNegativeSafeInteger(policy.min_replicas, 'PinManifestRecord.policy.min_replicas') > 0xffff) {
    throw new Error('PinManifestRecord.policy.min_replicas must fit in uint16.');
  }
  const storageClass = requireClosedObject(
    policy.storage_class,
    ['type', 'value'],
    [],
    'PinManifestRecord.policy.storage_class'
  );
  if (!['Hot', 'Warm', 'Cold'].includes(storageClass.type) || storageClass.value !== null) {
    throw new Error('PinManifestRecord.policy.storage_class must be a current unit StorageClass tag.');
  }
  requireNonNegativeSafeInteger(policy.retention_epoch, 'PinManifestRecord.policy.retention_epoch');
  requireExactString(manifest.submitted_by, 'PinManifestRecord.submitted_by');
  requireNonNegativeSafeInteger(manifest.submitted_epoch, 'PinManifestRecord.submitted_epoch');
  if (manifest.alias !== null) {
    const alias = requireClosedObject(manifest.alias, ['name', 'namespace', 'proof'], [], 'PinManifestRecord.alias');
    requireExactString(alias.name, 'PinManifestRecord.alias.name');
    requireExactString(alias.namespace, 'PinManifestRecord.alias.namespace');
    if (typeof alias.proof !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/][AQgw]==|[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=)?$/.test(alias.proof)) {
      throw new Error('PinManifestRecord.alias.proof must be canonical padded base64.');
    }
  }
  if (!isJsonObject(manifest.metadata)) {
    throw new Error('PinManifestRecord.metadata must be a JSON object.');
  }
  if (manifest.council_envelope_digest !== null) {
    requireBytes32(manifest.council_envelope_digest, 'PinManifestRecord.council_envelope_digest');
  }
  if (Object.hasOwn(manifest, 'successor_of')) {
    requireBytes32(manifest.successor_of, 'PinManifestRecord.successor_of');
  }
  if (Object.hasOwn(manifest, 'retirement_reason') && typeof manifest.retirement_reason !== 'string') {
    throw new Error('PinManifestRecord.retirement_reason must be a string.');
  }
  if (Object.hasOwn(manifest, 'pin_fee_payment')) {
    const payment = requireClosedObject(
      manifest.pin_fee_payment,
      ['paid_by', 'fee_asset_id', 'treasury_account_id', 'amount'],
      [],
      'PinManifestRecord.pin_fee_payment'
    );
    requireExactString(payment.paid_by, 'PinManifestRecord.pin_fee_payment.paid_by');
    requireExactString(payment.fee_asset_id, 'PinManifestRecord.pin_fee_payment.fee_asset_id');
    requireExactString(payment.treasury_account_id, 'PinManifestRecord.pin_fee_payment.treasury_account_id');
    if (typeof payment.amount !== 'string' || !/^(0|[1-9][0-9]*)(?:\.[0-9]{0,27}[1-9])?$/.test(payment.amount)) {
      throw new Error('PinManifestRecord.pin_fee_payment.amount must be a canonical Quantity string.');
    }
  }

  if (!isJsonObject(manifest.status) || typeof manifest.status.status !== 'string') {
    throw new Error('PinManifestRecord.status must be a current PinStatus object.');
  }
  const statusName = manifest.status.status;
  if (statusName === 'Pending') {
    requireClosedObject(manifest.status, ['status', 'value'], [], 'PinStatus.Pending');
    if (manifest.status.value !== null) {
      throw new Error('PinStatus.Pending.value must be explicit null.');
    }
    return { record, status: statusName, epoch: null };
  }
  if (statusName === 'Approved' || statusName === 'Retired') {
    requireClosedObject(manifest.status, ['status', 'value'], [], `PinStatus.${statusName}`);
    if (!Number.isSafeInteger(manifest.status.value) || manifest.status.value < 0) {
      throw new Error(`PinStatus.${statusName}.value must be a non-negative safe integer.`);
    }
    return { record, status: statusName, epoch: manifest.status.value };
  }

  throw new Error(`PinManifestRecord.status has unknown current variant ${JSON.stringify(statusName)}.`);
};

export const validateApprovedPinManifestFinalizedRecord = (
  value,
  requestedDigestHex,
  requestedContentCid
) => {
  const canonicalRequestedCid = requireCanonicalContentCid(requestedContentCid, 'requested content CID');
  const finalized = validatePinManifestFinalizedRecord(value, requestedDigestHex);
  if (finalized.status !== 'Approved') {
    throw new Error(`PinManifestRecord.status must be Approved, received ${finalized.status}.`);
  }
  const rootCid = `b${encodeBase32Lower(finalized.record.manifest.root_cid)}`;
  if (rootCid !== canonicalRequestedCid) {
    throw new Error(`PinManifestRecord.root_cid ${rootCid} does not match requested CID ${canonicalRequestedCid}.`);
  }
  return { ...finalized, contentCid: rootCid };
};
