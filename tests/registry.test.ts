import { describe, expect, test } from 'vitest';
import { createRegistryAccess } from '@/services/registry';
import type { ReadySoraswapContractRegistry, UnavailableSoraswapContractRegistry } from '@/types';

const readyRegistry = {
  status: 'ready',
  sourceEnv: 'testnet',
  networkId: 'hash:2536F59628AD89451C8B54A43AD37D59C7A002381D38041A682624624FFAEE5B#21F5',
  generatedAt: '20260826T000000Z',
  sourceRoot: '../soraswap/deployments/testnet',
  contracts: [
    {
      moduleId: 'dlmm',
      contractKey: 'dlmm.dlmm_pool',
      contractAlias: 'dlmm_pool::dlmm.universal',
      contractAddress: 'sorac1fixturepool',
      codeHashHex: '1'.repeat(64),
      abiHashHex: '2'.repeat(64),
      dataspaceAlias: 'universal',
      dataspaceId: '0',
      entrypoints: { views: ['main'], calls: [] },
      chainDiscriminant: 369,
      sourcePath: '../soraswap/deployments/testnet/dlmm.dlmm_pool.manifest.json'
    },
    {
      moduleId: 'dlmm',
      contractKey: 'dlmm.dlmm_router',
      contractAlias: 'dlmm_router::dlmm.universal',
      contractAddress: 'sorac1fixturerouter',
      codeHashHex: '3'.repeat(64),
      abiHashHex: '4'.repeat(64),
      dataspaceAlias: 'universal',
      dataspaceId: '0',
      entrypoints: { views: ['main'], calls: [] },
      chainDiscriminant: 369,
      sourcePath: '../soraswap/deployments/testnet/dlmm.dlmm_router.manifest.json'
    },
    {
      moduleId: 'n3x',
      contractKey: 'n3x.n3x_hub',
      contractAlias: 'n3x_hub::n3x.universal',
      contractAddress: 'sorac1fixturen3x',
      codeHashHex: '5'.repeat(64),
      abiHashHex: '6'.repeat(64),
      dataspaceAlias: 'universal',
      dataspaceId: '0',
      entrypoints: { views: ['main'], calls: [] },
      chainDiscriminant: 369,
      sourcePath: '../soraswap/deployments/testnet/n3x.n3x_hub.manifest.json'
    }
  ]
} satisfies ReadySoraswapContractRegistry;

const readyAccess = createRegistryAccess(readyRegistry);

describe('registry helpers', () => {
  test('never exposes stale Taira addresses, even on a matching historical endpoint', () => {
    const networkId = 'hash:D78DD3BE4DCD8150CA50B9FA0184A77E16C1042E2E4CE60BDD588C42A49E6C43#1014';
    const historical = createRegistryAccess({ ...readyRegistry, networkId });
    expect(historical.isRegistryNetworkMatch(networkId)).toBe(false);
    expect(historical.getSoraswapRegistry()).toMatchObject({ status: 'unavailable', contracts: [] });
    expect(historical.getRegistryEntry('dlmm.dlmm_pool')).toBeNull();
    expect(historical.resolveContractAddressForRole('spotRouter')).toBeNull();
    expect(createRegistryAccess({ ...readyRegistry, networkId, sourceEnv: 'local' })
      .isRegistryNetworkMatch(networkId)).toBe(true);
  });

  test('an unavailable registry exposes no contract addresses without deployment evidence', () => {
    const fixture = {
      status: 'unavailable',
      sourceEnv: 'testnet',
      reason: 'current-deployment-evidence-required',
      contracts: []
    } satisfies UnavailableSoraswapContractRegistry;
    const unavailable = createRegistryAccess(fixture);
    expect(unavailable.getSoraswapRegistry()).toEqual(fixture);
    expect(unavailable.getRegistryNetworkId()).toBeNull();
    expect(unavailable.getRegistrySourceLabel()).toBe('testnet (deployment evidence unavailable)');
    expect(unavailable.getRegistryEntry('dlmm.dlmm_router')).toBeNull();
    expect(unavailable.resolveContractAddressForRole('spotRouter')).toBeNull();
    expect(unavailable.getModuleContractAddresses('dlmm')).toEqual([]);
    expect(unavailable.getContractRoleRegistryStatus('spotRouter', null)).toMatchObject({
      contractAddress: null,
      status: 'registry-unavailable',
      ready: false
    });
    expect(unavailable.summarizeRegistryCoverage(null)).toMatchObject({
      status: 'unavailable',
      networkId: null,
      networkMatches: false,
      manifestTotal: 0,
      configuredRoleTotal: 0
    });
    expect(unavailable.summarizeModuleRegistryCoverage('dlmm', null)).toEqual({
      moduleId: 'dlmm',
      networkMatches: false,
      requiredRoleTotal: 2,
      configuredRoleTotal: 0
    });
  });

  test('role resolution and module grouping work only for an explicit ready registry', () => {
    const spotPool = readyAccess.getRegistryEntry('dlmm.dlmm_pool');
    const spotRouter = readyAccess.getRegistryEntry('dlmm.dlmm_router');
    const n3xHub = readyAccess.getRegistryEntry('n3x.n3x_hub');
    if (!spotPool || !spotRouter || !n3xHub) {
      throw new Error('The ready registry fixture is incomplete.');
    }

    expect(spotPool.dataspaceAlias).toBe('universal');
    expect(spotPool.dataspaceId).toBe('0');
    expect(readyAccess.getRegistryEntry(spotPool.contractAddress)).toBe(spotPool);
    expect(readyAccess.getRegistryEntry(spotPool.contractAlias)).toBeNull();
    expect(readyAccess.resolveContractAddressForRole('spotRouter')).toBe(
      spotRouter.contractAddress
    );
    expect(readyAccess.getModuleContractAddresses('dlmm')).toEqual([
      spotPool.contractAddress,
      spotRouter.contractAddress
    ]);
    expect(n3xHub.entrypoints.views).toContain('main');
    expect(readyAccess.getRegistrySourceLabel()).toBe('testnet');
  });

  test('coverage reports exact ready manifests and missing product roles', () => {
    const coverage = readyAccess.summarizeRegistryCoverage(readyRegistry.networkId);

    expect(coverage).toMatchObject({
      status: 'ready',
      networkId: readyRegistry.networkId,
      networkMatches: true,
      manifestTotal: 3,
      configuredRoleTotal: 3
    });
    expect(coverage.missingContractKeys).toContain('perps.perps_engine');
  });

  test('a role is selectable only when its exact contract key and NetworkId match', () => {
    expect(
      readyAccess.getContractRoleRegistryStatus('spotRouter', readyRegistry.networkId)
    ).toEqual({
      role: 'spotRouter',
      contractKey: 'dlmm.dlmm_router',
      contractAddress: 'sorac1fixturerouter',
      status: 'configured',
      ready: true,
      reason: null
    });
    expect(
      readyAccess.getContractRoleRegistryStatus('perpsEngine', readyRegistry.networkId)
    ).toMatchObject({
      contractKey: 'perps.perps_engine',
      contractAddress: null,
      status: 'registry-missing',
      ready: false
    });
    expect(readyAccess.getContractRoleRegistryStatus('spotRouter', 'hash:wrong')).toMatchObject({
      contractAddress: null,
      status: 'network-mismatch',
      ready: false
    });
    expect(readyAccess.getContractRoleRegistryStatus('spotRouter', null)).toMatchObject({
      contractAddress: null,
      status: 'network-unverified',
      ready: false
    });
  });

  test('module coverage distinguishes complete and unavailable ready surfaces', () => {
    expect(readyAccess.summarizeModuleRegistryCoverage('dlmm', readyRegistry.networkId)).toEqual({
      moduleId: 'dlmm',
      networkMatches: true,
      requiredRoleTotal: 2,
      configuredRoleTotal: 2
    });
    expect(readyAccess.summarizeModuleRegistryCoverage('perps', readyRegistry.networkId)).toEqual({
      moduleId: 'perps',
      networkMatches: true,
      requiredRoleTotal: 1,
      configuredRoleTotal: 0
    });
    expect(readyAccess.summarizeModuleRegistryCoverage('options', readyRegistry.networkId)).toEqual({
      moduleId: 'options',
      networkMatches: true,
      requiredRoleTotal: 1,
      configuredRoleTotal: 0
    });
  });
});
