import { describe, expect, test } from 'vitest';
import {
  getContractRoleRegistryStatus,
  getModuleContractAddresses,
  getRegistryEntry,
  getRegistryNetworkId,
  getRegistrySourceLabel,
  resolveContractAddressForRole,
  resolveContractKeyForRole,
  summarizeModuleRegistryCoverage,
  summarizeRegistryCoverage
} from '@/services/registry';

describe('registry helpers', () => {
  const networkId = getRegistryNetworkId();

  test('role resolution and module grouping are backed by the generated registry', () => {
    const spotPool = getRegistryEntry('dlmm.dlmm_pool');
    const spotRouter = getRegistryEntry('dlmm.dlmm_router');
    const n3xHub = getRegistryEntry('n3x.n3x_hub');
    if (!spotPool || !spotRouter || !n3xHub) {
      throw new Error('The generated release registry is missing a required deployed contract.');
    }

    expect(spotPool.contractKey).toBe('dlmm.dlmm_pool');
    expect(resolveContractKeyForRole('spotRouter')).toBe('dlmm.dlmm_router');
    expect(resolveContractAddressForRole('spotRouter')).toBe(spotRouter.contractAddress);
    expect(getModuleContractAddresses('dlmm')).toEqual([spotPool.contractAddress, spotRouter.contractAddress]);
    expect(n3xHub.contractKey).toBe('n3x.n3x_hub');
    expect(n3xHub.entrypoints).toContain('main');
    expect(['testnet', 'local']).toContain(getRegistrySourceLabel());
  });

  test('coverage reports release manifests and missing product roles without inventing runtime evidence', () => {
    const coverage = summarizeRegistryCoverage(networkId);

    expect(coverage.networkMatches).toBe(true);
    expect(coverage.manifestTotal).toBeGreaterThan(0);
    expect(coverage.configuredRoleTotal).toBeGreaterThan(0);
    expect(coverage.missingContractKeys.length).toBeGreaterThan(0);
    expect(coverage.missingContractKeys).toContain('perps.perps_engine');
  });

  test('a role is selectable only when its exact contract key exists in the release registry', () => {
    const spotRouter = getRegistryEntry('dlmm.dlmm_router');
    if (!spotRouter) {
      throw new Error('The generated release registry is missing dlmm.dlmm_router.');
    }

    expect(getContractRoleRegistryStatus('spotRouter', networkId)).toEqual({
      role: 'spotRouter',
      contractKey: 'dlmm.dlmm_router',
      contractAddress: spotRouter.contractAddress,
      status: 'configured',
      ready: true,
      reason: null
    });

    expect(getContractRoleRegistryStatus('perpsEngine', networkId)).toMatchObject({
      contractKey: 'perps.perps_engine',
      contractAddress: null,
      status: 'registry-missing',
      ready: false
    });
  });

  test('module coverage distinguishes complete and unavailable release surfaces', () => {
    expect(summarizeModuleRegistryCoverage('dlmm', networkId)).toEqual({
      moduleId: 'dlmm',
      networkMatches: true,
      requiredRoleTotal: 2,
      configuredRoleTotal: 2
    });
    expect(summarizeModuleRegistryCoverage('perps', networkId)).toEqual({
      moduleId: 'perps',
      networkMatches: true,
      requiredRoleTotal: 1,
      configuredRoleTotal: 0
    });
  });

  test('a registry from another genesis cannot enable an otherwise configured role', () => {
    expect(getContractRoleRegistryStatus('spotRouter', 'hash:wrong')).toMatchObject({
      contractAddress: null,
      status: 'network-mismatch',
      ready: false
    });
    expect(summarizeRegistryCoverage('hash:wrong')).toMatchObject({
      networkId,
      networkMatches: false
    });
  });

  test('a configured role remains disabled until the endpoint NetworkId is proven', () => {
    expect(getContractRoleRegistryStatus('spotRouter', null)).toMatchObject({
      contractAddress: null,
      status: 'network-unverified',
      ready: false
    });
    expect(summarizeRegistryCoverage(null)).toMatchObject({
      networkId,
      networkMatches: false
    });
  });
});
