import { getCurrentScope, onScopeDispose, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';
import { toriiClient } from '@/services/torii';
import type { RuntimeSnapshot } from '@/types';

export const useToriiRuntime = (
  toriiUrl: MaybeRefOrGetter<string>,
  dataspace: MaybeRefOrGetter<string>,
  refreshMs: MaybeRefOrGetter<number>
) => {
  const initialSnapshot = (): RuntimeSnapshot => ({
    versions: null, connectStatus: null, capabilities: null, contracts: null, lastUpdatedAt: null
  });
  const snapshot = ref<RuntimeSnapshot>(initialSnapshot());
  const loading = ref(true);
  const error = ref<string | null>(null);
  let timer: number | null = null;
  let active: AbortController | null = null;

  const refresh = async () => {
    active?.abort();
    const controller = new AbortController();
    active = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    const url = toValue(toriiUrl);
    const scope = toValue(dataspace);
    loading.value = snapshot.value.lastUpdatedAt === null;
    error.value = null;
    const [versions, connectStatus, capabilities, contracts] = await Promise.allSettled([
      toriiClient.fetchApiVersions(url, signal),
      toriiClient.fetchConnectStatus(url, signal),
      toriiClient.fetchNodeCapabilities(url, signal),
      toriiClient.fetchContractInstances(url, scope, signal)
    ]);
    if (controller.signal.aborted) return;
    snapshot.value = {
      versions: versions.status === 'fulfilled' ? versions.value : null,
      connectStatus: connectStatus.status === 'fulfilled' ? connectStatus.value : null,
      capabilities: capabilities.status === 'fulfilled' ? capabilities.value : null,
      contracts: contracts.status === 'fulfilled' ? contracts.value : null,
      lastUpdatedAt: Date.now()
    };
    const names = ['API versions', 'Connect status', 'node capabilities', 'contract discovery'];
    const problems = [versions, connectStatus, capabilities, contracts].flatMap((result, index) =>
      result.status === 'rejected' ? [names[index]] : []
    );
    error.value = problems.length ? `Unavailable on this endpoint: ${problems.join(', ')}.` : null;
    loading.value = false;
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
      snapshot.value = initialSnapshot();
      void refresh();
    },
    { immediate: true, flush: 'sync' }
  );

  watch(
    () => toValue(refreshMs),
    () => {
      resetTimer();
    },
    { immediate: true }
  );

  if (getCurrentScope()) onScopeDispose(() => {
    active?.abort();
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
