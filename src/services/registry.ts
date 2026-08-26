import { generatedSoraswapRegistry } from '@/generated/soraswapRegistry';
import type {
  ContractInstance,
  ModuleRegistrySummary,
  RegistryCoverageSummary,
  SoraswapRegistryEntry
} from '@/types';

export type ContractRole =
  | 'automationQueue'
  | 'coverPolicyManager'
  | 'farm'
  | 'launchpadSaleFactory'
  | 'launchpadLiquidityExecutor'
  | 'n3xHub'
  | 'optionsFactory'
  | 'perpsEngine'
  | 'referralRegistry'
  | 'spotPool'
  | 'spotRouter';

const ROLE_CONTRACT_KEYS: Record<ContractRole, string> = {
  automationQueue: 'automation.job_queue',
  coverPolicyManager: 'cover.policy_manager',
  farm: 'farms.farm',
  launchpadSaleFactory: 'launchpad.sale_factory',
  launchpadLiquidityExecutor: 'launchpad.liquidity_executor',
  n3xHub: 'n3x.n3x_hub',
  optionsFactory: 'options.factory',
  perpsEngine: 'perps.perps_engine',
  referralRegistry: 'referral.registry',
  spotPool: 'dlmm.dlmm_pool',
  spotRouter: 'dlmm.dlmm_router'
};

const MODULE_ROLE_MAP: Record<string, ContractRole[]> = {
  automation: ['automationQueue'],
  cover: ['coverPolicyManager'],
  crosschain: [],
  dlmm: ['spotPool', 'spotRouter'],
  farms: ['farm'],
  launchpad: ['launchpadSaleFactory', 'launchpadLiquidityExecutor'],
  n3x: ['n3xHub'],
  options: ['optionsFactory'],
  perps: ['perpsEngine'],
  referral: ['referralRegistry']
};

const registryEntries = generatedSoraswapRegistry.contracts;
const registryByContractKey = new Map(registryEntries.map((entry) => [entry.contractKey, entry]));
const registryByContractAlias = new Map(registryEntries.map((entry) => [entry.contractAlias, entry]));

export const normalizeHashHex = (value: string | null | undefined) =>
  value ? value.replace(/^hash:/i, '').replace(/#.*$/, '').toLowerCase() : null;

export const getSoraswapRegistry = () => generatedSoraswapRegistry;

export const getRegistrySourceLabel = () =>
  generatedSoraswapRegistry.sourceEnv === 'compiled' ? 'compiled manifests' : generatedSoraswapRegistry.sourceEnv;

export const getRegistryEntry = (contractAliasOrKey: string) =>
  registryByContractAlias.get(contractAliasOrKey) || registryByContractKey.get(contractAliasOrKey) || null;

export const resolveContractAliasForRole = (role: ContractRole) =>
  registryByContractKey.get(ROLE_CONTRACT_KEYS[role])?.contractAlias || null;

export const getModuleContractAliases = (moduleId: string) =>
  (MODULE_ROLE_MAP[moduleId] || [])
    .map((role) => resolveContractAliasForRole(role))
    .filter((value): value is string => Boolean(value));

export const findRuntimeContract = (
  instances: ContractInstance[] | null | undefined,
  contractAlias: string
) => (instances || []).find((item) => item.contract_alias === contractAlias) || null;

export const summarizeRegistryCoverage = (
  instances: ContractInstance[] | null | undefined
): RegistryCoverageSummary => {
  const discovered = registryEntries.filter((entry) => findRuntimeContract(instances, entry.contractAlias));
  const discoveredAliases = new Set(discovered.map((entry) => entry.contractAlias));
  return {
    expectedTotal: registryEntries.length,
    discoveredTotal: discovered.length,
    verifiedTotal: discovered.length,
    missingContractAliases: registryEntries
      .map((entry) => entry.contractAlias)
      .filter((contractAlias) => !discoveredAliases.has(contractAlias))
  };
};

export const summarizeModuleRegistryCoverage = (
  moduleId: string,
  instances: ContractInstance[] | null | undefined
): ModuleRegistrySummary => {
  const expectedEntries = getModuleContractAliases(moduleId)
    .map((contractAlias) => getRegistryEntry(contractAlias))
    .filter((entry): entry is SoraswapRegistryEntry => Boolean(entry));
  const discoveredEntries = expectedEntries.filter((entry) =>
    findRuntimeContract(instances, entry.contractAlias)
  );
  return {
    moduleId,
    expectedTotal: expectedEntries.length,
    discoveredTotal: discoveredEntries.length,
    verifiedTotal: discoveredEntries.length
  };
};
