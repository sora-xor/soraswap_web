import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_IROHA_DIR,
  createCidGatewayPath,
  createCidGatewayUrl,
  createCidHostUrl,
  createPendingProviderIngest,
  deriveCidHostSuffixFromToriiUrl,
  encodeBase32Lower,
  resolveCanonicalManifestDigest,
  resolveContentCidFromManifestValue,
  validateApprovedPinManifestFinalizedRecord,
  validateCidLookupRecord,
  validatePinManifestFinalizedRecord,
} from '../scripts/sorafs/shared.mjs';

const manifestDigestHex = 'ab'.repeat(32);
const manifestRootCid = [1, 0x71, 0x1f, 32, ...Array.from({ length: 32 }, () => 1)];
const contentCid = `b${encodeBase32Lower(manifestRootCid)}`;
const finalizedPinRecord = (status: unknown) => ({
  finalized_cursor: {
    height: 12,
    block_hash: Array.from({ length: 32 }, () => 0xcd),
  },
  manifest: {
    digest: Array.from({ length: 32 }, () => 0xab),
    root_cid: [...manifestRootCid],
    chunker: {
      profile_id: 1,
      namespace: 'sorafs',
      name: 'sf1',
      semver: '1.0.0',
      multihash_code: 0x1f,
    },
    chunk_digest_sha3_256: Array.from({ length: 32 }, () => 2),
    por_root: Array.from({ length: 32 }, () => 3),
    content_length: 100,
    policy: {
      min_replicas: 3,
      storage_class: { type: 'Hot', value: null },
      retention_epoch: 100,
    },
    submitted_by: 'alice@wonderland',
    submitted_epoch: 4,
    alias: null,
    metadata: {},
    status,
    council_envelope_digest: null,
  },
});

const cidLookupRecord = () => ({
  content_cid: contentCid,
  manifest_digest_hex: manifestDigestHex,
  manifest_id_hex: manifestDigestHex,
  index_document: 'index.html',
  file_count: 2,
  returned_file_count: 2,
  limit: 50,
  truncated_files: false,
  files: [
    {
      path: ['assets', 'app.js'],
      offset: 0,
      size: 80,
      first_chunk: 0,
      chunk_count: 1,
    },
    {
      path: ['index.html'],
      offset: 80,
      size: 20,
      first_chunk: 1,
      chunk_count: 1,
    },
  ],
});

describe('sorafs shared helpers', () => {
  it('uses the canonical ancestor-adjacent Iroha checkout', () => {
    expect(DEFAULT_IROHA_DIR).toBe('../../iroha');
  });

  it('encodes bytes with lowercase base32', () => {
    expect(encodeBase32Lower([1, 2, 3, 4, 5])).toBe('aebagbaf');
  });

  it('resolves the content cid from manifest root_cid bytes', () => {
    expect(
      resolveContentCidFromManifestValue({
        root_cid: manifestRootCid,
      })
    ).toBe(contentCid);
    expect(() => resolveContentCidFromManifestValue({ root_cid: [1, 2, 3, 4, 5] })).toThrow(
      /exact 36-byte current CIDv1 array/
    );
  });

  it('builds CID gateway and CID-host URLs', () => {
    const cid = 'bafyreigdyrzt5xk4n3h7qgblt2hoyk5c3r3qv4q5gjq2n7y7j7j7j7j7jq';
    expect(createCidGatewayPath(cid)).toBe(`/sorafs/cid/${cid}/`);
    expect(createCidGatewayUrl('https://taira.sora.org', cid)).toBe(`https://taira.sora.org/sorafs/cid/${cid}/`);
    expect(createCidHostUrl(cid, 'sorafs.taira.sora.org')).toBe(`https://${cid}.sorafs.taira.sora.org/`);
  });

  it('derives known CID-host suffixes from Torii origins', () => {
    expect(deriveCidHostSuffixFromToriiUrl('https://taira.sora.org')).toBe('sorafs.taira.sora.org');
    expect(deriveCidHostSuffixFromToriiUrl('https://sora.org')).toBe('sorafs.sora.org');
    expect(deriveCidHostSuffixFromToriiUrl('https://example.com')).toBeNull();
  });

  it('records provider ingest as awaiting finalized assignment without direct HTTP ingest', () => {
    const prepare = {
      manifest_digest_hex: 'ab'.repeat(32),
      manifest_id_hex: '0171beef',
    };

    expect(createPendingProviderIngest(prepare)).toEqual({
      state: 'awaiting_finalized_provider_assignment',
      queued: false,
      direct_http_ingest: false,
      prepare,
    });
  });

  it('validates the current finalized pin record and exact Approved status', () => {
    const record = finalizedPinRecord({ status: 'Approved', value: 7 });

    expect(validatePinManifestFinalizedRecord(record, manifestDigestHex)).toEqual({
      record,
      status: 'Approved',
      epoch: 7,
    });
    expect(validatePinManifestFinalizedRecord(finalizedPinRecord({ status: 'Pending', value: null }), manifestDigestHex)).toMatchObject({
      status: 'Pending',
      epoch: null,
    });
  });

  it('validates the exact current CID lookup shape and release bindings', () => {
    const record = cidLookupRecord();

    expect(validateCidLookupRecord(record, contentCid, manifestDigestHex)).toEqual({
      record,
      contentCid,
      manifestDigestHex,
      fileCount: 2,
      returnedFileCount: 2,
    });
  });

  it('rejects predecessor CID lookup fields and inconsistent release bindings', () => {
    const predecessor = cidLookupRecord() as Record<string, unknown>;
    predecessor.moderation = {};
    expect(() => validateCidLookupRecord(predecessor, contentCid, manifestDigestHex)).toThrow(
      /unknown=moderation/
    );

    const wrongDigest = cidLookupRecord();
    wrongDigest.manifest_digest_hex = 'ac'.repeat(32);
    expect(() => validateCidLookupRecord(wrongDigest, contentCid, manifestDigestHex)).toThrow(
      /does not match requested digest/
    );

    const wrongCid = cidLookupRecord();
    wrongCid.content_cid = `b${encodeBase32Lower([1, 0x71, 0x1f, 32, ...Array(32).fill(2)])}`;
    expect(() => validateCidLookupRecord(wrongCid, contentCid, manifestDigestHex)).toThrow(
      /does not match requested CID/
    );

    const wrongCounts = cidLookupRecord();
    wrongCounts.returned_file_count = 1;
    expect(() => validateCidLookupRecord(wrongCounts, contentCid, manifestDigestHex)).toThrow(
      /must equal files.length/
    );

    const unsafePath = cidLookupRecord();
    unsafePath.files[0]!.path = ['..'];
    expect(() => validateCidLookupRecord(unsafePath, contentCid, manifestDigestHex)).toThrow(
      /portable relative path component/
    );
  });

  it('requires an Approved finalized pin bound to the requested content CID', () => {
    const approved = finalizedPinRecord({ status: 'Approved', value: 7 });
    expect(validateApprovedPinManifestFinalizedRecord(approved, manifestDigestHex, contentCid)).toEqual({
      record: approved,
      status: 'Approved',
      epoch: 7,
      contentCid,
    });
    expect(() =>
      validateApprovedPinManifestFinalizedRecord(
        finalizedPinRecord({ status: 'Pending', value: null }),
        manifestDigestHex,
        contentCid
      )
    ).toThrow(/must be Approved/);

    const wrongRoot = finalizedPinRecord({ status: 'Approved', value: 7 });
    wrongRoot.manifest.root_cid[35] = 2;
    expect(() => validateApprovedPinManifestFinalizedRecord(wrongRoot, manifestDigestHex, contentCid)).toThrow(
      /does not match requested CID/
    );
  });

  it('rejects predecessor pin statuses, unknown fields, and mismatched digests', () => {
    expect(() =>
      validatePinManifestFinalizedRecord(finalizedPinRecord({ state: 'approved' }), manifestDigestHex)
    ).toThrow(/current PinStatus object/);
    expect(() =>
      validatePinManifestFinalizedRecord(finalizedPinRecord({ status: 'approved', value: 7 }), manifestDigestHex)
    ).toThrow(/unknown current variant/);
    expect(() =>
      validatePinManifestFinalizedRecord(finalizedPinRecord({ status: 'Pending' }), manifestDigestHex)
    ).toThrow(/missing=value/);

    const extraStatus = finalizedPinRecord({ status: 'Approved', value: 7, state: 'approved' });
    expect(() => validatePinManifestFinalizedRecord(extraStatus, manifestDigestHex)).toThrow(/unknown=state/);

    const mismatched = finalizedPinRecord({ status: 'Approved', value: 7 });
    mismatched.manifest.digest[0] = 0xac;
    expect(() => validatePinManifestFinalizedRecord(mismatched, manifestDigestHex)).toThrow(
      /does not match requested digest/
    );
  });

  it('uses only a canonical current manifest digest and fails closed on malformed submit summaries', () => {
    expect(
      resolveCanonicalManifestDigest(
        { manifest_digest_hex: manifestDigestHex },
        { manifest_digest_hex: manifestDigestHex }
      )
    ).toBe(manifestDigestHex);
    expect(resolveCanonicalManifestDigest(undefined, { manifest_digest_hex: manifestDigestHex })).toBe(
      manifestDigestHex
    );
    expect(() =>
      resolveCanonicalManifestDigest({ manifest: { digest_hex: manifestDigestHex } }, {
        manifest_digest_hex: manifestDigestHex,
      })
    ).toThrow(/submit summary/);
    expect(() =>
      resolveCanonicalManifestDigest(undefined, { manifest_digest_hex: manifestDigestHex.toUpperCase() })
    ).toThrow(/canonical non-zero lowercase 64-hex/);
    expect(() =>
      resolveCanonicalManifestDigest(
        { manifest_digest_hex: 'ac'.repeat(32) },
        { manifest_digest_hex: manifestDigestHex }
      )
    ).toThrow(/do not match/);
  });

  it('does not call the retired direct storage-ingest route', () => {
    const deploySource = readFileSync(new URL('../scripts/sorafs/deploy.mjs', import.meta.url), 'utf8');

    expect(deploySource).not.toContain('/v1/sorafs/storage/pin');
    expect(deploySource).not.toContain('storagePinResponse');
    expect(deploySource).not.toContain('storagePinSummary');
    expect(deploySource).not.toContain('status_label');
    expect(deploySource).not.toContain('--submitted-epoch');
    expect(deploySource).not.toContain('manifest?.digest_hex');
    expect(deploySource).not.toMatch(/SORAFS_PRIVATE_KEY(?!_FILE)/);
    expect(deploySource).not.toContain("'private-key',");
    expect(deploySource).not.toContain('--private-key <hex>');
    expect(deploySource).not.toMatch(/credentials\.privateKey(?!File)/);
    expect(deploySource).toContain("return `${arg.slice(0, separator)}=<redacted>`;");
    expect(deploySource).toContain('validateCidLookupRecord(value, contentCid, manifestDigest)');
    expect(deploySource).toContain('validateApprovedPinManifestFinalizedRecord(value, manifestDigest, contentCid)');
    expect(deploySource.match(/results\.push\(\{ name: check\.name, \.\.\.response\.summary \}\);/g)).toHaveLength(1);
  });
});
