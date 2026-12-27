import { expect, test } from 'vitest';
import { expiresAt } from '@/services/draftLifetime';

const created = Date.parse('2026-12-12T08:00:00Z');

test.each([
  [created, null], [created, 900_001], [created + 0.5, 900_000],
  [0, 900_000], [8_640_000_000_000_000, 900_000], [Number.MAX_SAFE_INTEGER, 900_000]
])('rejects invalid date or lifetime (%s, %s)', (creation_time_ms, transaction_ttl_ms) => {
  expect(() => expiresAt({ creation_time_ms, transaction_ttl_ms })).toThrow(/signing window/);
});
