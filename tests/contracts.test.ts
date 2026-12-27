import { afterEach, describe, expect, test, vi } from 'vitest';

const fixtureDeployments = vi.hoisted(() => ({
  n3x: {
    moduleId: 'n3x',
    contractKey: 'n3x.n3x_hub',
    contractAlias: 'n3x_hub::n3x.universal',
    contractAddress: 'n3x-address',
    dataspaceAlias: 'universal',
    dataspaceId: '0',
    codeHashHex: '77'.repeat(32),
    abiHashHex: '88'.repeat(32),
    entrypoints: { views: ['main', 'quote_mint', 'quote_redemption_assets'], calls: ['burn_and_redeem'] },
    chainDiscriminant: 369,
    sourcePath: 'fixture'
  },
  pool: {
    moduleId: 'dlmm',
    contractKey: 'dlmm.dlmm_pool',
    contractAlias: 'pool::dlmm.universal',
    contractAddress: 'pool-address',
    dataspaceAlias: 'universal',
    dataspaceId: '0',
    codeHashHex: '11'.repeat(32),
    abiHashHex: '22'.repeat(32),
    entrypoints: { views: ['main', 'pool_config', 'mirror_state', 'quote_position_fees'], calls: [] },
    chainDiscriminant: 369,
    sourcePath: 'fixture'
  },
  router: {
    moduleId: 'dlmm', contractKey: 'dlmm.dlmm_router',
    contractAlias: 'router::dlmm.universal', contractAddress: 'router-address',
    dataspaceAlias: 'universal', dataspaceId: '0',
    codeHashHex: '99'.repeat(32), abiHashHex: 'aa'.repeat(32),
    entrypoints: { views: ['main', 'quote_direct'], calls: ['route_swap'] },
    chainDiscriminant: 369,
    sourcePath: 'fixture'
  },
  farm: {
    moduleId: 'farms',
    contractKey: 'farms.farm',
    contractAlias: 'farm::farms.universal',
    contractAddress: 'farm-address',
    dataspaceAlias: 'universal',
    dataspaceId: '0',
    codeHashHex: '33'.repeat(32),
    abiHashHex: '44'.repeat(32),
    entrypoints: { views: ['main', 'farm_config'], calls: [] },
    chainDiscriminant: 369,
    sourcePath: 'fixture'
  },
  cover: {
    moduleId: 'cover',
    contractKey: 'cover.policy_manager',
    contractAlias: 'policy_manager::cover.universal',
    contractAddress: 'cover-address',
    dataspaceAlias: 'universal',
    dataspaceId: '0',
    codeHashHex: '55'.repeat(32),
    abiHashHex: '66'.repeat(32),
    entrypoints: { views: ['main', 'manager_config', 'product_terms', 'reserve_state'], calls: [] },
    chainDiscriminant: 369,
    sourcePath: 'fixture'
  }
}));

vi.mock('@/services/registry', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/services/registry')>();
  const entries = Object.values(fixtureDeployments);
  return {
    ...original,
    getRegistryEntry: (addressOrKey: string) =>
      entries.find(
        (entry) =>
          entry.contractAddress === addressOrKey || entry.contractKey === addressOrKey
      ) ?? original.getRegistryEntry(addressOrKey)
  };
});

import {
  createAuthorityDraftRequest,
  createAuthorityFeePayment,
  fetchCoverManagerConfig,
  fetchDlmmPoolConfig,
  serializeContractViews,
  quoteDlmmDirect,
  fetchFarmConfig,
  prepareContractCallDraft,
  viewContract
} from '@/services/contracts';
import { getRegistryEntry } from '@/services/registry';

const ZERO_PARAMETER_ENTRYPOINT_ERROR_HEX =
  '4e525430000060c93657c10f350760c93657c10f3507006c00000000000000cdcaf820c00d1083000300000060000000000000000100000054000000000000004c00000000000000636f6e7472616374207061796c6f6164206d75737420626520616e20656d707479204a534f4e206f626a65637420666f72207a65726f2d706172616d6574657220656e747279706f696e7473';

const viewResponse = (
  deployment: (typeof fixtureDeployments)[keyof typeof fixtureDeployments],
  entrypoint: string,
  result: unknown,
  extras: Record<string, unknown> = {}
) =>
  new Response(
    JSON.stringify({
      ok: true,
      dataspace: deployment.dataspaceAlias,
      contract_address: deployment.contractAddress,
      code_hash_hex: deployment.codeHashHex,
      abi_hash_hex: deployment.abiHashHex,
      entrypoint,
      result,
      ...extras
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );

afterEach(() => {
  vi.restoreAllMocks();
});

describe('nested contract gas estimation', () => {
  const call = {
    authority: 'alice', contract_address: fixtureDeployments.router.contractAddress,
    entrypoint: 'route_swap', payload: { amount_in: '10', input_is_base: '1', min_out: '9' }
  };
  const simulation = (gas_limit: number, overrides = {}) =>
    viewResponse(fixtureDeployments.router, call.entrypoint, '9', {
      normalized_payload: call.payload, gas_limit, gas_used: 4_295_950,
      queued_instructions: [], error: null, vm_diagnostic: null, fault: null, ...overrides
    });

  test('rechecks the router at the proposed limit and keeps the measured limit in the draft', async () => {
    const post = vi.fn().mockResolvedValueOnce(simulation(50_000_000)).mockResolvedValueOnce(simulation(5_155_140));
    await expect(createAuthorityDraftRequest(post, call)).resolves.toEqual({
      ...call, creation_time_ms: expect.any(Number), transaction_ttl_ms: 900_000, fee_payment: createAuthorityFeePayment(5_155_140)
    });
    expect(post.mock.calls.map(([request]) => request.body.gas_limit)).toEqual([50_000_000, 5_155_140]);
    for (const [request] of post.mock.calls) {
      expect(request).toMatchObject({ path: '/v1/contracts/call/simulate', authority: 'alice', body: call });
      expect(request.body).not.toHaveProperty('fee_payment');
    }
  });

  test('does not increase gas or ask for simulation signatures for ordinary calls', async () => {
    const post = vi.fn();
    const burn = { authority: 'alice', contract_address: 'n3x-address', entrypoint: 'burn_and_redeem' };
    await expect(createAuthorityDraftRequest(post, burn)).resolves.toEqual({
      ...burn, creation_time_ms: expect.any(Number), transaction_ttl_ms: 900_000, fee_payment: createAuthorityFeePayment(2_000_000)
    });
    expect(post).not.toHaveBeenCalled();
  });

  test.each([
    { gas_limit: 1 }, { gas_used: 0 }, { gas_used: 50_000_001 }, { gas_used: '4295950' },
    { normalized_payload: { ...call.payload, min_out: '0' } }, { abi_hash_hex: 'bb'.repeat(32) },
    { code_hash_hex: '00'.repeat(32) }, { dataspace: '0' }, { entrypoint: 'other' },
    { contract_address: 'other' }, { fault: { kind: { kind: 'OutOfGas' } } }, { submitted: true }
  ])('rejects invalid simulation evidence %j', async (change) => {
    const post = vi.fn().mockResolvedValueOnce(simulation(50_000_000, change));
    await expect(createAuthorityDraftRequest(post, call)).rejects.toThrow();
    expect(post).toHaveBeenCalledOnce();
  });

  test('directs a nested permission failure to the pool binding and grants without a gas retry', async () => {
    const post = vi.fn().mockResolvedValueOnce(simulation(50_000_000, {
      ok: false, error: 'permission denied', fault: { kind: { kind: 'PermissionDenied', value: null } }
    }));
    await expect(createAuthorityDraftRequest(post, call)).rejects.toThrow(/pool code hash.*AssetOps/);
    expect(post).toHaveBeenCalledOnce();
  });

  test('raises the simulated limit only for a bound nested OutOfGas fault', async () => {
    const fault = { ok: false, error: 'child gas', fault: { kind: { kind: 'OutOfGas', value: null } } };
    const post = vi.fn().mockResolvedValueOnce(simulation(50_000_000))
      .mockResolvedValueOnce(simulation(5_155_140, fault))
      .mockResolvedValueOnce(simulation(6_443_925));
    const draft = await createAuthorityDraftRequest(post, call);
    expect(draft.fee_payment).toEqual(createAuthorityFeePayment(6_443_925));
    expect(post.mock.calls.map(([request]) => request.body.gas_limit)).toEqual([50_000_000, 5_155_140, 6_443_925]);

    const changed = vi.fn().mockResolvedValueOnce(simulation(50_000_000))
      .mockResolvedValueOnce(simulation(5_155_140, { ...fault, normalized_payload: { min_out: '0' } }));
    await expect(createAuthorityDraftRequest(changed, call)).rejects.toThrow('changed the requested payload');
    expect(changed).toHaveBeenCalledTimes(2);

    const capped = vi.fn().mockResolvedValueOnce(simulation(50_000_000, { gas_used: 40_000_000 }))
      .mockResolvedValueOnce(simulation(48_000_000, fault)).mockResolvedValueOnce(simulation(50_000_000, fault));
    await expect(createAuthorityDraftRequest(capped, call)).rejects.toThrow('gas ceiling');
    expect(capped).toHaveBeenCalledTimes(3);
  });

  test('stops before drafting when the proposed limit fails or the user cancels', async () => {
    const post = vi.fn().mockResolvedValueOnce(simulation(50_000_000))
      .mockResolvedValueOnce(simulation(5_155_140, { ok: false, error: 'out of gas' }));
    await expect(createAuthorityDraftRequest(post, call)).rejects.toThrow('out of gas');
    expect(post).toHaveBeenCalledTimes(2);
    const controller = new AbortController();
    const cancel = vi.fn(async () => {
      controller.abort();
      return simulation(50_000_000);
    });
    await expect(createAuthorityDraftRequest(cancel, call, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe('current contract transport and view helpers', () => {
  test('rejects entrypoints on the wrong route before requesting wallet authorization', async () => {
    const post = vi.fn();
    const target = { authority: 'account', contract_address: fixtureDeployments.n3x.contractAddress };
    await expect(prepareContractCallDraft(post, {
      ...target, entrypoint: 'main', fee_payment: createAuthorityFeePayment()
    })).rejects.toThrow(/not a callable transaction/u);
    await expect(viewContract(post, {
      ...target, entrypoint: 'burn_and_redeem', gas_limit: 1_500_000
    })).rejects.toThrow(/not a view/u);
    expect(post).not.toHaveBeenCalled();
  });

  test('requires a live creation time and lifetime before asking for draft authorization', async () => {
    const post = vi.fn();
    const call = {
      authority: 'alice', contract_address: fixtureDeployments.n3x.contractAddress,
      entrypoint: 'burn_and_redeem', payload: { n3x_amount: '1' }, fee_payment: createAuthorityFeePayment()
    };
    await expect(prepareContractCallDraft(post, call)).rejects.toThrow(/signing window/);
    await expect(prepareContractCallDraft(post, {
      ...call, creation_time_ms: Date.now() - 900_000, transaction_ttl_ms: 900_000
    })).rejects.toThrow(/expired/);
    expect(post).not.toHaveBeenCalled();
  });

  test('prepares mutations only through the canonical authority transport', async () => {
    const contract = getRegistryEntry('n3x.n3x_hub');
    expect(contract).not.toBeNull();
    if (!contract) return;
    const postCanonicalJson = vi.fn().mockResolvedValue(
      new Response(Uint8Array.from(Buffer.from(ZERO_PARAMETER_ENTRYPOINT_ERROR_HEX, 'hex')), {
        status: 400,
        statusText: 'Bad Request',
        headers: { 'Content-Type': 'application/x-norito' }
      })
    );
    const request = {
      authority: 'authority',
      contract_address: contract.contractAddress,
      entrypoint: 'burn_and_redeem',
      payload: { n3x_amount: '1' },
      creation_time_ms: Date.now(),
      transaction_ttl_ms: 900_000,
      fee_payment: createAuthorityFeePayment(5000)
    };

    const { signal } = new AbortController();
    await expect(prepareContractCallDraft(postCanonicalJson, request, signal)).rejects.toThrow(
      '400 Bad Request: contract payload must be an empty JSON object for zero-parameter entrypoints'
    );
    expect(postCanonicalJson).toHaveBeenCalledWith({
      path: '/v1/contracts/call',
      authority: 'authority',
      body: request,
      beforeDispatch: expect.any(Function),
      signal
    });
  });

  test('builds an explicit authority fee intent with a positive gas bound', () => {
    expect(createAuthorityFeePayment(5000)).toEqual({
      payer: 'authority',
      value: { charge_limits: [], gas_limit: 5000 }
    });
    expect(() => createAuthorityFeePayment(0)).toThrow(/positive safe integer/i);
  });

  test('serializes Connect views and discards a superseded quote before authorization', async () => {
    let done!: () => void;
    const first = new Promise<Response>(resolve => { done = () => resolve(new Response()); });
    const post = vi.fn().mockReturnValueOnce(first).mockResolvedValue(new Response());
    const request = { path: '/v1/contracts/view', authority: 'alice', body: {} };
    const queue = serializeContractViews(post);
    const obsolete = new AbortController();
    const pending = queue(request);
    const skipped = queue({ ...request, signal: obsolete.signal });
    const latest = queue(request);
    await Promise.resolve();
    expect(post).toHaveBeenCalledTimes(1);
    obsolete.abort();
    done();
    await pending;
    await expect(skipped).rejects.toThrow();
    await latest;
    await expect(queue({ ...request, path: '/v1/contracts/call' })).rejects.toThrow(/Only contract views/);
    expect(post).toHaveBeenCalledTimes(2);
  });

  test('quotes the full route, in either direction, without reducing precision', async () => {
    for (const inputIsBase of [true, false]) {
      const quote = '0.123456789123456789';
      const post = vi.fn().mockResolvedValue(viewResponse(fixtureDeployments.router, 'quote_direct', quote));
      expect(await quoteDlmmDirect(post, 'alice', 'router-address', { amountIn: '1.25', inputIsBase })).toBe(quote);
      expect(post).toHaveBeenCalledWith(expect.objectContaining({
        authority: 'alice', path: '/v1/contracts/view',
        body: { authority: 'alice', contract_address: 'router-address', entrypoint: 'quote_direct',
          payload: { amount_in: '1.25', input_is_base: inputIsBase ? '1' : '0', min_out: '0' }, gas_limit: 50_000_000 }
      }));
    }
  });

  test('decodes the exact current DLMM pool tuple through authenticated transport', async () => {
    const postCanonicalJson = vi
      .fn()
      .mockResolvedValue(
        viewResponse(fixtureDeployments.pool, 'pool_config', [
          'xor-id',
          'usdt-id',
          'vault-account',
          '3000',
          '1',
          '0'
        ])
      );

    await expect(
      fetchDlmmPoolConfig(
        postCanonicalJson,
        'authority',
        fixtureDeployments.pool.contractAddress
      )
    ).resolves.toEqual({
      baseAssetId: 'xor-id',
      quoteAssetId: 'usdt-id',
      vaultAccountId: 'vault-account',
      feePips: 3000,
      binStep: 1,
      activeBin: 0
    });
    expect(postCanonicalJson).toHaveBeenCalledWith({
      path: '/v1/contracts/view',
      authority: 'authority',
      signal: undefined,
      body: {
        authority: 'authority',
        contract_address: fixtureDeployments.pool.contractAddress,
        entrypoint: 'pool_config',
        gas_limit: 1_500_000
      }
    });
  });

  test('preserves the farm reward Quantity string', async () => {
    const postCanonicalJson = vi
      .fn()
      .mockResolvedValue(
        viewResponse(fixtureDeployments.farm, 'farm_config', [
          'lp-id',
          'reward-id',
          'treasury@universal',
          '0.25'
        ])
      );

    await expect(
      fetchFarmConfig(
        postCanonicalJson,
        'authority',
        fixtureDeployments.farm.contractAddress
      )
    ).resolves.toEqual({
      stakeAssetId: 'lp-id',
      rewardAssetId: 'reward-id',
      treasuryAccountId: 'treasury@universal',
      rewardRate: '0.25'
    });
  });

  test('decodes the self-contained cover manager tuple', async () => {
    const postCanonicalJson = vi
      .fn()
      .mockResolvedValue(
        viewResponse(fixtureDeployments.cover, 'manager_config', [
          'usdt-id',
          'cover@universal',
          'oracle@universal',
          '0',
          '3',
          '44',
          '10',
          '25',
          '12'
        ])
      );

    await expect(
      fetchCoverManagerConfig(
        postCanonicalJson,
        'authority',
        fixtureDeployments.cover.contractAddress
      )
    ).resolves.toEqual({
      settlementAssetId: 'usdt-id',
      coverAccountId: 'cover@universal',
      oracleAuthorityAccountId: 'oracle@universal',
      withdrawalOnly: false,
      defaultRequiredObservations: '3',
      oracleStaleSlots: '12',
      observationJobId: '44',
      automationCadence: '10',
      automationBacklogCap: '25'
    });
  });

  test('rejects predecessor view fields instead of parsing around them', async () => {
    const postCanonicalJson = vi
      .fn()
      .mockResolvedValue(
        viewResponse(fixtureDeployments.pool, 'pool_config', [], {
          contract_id: 'dlmm_pool::dlmm.universal'
        })
      );

    await expect(
      fetchDlmmPoolConfig(
        postCanonicalJson,
        'authority',
        fixtureDeployments.pool.contractAddress
      )
    ).rejects.toThrow(/unsupported: contract_id/i);
  });
});
