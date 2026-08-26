import { afterEach, describe, expect, test, vi } from 'vitest';
import { fetchLatestSoraSwapOracleAttestation, getSoraSwapOracleDomainId } from '@/services/soracles';

const REQUEST_HASH =
  'hash:171C9F2615C9C396A6D61F6B12A87798D44EEB324BD836F10DDE6363150A3077#FFA6';

describe('soracles service', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('fetchLatestSoraSwapOracleAttestation normalizes native attestation bytes', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          key: { domain: 3, subject_id: 77 },
          provider: 'oracle@taira',
          oracle_slot: 123,
          status_flags: 0,
          attestation_hash: 456,
          oracle_payload: [0x7b, 0x7d],
          oracle_signature: Array.from({ length: 64 }, (_, index) => index),
          signer_public_key: Array.from({ length: 32 }, (_, index) => index),
          oracle_scheme: 1,
          source_events: [
            {
              feed_id: 'xor_usd',
              slot: 123,
              request_hash: REQUEST_HASH,
              field: 'mark_price_bps'
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const attestation = await fetchLatestSoraSwapOracleAttestation('https://taira.sora.org', 'options_shout', '77');

    expect(fetchMock).toHaveBeenCalledWith(
      'https://taira.sora.org/v1/soracles/defi/attestations/latest?domain=3&subject_id=77',
      { headers: { Accept: 'application/json' } }
    );
    expect(attestation).toMatchObject({
      domain: 'options_shout',
      domainId: 3,
      subjectId: '77',
      oracleSlot: '123',
      statusFlags: '0',
      attestationHash: '456',
      oraclePayload: '0x7b7d',
      oracleSignature: `0x${Array.from({ length: 64 }, (_, index) => index.toString(16).padStart(2, '0')).join('')}`,
      provider: 'oracle@taira',
      oracleScheme: 1
    });
    expect(attestation.sourceEvents[0]).toMatchObject({
      feedId: 'xor_usd',
      slot: '123',
      field: 'mark_price_bps'
    });
  });

  test('getSoraSwapOracleDomainId exposes ABI-compatible domains', () => {
    expect(getSoraSwapOracleDomainId('perps_market')).toBe(1);
    expect(getSoraSwapOracleDomainId('options_series')).toBe(2);
    expect(getSoraSwapOracleDomainId('options_shout')).toBe(3);
    expect(getSoraSwapOracleDomainId('cover_policy')).toBe(4);
  });

  test('sends the optional u32 status filter on the current DeFi attestation route', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          key: { domain: 1, subject_id: 9 },
          provider: 'oracle@taira',
          oracle_slot: 12,
          status_flags: 7,
          attestation_hash: 8,
          oracle_payload: [1, 2],
          oracle_signature: Array(64).fill(3),
          signer_public_key: Array(32).fill(4),
          oracle_scheme: 1,
          source_events: []
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    await fetchLatestSoraSwapOracleAttestation('https://taira.sora.org', 'perps_market', '009', 7);

    expect(fetchMock).toHaveBeenCalledWith(
      'https://taira.sora.org/v1/soracles/defi/attestations/latest?domain=1&subject_id=9&status=7',
      { headers: { Accept: 'application/json' } }
    );
  });

  test('rejects subject and status values outside Torii u64/u32 query types', async () => {
    await expect(
      fetchLatestSoraSwapOracleAttestation('https://taira.sora.org', 'perps_market', '-1')
    ).rejects.toThrow('Soracles subject id must be an unsigned integer.');
    await expect(
      fetchLatestSoraSwapOracleAttestation('https://taira.sora.org', 'perps_market', '1', 2 ** 32)
    ).rejects.toThrow('Soracles status must be a u32 integer.');
  });

  test('rejects legacy response shapes and mismatched attestation keys', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          key: { domain: 2, subject_id: 77 },
          provider: 'oracle@taira',
          oracle_slot: 1,
          status_flags: 0,
          attestation_hash: 1,
          oracle_payload: [1],
          oracle_signature: Array(64).fill(2),
          signer_public_key: Array(32).fill(3),
          oracle_scheme: 1,
          source_events: []
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      fetchLatestSoraSwapOracleAttestation('https://taira.sora.org', 'options_shout', '77')
    ).rejects.toThrow(/does not match the requested domain and subject/u);

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ attestation: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );
    await expect(
      fetchLatestSoraSwapOracleAttestation('https://taira.sora.org', 'options_shout', '77')
    ).rejects.toThrow(/unsupported fields/u);
  });

  test('rejects a shape-valid request hash with a noncanonical checksum', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          key: { domain: 3, subject_id: 77 },
          provider: 'oracle@taira',
          oracle_slot: 123,
          status_flags: 0,
          attestation_hash: 456,
          oracle_payload: [1],
          oracle_signature: Array(64).fill(2),
          signer_public_key: Array(32).fill(3),
          oracle_scheme: 1,
          source_events: [
            {
              feed_id: 'xor_usd',
              slot: 123,
              request_hash: `${REQUEST_HASH.slice(0, -4)}0000`,
              field: 'mark_price_bps'
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      fetchLatestSoraSwapOracleAttestation('https://taira.sora.org', 'options_shout', '77')
    ).rejects.toThrow('request_hash is not canonical');
  });
});
