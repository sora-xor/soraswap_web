import { onScopeDispose, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';
import { toriiClient } from '@/services/torii';
import { clearAssetAliasCache } from '@/services/assets';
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
  let active: { controller: AbortController; done: Promise<void> } | null = null;

  const cancel = () => {
    active?.controller.abort();
    active = null;
  };

  const probe = async (signal: AbortSignal) => {
    const currentToriiUrl = toValue(toriiUrl);
    try {
      loading.value = snapshot.value.lastUpdatedAt === null;
      // Keep the last result visible during background checks. Otherwise
      // recovery actions disappear each time an offline endpoint is polled.
      const endpoint = await toriiClient.probeEndpoint(currentToriiUrl, signal);
      if (signal.aborted) return;
      error.value = null;
      if (snapshot.value.endpoint?.networkId !== endpoint.networkId) clearAssetAliasCache();
      snapshot.value = {
        endpoint,
        lastUpdatedAt: Date.now()
      };
    } catch (caught) {
      if (signal.aborted) return;
      clearAssetAliasCache();
      snapshot.value = { endpoint: null, lastUpdatedAt: Date.now() };
      error.value = caught instanceof Error && caught.name === 'TimeoutError'
        ? 'Network verification timed out. Check your Torii URL and try again.'
        : caught instanceof Error ? caught.message : String(caught);
    } finally {
      if (!signal.aborted) loading.value = false;
    }
  };

  // An interval shorter than the Torii round trip must not continually
  // supersede the only response that could clear an obsolete network proof.
  const refresh = () => {
    if (active) return active.done;
    const controller = new AbortController();
    const done = probe(controller.signal).finally(() => {
      if (active?.controller === controller) active = null;
    });
    active = { controller, done };
    return done;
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
      cancel();
      clearAssetAliasCache();
      snapshot.value = { endpoint: null, lastUpdatedAt: null };
      error.value = null;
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

  onScopeDispose(() => {
    cancel();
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
