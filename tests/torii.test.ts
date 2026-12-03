import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  normalizeExplorerMetrics,
  normalizePipelineTransactionStatus,
  toriiClient,
  waitForPipelineTransactionStatus
} from '@/services/torii';

const TRANSACTION_HASH = 'ab'.repeat(32);
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('pipeline status helpers', () => {
  test('normalizes the exact current explorer metrics payload', () => {
    expect(
      normalizeExplorerMetrics({
        peers: 4,
        domains: 2,
        accounts: 12,
        assets: 8,
        transactions_accepted: 91,
        transactions_rejected: 3,
        block: 44,
        block_created_at: '2026-08-23T12:00:00Z',
        finalized_block: 43,
        avg_commit_time: { ms: 250 },
        avg_block_time: null
      })
    ).toEqual({
      peers: 4,
      domains: 2,
      accounts: 12,
      assets: 8,
      transactionsAccepted: 91,
      transactionsRejected: 3,
      blockHeight: 44,
      blockCreatedAt: '2026-08-23T12:00:00Z',
      finalizedBlockHeight: 43,
      averageCommitTimeMs: 250,
      averageBlockTimeMs: null
    });
  });

  test.each([
    ['assets', toriiClient.fetchAccountAssets],
    ['transactions', toriiClient.fetchAccountTransactions]
  ] as const)('reads account %s through the current SDK collection', async (name, read) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      items: [], next_cursor: null
    }));
    globalThis.fetch = fetchMock;
    await expect(read('https://taira.sora.org', 'i105owner', 7)).resolves.toEqual({
      items: [], nextCursor: null
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(new URL(url.toString()).pathname).toBe(`/v1/accounts/i105owner/${name}/query`);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toMatchObject({ limit: 7 });
  });

  test('rejects partial wallet reads before decoding their rows', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ items: [], next_cursor: null }, {
      headers: { 'x-iroha-fanout-routes-failed': '1' }
    }));
    await expect(toriiClient.fetchAccountAssets('https://taira.sora.org', 'i105owner')).rejects.toThrow('x-iroha-fanout-routes-failed=1');
  });

  test('rejects the retired Transaction/content pipeline envelope', () => {
    expect(() =>
      normalizePipelineTransactionStatus({
        kind: 'Transaction',
        content: {
          hash: TRANSACTION_HASH,
          status: { kind: 'Applied', content: null },
          scope: 'global',
          resolved_from: 'state'
        }
      })
    ).toThrow('unsupported fields');
  });

  test.each(['global', 'local'])('accepts the current %s scope', (scope) => {
    expect(
      normalizePipelineTransactionStatus({
        hash: TRANSACTION_HASH,
        status: { kind: 'Applied', block_height: 42 },
        scope,
        resolved_from: 'state'
      })
    ).toMatchObject({ scope });
  });

  test('waitForPipelineTransactionStatus polls until a terminal status is returned', async () => {
    const queued = {
      hash: TRANSACTION_HASH,
      status: { kind: 'Queued' },
      scope: 'global',
      resolved_from: 'queue'
    };
    const applied = {
      hash: TRANSACTION_HASH,
      status: { kind: 'Applied', block_height: 42 },
      scope: 'global',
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

    const result = await waitForPipelineTransactionStatus('https://taira.sora.org', TRANSACTION_HASH, {
      maxAttempts: 3,
      baseDelayMs: 0,
      maxDelayMs: 0
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls.every(([input]) => new URL(input.toString()).searchParams.get('scope') === 'global')).toBe(true);
    expect(result).toEqual({
      status: applied,
      outcome: 'succeeded',
      attempts: 3
    });
  });

  test.each(['Rejected', 'Expired'] as const)(
    'reports %s as a failed terminal outcome',
    async (kind) => {
      const failed = {
        hash: TRANSACTION_HASH,
        status: { kind },
        scope: 'global',
        resolved_from: 'state'
      };
      globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify(failed), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      );

      await expect(
        waitForPipelineTransactionStatus('https://taira.sora.org', TRANSACTION_HASH, {
          maxAttempts: 1
        })
      ).resolves.toEqual({
        status: failed,
        outcome: 'failed',
        attempts: 1
      });
    }
  );

  test.each([
    { kind: 'Committed', block_height: 42, source: 'state' },
    { kind: 'Applied', block_height: 42, source: 'cache' }
  ])('keeps $kind from $source pending until state-resolved Applied', async ({ kind, block_height, source }) => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      hash: TRANSACTION_HASH, status: { kind, block_height }, scope: 'global', resolved_from: source
    }));
    await expect(waitForPipelineTransactionStatus('https://taira.sora.org', TRANSACTION_HASH, {
      maxAttempts: 1
    })).resolves.toMatchObject({ outcome: 'pending' });
  });

  test('rejects a status response for a different transaction hash', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          hash: 'cd'.repeat(32),
          status: { kind: 'Queued' },
          scope: 'global',
          resolved_from: 'queue'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await expect(
      toriiClient.fetchPipelineTransactionStatus(
        'https://taira.sora.org',
        TRANSACTION_HASH
      )
    ).rejects.toThrow('does not match');
  });

  test('cancels pipeline polling before issuing another request', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchMock = vi.fn<typeof fetch>();
    globalThis.fetch = fetchMock;

    await expect(
      waitForPipelineTransactionStatus('https://taira.sora.org', TRANSACTION_HASH, {
        signal: controller.signal
      })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
