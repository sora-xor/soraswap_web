import type { LiveLaunchpadAllocation, LiveLaunchpadSale } from '@/types';
import {
  canonicalizeQuantity,
  floorQuantityByRatio,
  quantityToScaledInteger
} from '@/services/amounts';

export type LaunchpadAction = 'contribute' | 'claim' | 'refund' | 'close' | 'finalize';

const parseCanonicalUnsignedInteger = (value: string) => {
  if (!/^(?:0|[1-9]\d*)$/u.test(value)) return null;
  return BigInt(value);
};

const parseCanonicalQuantity = (value: string) => {
  if (!/^(?:0|[1-9]\d*)(?:\.[0-9]*[1-9])?$/u.test(value)) return null;
  const scale = value.includes('.') ? value.length - value.indexOf('.') - 1 : 0;
  if (scale > 28) return null;
  try {
    const canonical = canonicalizeQuantity(value, scale, 'Launchpad quantity', {
      allowZero: true
    });
    if (canonical !== value) return null;
    return {
      value: canonical,
      scale,
      scaled: quantityToScaledInteger(canonical, scale, 'Launchpad quantity', {
        allowZero: true
      })
    };
  } catch {
    return null;
  }
};

const compareCanonicalQuantities = (left: string, right: string) => {
  const parsedLeft = parseCanonicalQuantity(left);
  const parsedRight = parseCanonicalQuantity(right);
  if (!parsedLeft || !parsedRight) return null;
  const scale = Math.max(parsedLeft.scale, parsedRight.scale);
  const leftScaled = parsedLeft.scaled * 10n ** BigInt(scale - parsedLeft.scale);
  const rightScaled = parsedRight.scaled * 10n ** BigInt(scale - parsedRight.scale);
  return leftScaled < rightScaled ? -1 : leftScaled > rightScaled ? 1 : 0;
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

  const total = parseCanonicalQuantity(allocation.saleAmount);
  const start = parseCanonicalUnsignedInteger(sale.claimStartSlot);
  const end = parseCanonicalUnsignedInteger(sale.claimEndSlot);
  if (total === null || start === null || end === null || end <= start) return null;

  const slot = BigInt(currentSlot);
  if (slot < start) return '0';
  if (slot >= end) return total.value;
  return floorQuantityByRatio(
    total.value,
    slot - start,
    end - start,
    total.scale,
    'Launchpad allocation'
  );
};

export const isLaunchpadAllocationClaimable = (
  sale: LiveLaunchpadSale,
  allocation: LiveLaunchpadAllocation,
  currentSlot: number | null
) => {
  if (!sale.seeded || allocation.refunded) return false;
  const vested = calculateLaunchpadVestedAmount(sale, allocation, currentSlot);
  return vested !== null && compareCanonicalQuantities(vested, allocation.claimedAmount) === 1;
};

export const isLaunchpadAllocationRefundable = (
  sale: LiveLaunchpadSale,
  allocation: LiveLaunchpadAllocation
) => {
  const payment = parseCanonicalQuantity(allocation.paymentAmount);
  const claimed = parseCanonicalQuantity(allocation.claimedAmount);
  return (
    sale.closed &&
    !sale.successful &&
    !allocation.refunded &&
    payment !== null &&
    payment.scaled > 0n &&
    claimed !== null &&
    claimed.scaled === 0n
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
