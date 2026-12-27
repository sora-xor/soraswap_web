import { canonicalizeInteger, canonicalizeQuantity, quantityToScaledInteger } from '@/services/amounts';
import { resolveContractAddressForRole } from '@/services/registry';

export interface ContractIntentSpec {
  contractKey: string;
  contractAddress: string | null;
  entrypoint: string;
  payload: Record<string, unknown>;
}

type SwapIntentFields = {
  authorityAccountId: string;
  payToken: string;
  receiveToken: string;
  amountIn: string;
  slippage: string;
  perpsDirection: 'Long' | 'Short';
  perpsMarketId?: string;
  perpsPositionId: string;
  perpsSize: string;
  perpsLeverageBps?: string;
  perpsMaxPositions?: string;
  optionsAction?: 'buyShout' | 'buyOutperformance' | 'exerciseShout' | 'exerciseOutperformance';
  optionsSeriesId: string;
  optionsPositionId: string;
  optionsNotional?: string;
};

export type PerpsAction =
  | 'open'
  | 'modify'
  | 'addMargin'
  | 'removeMargin'
  | 'close'
  | 'syncFunding'
  | 'liquidationPass';

type PerpsMarginAction = Extract<PerpsAction, 'open' | 'modify' | 'addMargin' | 'removeMargin'>;
type PerpsMarginlessAction = Exclude<PerpsAction, PerpsMarginAction>;

export type PerpsSwapIntentInput = SwapIntentFields &
  (
    | {
        mode: 'Perps';
        perpsAction: PerpsMarginAction;
        perpsMargin: string;
      }
    | {
        mode: 'Perps';
        perpsAction: PerpsMarginlessAction;
        perpsMargin?: never;
      }
  );

type SpotIntentInput = {
  mode: 'Spot';
  payAssetId: string;
  receiveAssetId: string;
  spotBaseAssetId: string;
  spotQuoteAssetId: string;
  amountIn: string;
  minimumOut: string;
};

type OptionIntentInput = SwapIntentFields & {
  mode: 'Options';
  perpsAction?: never;
  perpsMargin?: never;
};

export type SwapIntentInput = SpotIntentInput | OptionIntentInput | PerpsSwapIntentInput;

export interface LaunchpadCreateIntentInput {
  saleId: string;
  saleAssetId: string;
  paymentAssetId: string;
  treasuryAccountId: string;
  unitPrice: string;
  softCap: string;
  hardCap: string;
  claimStartSlot: string;
  claimEndSlot: string;
}

export interface LaunchpadContributeIntentInput {
  authorityAccountId: string;
  saleId: string;
  allocationId: string;
  paymentAmount: string;
}

export interface LaunchpadClaimIntentInput {
  authorityAccountId: string;
  allocationId: string;
}

export interface LaunchpadRefundIntentInput {
  authorityAccountId: string;
  allocationId: string;
}

export interface LaunchpadCloseIntentInput {
  saleId: string;
}

export interface LaunchpadSeedIntentInput {
  saleId: string;
  claimInventoryAmount: string;
}

export type DefiOperationKind =
  | 'n3x_mint'
  | 'n3x_redeem'
  | 'farm_stake'
  | 'farm_claim'
  | 'cover_register'
  | 'cover_claim'
  | 'cover_expire'
  | 'automation_enqueue'
  | 'automation_configure'
  | 'automation_pause'
  | 'automation_resume'
  | 'automation_retry'
  | 'automation_cancel';

export type DefiIntentInput =
  | {
      kind: 'n3x_mint';
      authorityAccountId: string;
      usdtIn: string;
      usdcIn: string;
      kusdIn: string;
    }
  | {
      kind: 'n3x_redeem';
      authorityAccountId: string;
      n3xAmount: string;
    }
  | {
      kind: 'farm_stake';
      authorityAccountId: string;
      position: string;
      amount: string;
    }
  | {
      kind: 'farm_claim';
      authorityAccountId: string;
      position: string;
    }
  | {
      kind: 'cover_register';
      authorityAccountId: string;
      lowerBound: string;
      upperBound: string;
      payoutAmount: string;
      monitoringWindowSlots: string;
      requiredObservations: string;
      coveredNotional: string;
      premiumPaid: string;
    }
  | {
      kind: 'cover_claim';
      authorityAccountId: string;
      policyId: string;
    }
  | {
      kind: 'cover_expire';
      authorityAccountId: string;
      policyId: string;
    }
  | {
      kind: 'automation_enqueue';
      authorityAccountId: string;
      job: string;
      payloadHash: string;
    }
  | {
      kind: 'automation_configure';
      authorityAccountId: string;
      job: string;
      nextSlot: string;
      maxRetries: string;
      retryDelaySlots: string;
    }
  | {
      kind: 'automation_pause';
      authorityAccountId: string;
      job: string;
    }
  | {
      kind: 'automation_resume';
      authorityAccountId: string;
      job: string;
    }
  | {
      kind: 'automation_retry';
      authorityAccountId: string;
      job: string;
    }
  | {
      kind: 'automation_cancel';
      authorityAccountId: string;
      job: string;
    };

const resolveContractBinding = (contractKey: string) => {
  const role = Object.entries(ROLE_BY_CONTRACT_KEY).find(([, key]) => key === contractKey)?.[0];
  if (!role) {
    return {
      contractKey,
      contractAddress: null
    };
  }
  return {
    contractKey,
    contractAddress: resolveContractAddressForRole(role as keyof typeof ROLE_BY_CONTRACT_KEY)
  };
};

const requireNonEmptyString = (label: string, value: string) => {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${label} is required.`);
  }
  return trimmed;
};

const requireIntegerString = (label: string, value: string) => {
  const trimmed = requireNonEmptyString(label, value);
  if (!/^-?\d+$/.test(trimmed)) {
    throw new Error(`${label} must be an integer.`);
  }
  return BigInt(trimmed).toString();
};

const requirePositiveIntegerString = (label: string, value: string) => {
  const normalized = requireIntegerString(label, value);
  if (BigInt(normalized) <= 0n) {
    throw new Error(`${label} must be greater than zero.`);
  }
  return normalized;
};

const requireNonNegativeIntegerString = (label: string, value: string) => {
  const normalized = requireIntegerString(label, value);
  if (BigInt(normalized) < 0n) {
    throw new Error(`${label} cannot be negative.`);
  }
  return normalized;
};

const requireNonNegativeDecimalString = (label: string, value: string) => {
  const input = requireNonEmptyString(label, value);
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(input)) {
    throw new Error(`${label} must be a non-negative decimal.`);
  }
  const [rawInteger = '0', rawFraction = ''] = (input.startsWith('.') ? `0${input}` : input).split('.');
  const integer = rawInteger.replace(/^0+(?=\d)/, '');
  const fraction = rawFraction.replace(/0+$/, '');
  if (fraction.length > 28) {
    throw new Error(`${label} exceeds the current 28-digit decimal scale.`);
  }
  return fraction ? `${integer}.${fraction}` : integer;
};

const requirePositiveDecimalString = (label: string, value: string) => {
  const normalized = requireNonNegativeDecimalString(label, value);
  if (normalized === '0') {
    throw new Error(`${label} must be greater than zero.`);
  }
  return normalized;
};

const requireNonNegativeQuantityString = requireNonNegativeDecimalString;
const requirePositiveQuantityString = requirePositiveDecimalString;

const compareNonNegativeDecimals = (left: string, right: string) => {
  const [leftInteger, leftFraction = ''] = left.split('.');
  const [rightInteger, rightFraction = ''] = right.split('.');
  if (leftInteger.length !== rightInteger.length) return leftInteger.length - rightInteger.length;
  if (leftInteger !== rightInteger) return leftInteger < rightInteger ? -1 : 1;
  const width = Math.max(leftFraction.length, rightFraction.length);
  const leftPadded = leftFraction.padEnd(width, '0');
  const rightPadded = rightFraction.padEnd(width, '0');
  return leftPadded === rightPadded ? 0 : leftPadded < rightPadded ? -1 : 1;
};

export const buildSwapIntent = (input: SwapIntentInput): ContractIntentSpec => {
  switch (input.mode) {
    case 'Spot': {
      const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.spotRouter);
      const { payAssetId, receiveAssetId, spotBaseAssetId, spotQuoteAssetId } = input;
      const forward = payAssetId === spotBaseAssetId && receiveAssetId === spotQuoteAssetId;
      const reverse = payAssetId === spotQuoteAssetId && receiveAssetId === spotBaseAssetId;
      if (!spotBaseAssetId || !spotQuoteAssetId || payAssetId === receiveAssetId || !(forward || reverse)) {
        throw new Error('The selected assets do not match the deployed DLMM pair.');
      }
      return {
        contractKey,
        contractAddress,
        entrypoint: 'route_swap',
        payload: {
          amount_in: requirePositiveQuantityString('Amount in', input.amountIn),
          input_is_base: forward ? '1' : '0',
          min_out: requirePositiveQuantityString('Minimum output', input.minimumOut)
        }
      };
    }
    case 'Perps': {
      const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.perpsEngine);
      const positionId = () => requirePositiveIntegerString('Position id', input.perpsPositionId);
      const marketId = () => requirePositiveIntegerString('Market id', input.perpsMarketId || '');
      switch (input.perpsAction) {
        case 'open': {
          const size = requirePositiveIntegerString('Position size', input.perpsSize);
          const signedSize = input.perpsDirection === 'Short' ? (-BigInt(size)).toString() : size;
          return {
            contractKey,
            contractAddress,
            entrypoint: 'open_position',
            payload: {
              market_id: marketId(),
              size: signedSize,
              margin: requirePositiveIntegerString('Margin', input.perpsMargin),
              requested_leverage_bps: requireNonNegativeIntegerString('Requested leverage bps', input.perpsLeverageBps || '')
            }
          };
        }
        case 'modify': {
          const size = requirePositiveIntegerString('Size delta', input.perpsSize);
          return {
            contractKey,
            contractAddress,
            entrypoint: 'modify_position',
            payload: {
              position_id: positionId(),
              size_delta: input.perpsDirection === 'Short' ? (-BigInt(size)).toString() : size,
              margin_delta: requireIntegerString('Margin delta', input.perpsMargin),
              requested_leverage_bps: requireNonNegativeIntegerString('Requested leverage bps', input.perpsLeverageBps || '')
            }
          };
        }
        case 'addMargin':
          return {
            contractKey,
            contractAddress,
            entrypoint: 'add_margin',
            payload: {
              position_id: positionId(),
              amount: requirePositiveIntegerString('Margin amount', input.perpsMargin)
            }
          };
        case 'removeMargin':
          return {
            contractKey,
            contractAddress,
            entrypoint: 'remove_margin',
            payload: {
              position_id: positionId(),
              amount: requirePositiveIntegerString('Margin amount', input.perpsMargin)
            }
          };
        case 'close':
          return {
            contractKey,
            contractAddress,
            entrypoint: 'close_position',
            payload: { position_id: positionId() }
          };
        case 'syncFunding':
          return {
            contractKey,
            contractAddress,
            entrypoint: 'sync_funding',
            payload: { market_id: marketId() }
          };
        case 'liquidationPass':
          return {
            contractKey,
            contractAddress,
            entrypoint: 'run_liquidation_pass',
            payload: {
              market_id: marketId(),
              max_positions: requirePositiveIntegerString('Max positions', input.perpsMaxPositions || '')
            }
          };
      }
    }
    case 'Options': {
      const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.optionsFactory);
      const action = input.optionsAction || 'buyShout';
      return {
        contractKey,
        contractAddress,
        entrypoint:
          action === 'buyOutperformance'
            ? 'buy_outperformance'
            : action === 'exerciseShout'
              ? 'exercise_shout_position'
              : action === 'exerciseOutperformance'
                ? 'exercise_outperformance_position'
                : 'buy_shout',
        payload:
          action === 'exerciseShout'
            ? {
                position_id: requirePositiveIntegerString('Position id', input.optionsPositionId)
              }
            : action === 'exerciseOutperformance'
              ? {
                  position_id: requirePositiveIntegerString('Position id', input.optionsPositionId)
                }
              : {
                  series_id: requirePositiveIntegerString('Series id', input.optionsSeriesId),
                  notional: requirePositiveQuantityString('Notional', input.optionsNotional || '')
                }
      };
    }
  }
};

export const buildDlmmAddLiquidityIntent = (input: {
  positionId: string;
  binId: string;
  baseAmount: string;
  quoteAmount: string;
  minSharesOut: string;
}): ContractIntentSpec => {
  const base = canonicalizeQuantity(input.baseAmount, 28, 'Base amount', { allowZero: true });
  const quote = canonicalizeQuantity(input.quoteAmount, 28, 'Quote amount', { allowZero: true });
  if (base === '0' && quote === '0') throw new Error('At least one deposit amount must be positive.');
  return {
    ...resolveContractBinding(ROLE_BY_CONTRACT_KEY.spotPool),
    entrypoint: 'add_position_liquidity',
    payload: {
      position_id: requireNonEmptyString('Position id', input.positionId),
      bin_id: canonicalizeInteger(input.binId, 'Bin id'),
      base_amount: base,
      quote_amount: quote,
      min_shares_out: canonicalizeQuantity(input.minSharesOut, 28, 'Minimum shares out')
    }
  };
};

export const buildLaunchpadCreateIntent = (input: LaunchpadCreateIntentInput): ContractIntentSpec => {
  const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.launchpadSaleFactory);
  const softCap = requirePositiveQuantityString('Soft cap', input.softCap);
  const hardCap = requirePositiveQuantityString('Hard cap', input.hardCap);
  const claimStartSlot = requireNonNegativeIntegerString('Claim start slot', input.claimStartSlot);
  const claimEndSlot = requireNonNegativeIntegerString('Claim end slot', input.claimEndSlot);
  if (compareNonNegativeDecimals(hardCap, softCap) < 0) {
    throw new Error('Hard cap must be greater than or equal to soft cap.');
  }
  if (BigInt(claimEndSlot) <= BigInt(claimStartSlot)) {
    throw new Error('Claim end slot must be greater than claim start slot.');
  }
  return {
    contractKey,
    contractAddress,
    entrypoint: 'init_sale',
    payload: {
      sale: requireNonEmptyString('Sale id', input.saleId),
      sale_asset: requireNonEmptyString('Sale asset', input.saleAssetId),
      payment_asset: requireNonEmptyString('Payment asset', input.paymentAssetId),
      treasury: requireNonEmptyString('Treasury account', input.treasuryAccountId),
      unit_price: requirePositiveDecimalString('Unit price', input.unitPrice),
      soft_cap: softCap,
      hard_cap: hardCap,
      claim_start_slot: claimStartSlot,
      claim_end_slot: claimEndSlot
    }
  };
};

export const buildLaunchpadCreateTokenSaleIntent = (input: LaunchpadCreateIntentInput & {
  owningDomain: string;
  initialSupply: string;
  claimInventory: string;
  seedInventory: string;
}): ContractIntentSpec => {
  const sale = buildLaunchpadCreateIntent(input);
  const initialSupply = canonicalizeQuantity(input.initialSupply, 28, 'Initial supply');
  const claimInventory = canonicalizeQuantity(input.claimInventory, 28, 'Claim inventory', { allowZero: true });
  const seedInventory = canonicalizeQuantity(input.seedInventory, 28, 'Seed inventory', { allowZero: true });
  const units = (quantity: string) => quantityToScaledInteger(quantity, 28, 'Quantity', { allowZero: true });
  if (units(claimInventory) + units(seedInventory) > units(initialSupply)) {
    throw new Error('Claim inventory plus seed inventory must not exceed initial supply.');
  }
  if (units(claimInventory) * units(input.unitPrice) < units(input.hardCap) * 10n ** 28n) {
    throw new Error('Claim inventory must cover hard cap divided by unit price.');
  }
  return {
    ...sale,
    entrypoint: 'create_token_sale',
    payload: {
      ...sale.payload,
      owning_domain: requireNonEmptyString('Owning domain', input.owningDomain),
      initial_supply: initialSupply,
      claim_inventory: claimInventory,
      seed_inventory: seedInventory
    }
  };
};

export const buildLaunchpadContributeIntent = (
  input: LaunchpadContributeIntentInput
): ContractIntentSpec => {
  const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.launchpadSaleFactory);
  return {
    contractKey,
    contractAddress,
    entrypoint: 'contribute_recorded',
    payload: {
      sale: requireNonEmptyString('Sale id', input.saleId),
      allocation: requireNonEmptyString('Allocation id', input.allocationId),
      payment_amount: requirePositiveQuantityString('Payment amount', input.paymentAmount)
    }
  };
};

export const buildLaunchpadClaimIntent = (input: LaunchpadClaimIntentInput): ContractIntentSpec => {
  const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.launchpadSaleFactory);
  return {
    contractKey,
    contractAddress,
    entrypoint: 'claim_allocation',
    payload: {
      allocation: requireNonEmptyString('Allocation id', input.allocationId)
    }
  };
};

export const buildLaunchpadRefundIntent = (input: LaunchpadRefundIntentInput): ContractIntentSpec => {
  const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.launchpadSaleFactory);
  return {
    contractKey,
    contractAddress,
    entrypoint: 'refund_allocation',
    payload: {
      allocation: requireNonEmptyString('Allocation id', input.allocationId)
    }
  };
};

export const buildLaunchpadCloseIntent = (input: LaunchpadCloseIntentInput): ContractIntentSpec => {
  const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.launchpadSaleFactory);
  return {
    contractKey,
    contractAddress,
    entrypoint: 'close_sale',
    payload: {
      sale: requireNonEmptyString('Sale id', input.saleId)
    }
  };
};

export const buildLaunchpadSeedIntent = (input: LaunchpadSeedIntentInput): ContractIntentSpec => {
  const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.launchpadSaleFactory);
  return {
    contractKey,
    contractAddress,
    entrypoint: 'finalize_sale_activation',
    payload: {
      sale: requireNonEmptyString('Sale id', input.saleId),
      claim_inventory_amount: requireNonNegativeQuantityString('Claim inventory amount', input.claimInventoryAmount)
    }
  };
};

export const buildDefiIntent = (input: DefiIntentInput): ContractIntentSpec => {
  switch (input.kind) {
    case 'n3x_mint': {
      const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.n3xHub);
      return {
        contractKey,
        contractAddress,
        entrypoint: 'deposit_and_mint',
        payload: {
          usdt_in: requireNonNegativeQuantityString('USDT in', input.usdtIn),
          usdc_in: requireNonNegativeQuantityString('USDC in', input.usdcIn),
          kusd_in: requireNonNegativeQuantityString('KUSD in', input.kusdIn)
        }
      };
    }
    case 'n3x_redeem': {
      const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.n3xHub);
      return {
        contractKey,
        contractAddress,
        entrypoint: 'burn_and_redeem',
        payload: {
          n3x_amount: requirePositiveQuantityString('n3x amount', input.n3xAmount)
        }
      };
    }
    case 'farm_stake': {
      const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.farm);
      return {
        contractKey,
        contractAddress,
        entrypoint: 'stake',
        payload: {
          position: input.position,
          amount: requirePositiveQuantityString('Amount', input.amount)
        }
      };
    }
    case 'farm_claim': {
      const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.farm);
      return {
        contractKey,
        contractAddress,
        entrypoint: 'claim',
        payload: {
          position: input.position
        }
      };
    }
    case 'cover_register': {
      const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.coverPolicyManager);
      const lowerBound = requireNonNegativeDecimalString('Lower bound', input.lowerBound);
      const upperBound = requirePositiveDecimalString('Upper bound', input.upperBound);
      if (compareNonNegativeDecimals(upperBound, lowerBound) <= 0) {
        throw new Error('Upper bound must be greater than lower bound.');
      }
      return {
        contractKey,
        contractAddress,
        entrypoint: 'register_policy',
        payload: {
          lower_bound: lowerBound,
          upper_bound: upperBound,
          payout_amount: requirePositiveQuantityString('Payout amount', input.payoutAmount),
          monitoring_window_slots: requirePositiveIntegerString('Monitoring window slots', input.monitoringWindowSlots),
          required_observations: requirePositiveIntegerString('Required observations', input.requiredObservations),
          covered_notional: requirePositiveQuantityString('Covered notional', input.coveredNotional),
          premium_paid: requirePositiveQuantityString('Premium paid', input.premiumPaid)
        }
      };
    }
    case 'cover_claim': {
      const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.coverPolicyManager);
      return {
        contractKey,
        contractAddress,
        entrypoint: 'route_claim',
        payload: {
          policy_id: requirePositiveIntegerString('Policy id', input.policyId)
        }
      };
    }
    case 'cover_expire': {
      const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.coverPolicyManager);
      return {
        contractKey,
        contractAddress,
        entrypoint: 'expire_policy',
        payload: {
          policy_id: requirePositiveIntegerString('Policy id', input.policyId)
        }
      };
    }
    case 'automation_enqueue': {
      const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.automationQueue);
      return {
        contractKey,
        contractAddress,
        entrypoint: 'enqueue',
        payload: {
          job: requireNonEmptyString('Job id', input.job),
          payload_hash: requirePositiveIntegerString('Payload hash', input.payloadHash)
        }
      };
    }
    case 'automation_configure': {
      const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.automationQueue);
      return {
        contractKey,
        contractAddress,
        entrypoint: 'configure_job',
        payload: {
          job: requireNonEmptyString('Job id', input.job),
          next_slot: requireNonNegativeIntegerString('Next slot', input.nextSlot),
          max_retries: requireNonNegativeIntegerString('Max retries', input.maxRetries),
          retry_delay_slots: requireNonNegativeIntegerString('Retry delay slots', input.retryDelaySlots)
        }
      };
    }
    case 'automation_pause': {
      const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.automationQueue);
      return {
        contractKey,
        contractAddress,
        entrypoint: 'pause_job',
        payload: {
          job: requireNonEmptyString('Job id', input.job)
        }
      };
    }
    case 'automation_resume': {
      const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.automationQueue);
      return {
        contractKey,
        contractAddress,
        entrypoint: 'resume_job',
        payload: {
          job: requireNonEmptyString('Job id', input.job)
        }
      };
    }
    case 'automation_retry': {
      const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.automationQueue);
      return {
        contractKey,
        contractAddress,
        entrypoint: 'retry',
        payload: {
          job: requireNonEmptyString('Job id', input.job)
        }
      };
    }
    case 'automation_cancel': {
      const { contractKey, contractAddress } = resolveContractBinding(ROLE_BY_CONTRACT_KEY.automationQueue);
      return {
        contractKey,
        contractAddress,
        entrypoint: 'cancel_job',
        payload: {
          job: requireNonEmptyString('Job id', input.job)
        }
      };
    }
  }
};

const ROLE_BY_CONTRACT_KEY = {
  automationQueue: 'automation.job_queue',
  coverPolicyManager: 'cover.policy_manager',
  farm: 'farms.farm',
  launchpadSaleFactory: 'launchpad.sale_factory',
  n3xHub: 'n3x.n3x_hub',
  optionsFactory: 'options.factory',
  perpsEngine: 'perps.perps_engine',
  referralRegistry: 'referral.registry',
  spotPool: 'dlmm.dlmm_pool',
  spotRouter: 'dlmm.dlmm_router'
} as const;
