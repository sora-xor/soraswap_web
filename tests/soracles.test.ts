import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  fetchLatestSoraSwapOracleAttestation,
  getSoraSwapOracleDomainId,
  oracleBytesToHex
} from '@/services/soracles';

const PROVIDER = 'testu\uff9b1P\uff7dp8zXFQ\uff97\uff77PsF\uff92\uff76\uff913\uff75m\uff89b\uff7c\uff7dU\uff71\uff76\u30f1\uff9aBX\u30f1\uff8aC\uff8b\uff98\uff88vuKFKM346';

const exactAttestation = () => ({
  key: { domain: 3, subject_id: 77 },
  provider: PROVIDER,
  oracle_slot: 123,
  status_flags: 0,
  attestation_hash: 456,
  oracle_payload: [0x7b, 0x7d],
  oracle_signature: Array.from({ length: 64 }, (_, index) => index),
  signer_public_key: Array.from({ length: 32 }, (_, index) => index + 1),
  oracle_scheme: 1,
  source_events: [
    {
      feed_id: 'xor_usd',
      slot: 123,
      request_hash: 'hash:'.concat('AB'.repeat(32), '#0000'),
      field: 'mark_price_bps'
    }
  ]
});

describe('soracles service', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('returns the exact current snake_case DefiOracleAttestation', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(exactAttestation()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const attestation = await fetchLatestSoraSwapOracleAttestation(
      'https://taira.sora.org',
      'options_shout',
      '77',
      0
    );

    expect(fetchMock).toHaveBeenCalledWith(
      'https://taira.sora.org/v1/soracles/defi/attestations/latest?domain=3&subject_id=77&status=0',
      { headers: { Accept: 'application/json' } }
    );
    expect(attestation).toEqual(exactAttestation());
    expect(oracleBytesToHex(attestation.oracle_payload)).toBe('0x7b7d');
  });

  test('rejects retired wrappers and missing signer provenance', async () => {
    const wrapped = { attestation: exactAttestation() };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(wrapped), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      )
    );

    await expect(
      fetchLatestSoraSwapOracleAttestation(
        'https://taira.sora.org',
        'options_shout',
        '77',
        0
      )
    ).rejects.toThrow('current required fields');

    const withoutSigner = exactAttestation() as Record<string, unknown>;
    delete withoutSigner.signer_public_key;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(withoutSigner), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      )
    );

    await expect(
      fetchLatestSoraSwapOracleAttestation(
        'https://taira.sora.org',
        'options_shout',
        '77',
        0
      )
    ).rejects.toThrow('current required fields');
  });

  test('getSoraSwapOracleDomainId exposes ABI-compatible domains', () => {
    expect(getSoraSwapOracleDomainId('perps_market')).toBe(1);
    expect(getSoraSwapOracleDomainId('options_series')).toBe(2);
    expect(getSoraSwapOracleDomainId('options_shout')).toBe(3);
    expect(getSoraSwapOracleDomainId('cover_policy')).toBe(4);
  });
});
