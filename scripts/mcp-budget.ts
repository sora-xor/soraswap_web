import { closeSync, constants, fstatSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { canonicalizeQuantity, quantityToScaledInteger, scaledIntegerToQuantity } from '@/services/amounts';
import type { AgentSwapReview } from '@/services/agentTrading';

type Owner = { authority: string; networkId: string };
type Budget = Owner & {
  remaining: Record<string, string>;
  maxFeesPerSwap?: Record<string, string>;
  maxSlippageBps: number;
  pendingHash?: string;
  lastHash?: string;
};

function validateBudget(budget: Budget, owner: Owner) {
  if (budget.authority !== owner.authority || budget.networkId !== owner.networkId ||
      !Number.isInteger(budget.maxSlippageBps) || budget.maxSlippageBps < 0 || budget.maxSlippageBps >= 10000 ||
      !budget.remaining || typeof budget.remaining !== 'object' || Array.isArray(budget.remaining) ||
      Object.keys(budget).some(key => !['authority', 'networkId', 'maxSlippageBps', 'remaining', 'maxFeesPerSwap', 'pendingHash', 'lastHash'].includes(key))) {
    throw new Error();
  }
  for (const key of ['pendingHash', 'lastHash'] as const) {
    if (key in budget && (typeof budget[key] !== 'string' || !/^[a-f0-9]{64}$/u.test(budget[key]))) throw new Error();
  }
  for (const limits of [budget.remaining, budget.maxFeesPerSwap]) {
    if (limits === undefined) continue;
    if (!limits || typeof limits !== 'object' || Array.isArray(limits)) throw new Error();
    for (const [asset, amount] of Object.entries(limits)) {
      if (!/^[A-Za-z0-9]{1,128}$/u.test(asset) || typeof amount !== 'string' || amount.length > 155) throw new Error();
      canonicalizeQuantity(amount, 28, 'Budget', { allowZero: true });
    }
  }
}

// A host that creates a disposable key can keep the corresponding one-order
// allowance in the same process. The stdio server always uses a durable file.
export class OneShotBudget {
  #state: Budget;

  constructor({ authority, networkId, remaining, maxSlippageBps, maxFeesPerSwap }: Omit<Budget, 'pendingHash' | 'lastHash'>) {
    this.#state = { authority, networkId, remaining: { ...remaining }, maxSlippageBps,
      ...(maxFeesPerSwap === undefined ? {} : { maxFeesPerSwap: { ...maxFeesPerSwap } }) };
    validateBudget(this.#state, { authority, networkId });
  }

  read(owner: Owner) {
    if (owner.authority !== this.#state.authority || owner.networkId !== this.#state.networkId) {
      throw new Error('The one-shot budget belongs to a different signer or network.');
    }
    return structuredClone(this.#state);
  }

  update(owner: Owner, change: (budget: Budget) => void) {
    const next = this.read(owner);
    change(next);
    if (this.#state.lastHash && next.lastHash !== this.#state.lastHash) throw new Error('This one-shot budget is spent.');
    this.#state = next;
  }
}

type BudgetSource = string | OneShotBudget;

export function readBudget(file: BudgetSource, owner: Owner): Budget {
  if (file instanceof OneShotBudget) return file.read(owner);
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16384 ||
          (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) throw new Error();
      const budget = JSON.parse(readFileSync(fd, 'utf8'));
      validateBudget(budget, owner);
      return budget;
    } finally {
      closeSync(fd);
    }
  } catch {
    throw new Error('Check the private budget file, its spending limits, account and network.');
  }
}

// The same absolute file can be shared by several MCP hosts. Never silently
// reclaim a lock after a crash. A human can inspect it and reconcile the hash.
function update(file: BudgetSource, owner: Owner, change: (budget: Budget) => void) {
  if (file instanceof OneShotBudget) return file.update(owner, change);
  const lock = file + '.lock';
  let fd;
  try {
    fd = openSync(lock, 'wx', 0o600);
  } catch {
    throw new Error('Budget locked or unavailable. Check pending transactions first.');
  }
  try {
    const budget = readBudget(file, owner);
    change(budget);
    const next = JSON.stringify(budget, null, 2) + '\n';
    if (Buffer.byteLength(next) > 16384) throw new Error('Budget file would exceed 16 KiB.');
    writeFileSync(fd, next);
    fsyncSync(fd);
    renameSync(lock, file);
  } catch (error) {
    unlinkSync(lock);
    throw error;
  } finally {
    closeSync(fd);
  }
}

export function charge(budget: Budget, review: AgentSwapReview) {
  if (budget.pendingHash) throw new Error('Check the pending transaction before trading.');
  if (budget.authority !== review.authority || budget.networkId !== review.networkId ||
      review.slippageBps > budget.maxSlippageBps || review.feePayment?.payer !== 'authority') {
    throw new Error('Swap terms exceed the configured policy.');
  }
  // Principal is separate. Aggregate all components denominated in the same asset.
  if (budget.maxFeesPerSwap) {
    const reserved = new Map<string, bigint>();
    for (const fee of review.feePayment.value.charge_limits) {
      const id = fee.asset_definition_id;
      const sum = (reserved.get(id) ?? 0n) + quantityToScaledInteger(fee.max_amount, 28, 'Fee ceiling');
      if (!Object.hasOwn(budget.maxFeesPerSwap, id) ||
          sum > quantityToScaledInteger(budget.maxFeesPerSwap[id], 28, 'Fee cap', { allowZero: true })) {
        throw new Error('Network fees exceed the per-swap fee cap. Review a fresh fee preview.');
      }
      reserved.set(id, sum);
    }
  }
  const debit = (asset: string, amount: string) => {
    const balance = Object.hasOwn(budget.remaining, asset) ? budget.remaining[asset] : '0';
    const left = quantityToScaledInteger(balance, 28, 'Budget', { allowZero: true }) -
      quantityToScaledInteger(amount, 28, 'Debit');
    if (left < 0n) throw new Error(`Insufficient budget for asset ${asset}. Include quoted fee limits.`);
    budget.remaining[asset] = scaledIntegerToQuantity(left, 28);
  };
  debit(review.payAssetId, review.amountIn);
  for (const fee of review.feePayment.value.charge_limits) debit(fee.asset_definition_id, fee.max_amount);
}

export function reserve(file: BudgetSource, review: AgentSwapReview, hash: string) {
  update(file, review, budget => {
    if (Date.now() >= review.expiresAtMs) throw new Error('Quote expired before dispatch.');
    if (budget.lastHash === hash) throw new Error('This transaction has already been dispatched.');
    charge(budget, review);
    budget.pendingHash = hash;
    budget.lastHash = hash;
  });
}

export function resolvePending(file: BudgetSource, owner: Owner, hash: string) {
  update(file, owner, budget => {
    if (budget.pendingHash === hash) delete budget.pendingHash;
  });
}

// Operator CLI only. Never add an MCP tool that can refill its own budget.
export function setSpendingLimits(file: string, owner: Owner, remaining: Budget['remaining'], replace = false,
  maxFeesPerSwap?: Budget['maxFeesPerSwap']) {
  const initial = { ...owner, maxSlippageBps: 50, remaining, maxFeesPerSwap };
  validateBudget(initial, owner);
  if (replace) {
    update(file, owner, budget => {
      if (budget.pendingHash) throw new Error('Reconcile the pending transaction before replacing limits.');
      budget.remaining = remaining;
      if (maxFeesPerSwap !== undefined) budget.maxFeesPerSwap = maxFeesPerSwap;
    });
  } else {
    if (Buffer.byteLength(JSON.stringify(initial)) > 16384) throw new Error('Budget file would exceed 16 KiB.');
    try {
      writeFileSync(file, JSON.stringify(initial), { flag: 'wx', mode: 0o600, flush: true });
    } catch {
      throw new Error('Cannot create a new private budget. To replace existing limits use --replace.');
    }
  }
}
