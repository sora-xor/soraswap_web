import { onBeforeUnmount, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';
import { toriiClient } from '@/services/torii';
import type { RuntimeSnapshot } from '@/types';

export const useToriiRuntime = (
  toriiUrl: MaybeRefOrGetter<string>,
  refreshMs: MaybeRefOrGetter<number>
) => {
  const snapshot = ref<RuntimeSnapshot>({
    endpoint: null,
    lastUpdatedAt: null
  });
  const loading = ref(true);
  const error = ref<string | null>(null);
  let timer: number | null = null;
  let requestGeneration = 0;

  const refresh = async () => {
    const generation = ++requestGeneration;
    const currentToriiUrl = toValue(toriiUrl);
    try {
      loading.value = snapshot.value.lastUpdatedAt === null;
      error.value = null;
      const endpoint = await toriiClient.probeEndpoint(currentToriiUrl);
      if (generation !== requestGeneration) return;
      snapshot.value = {
        endpoint,
        lastUpdatedAt: Date.now()
      };
    } catch (caught) {
      if (generation !== requestGeneration) return;
      snapshot.value = { endpoint: null, lastUpdatedAt: Date.now() };
      error.value = caught instanceof Error ? caught.message : String(caught);
    } finally {
      if (generation === requestGeneration) {
        loading.value = false;
      }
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
    () => toValue(toriiUrl),
    () => {
      requestGeneration += 1;
      snapshot.value = { endpoint: null, lastUpdatedAt: null };
      error.value = null;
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
    requestGeneration += 1;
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
