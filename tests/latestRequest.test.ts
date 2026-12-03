import { describe, expect, test } from 'vitest';
import { createLatestRequestGate, throwIfRequestObsolete } from '@/services/latestRequest';

describe('latest request gate', () => {
  test('invalidates and aborts obsolete request tickets', () => {
    const gate = createLatestRequestGate();
    const first = gate.begin();
    const second = gate.begin();

    expect(first.signal.aborted).toBe(true);
    expect(first.isCurrent()).toBe(false);
    expect(second.signal.aborted).toBe(false);
    expect(second.isCurrent()).toBe(true);
    expect(() => throwIfRequestObsolete(first)).toThrow(/obsolete/i);

    gate.invalidate();
    expect(second.signal.aborted).toBe(true);
    expect(second.isCurrent()).toBe(false);
  });
});
