import { describe, expect, test } from 'vitest';
import {
  canonicalizeInteger,
  canonicalizeQuantity,
  floorQuantityByRatio,
  quantityToScaledInteger,
  scaledIntegerToQuantity
} from '@/services/amounts';

describe('current Quantity helpers', () => {
  test('canonicalizes exact decimal quantities without base-unit conversion', () => {
    expect(canonicalizeQuantity('42', 0, 'Amount')).toBe('42');
    expect(canonicalizeQuantity('001.2300', 2, 'Amount')).toBe('1.23');
    expect(canonicalizeQuantity('.5', 3, 'Amount')).toBe('0.5');
    expect(canonicalizeQuantity('0', 0, 'Amount', { allowZero: true })).toBe('0');
  });

  test('rejects invalid precision, syntax, and zero policy', () => {
    expect(() => canonicalizeQuantity('1.234', 2, 'Amount')).toThrow('Amount supports up to 2 decimal places.');
    expect(() => canonicalizeQuantity('1e3', 2, 'Amount')).toThrow('Amount must be a plain decimal number.');
    expect(() => canonicalizeQuantity('-1', 2, 'Amount')).toThrow('Amount cannot be negative.');
    expect(() => canonicalizeQuantity('0', 2, 'Amount')).toThrow('Amount must be greater than zero.');
  });

  test('uses scale only for exact arithmetic and rounds ratios down', () => {
    expect(quantityToScaledInteger('1.23', 4, 'Amount')).toBe(12300n);
    expect(scaledIntegerToQuantity(12300n, 4)).toBe('1.23');
    expect(floorQuantityByRatio('1.23', 9975n, 10000n, 4)).toBe('1.2269');
  });

  test('canonicalizes integer ABI inputs', () => {
    expect(canonicalizeInteger('00042', 'Amount')).toBe('42');
    expect(canonicalizeInteger('-00042', 'Amount')).toBe('-42');
  });
});
