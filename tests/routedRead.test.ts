import { describe, expect, test } from 'vitest';
import {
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
