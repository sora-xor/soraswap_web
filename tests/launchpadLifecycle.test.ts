import { describe, expect, test } from 'vitest';
import {
  calculateLaunchpadVestedAmount,
  isLaunchpadAllocationClaimable,
  isLaunchpadAllocationRefundable,
  isLaunchpadSaleOwner,
  resolveLaunchpadActions
} from '@/services/launchpadLifecycle';
import type { LiveLaunchpadAllocation, LiveLaunchpadSale } from '@/types';

const sale = (overrides: Partial<LiveLaunchpadSale> = {}): LiveLaunchpadSale => ({
  id: 'sale-1',
  ownerAccountId: 'owner@wonderland',
  saleAssetId: 'sale#asset',
  paymentAssetId: 'payment#asset',
  treasuryAccountId: 'treasury@wonderland',
  unitPrice: '1',
  softCap: '100',
  hardCap: '1000',
  raised: '500',
  sold: '1000',
  seedInventory: '0',
  seededPaymentUsed: '0',
  seededSaleUsed: '0',
  claimInventory: '1000',
  claimedSupply: '0',
  refundedPayment: '0',
  closed: true,
  successful: true,
  seeded: true,
  claimStartSlot: '100',
  claimEndSlot: '200',
  ...overrides
});

const allocation = (
  overrides: Partial<LiveLaunchpadAllocation> = {}
): LiveLaunchpadAllocation => ({
  id: 'allocation-1',
  saleId: 'sale-1',
  buyerAccountId: 'buyer@wonderland',
  paymentAmount: '500',
  saleAmount: '1001',
  claimedAmount: '0',
  refunded: false,
  ...overrides
});

describe('launchpad lifecycle eligibility', () => {
  test('mirrors floor-rounded linear vesting at the claim-window boundaries', () => {
    const liveSale = sale();
    const liveAllocation = allocation();

    expect(calculateLaunchpadVestedAmount(liveSale, liveAllocation, 99)).toBe('0');
    expect(calculateLaunchpadVestedAmount(liveSale, liveAllocation, 150)).toBe('500');
    expect(calculateLaunchpadVestedAmount(liveSale, liveAllocation, 200)).toBe('1001');
  });

  test('vests canonical decimal Quantity values without truncating them to whole units', () => {
    const liveSale = sale();
    const liveAllocation = allocation({ saleAmount: '10.25' });

    expect(calculateLaunchpadVestedAmount(liveSale, liveAllocation, 125)).toBe('2.56');
    expect(calculateLaunchpadVestedAmount(liveSale, liveAllocation, 150)).toBe('5.12');
    expect(calculateLaunchpadVestedAmount(liveSale, liveAllocation, 200)).toBe('10.25');
    expect(
      isLaunchpadAllocationClaimable(
        liveSale,
        liveAllocation,
        150
      )
    ).toBe(true);
    expect(
      isLaunchpadAllocationClaimable(
        liveSale,
        allocation({ saleAmount: '10.25', claimedAmount: '5.12' }),
        150
      )
    ).toBe(false);
  });

  test('withholds claims until seeded and newly vested value exceeds the recorded claim', () => {
    expect(isLaunchpadAllocationClaimable(sale(), allocation({ claimedAmount: '499' }), 150)).toBe(true);
    expect(isLaunchpadAllocationClaimable(sale(), allocation({ claimedAmount: '500' }), 150)).toBe(false);
    expect(isLaunchpadAllocationClaimable(sale({ seeded: false }), allocation(), 200)).toBe(false);
    expect(isLaunchpadAllocationClaimable(sale(), allocation({ refunded: true }), 200)).toBe(false);
    expect(isLaunchpadAllocationClaimable(sale(), allocation(), null)).toBe(false);
  });

  test('offers refunds only for an unsuccessful closed sale with an untouched allocation', () => {
    const failedSale = sale({ successful: false, seeded: false });

    expect(isLaunchpadAllocationRefundable(failedSale, allocation())).toBe(true);
    expect(isLaunchpadAllocationRefundable(sale({ closed: false, successful: false }), allocation())).toBe(false);
    expect(isLaunchpadAllocationRefundable(sale(), allocation())).toBe(false);
    expect(isLaunchpadAllocationRefundable(failedSale, allocation({ refunded: true }))).toBe(false);
    expect(isLaunchpadAllocationRefundable(failedSale, allocation({ claimedAmount: '1' }))).toBe(false);
    expect(
      isLaunchpadAllocationRefundable(
        failedSale,
        allocation({ paymentAmount: '0.5', claimedAmount: '0' })
      )
    ).toBe(true);
  });

  test('matches sale management authority against live SaleOwner state', () => {
    expect(isLaunchpadSaleOwner(sale(), 'owner@wonderland')).toBe(true);
    expect(isLaunchpadSaleOwner(sale(), 'other@wonderland')).toBe(false);
  });

  test('exposes close and finalization only to the live sale owner', () => {
    const openSale = sale({ closed: false, successful: false, seeded: false });
    const awaitingActivation = sale({ closed: true, successful: true, seeded: false });

    expect(resolveLaunchpadActions(openSale, null, 150, 'owner@wonderland')).toEqual([
      'contribute',
      'close'
    ]);
    expect(resolveLaunchpadActions(openSale, null, 150, 'other@wonderland')).toEqual([
      'contribute'
    ]);
    expect(resolveLaunchpadActions(awaitingActivation, null, 150, 'owner@wonderland')).toEqual([
      'finalize'
    ]);
    expect(resolveLaunchpadActions(awaitingActivation, null, 150, 'other@wonderland')).toEqual([]);
  });
});
