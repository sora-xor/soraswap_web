import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  classifyPipelineStatus,
  isPipelineStatusComplete,
  toriiClient,
  waitForPipelineTransactionStatus
} from '@/services/torii';

const originalFetch = globalThis.fetch;
const MISSING_VAULT_ERROR_HEX =
  '4e525430000060c93657c10f350760c93657c10f35070074000000000000001a23f9aa1cd7a2f400030000006800000000000000010000005c0000000000000054000000000000006d697373696e6720636f6e7472616374207061796c6f6164206669656c6420607661756c746020666f7220656e747279706f696e7420606465706f7369745f616e645f6d696e745f776974685f61737365747360';
const TX_HASH = 'a'.repeat(64);

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('pipeline status helpers', () => {
  test('probeEndpoint requires the canonical public health and readiness responses', async () => {
    vi.spyOn(Date, 'now').mockReturnValueOnce(100).mockReturnValueOnce(117);
    globalThis.fetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Healthy', { status: 200 }))
      .mockResolvedValueOnce(new Response('Ready', { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        height: 1,
        hash: 'd78dd3be4dcd8150ca50b9fa0184a77e16c1042e2e4ce60bdd588c42a49e6c43'
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    await expect(toriiClient.probeEndpoint('https://taira.sora.org')).resolves.toEqual({
      healthy: true,
      ready: true,
      latencyMs: 17,
      genesisHashHex: 'd78dd3be4dcd8150ca50b9fa0184a77e16c1042e2e4ce60bdd588c42a49e6c43',
      networkId: 'hash:D78DD3BE4DCD8150CA50B9FA0184A77E16C1042E2E4CE60BDD588C42A49E6C43#1014'
    });
    expect(globalThis.fetch).toHaveBeenNthCalledWith(1, 'https://taira.sora.org/health', {
      headers: { Accept: 'text/plain' }
    });
    expect(globalThis.fetch).toHaveBeenNthCalledWith(2, 'https://taira.sora.org/readyz', {
      headers: { Accept: 'text/plain' }
    });
    expect(globalThis.fetch).toHaveBeenNthCalledWith(3, 'https://taira.sora.org/v1/explorer/blocks/1', {
      headers: { Accept: 'application/json' }
    });
  });

  test('probeEndpoint surfaces decoded Norito error bodies', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response(Uint8Array.from(Buffer.from(MISSING_VAULT_ERROR_HEX, 'hex')), {
        status: 400,
        statusText: 'Bad Request',
        headers: {
          'Content-Type': 'application/x-norito'
        }
      })
    );

    await expect(
      toriiClient.probeEndpoint('https://taira.sora.org')
    ).rejects.toThrow(
      '400 Bad Request: missing contract payload field `vault` for entrypoint `deposit_and_mint_with_assets`'
    );
  });

  test('isPipelineStatusComplete respects Applied and optional Committed', () => {
    expect(isPipelineStatusComplete('Applied')).toBe(true);
    expect(isPipelineStatusComplete('Rejected')).toBe(true);
    expect(isPipelineStatusComplete('Committed')).toBe(false);
    expect(isPipelineStatusComplete('Committed', true)).toBe(true);
    expect(classifyPipelineStatus('Queued')).toBe('pending');
    expect(classifyPipelineStatus('Applied')).toBe('succeeded');
    expect(classifyPipelineStatus('Rejected')).toBe('failed');
    expect(classifyPipelineStatus('Expired')).toBe('failed');
  });

  test('waitForPipelineTransactionStatus polls until a terminal status is returned', async () => {
    const queued = {
      hash: TX_HASH,
      status: {
        kind: 'Queued'
      },
      scope: 'auto',
      resolved_from: 'queue'
    };
    const applied = {
      hash: TX_HASH,
      status: {
        kind: 'Applied',
        block_height: 42
      },
      scope: 'auto',
      resolved_from: 'state'
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify(queued), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(applied), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      );

    globalThis.fetch = fetchMock;

    const result = await waitForPipelineTransactionStatus('https://taira.sora.org', TX_HASH, {
      maxAttempts: 3,
      baseDelayMs: 0,
      maxDelayMs: 0
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result).toEqual({
      status: applied,
      outcome: 'succeeded',
      attempts: 3
    });
  });

  test.each(['Rejected', 'Expired'] as const)('reports %s as a failed terminal outcome', async (kind) => {
    const failed = {
      hash: TX_HASH,
      status: { kind },
      scope: 'auto',
      resolved_from: 'state'
    };
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(failed), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );

    await expect(waitForPipelineTransactionStatus('https://taira.sora.org', TX_HASH, {
      maxAttempts: 1
    })).resolves.toEqual({
      status: failed,
      outcome: 'failed',
      attempts: 1
    });
  });

  test('rejects a status response for a different transaction hash', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({
        hash: 'b'.repeat(64),
        status: { kind: 'Queued' },
        scope: 'auto',
        resolved_from: 'queue'
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );

    await expect(
      toriiClient.fetchPipelineTransactionStatus('https://taira.sora.org', TX_HASH)
    ).rejects.toThrow(/does not match/i);
  });
});
