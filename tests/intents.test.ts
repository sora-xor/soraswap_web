import { describe, expect, test } from 'vitest';
import {
  buildDlmmAddLiquidityIntent,
  buildDefiIntent,
  buildLaunchpadContributeIntent,
  buildLaunchpadCreateIntent,
  buildLaunchpadCreateTokenSaleIntent,
  buildSwapIntent
} from '@/services/intents';
import { resolveContractAliasForRole } from '@/services/registry';

const signedOracle = {
  perpsOracleAttestation: {
    oraclePayload: '0x7b22646f6d61696e223a317d',
    oracleSignature: '0xabcdef12'
  }
};

const signedOptionsOracle = {
  optionsOracleAttestation: {
    oraclePayload: '7B7D',
    oracleSignature: '0XABCD'
  }
};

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
      input_is_base: 1,
      min_out: '14'
    });
  });

  test('buildDlmmAddLiquidityIntent emits pool position payloads', () => {
    const spotPoolContractAlias = resolveContractAliasForRole('spotPool');
    const intent = buildDlmmAddLiquidityIntent({
      positionId: 'ui_lp_20260530120000',
      binId: '0',
      baseAmount: '100',
      quoteAmount: '250',
      minSharesOut: '1',
      dataspace: 'universal',
      gate: 'gate'
    });

    expect(intent.contractKey).toBe('dlmm.dlmm_pool');
    expect(intent.contractAlias).toBe(spotPoolContractAlias);
    expect(intent.entrypoint).toBe('add_position_liquidity');
    expect(intent.payload).toEqual({
      position_id: 'ui_lp_20260530120000',
      bin_id: '0',
      base_amount: '100',
      quote_amount: '250',
      min_shares_out: '1'
    });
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

  test('buildLaunchpadCreateTokenSaleIntent maps token launch inventory to create_token_sale', () => {
    const launchpadContractAlias = resolveContractAliasForRole('launchpadSaleFactory');
    const intent = buildLaunchpadCreateTokenSaleIntent({
      saleId: 'sora-index',
      saleAssetId: 'sindex#soraswap.universal',
      paymentAssetId: 'xor-id',
      treasuryAccountId: 'i105treasury',
      initialSupply: '125000',
      claimInventory: '120000',
      seedInventory: '5000',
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
    expect(intent.entrypoint).toBe('create_token_sale');
    expect(intent.payload).toEqual({
      sale: 'sora-index',
      sale_asset: 'sindex#soraswap.universal',
      payment_asset: 'xor-id',
      treasury: 'i105treasury',
      initial_supply: '125000',
      claim_inventory: '120000',
      seed_inventory: '5000',
      unit_price: '1',
      soft_cap: '1000',
      hard_cap: '120000',
      claim_start_slot: '10',
      claim_end_slot: '20'
    });
  });

  test('buildLaunchpadCreateTokenSaleIntent rejects zero soft cap like the live contract', () => {
    expect(() =>
      buildLaunchpadCreateTokenSaleIntent({
        saleId: 'sora-index',
        saleAssetId: 'sindex#soraswap.universal',
        paymentAssetId: 'xor-id',
        treasuryAccountId: 'i105treasury',
        initialSupply: '125000',
        claimInventory: '120000',
        seedInventory: '5000',
        unitPrice: '1',
        softCap: '0',
        hardCap: '120000',
        claimStartSlot: '10',
        claimEndSlot: '20',
        dataspace: 'universal',
        gate: 'gate'
      })
    ).toThrow('Soft cap must be greater than zero.');
  });

  test('buildLaunchpadCreateTokenSaleIntent enforces token inventory constraints', () => {
    expect(() =>
      buildLaunchpadCreateTokenSaleIntent({
        saleId: 'sora-index',
        saleAssetId: 'sindex#soraswap.universal',
        paymentAssetId: 'xor-id',
        treasuryAccountId: 'i105treasury',
        initialSupply: '1000',
        claimInventory: '500',
        seedInventory: '100',
        unitPrice: '1',
        softCap: '1',
        hardCap: '1000',
        claimStartSlot: '0',
        claimEndSlot: '0',
        dataspace: 'universal',
        gate: 'gate'
      })
    ).toThrow('Claim inventory must cover hard cap divided by unit price.');
  });

  test('buildLaunchpadContributeIntent maps recorded allocation ABI', () => {
    const launchpadContractAlias = resolveContractAliasForRole('launchpadSaleFactory');
    const intent = buildLaunchpadContributeIntent({
      authorityAccountId: 'i105authority',
      saleId: 'sora-index',
      allocationId: 'ui_alloc_20260530120000',
      paymentAmount: '1000',
      dataspace: 'universal',
      gate: 'gate'
    });

    expect(intent.contractKey).toBe('launchpad.sale_factory');
    expect(intent.contractAlias).toBe(launchpadContractAlias);
    expect(intent.entrypoint).toBe('contribute_recorded');
    expect(intent.payload).toEqual({
      sale: 'sora-index',
      allocation: 'ui_alloc_20260530120000',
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
      ...signedOracle,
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
      optionsPremiumPaid: '25',
      optionsCollateralLocked: '100',
      gate: 'gate'
    });

    expect(perpsIntent.contractKey).toBe('perps.perps_engine');
    expect(perpsIntent.contractAlias).toBe(perpsContractAlias);
    expect(perpsIntent.entrypoint).toBe('open_position');
    expect(perpsIntent.payload).toEqual({
      market_id: '1',
      size: '-750',
      margin: '250',
      requested_leverage_bps: '10000',
      oracle_payload: '0x7b22646f6d61696e223a317d',
      oracle_signature: '0xabcdef12'
    });
    expect(optionsIntent.contractKey).toBe('options.factory');
    expect(optionsIntent.contractAlias).toBe(optionsContractAlias);
    expect(optionsIntent.entrypoint).toBe('buy_shout');
    expect(optionsIntent.payload).toEqual({
      series_id: '2',
      notional: '500',
      premium_paid: '25',
      collateral_locked: '100'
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
      ...signedOracle,
      optionsSeriesId: '1',
      optionsPositionId: '1',
      gate: 'gate'
    });

    expect(intent.payload).toMatchObject({
      size: '-123456789012345678901234567890',
      margin: '250'
    });
  });

  test('buildSwapIntent sends signed shout oracle bytes when exercising', () => {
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
      ...signedOptionsOracle,
      gate: 'gate'
    });

    expect(intent.entrypoint).toBe('exercise_shout_position');
    expect(intent.payload).toEqual({
      position_id: '77',
      oracle_payload: '0x7b7d',
      oracle_signature: '0xabcd'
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
      premiumPaid: '0',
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
      premium_paid: '0'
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
