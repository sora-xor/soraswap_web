import { describe, expect, test, vi } from 'vitest';
import {
  createToriiFetch,
  IncompleteRoutedReadError,
  requireCompleteRoutedRead
} from '@/services/routedRead';

describe('Torii routed-read completeness', () => {
  test('accepts successful non-fanout and all-zero fanout responses', () => {
    expect(() => requireCompleteRoutedRead(new Response('{}', { status: 200 }))).not.toThrow();
    expect(() => requireCompleteRoutedRead(new Response('{}', {
      status: 200,
      headers: {
        'x-iroha-fanout-routes-failed': '0',
        'x-iroha-fanout-routes-denied': '0',
        'x-iroha-fanout-routes-unavailable': '0',
        'x-iroha-fanout-routes-not-found': '0'
      }
    }))).not.toThrow();
  });

  test.each([
    'x-iroha-fanout-routes-failed',
    'x-iroha-fanout-routes-denied',
    'x-iroha-fanout-routes-unavailable',
    'x-iroha-fanout-routes-not-found'
  ])('rejects 2xx when %s is nonzero', (header) => {
    expect(() => requireCompleteRoutedRead(new Response('{}', {
      status: 200,
      headers: { [header]: '1' }
    }))).toThrow(IncompleteRoutedReadError);
  });

  test('fails closed on malformed advertised diagnostics', () => {
    expect(() => requireCompleteRoutedRead(new Response('{}', {
      status: 200,
      headers: { 'x-iroha-fanout-routes-failed': 'unknown' }
    }))).toThrow('x-iroha-fanout-routes-failed=unknown');
  });

  test('leaves non-success responses to the normal HTTP error path', () => {
    expect(() => requireCompleteRoutedRead(new Response('', {
      status: 502,
      headers: { 'x-iroha-fanout-routes-failed': '1' }
    }))).not.toThrow();
  });
});

test('a transient public GET retries once with the same deadline and checks the second response', async () => {
  const fetchImpl = vi.fn().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValue(new Response('{}', {
    headers: { 'x-iroha-fanout-routes-unavailable': '1' }
  }));
  const read = createToriiFetch({ fetchImpl, retryGet: true });
  await expect(read('https://torii.example/health')).rejects.toThrow(IncompleteRoutedReadError);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(fetchImpl.mock.calls[0][1].signal).toBe(fetchImpl.mock.calls[1][1].signal);
});

test('failed submissions, cancellation and rejected responses never trigger an automatic retry', async () => {
  const fetchImpl = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
  const read = createToriiFetch({ fetchImpl, retryGet: true });
  await expect(read('https://torii.example', { method: 'POST' })).rejects.toThrow();
  await expect(read('https://torii.example', { signal: AbortSignal.abort() })).rejects.toThrow();
  fetchImpl.mockResolvedValueOnce(new Response(null, { status: 403 }));
  expect((await read('https://torii.example')).status).toBe(403);
  expect(fetchImpl).toHaveBeenCalledTimes(3);
});
