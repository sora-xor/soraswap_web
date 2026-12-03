import { describe, expect, test } from 'vitest';
import {
  buildDefiIntent,
  buildDlmmAddLiquidityIntent,
  buildLaunchpadCreateTokenSaleIntent,
  buildLaunchpadContributeIntent,
  buildLaunchpadCreateIntent,
  buildSwapIntent
} from '@/services/intents';
import { resolveContractAddressForRole } from '@/services/registry';

describe('intent builders', () => {
  test('buildSwapIntent emits router spot payloads', () => {
    const spotRouterContractAddress = resolveContractAddressForRole('spotRouter');
    const intent = buildSwapIntent({
      mode: 'Spot',
      authorityAccountId: 'i105authority',
      payToken: 'XOR',
      receiveToken: 'USDT',
      payAssetId: 'xor-id',
      receiveAssetId: 'usdt-id',
      spotBaseAssetId: 'xor-id',
      spotQuoteAssetId: 'usdt-id',
      amountIn: '100',
      slippage: '14',
      perpsDirection: 'Long',
      perpsPositionId: '1',
      perpsSize: '300',
      optionsSeriesId: '1',
      optionsPositionId: '1'
    });

    expect(intent.contractKey).toBe('dlmm.dlmm_router');
    expect(intent.contractAddress).toBe(spotRouterContractAddress);
    expect(intent.entrypoint).toBe('route_swap');
    expect(intent.payload).toEqual({
      amount_in: '100',
      input_is_base: '1',
      min_out: '14'
    });
  });

  test('canonicalizes fractional Quantity form input before building the ABI payload', () => {
    const intent = buildSwapIntent({
      mode: 'Spot',
      authorityAccountId: 'i105authority',
      payToken: 'XOR',
      receiveToken: 'USDT',
      payAssetId: 'xor-id',
      receiveAssetId: 'usdt-id',
      spotBaseAssetId: 'xor-id',
      spotQuoteAssetId: 'usdt-id',
      amountIn: '000100.5000',
      slippage: '.2500',
      perpsDirection: 'Long',
      perpsPositionId: '1',
      perpsSize: '300',
      optionsSeriesId: '1',
      optionsPositionId: '1'
    });

    expect(intent.payload).toMatchObject({ amount_in: '100.5', min_out: '0.25' });
  });

  test('prepares fractional liquidity against the pool, including one-sided deposits', () => {
    const deposit = { positionId: 'lp1', binId: '-2', baseAmount: '0', quoteAmount: '0.1250', minSharesOut: '0.02' };
    expect(buildDlmmAddLiquidityIntent(deposit)).toMatchObject({
      contractKey: 'dlmm.dlmm_pool',
      entrypoint: 'add_position_liquidity',
      payload: { position_id: 'lp1', bin_id: '-2', base_amount: '0', quote_amount: '0.125', min_shares_out: '0.02' }
    });
    expect(() => buildDlmmAddLiquidityIntent({ ...deposit, quoteAmount: '0' })).toThrow('deposit amount');
  });

  test('binds the token sale to its owning domain and validates inventory at full precision', () => {
    const input = {
      saleId: 'sora-sale', owningDomain: 'soraswap.universal', saleAssetId: 'sale-id', paymentAssetId: 'xor-id',
      treasuryAccountId: 'treasury', unitPrice: '0.5', softCap: '1', hardCap: '1.25',
      initialSupply: '3', claimInventory: '2.5', seedInventory: '0.5', claimStartSlot: '10', claimEndSlot: '20'
    };
    expect(buildLaunchpadCreateTokenSaleIntent(input)).toMatchObject({
      entrypoint: 'create_token_sale',
      payload: { owning_domain: 'soraswap.universal', initial_supply: '3', claim_inventory: '2.5', seed_inventory: '0.5' }
    });
    expect(() => buildLaunchpadCreateTokenSaleIntent({ ...input, claimInventory: '2.4999999999999999999999999999' })).toThrow('cover hard cap');
    expect(() => buildLaunchpadCreateTokenSaleIntent({ ...input, seedInventory: '0.51' })).toThrow('exceed initial supply');
  });

  test('buildLaunchpadCreateIntent maps to current init_sale fields', () => {
    const launchpadContractAddress = resolveContractAddressForRole('launchpadSaleFactory');
    const intent = buildLaunchpadCreateIntent({
      saleId: 'sora-index',
      saleAssetId: 'sale-asset-id',
      paymentAssetId: 'xor-id',
      treasuryAccountId: 'i105treasury',
      unitPrice: '1.25',
      softCap: '1000',
      hardCap: '120000',
      claimStartSlot: '10',
      claimEndSlot: '20'
    });

    expect(intent.contractKey).toBe('launchpad.sale_factory');
    expect(intent.contractAddress).toBe(launchpadContractAddress);
    expect(intent.entrypoint).toBe('init_sale');
    expect(intent.payload).toEqual({
      sale: 'sora-index',
      sale_asset: 'sale-asset-id',
      payment_asset: 'xor-id',
      treasury: 'i105treasury',
      unit_price: '1.25',
      soft_cap: '1000',
      hard_cap: '120000',
      claim_start_slot: '10',
      claim_end_slot: '20'
    });
  });

  test('buildLaunchpadContributeIntent omits caller identity from authority-bound ABI', () => {
    const launchpadContractAddress = resolveContractAddressForRole('launchpadSaleFactory');
    const intent = buildLaunchpadContributeIntent({
      authorityAccountId: 'i105authority',
      saleId: 'sora-index',
      allocationId: 'alloc-alpha',
      paymentAmount: '1000'
    });

    expect(intent.contractKey).toBe('launchpad.sale_factory');
    expect(intent.contractAddress).toBe(launchpadContractAddress);
    expect(intent.entrypoint).toBe('contribute_recorded');
    expect(intent.payload).toEqual({
      sale: 'sora-index',
      allocation: 'alloc-alpha',
      payment_amount: '1000'
    });
  });

  test('buildDefiIntent maps n3x mint and farm claim to authority-bound payloads', () => {
    const n3xContractAddress = resolveContractAddressForRole('n3xHub');
    const farmContractAddress = resolveContractAddressForRole('farm');
    const mintIntent = buildDefiIntent({
      kind: 'n3x_mint',
      authorityAccountId: 'i105authority',
      usdtIn: '100',
      usdcIn: '50',
      kusdIn: '25'
    });
    const claimIntent = buildDefiIntent({
      kind: 'farm_claim',
      authorityAccountId: 'i105authority',
      position: 'core-lp'
    });

    expect(mintIntent.contractKey).toBe('n3x.n3x_hub');
    expect(mintIntent.contractAddress).toBe(n3xContractAddress);
    expect(mintIntent.entrypoint).toBe('deposit_and_mint');
    expect(mintIntent.payload).toEqual({
      usdt_in: '100',
      usdc_in: '50',
      kusd_in: '25'
    });
    expect(claimIntent.contractKey).toBe('farms.farm');
    expect(claimIntent.contractAddress).toBe(farmContractAddress);
    expect(claimIntent.entrypoint).toBe('claim');
    expect(claimIntent.payload).toEqual({
      position: 'core-lp'
    });
  });

  test('buildSwapIntent maps perps and options to current entrypoints', () => {
    const perpsContractAddress = resolveContractAddressForRole('perpsEngine');
    const optionsContractAddress = resolveContractAddressForRole('optionsFactory');
    const perpsIntent = buildSwapIntent({
      mode: 'Perps',
      authorityAccountId: 'i105authority',
      payToken: 'XOR',
      receiveToken: 'USDT',
      amountIn: '250',
      slippage: '0',
      perpsDirection: 'Short',
      perpsAction: 'open',
      perpsMarketId: '1',
      perpsPositionId: '1',
      perpsSize: '750',
      perpsMargin: '250',
      perpsLeverageBps: '10000',
      optionsSeriesId: '1',
      optionsPositionId: '1'
    });
    const optionsIntent = buildSwapIntent({
      mode: 'Options',
      authorityAccountId: 'i105authority',
      payToken: 'XOR',
      receiveToken: 'USDT',
      amountIn: '250',
      slippage: '0',
      perpsDirection: 'Long',
      perpsPositionId: '1',
      perpsSize: '750',
      optionsAction: 'buyShout',
      optionsSeriesId: '2',
      optionsPositionId: '1',
      optionsNotional: '500'
    });

    expect(perpsIntent.contractKey).toBe('perps.perps_engine');
    expect(perpsIntent.contractAddress).toBe(perpsContractAddress);
    expect(perpsIntent.entrypoint).toBe('open_position');
    expect(perpsIntent.payload).toEqual({
      market_id: '1',
      size: '-750',
      margin: '250',
      requested_leverage_bps: '10000'
    });
    expect(optionsIntent.contractKey).toBe('options.factory');
    expect(optionsIntent.contractAddress).toBe(optionsContractAddress);
    expect(optionsIntent.entrypoint).toBe('buy_shout');
    expect(optionsIntent.payload).toEqual({
      series_id: '2',
      notional: '500'
    });
  });

  test('buildSwapIntent preserves large short sizes without Number overflow', () => {
    const intent = buildSwapIntent({
      mode: 'Perps',
      authorityAccountId: 'i105authority',
      payToken: 'XOR',
      receiveToken: 'USDT',
      amountIn: '250',
      slippage: '0',
      perpsDirection: 'Short',
      perpsAction: 'open',
      perpsMarketId: '1',
      perpsPositionId: '1',
      perpsSize: '123456789012345678901234567890',
      perpsMargin: '250',
      perpsLeverageBps: '10000',
      optionsSeriesId: '1',
      optionsPositionId: '1'
    });

    expect(intent.payload).toMatchObject({
      size: '-123456789012345678901234567890',
      margin: '250'
    });
  });

  test.each([
    ['open', 'Margin'],
    ['modify', 'Margin delta'],
    ['addMargin', 'Margin amount'],
    ['removeMargin', 'Margin amount']
  ] as const)('requires explicit perpsMargin for %s instead of falling back to amountIn', (perpsAction, label) => {
    expect(() => buildSwapIntent({
      mode: 'Perps',
      authorityAccountId: 'i105authority',
      payToken: 'XOR',
      receiveToken: 'USDT',
      amountIn: '999',
      slippage: '0',
      perpsDirection: 'Long',
      perpsAction,
      perpsMarketId: '1',
      perpsPositionId: '1',
      perpsSize: '750',
      perpsMargin: '',
      perpsLeverageBps: '10000',
      optionsSeriesId: '1',
      optionsPositionId: '1'
    })).toThrow(`${label} is required.`);
  });

  test('buildSwapIntent exercises shout positions using factory-cached typed oracle state', () => {
    const intent = buildSwapIntent({
      mode: 'Options',
      authorityAccountId: 'i105authority',
      payToken: 'XOR',
      receiveToken: 'USDT',
      amountIn: '250',
      slippage: '0',
      perpsDirection: 'Long',
      perpsPositionId: '1',
      perpsSize: '750',
      optionsAction: 'exerciseShout',
      optionsSeriesId: '2',
      optionsPositionId: '77'
    });

    expect(intent.entrypoint).toBe('exercise_shout_position');
    expect(intent.payload).toEqual({
      position_id: '77'
    });
  });

  test('buildDefiIntent maps cover register to current on-chain ABI fields', () => {
    const intent = buildDefiIntent({
      kind: 'cover_register',
      authorityAccountId: 'i105authority',
      lowerBound: '9000',
      upperBound: '11000',
      payoutAmount: '1000000',
      monitoringWindowSlots: '100',
      requiredObservations: '3',
      coveredNotional: '10000000',
      premiumPaid: '5'
    });

    expect(intent.entrypoint).toBe('register_policy');
    expect(intent.payload).toEqual({
      lower_bound: '9000',
      upper_bound: '11000',
      payout_amount: '1000000',
      monitoring_window_slots: '100',
      required_observations: '3',
      covered_notional: '10000000',
      premium_paid: '5'
    });
  });

  test('rejects zero launchpad soft caps and cover premiums at the intent boundary', () => {
    expect(() =>
      buildLaunchpadCreateIntent({
        saleId: 'sora-index',
        saleAssetId: 'sale-asset-id',
        paymentAssetId: 'xor-id',
        treasuryAccountId: 'i105treasury',
        unitPrice: '1',
        softCap: '0',
        hardCap: '120000',
        claimStartSlot: '10',
        claimEndSlot: '20'
      })
    ).toThrow('Soft cap must be greater than zero.');

    expect(() =>
      buildDefiIntent({
        kind: 'cover_register',
        authorityAccountId: 'i105authority',
        lowerBound: '9000',
        upperBound: '11000',
        payoutAmount: '1000000',
        monitoringWindowSlots: '100',
        requiredObservations: '3',
        coveredNotional: '10000000',
        premiumPaid: '0'
      })
    ).toThrow('Premium paid must be greater than zero.');
  });

  test('rejects launchpad cap and claim-window relationships the contract cannot accept', () => {
    const input = {
      saleId: 'sora-index',
      saleAssetId: 'sale-asset-id',
      paymentAssetId: 'xor-id',
      treasuryAccountId: 'i105treasury',
      unitPrice: '1.25',
      softCap: '1000',
      hardCap: '120000',
      claimStartSlot: '10',
      claimEndSlot: '20'
    };

    expect(() => buildLaunchpadCreateIntent({ ...input, hardCap: '999' })).toThrow(
      'Hard cap must be greater than or equal to soft cap.'
    );
    expect(() => buildLaunchpadCreateIntent({ ...input, claimEndSlot: '10' })).toThrow(
      'Claim end slot must be greater than claim start slot.'
    );
  });

  test('buildDefiIntent allows zero on unused n3x stable legs', () => {
    const intent = buildDefiIntent({
      kind: 'n3x_mint',
      authorityAccountId: 'i105authority',
      usdtIn: '100',
      usdcIn: '0',
      kusdIn: '0'
    });

    expect(intent.payload).toEqual({
      usdt_in: '100',
      usdc_in: '0',
      kusd_in: '0'
    });
  });
});
