import { afterEach, describe, expect, test, vi } from 'vitest';
import { absentTransaction } from './fixtures/transactionStatus';
import {
  committedHeight,
  toriiClient,
  waitForPipelineTransactionStatus
} from '@/services/torii';

const TRANSACTION_HASH = 'ab'.repeat(32);
const GLOBAL_APPLIED = {
  hash: TRANSACTION_HASH,
  status: { kind: 'Applied', block_height: 42 },
  scope: 'global',
  resolved_from: 'state'
};
const FANOUT_HEADERS = {
  'x-iroha-fanout-first-failure': 'not_found',
  'x-iroha-fanout-routes-attempted': '3',
  'x-iroha-fanout-routes-succeeded': '1',
  'x-iroha-fanout-routes-failed': '2',
  'x-iroha-fanout-routes-denied': '0',
  'x-iroha-fanout-routes-unavailable': '1',
  'x-iroha-fanout-routes-not-found': '1'
};
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const busyHistory = (seconds = 1) => Response.json({
  code: 'query_validation_failed', message: 'Reached the limit of parallel queries.',
  details: { retry_after_seconds: seconds }
}, { status: 429 });

describe('account history under load', () => {
  test('waits for Torii before requesting only the latest transaction and preserves its cursor', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(busyHistory())
      .mockResolvedValueOnce(Response.json({ items: [], next_cursor: 'older' }));
    globalThis.fetch = fetchMock;
    const page = toriiClient.fetchAccountTransactions('https://torii.example', 'i105owner');
    await vi.advanceTimersByTimeAsync(999);
    expect(fetchMock).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    await expect(page).resolves.toEqual({ items: [], nextCursor: 'older' });
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([{ limit: 24 }, { limit: 1 }]);
  });

  test('cancels the delayed history read when the account changes', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(busyHistory());
    globalThis.fetch = fetchMock;
    const page = toriiClient.fetchAccountTransactions('https://torii.example', 'i105owner', 24, controller.signal);
    await vi.advanceTimersByTimeAsync(500);
    controller.abort();
    await expect(page).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  test.each([[1, 1], [24, 6]])('does not retry a page of %i with a %is delay', async (limit, delay) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(busyHistory(delay));
    globalThis.fetch = fetchMock;
    await expect(toriiClient.fetchAccountTransactions('https://torii.example', 'i105owner', limit))
      .rejects.toMatchObject({ status: 429 });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

describe('pipeline status helpers', () => {
  test('gets the committed height from public explorer health without requesting global metrics', async () => {
    const calls: string[] = [];
    globalThis.fetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      calls.push(String(input));
      return Response.json({
        head_height: 44,
        head_created_at: '2026-08-23T12:00:00Z',
        sampled_at: '2026-08-23T12:00:05Z'
      });
    });
    await expect(toriiClient.fetchCommittedHeight('https://torii.example')).resolves.toBe(44);
    expect(calls).toEqual(['https://torii.example/v1/explorer/health']);
  });

  test('rejects unusable heights and superseded explorer fields', () => {
    const health = { head_height: 9, head_created_at: null, sampled_at: '2026-08-23T12:00:05Z' };
    expect(committedHeight(health)).toBe(9);
    for (const head_height of [0, -1, 1.5, '44', null, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => committedHeight({ ...health, head_height })).toThrow(/head_height/);
    }
    expect(() => committedHeight({ ...health, block: 10 })).toThrow(/schema/);
    expect(() => committedHeight({ block: 10 })).toThrow(/schema/);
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

  test('reads all asset pages while recent transactions stay on one page', async () => {
    const row = { asset: 'xor', account_id: 'i105owner', scope: 'global', quantity: '1' };
    const other = { ...row, scope: 'dataspace:7', quantity: '2' };
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ items: [row], next_cursor: 'page_two' }))
      .mockResolvedValueOnce(Response.json({ items: [other], next_cursor: null }))
      .mockResolvedValueOnce(Response.json({ items: [], next_cursor: 'older' }));
    globalThis.fetch = fetchMock;
    await expect(toriiClient.fetchAccountAssets('https://taira.sora.org', 'i105owner', 1))
      .resolves.toEqual({ items: [row, other], nextCursor: null });
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]?.body))).toMatchObject({ cursor: 'page_two', limit: 1 });
    await expect(toriiClient.fetchAccountTransactions('https://taira.sora.org', 'i105owner', 1))
      .resolves.toEqual({ items: [], nextCursor: 'older' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test('rejects cyclic balance cursors without returning partial balances', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ items: [], next_cursor: 'one' }))
      .mockResolvedValueOnce(Response.json({ items: [], next_cursor: 'two' }))
      .mockResolvedValueOnce(Response.json({ items: [], next_cursor: 'one' }));
    globalThis.fetch = fetchMock;
    await expect(toriiClient.fetchAccountAssets('https://taira.sora.org', 'i105owner')).rejects.toThrow(/cursor/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test('rejects partial wallet reads before decoding their rows', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ items: [], next_cursor: null }, {
      headers: { 'x-iroha-fanout-routes-failed': '1' }
    }));
    await expect(toriiClient.fetchAccountAssets('https://taira.sora.org', 'i105owner')).rejects.toThrow('x-iroha-fanout-routes-failed=1');
  });

  test('rejects the retired Transaction/content pipeline envelope', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      kind: 'Transaction',
      content: {
        hash: TRANSACTION_HASH,
        status: { kind: 'Applied', content: null },
        scope: 'global',
        resolved_from: 'state'
      }
    }));
    await expect(
      toriiClient.fetchPipelineTransactionStatus('https://taira.sora.org', TRANSACTION_HASH)
    ).rejects.toThrow('unsupported fields');
  });

  test.each(['global', 'local'] as const)('accepts the current %s scope', async (scope) => {
    const response = {
      hash: TRANSACTION_HASH,
      status: { kind: 'Applied', block_height: 42 },
      scope,
      resolved_from: 'state'
    };
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json(response));
    await expect(
      toriiClient.fetchPipelineTransactionStatus('https://taira.sora.org', TRANSACTION_HASH, scope)
    ).resolves.toEqual(response);
  });

  test.each([
    { scope: 'local' },
    { status: { kind: 'Applied' } },
    { status: { kind: 'Applied', block_height: 0 } },
    { status: { kind: 'Unknown' } },
    { resolved_from: 'replica' }
  ])('rejects invalid global transaction evidence %o', async (override) => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      hash: TRANSACTION_HASH,
      status: { kind: 'Applied', block_height: 42 },
      scope: 'global',
      resolved_from: 'state',
      ...override
    }));
    await expect(waitForPipelineTransactionStatus('https://taira.sora.org', TRANSACTION_HASH, {
      maxAttempts: 1
    })).rejects.toThrow();
  });

  test('accepts merged global status after verified absence, without weakening local or balance reads', async () => {
    const absent = {
      ...FANOUT_HEADERS,
      'x-iroha-fanout-routes-succeeded': '0',
      'x-iroha-fanout-routes-failed': '3',
      'x-iroha-fanout-routes-unavailable': '0',
      'x-iroha-fanout-routes-not-found': '3'
    };
    globalThis.fetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(absentTransaction(TRANSACTION_HASH, absent))
      .mockResolvedValueOnce(Response.json(GLOBAL_APPLIED, { headers: FANOUT_HEADERS }))
      .mockResolvedValueOnce(Response.json({ ...GLOBAL_APPLIED, scope: 'local' }, { headers: FANOUT_HEADERS }))
      .mockResolvedValueOnce(Response.json({ items: [], next_cursor: null }, { headers: FANOUT_HEADERS }));
    const url = 'https://taira.sora.org';
    await expect(waitForPipelineTransactionStatus(url, TRANSACTION_HASH, {
      maxAttempts: 2, baseDelayMs: 0
    })).resolves.toEqual({ status: GLOBAL_APPLIED, outcome: 'succeeded', attempts: 2 });
    await expect(toriiClient.fetchPipelineTransactionStatus(url, TRANSACTION_HASH, 'local'))
      .rejects.toThrow(/incomplete/);
    await expect(toriiClient.fetchAccountAssets(url, 'i105owner')).rejects.toThrow(/incomplete/);
  });

  test.each([
    { 'x-iroha-fanout-first-failure': 'error' },
    { 'x-iroha-fanout-routes-denied': '1' },
    { 'x-iroha-fanout-routes-attempted': '4' },
    { 'x-iroha-fanout-routes-attempted': '2', 'x-iroha-fanout-routes-succeeded': '0' },
    { 'x-iroha-fanout-routes-not-found': '0' },
    { 'x-iroha-fanout-routes-failed': '02' }
  ])('rejects invalid global status route counts %o', async (overrides) => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json(GLOBAL_APPLIED, {
      headers: { ...FANOUT_HEADERS, ...overrides }
    }));
    await expect(toriiClient.fetchPipelineTransactionStatus('https://taira.sora.org', TRANSACTION_HASH))
      .rejects.toThrow(/fanout counts/);
  });

  test('does not treat an unavailable route as proof of absence', async () => {
    const headers = {
      ...FANOUT_HEADERS,
      'x-iroha-fanout-routes-attempted': '2',
      'x-iroha-fanout-routes-succeeded': '0'
    };
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(absentTransaction(TRANSACTION_HASH, headers));
    await expect(toriiClient.fetchPipelineTransactionStatus('https://taira.sora.org', TRANSACTION_HASH))
      .rejects.toThrow(/fanout counts/);
  });

  test('propagates an upstream routing failure even if the body resembles a global status', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(GLOBAL_APPLIED, { status: 503, headers: FANOUT_HEADERS })
    );
    await expect(toriiClient.fetchPipelineTransactionStatus('https://taira.sora.org', TRANSACTION_HASH))
      .rejects.toMatchObject({ status: 503 });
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
      .mockResolvedValueOnce(absentTransaction(TRANSACTION_HASH))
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
    { kind: 'Approved', block_height: 42, source: 'cache' },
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
