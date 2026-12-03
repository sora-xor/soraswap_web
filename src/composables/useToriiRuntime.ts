import { onBeforeUnmount, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';
import { toriiClient } from '@/services/torii';
import { getDeployableRegistryEntries } from '@/services/registry';
import type { ContractInstance, ContractInstancesResponse, RuntimeSnapshot, SoraswapRegistryEntry } from '@/types';

const CONTRACT_BINDING_BATCH_SIZE = 8;

const chunkEntries = <T>(items: T[], size: number) => {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
};

const fetchRegistryContractInstances = async (
  baseUrl: string,
  dataspace: string
): Promise<ContractInstancesResponse> => {
  const entries = getDeployableRegistryEntries(dataspace) as Array<
    SoraswapRegistryEntry & { contractAlias: string }
  >;
  const instances: ContractInstance[] = [];

  for (const chunk of chunkEntries(entries, CONTRACT_BINDING_BATCH_SIZE)) {
    const boundChunk = await Promise.all(
      chunk.map(async (entry) => {
        const resolved = await toriiClient.resolveContractAlias(baseUrl, entry.contractAlias);
        if (!resolved?.contract_address) return null;
        const binding = await toriiClient.fetchGovernanceContractBinding(baseUrl, resolved.contract_address);
        if (!binding.found) return null;
        const instance: ContractInstance = {
          contract_id: binding.contract_address || resolved.contract_address,
          contract_alias: resolved.contract_alias || entry.contractAlias,
          code_hash_hex: binding.code_hash_hex || entry.codeHashHex,
          contract_name: entry.contractKey
        };
        return instance;
      })
    );
    instances.push(...boundChunk.filter((instance): instance is ContractInstance => Boolean(instance)));
  }

  return {
    dataspace,
    instances,
    total: instances.length,
    offset: 0,
    limit: entries.length
  };
};

export const useToriiRuntime = (
  toriiUrl: MaybeRefOrGetter<string>,
  dataspace: MaybeRefOrGetter<string>,
  refreshMs: MaybeRefOrGetter<number>
) => {
  const snapshot = ref<RuntimeSnapshot>({
    versions: null,
    connectStatus: null,
    capabilities: null,
    contracts: null,
    lastUpdatedAt: null
  });
  const loading = ref(true);
  const error = ref<string | null>(null);
  let timer: number | null = null;

  const refresh = async () => {
    const currentToriiUrl = toValue(toriiUrl);
    const currentDataspace = toValue(dataspace);
    try {
      loading.value = snapshot.value.lastUpdatedAt === null;
      error.value = null;
      const [versions, connectStatus, capabilities, contracts] = await Promise.all([
        toriiClient.fetchApiVersions(currentToriiUrl),
        toriiClient.fetchConnectStatus(currentToriiUrl),
        toriiClient.fetchNodeCapabilities(currentToriiUrl),
        fetchRegistryContractInstances(currentToriiUrl, currentDataspace)
      ]);
      snapshot.value = {
        versions,
        connectStatus,
        capabilities,
        contracts,
        lastUpdatedAt: Date.now()
      };
    } catch (caught) {
      error.value = caught instanceof Error ? caught.message : String(caught);
    } finally {
      loading.value = false;
    }
  };

  const resetTimer = () => {
    if (typeof window === 'undefined') return;
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
    timer = window.setInterval(() => {
      void refresh();
    }, toValue(refreshMs));
  };

  watch(
    () => [toValue(toriiUrl), toValue(dataspace)] as const,
    () => {
      void refresh();
    },
    { immediate: true }
  );

  watch(
    () => toValue(refreshMs),
    () => {
      resetTimer();
    },
    { immediate: true }
  );

  onBeforeUnmount(() => {
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
  });

  return {
    snapshot,
    loading,
    error,
    refresh
  };
};
