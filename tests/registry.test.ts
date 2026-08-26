import { describe, expect, test } from 'vitest';
import {
  getModuleContractAliases,
  getSoraswapRegistry,
  getRegistryEntry,
  getRegistrySourceLabel,
  normalizeHashHex,
  resolveContractAliasForRole,
  summarizeRegistryCoverage
} from '@/services/registry';

describe('registry helpers', () => {
  test('normalizes static manifest hash metadata', () => {
    expect(normalizeHashHex('hash:B2EA5D38C9A83904#2948')).toBe('b2ea5d38c9a83904');
    expect(normalizeHashHex('B2EA5D38')).toBe('b2ea5d38');
  });

  test('resolves canonical aliases from the generated registry', () => {
    const spotPool = getRegistryEntry('dlmm.dlmm_pool');
    const spotRouter = getRegistryEntry('dlmm.dlmm_router');
    const n3xHub = getRegistryEntry('n3x_hub::n3x.universal');

    expect(spotPool?.contractAlias).toBe('dlmm_pool::dlmm.universal');
    expect(resolveContractAliasForRole('spotRouter')).toBe(spotRouter?.contractAlias);
    expect(getModuleContractAliases('dlmm')).toEqual([
      spotPool?.contractAlias,
      spotRouter?.contractAlias
    ]);
    expect(n3xHub?.contractKey).toBe('n3x.n3x_hub');
    expect(n3xHub?.entrypoints).toContain('main');
    expect(getRegistrySourceLabel()).toMatch(/testnet|local|compiled manifests/);
    expect(getSoraswapRegistry()).toMatchObject({
      dataspaceAlias: 'universal',
      dataspaceId: '0'
    });
  });

  test('coverage tracks on-chain alias resolution', () => {
    const entries = ['n3x.n3x_hub', 'dlmm.dlmm_router']
      .map((key) => getRegistryEntry(key))
      .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
    const coverage = summarizeRegistryCoverage(
      entries.map((entry, index) => ({
        contract_key: entry.contractKey,
        contract_alias: entry.contractAlias,
        contract_address: `sorac${index + 1}`
      }))
    );

    expect(coverage.discoveredTotal).toBe(entries.length);
    expect(coverage.verifiedTotal).toBe(entries.length);
    expect(coverage.missingContractAliases).not.toContain(entries[0]?.contractAlias);
    expect(coverage.missingContractAliases.length).toBe(
      coverage.expectedTotal - entries.length
    );
  });
});
