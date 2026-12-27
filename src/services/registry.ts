import { generatedSoraswapRegistry } from '@/generated/soraswapRegistry';
import taira from '@/data/taira.json';
import type {
  ModuleRegistrySummary,
  RegistryCoverageSummary,
  SoraswapContractRegistry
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

export type ContractRoleRegistryStatusKind =
  | 'registry-unavailable'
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
  perpsEngine: 'perps.perps_engine',
  referralRegistry: 'referral.registry',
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
  options: ['optionsFactory'],
  perps: ['perpsEngine'],
  referral: ['referralRegistry']
};

export const resolveContractKeyForRole = (role: ContractRole) => CONTRACT_KEY_BY_ROLE[role];

export const createRegistryAccess = (source: SoraswapContractRegistry) => {
  // Refuse stale generated modules even when an endpoint reports the same old genesis.
  const registry: SoraswapContractRegistry =
    source.status === 'ready' && source.sourceEnv === 'testnet' && source.networkId !== taira.networkId
      ? { status: 'unavailable', sourceEnv: 'testnet', reason: 'current-deployment-evidence-required', contracts: [] }
      : source;
  const registryEntries = registry.contracts;
  const registryByContractKey = new Map(
    registryEntries.map((entry) => [entry.contractKey, entry])
  );
  const registryByContractAddress = new Map(
    registryEntries.map((entry) => [entry.contractAddress, entry])
  );
  const getRegistryNetworkId = () => registry.status === 'ready' ? registry.networkId : null;
  const isRegistryNetworkMatch = (networkId: string | null | undefined) =>
    registry.status === 'ready' && Boolean(networkId) && networkId === registry.networkId;
  const resolveContractAddressForRole = (role: ContractRole) =>
    registryByContractKey.get(resolveContractKeyForRole(role))?.contractAddress || null;

  const getContractRoleRegistryStatus = (
    role: ContractRole,
    networkId: string | null
  ): ContractRoleRegistryStatus => {
    const contractKey = resolveContractKeyForRole(role);
    if (registry.status === 'unavailable') {
      return {
        role,
        contractKey,
        contractAddress: null,
        status: 'registry-unavailable',
        ready: false,
        reason: 'Current deployment evidence is unavailable; contract reads and writes are disabled.'
      };
    }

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
        reason: `${contractKey} is bound to ${registry.networkId}, not the endpoint-proven network ${networkId}.`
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

  const summarizeRegistryCoverage = (networkId: string | null): RegistryCoverageSummary => {
    const roleContractKeys = Object.values(CONTRACT_KEY_BY_ROLE);
    const configuredRoleTotal = roleContractKeys.filter((contractKey) =>
      registryByContractKey.has(contractKey)
    ).length;
    return {
      status: registry.status,
      networkId: getRegistryNetworkId(),
      networkMatches: isRegistryNetworkMatch(networkId),
      manifestTotal: registryEntries.length,
      configuredRoleTotal,
      missingContractKeys: roleContractKeys.filter((contractKey) =>
        !registryByContractKey.has(contractKey)
      )
    };
  };

  const summarizeModuleRegistryCoverage = (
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

  return {
    getSoraswapRegistry: () => registry,
    getRegistrySourceLabel: () => registry.status === 'ready'
      ? registry.sourceEnv
      : `${registry.sourceEnv} (deployment evidence unavailable)`,
    getRegistryNetworkId,
    isRegistryNetworkMatch,
    getRegistryEntry: (contractAddressOrKey: string) =>
      registryByContractAddress.get(contractAddressOrKey) ||
      registryByContractKey.get(contractAddressOrKey) ||
      null,
    resolveContractAddressForRole,
    getContractRoleRegistryStatus,
    getModuleContractAddresses: (moduleId: string) =>
      (MODULE_ROLE_MAP[moduleId] || [])
        .map((role) => resolveContractAddressForRole(role))
        .filter((value): value is string => Boolean(value)),
    summarizeRegistryCoverage,
    summarizeModuleRegistryCoverage
  };
};

export const {
  getSoraswapRegistry,
  getRegistrySourceLabel,
  getRegistryNetworkId,
  isRegistryNetworkMatch,
  getRegistryEntry,
  resolveContractAddressForRole,
  getContractRoleRegistryStatus,
  getModuleContractAddresses,
  summarizeRegistryCoverage,
  summarizeModuleRegistryCoverage
} = createRegistryAccess(generatedSoraswapRegistry);
