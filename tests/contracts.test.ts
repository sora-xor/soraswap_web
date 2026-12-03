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
    entrypoints: ['main'],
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
    entrypoints: ['main', 'pool_config', 'mirror_state', 'quote_bin'],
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
    entrypoints: ['main', 'farm_config'],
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
    entrypoints: ['main', 'manager_config'],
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
  createAuthorityFeePayment,
  fetchCoverManagerConfig,
  fetchDlmmPoolConfig,
  fetchFarmConfig,
  prepareContractCallDraft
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

describe('current contract transport and view helpers', () => {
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
      entrypoint: 'main',
      payload: {},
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
        gas_limit: 50_000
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
