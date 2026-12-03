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
  | 'optionsManager'
  | 'optionsVault'
  | 'optionsShout'
  | 'optionsOutperformance'
  | 'perpsEngine'
  | 'referralRegistry'
  | 'riskVault'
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
  optionsManager: 'options.manager',
  optionsVault: 'options.vault',
  optionsShout: 'options.shout_option',
  optionsOutperformance: 'options.outperformance_option',
  perpsEngine: 'perps.perps_engine',
  referralRegistry: 'referral.registry',
  riskVault: 'risk.risk_vault',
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
  options: ['optionsFactory', 'optionsManager', 'optionsVault', 'optionsShout', 'optionsOutperformance'],
  perps: ['perpsEngine'],
  referral: ['referralRegistry'],
  risk: ['riskVault']
};

const registryEntries = generatedSoraswapRegistry.contracts;
const registryByContractKey = new Map(registryEntries.map((entry) => [entry.contractKey, entry]));
const registryByContractAddress = new Map(
  registryEntries
    .filter((entry): entry is SoraswapRegistryEntry & { contractAddress: string } => Boolean(entry.contractAddress))
    .map((entry) => [entry.contractAddress, entry])
);
const registryByContractAlias = new Map(
  registryEntries
    .filter((entry): entry is SoraswapRegistryEntry & { contractAlias: string } => Boolean(entry.contractAlias))
    .map((entry) => [entry.contractAlias, entry])
);
const deployableEntries = registryEntries.filter(
  (entry): entry is SoraswapRegistryEntry & { contractAlias: string } => Boolean(entry.contractAlias)
);

export const normalizeHashHex = (value: string | null | undefined) =>
  value ? value.replace(/^hash:/i, '').replace(/#.*$/, '').toLowerCase() : null;

export const getSoraswapRegistry = () => generatedSoraswapRegistry;

export const getDeployableRegistryEntries = (dataspace?: string) =>
  deployableEntries.filter((entry) => !dataspace || entry.dataspace === dataspace);

export const getRegistrySourceLabel = () => generatedSoraswapRegistry.sourceEnv;

export const getRegistryEntry = (contractAddressOrKey: string) =>
  registryByContractAddress.get(contractAddressOrKey) ||
  registryByContractAlias.get(contractAddressOrKey) ||
  registryByContractKey.get(contractAddressOrKey) ||
  null;

export const resolveContractAddressForRole = (role: ContractRole) => {
  const contractKey = ROLE_CONTRACT_KEYS[role];
  return registryByContractKey.get(contractKey)?.contractAddress || null;
};

export const resolveContractAliasForRole = (role: ContractRole) => {
  const contractKey = ROLE_CONTRACT_KEYS[role];
  return registryByContractKey.get(contractKey)?.contractAlias || null;
};

export const getModuleContractAddresses = (moduleId: string) =>
  (MODULE_ROLE_MAP[moduleId] || [])
    .map((role) => resolveContractAddressForRole(role))
    .filter((value): value is string => Boolean(value));

export const findRuntimeContract = (
  instances: ContractInstance[] | null | undefined,
  contractAddressOrAlias: string
) =>
  (instances || []).find(
    (item) => item.contract_id === contractAddressOrAlias || item.contract_alias === contractAddressOrAlias
  ) || null;

export const isRegistryRuntimeHashMatch = (
  entry: SoraswapRegistryEntry | null,
  runtime: ContractInstance | null
) => {
  if (!entry || !runtime?.code_hash_hex) return null;
  return normalizeHashHex(entry.codeHashHex) === normalizeHashHex(runtime.code_hash_hex);
};

export const summarizeRegistryCoverage = (
  instances: ContractInstance[] | null | undefined
): RegistryCoverageSummary => {
  const discovered = deployableEntries.filter((entry) =>
    findRuntimeContract(instances, entry.contractAlias) ||
    (entry.contractAddress ? findRuntimeContract(instances, entry.contractAddress) : null)
  );
  const verified = discovered.filter((entry) =>
    isRegistryRuntimeHashMatch(
      entry,
      findRuntimeContract(instances, entry.contractAlias) ||
        (entry.contractAddress ? findRuntimeContract(instances, entry.contractAddress) : null)
    )
  );
  const discoveredTargets = new Set(discovered.map((entry) => entry.contractAlias));
  return {
    expectedTotal: deployableEntries.length,
    discoveredTotal: discovered.length,
    verifiedTotal: verified.length,
    missingContractAddresses: deployableEntries
      .map((entry) => entry.contractAlias)
      .filter((contractAlias) => !discoveredTargets.has(contractAlias))
  };
};

export const summarizeModuleRegistryCoverage = (
  moduleId: string,
  instances: ContractInstance[] | null | undefined
): ModuleRegistrySummary => {
  const contractAddresses = getModuleContractAddresses(moduleId);
  const expectedEntries = contractAddresses
    .map((contractAddress) => getRegistryEntry(contractAddress))
    .filter((entry): entry is SoraswapRegistryEntry => Boolean(entry));
  const discoveredEntries = expectedEntries.filter(
    (entry) => entry.contractAddress && findRuntimeContract(instances, entry.contractAddress)
  );
  const verifiedEntries = discoveredEntries.filter((entry) =>
    entry.contractAddress
      ? isRegistryRuntimeHashMatch(entry, findRuntimeContract(instances, entry.contractAddress))
      : false
  );
  return {
    moduleId,
    expectedTotal: expectedEntries.length,
    discoveredTotal: discoveredEntries.length,
    verifiedTotal: verifiedEntries.length
  };
};
