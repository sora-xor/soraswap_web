import { generatedSoraswapRegistry } from '@/generated/soraswapRegistry';
import type {
  ModuleRegistrySummary,
  RegistryCoverageSummary,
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

export type ContractRoleRegistryStatusKind =
  | 'registry-missing'
  | 'network-unverified'
  | 'network-mismatch'
  | 'configured';

export interface ContractRoleRegistryStatus {
  role: ContractRole;
  contractKey: string;
  contractAddress: string | null;
  status: ContractRoleRegistryStatusKind;
  ready: boolean;
  reason: string | null;
}

export const CONTRACT_KEY_BY_ROLE = {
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
} as const satisfies Record<ContractRole, string>;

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
  registryEntries.map((entry) => [entry.contractAddress, entry])
);

export const getSoraswapRegistry = () => generatedSoraswapRegistry;

export const getRegistrySourceLabel = () => generatedSoraswapRegistry.sourceEnv;

export const getRegistryNetworkId = () => generatedSoraswapRegistry.networkId;

export const isRegistryNetworkMatch = (networkId: string | null | undefined) =>
  Boolean(networkId) && networkId === generatedSoraswapRegistry.networkId;

export const getRegistryEntry = (contractAddressOrKey: string) =>
  registryByContractAddress.get(contractAddressOrKey) ||
  registryByContractKey.get(contractAddressOrKey) ||
  null;

export const resolveContractKeyForRole = (role: ContractRole) => CONTRACT_KEY_BY_ROLE[role];

export const resolveContractAddressForRole = (role: ContractRole) =>
  registryByContractKey.get(resolveContractKeyForRole(role))?.contractAddress || null;

export const getContractRoleRegistryStatus = (
  role: ContractRole,
  networkId: string | null
): ContractRoleRegistryStatus => {
  const contractKey = resolveContractKeyForRole(role);
  const entry = registryByContractKey.get(contractKey) || null;

  if (!entry) {
    return {
      role,
      contractKey,
      contractAddress: null,
      status: 'registry-missing',
      ready: false,
      reason: `${contractKey} is not deployed in the generated registry for this release.`
    };
  }

  if (!networkId) {
    return {
      role,
      contractKey,
      contractAddress: null,
      status: 'network-unverified',
      ready: false,
      reason: `${contractKey} remains disabled until Torii block 1 proves the endpoint NetworkId.`
    };
  }

  if (!isRegistryNetworkMatch(networkId)) {
    return {
      role,
      contractKey,
      contractAddress: null,
      status: 'network-mismatch',
      ready: false,
      reason: `${contractKey} is bound to ${generatedSoraswapRegistry.networkId}, not the endpoint-proven network ${networkId}.`
    };
  }

  return {
    role,
    contractKey,
    contractAddress: entry.contractAddress,
    status: 'configured',
    ready: true,
    reason: null
  };
};

export const getModuleContractAddresses = (moduleId: string) =>
  (MODULE_ROLE_MAP[moduleId] || [])
    .map((role) => resolveContractAddressForRole(role))
    .filter((value): value is string => Boolean(value));

export const summarizeRegistryCoverage = (networkId: string | null): RegistryCoverageSummary => {
  const roleContractKeys = Object.values(CONTRACT_KEY_BY_ROLE);
  const configuredRoleTotal = roleContractKeys.filter((contractKey) =>
    registryByContractKey.has(contractKey)
  ).length;
  return {
    networkId: generatedSoraswapRegistry.networkId,
    networkMatches: isRegistryNetworkMatch(networkId),
    manifestTotal: registryEntries.length,
    configuredRoleTotal,
    missingContractKeys: roleContractKeys.filter((contractKey) =>
      !registryByContractKey.has(contractKey)
    )
  };
};

export const summarizeModuleRegistryCoverage = (
  moduleId: string,
  networkId: string | null
): ModuleRegistrySummary => {
  const roles = MODULE_ROLE_MAP[moduleId] || [];
  return {
    moduleId,
    networkMatches: isRegistryNetworkMatch(networkId),
    requiredRoleTotal: roles.length,
    configuredRoleTotal: roles.filter((role) =>
      registryByContractKey.has(resolveContractKeyForRole(role))
    ).length
  };
};
