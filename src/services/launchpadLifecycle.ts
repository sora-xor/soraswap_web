import type { LiveLaunchpadAllocation, LiveLaunchpadSale } from '@/types';

export type LaunchpadAction = 'contribute' | 'claim' | 'refund' | 'close' | 'finalize';

const parseNonNegativeInteger = (value: string) => {
  const normalized = value.trim();
  if (!/^\d+$/.test(normalized)) return null;
  return BigInt(normalized);
};

/**
 * Mirrors the launchpad contract's linear, floor-rounded vesting calculation.
 * A null result means the live state cannot be interpreted safely enough to
 * advertise a claim action.
 */
export const calculateLaunchpadVestedAmount = (
  sale: LiveLaunchpadSale,
  allocation: LiveLaunchpadAllocation,
  currentSlot: number | null
): string | null => {
  if (currentSlot === null || !Number.isSafeInteger(currentSlot) || currentSlot < 0) return null;

  const total = parseNonNegativeInteger(allocation.saleAmount);
  const start = parseNonNegativeInteger(sale.claimStartSlot);
  const end = parseNonNegativeInteger(sale.claimEndSlot);
  if (total === null || start === null || end === null || end <= start) return null;

  const slot = BigInt(currentSlot);
  if (slot < start) return '0';
  if (slot >= end) return total.toString();
  return ((total * (slot - start)) / (end - start)).toString();
};

export const isLaunchpadAllocationClaimable = (
  sale: LiveLaunchpadSale,
  allocation: LiveLaunchpadAllocation,
  currentSlot: number | null
) => {
  if (!sale.seeded || allocation.refunded) return false;
  const vested = calculateLaunchpadVestedAmount(sale, allocation, currentSlot);
  const claimed = parseNonNegativeInteger(allocation.claimedAmount);
  return vested !== null && claimed !== null && BigInt(vested) > claimed;
};

export const isLaunchpadAllocationRefundable = (
  sale: LiveLaunchpadSale,
  allocation: LiveLaunchpadAllocation
) => {
  const payment = parseNonNegativeInteger(allocation.paymentAmount);
  const claimed = parseNonNegativeInteger(allocation.claimedAmount);
  return (
    sale.closed &&
    !sale.successful &&
    !allocation.refunded &&
    payment !== null &&
    payment > 0n &&
    claimed === 0n
  );
};

export const isLaunchpadSaleOwner = (
  sale: LiveLaunchpadSale,
  authorityAccountId: string | null
) => Boolean(authorityAccountId && sale.ownerAccountId === authorityAccountId);

export const resolveLaunchpadActions = (
  sale: LiveLaunchpadSale,
  allocation: LiveLaunchpadAllocation | null,
  currentSlot: number | null,
  authorityAccountId: string | null
): LaunchpadAction[] => {
  const actions: LaunchpadAction[] = [];
  const isOwner = isLaunchpadSaleOwner(sale, authorityAccountId);

  if (!sale.closed) {
    actions.push('contribute');
    if (isOwner) actions.push('close');
  }
  if (allocation && isLaunchpadAllocationClaimable(sale, allocation, currentSlot)) {
    actions.push('claim');
  }
  if (allocation && isLaunchpadAllocationRefundable(sale, allocation)) {
    actions.push('refund');
  }
  if (isOwner && sale.closed && sale.successful && !sale.seeded) {
    actions.push('finalize');
  }

  return actions;
};
