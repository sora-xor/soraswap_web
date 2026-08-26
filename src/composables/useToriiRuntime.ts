import { onBeforeUnmount, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';
import { toriiClient } from '@/services/torii';
import type { RuntimeSnapshot } from '@/types';

export const useToriiRuntime = (
  toriiUrl: MaybeRefOrGetter<string>,
  dataspaceAlias: MaybeRefOrGetter<string>,
  dataspaceId: MaybeRefOrGetter<string>,
  refreshMs: MaybeRefOrGetter<number>
) => {
  const snapshot = ref<RuntimeSnapshot>({
    version: null,
    contracts: null,
    lastUpdatedAt: null
  });
  const loading = ref(true);
  const error = ref<string | null>(null);
  let timer: number | null = null;

  const refresh = async () => {
    const currentToriiUrl = toValue(toriiUrl);
    const currentDataspaceAlias = toValue(dataspaceAlias);
    const currentDataspaceId = toValue(dataspaceId);
    try {
      loading.value = snapshot.value.lastUpdatedAt === null;
      error.value = null;
      const [version, contracts] = await Promise.all([
        toriiClient.fetchApiVersion(currentToriiUrl),
        toriiClient.fetchContractInstances(
          currentToriiUrl,
          currentDataspaceAlias,
          currentDataspaceId
        )
      ]);
      snapshot.value = {
        version,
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
    () => [toValue(toriiUrl), toValue(dataspaceAlias), toValue(dataspaceId)] as const,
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
