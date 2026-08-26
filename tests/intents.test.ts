import { describe, expect, test } from 'vitest';
import {
  buildDefiIntent,
  buildLaunchpadContributeIntent,
  buildLaunchpadCreateIntent,
  buildSwapIntent
} from '@/services/intents';
import { resolveContractAliasForRole } from '@/services/registry';

describe('intent builders', () => {
  test('buildSwapIntent emits router spot payloads', () => {
    const spotRouterContractAlias = resolveContractAliasForRole('spotRouter');
    const intent = buildSwapIntent({
      mode: 'Spot',
      authorityAccountId: 'i105authority',
      dataspace: 'universal',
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
      optionsPositionId: '1',
      gate: 'gate'
    });

    expect(intent.contractKey).toBe('dlmm.dlmm_router');
    expect(intent.contractAlias).toBe(spotRouterContractAlias);
    expect(intent.entrypoint).toBe('route_swap');
    expect(intent.payload).toEqual({
      amount_in: '100',
      input_is_base: '1',
      min_out: '14'
    });
  });

  test('emits canonical fractional Quantity payloads for spot swaps', () => {
    const intent = buildSwapIntent({
      mode: 'Spot',
      authorityAccountId: 'i105authority',
      dataspace: 'universal',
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
      optionsPositionId: '1',
      gate: 'gate'
    });

    expect(intent.payload).toMatchObject({ amount_in: '100.5', min_out: '0.25' });
  });

  test('buildLaunchpadCreateIntent maps to current init_sale fields', () => {
    const launchpadContractAlias = resolveContractAliasForRole('launchpadSaleFactory');
    const intent = buildLaunchpadCreateIntent({
      saleId: 'sora-index',
      saleAssetId: 'sale-asset-id',
      paymentAssetId: 'xor-id',
      treasuryAccountId: 'i105treasury',
      unitPrice: '1',
      softCap: '1000',
      hardCap: '120000',
      claimStartSlot: '10',
      claimEndSlot: '20',
      dataspace: 'universal',
      gate: 'gate'
    });

    expect(intent.contractKey).toBe('launchpad.sale_factory');
    expect(intent.contractAlias).toBe(launchpadContractAlias);
    expect(intent.entrypoint).toBe('init_sale');
    expect(intent.payload).toEqual({
      sale: 'sora-index',
      sale_asset: 'sale-asset-id',
      payment_asset: 'xor-id',
      treasury: 'i105treasury',
      unit_price: '1',
      soft_cap: '1000',
      hard_cap: '120000',
      claim_start_slot: '10',
      claim_end_slot: '20'
    });
  });

  test('canonicalizes numeric form input before crossing the current contract API', () => {
    const intent = buildLaunchpadCreateIntent({
      saleId: 'canonical-sale',
      saleAssetId: 'sale-asset-id',
      paymentAssetId: 'xor-id',
      treasuryAccountId: 'i105treasury',
      unitPrice: '0001.2500',
      softCap: '001000.5000',
      hardCap: '0120000.2500',
      claimStartSlot: '00010',
      claimEndSlot: '00020',
      dataspace: 'universal',
      gate: 'gate'
    });

    expect(intent.payload).toMatchObject({
      unit_price: '1.25',
      soft_cap: '1000.5',
      hard_cap: '120000.25',
      claim_start_slot: '10',
      claim_end_slot: '20'
    });
  });

  test('rejects decimal values outside the current 28-digit scale', () => {
    expect(() => buildLaunchpadCreateIntent({
      saleId: 'invalid-scale',
      saleAssetId: 'sale-asset-id',
      paymentAssetId: 'xor-id',
      treasuryAccountId: 'i105treasury',
      unitPrice: `0.${'1'.repeat(29)}`,
      softCap: '1',
      hardCap: '2',
      claimStartSlot: '10',
      claimEndSlot: '20',
      dataspace: 'universal',
      gate: 'gate'
    })).toThrow('exceeds the current 28-digit decimal scale');
  });

  test('buildLaunchpadContributeIntent omits caller identity from authority-bound ABI', () => {
    const launchpadContractAlias = resolveContractAliasForRole('launchpadSaleFactory');
    const intent = buildLaunchpadContributeIntent({
      authorityAccountId: 'i105authority',
      saleId: 'sora-index',
      allocationId: 'allocation-1',
      paymentAmount: '1000',
      dataspace: 'universal',
      gate: 'gate'
    });

    expect(intent.contractKey).toBe('launchpad.sale_factory');
    expect(intent.contractAlias).toBe(launchpadContractAlias);
    expect(intent.entrypoint).toBe('contribute_recorded');
    expect(intent.payload).toEqual({
      sale: 'sora-index',
      allocation: 'allocation-1',
      payment_amount: '1000'
    });
  });

  test('buildDefiIntent maps n3x mint and farm claim to authority-bound payloads', () => {
    const n3xContractAlias = resolveContractAliasForRole('n3xHub');
    const farmContractAlias = resolveContractAliasForRole('farm');
    const mintIntent = buildDefiIntent({
      kind: 'n3x_mint',
      authorityAccountId: 'i105authority',
      dataspace: 'universal',
      usdtIn: '100',
      usdcIn: '50',
      kusdIn: '25',
      gate: 'gate'
    });
    const claimIntent = buildDefiIntent({
      kind: 'farm_claim',
      authorityAccountId: 'i105authority',
      dataspace: 'universal',
      position: 'core-lp',
      gate: 'gate'
    });

    expect(mintIntent.contractKey).toBe('n3x.n3x_hub');
    expect(mintIntent.contractAlias).toBe(n3xContractAlias);
    expect(mintIntent.entrypoint).toBe('deposit_and_mint');
    expect(mintIntent.payload).toEqual({
      usdt_in: '100',
      usdc_in: '50',
      kusd_in: '25'
    });
    expect(claimIntent.contractKey).toBe('farms.farm');
    expect(claimIntent.contractAlias).toBe(farmContractAlias);
    expect(claimIntent.entrypoint).toBe('claim');
    expect(claimIntent.payload).toEqual({
      position: 'core-lp'
    });
  });

  test('buildSwapIntent maps perps and options to current entrypoints', () => {
    const perpsContractAlias = resolveContractAliasForRole('perpsEngine');
    const optionsContractAlias = resolveContractAliasForRole('optionsFactory');
    const perpsIntent = buildSwapIntent({
      mode: 'Perps',
      authorityAccountId: 'i105authority',
      dataspace: 'universal',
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
      optionsPositionId: '1',
      gate: 'gate'
    });
    const optionsIntent = buildSwapIntent({
      mode: 'Options',
      authorityAccountId: 'i105authority',
      dataspace: 'universal',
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
      optionsNotional: '500',
      gate: 'gate'
    });

    expect(perpsIntent.contractKey).toBe('perps.perps_engine');
    expect(perpsIntent.contractAlias).toBe(perpsContractAlias);
    expect(perpsIntent.entrypoint).toBe('open_position');
    expect(perpsIntent.payload).toEqual({
      market_id: '1',
      size: '-750',
      margin: '250',
      requested_leverage_bps: '10000'
    });
    expect(optionsIntent.contractKey).toBe('options.factory');
    expect(optionsIntent.contractAlias).toBe(optionsContractAlias);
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
      dataspace: 'universal',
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
      optionsPositionId: '1',
      gate: 'gate'
    });

    expect(intent.payload).toMatchObject({
      size: '-123456789012345678901234567890',
      margin: '250'
    });
  });

  test('buildSwapIntent exercises shout positions against the fresh mark stored on-chain', () => {
    const intent = buildSwapIntent({
      mode: 'Options',
      authorityAccountId: 'i105authority',
      dataspace: 'universal',
      payToken: 'XOR',
      receiveToken: 'USDT',
      amountIn: '250',
      slippage: '0',
      perpsDirection: 'Long',
      perpsPositionId: '1',
      perpsSize: '750',
      optionsAction: 'exerciseShout',
      optionsSeriesId: '2',
      optionsPositionId: '77',
      gate: 'gate'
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
      dataspace: 'universal',
      lowerBound: '9000',
      upperBound: '11000',
      payoutAmount: '1000000',
      monitoringWindowSlots: '100',
      requiredObservations: '3',
      coveredNotional: '10000000',
      premiumPaid: '1',
      gate: 'gate'
    });

    expect(intent.entrypoint).toBe('register_policy');
    expect(intent.payload).toEqual({
      lower_bound: '9000',
      upper_bound: '11000',
      payout_amount: '1000000',
      monitoring_window_slots: '100',
      required_observations: '3',
      covered_notional: '10000000',
      premium_paid: '1'
    });
  });

  test('buildDefiIntent allows zero on unused n3x stable legs', () => {
    const intent = buildDefiIntent({
      kind: 'n3x_mint',
      authorityAccountId: 'i105authority',
      dataspace: 'universal',
      usdtIn: '100',
      usdcIn: '0',
      kusdIn: '0',
      gate: 'gate'
    });

    expect(intent.payload).toEqual({
      usdt_in: '100',
      usdc_in: '0',
      kusd_in: '0'
    });
  });
});
