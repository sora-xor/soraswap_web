import { computed, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue';
import { useLiveConnectSession } from '@/composables/useLiveConnectSession';
import { createRegisteredConnectSession, retireConnectSession } from '@/services/connect';
import { createLatestRequestGate } from '@/services/latestRequest';
import type { AppRuntimeConfig, ConnectPreview, ConnectSessionResponse } from '@/types';

export const useWalletPairing = (
  config: Ref<AppRuntimeConfig>, networkId: Ref<string | null>, runtime: {
    refresh: () => Promise<void>;
    error: Ref<string | null>;
  }
) => {
  const endpoint = computed(() => config.value.toriiUrl);
  const appName = computed(() => config.value.connectAppName);
  const appUrl = computed(() => config.value.connectAppUrl);
  const liveConnect = useLiveConnectSession(endpoint, { appName, appUrl });
  const connectPreview = shallowRef<ConnectPreview | null>(null);
  const connectResponse = shallowRef<ConnectSessionResponse | null>(null);
  const connectBusy = ref(false);
  const connectError = ref<string | null>(null);
  const requests = createLatestRequestGate();
  const clearLink = () => {
    connectPreview.value = null;
    connectResponse.value = null;
  };
  const cancelPairing = () => {
    requests.invalidate();
    connectBusy.value = false;
    connectError.value = null;
    clearLink();
    liveConnect.close('Wallet session ended');
  };

  // Resolving the initial probe continues an explicit request. Losing or
  // replacing an established proof invalidates all work for the old network.
  watch([endpoint, appName, appUrl], cancelPairing, { flush: 'sync' });
  watch(networkId, (_, previous) => {
    if (previous) cancelPairing();
  }, { flush: 'sync' });
  watch(() => liveConnect.state.phase, phase => {
    if (phase === 'approved') connectResponse.value = null;
    if (phase === 'rejected' || phase === 'closed' || phase === 'error') clearLink();
  }, { flush: 'sync' });
  onScopeDispose(requests.invalidate);

  const generateConnect = async () => {
    if (connectBusy.value || liveConnect.state.pendingRequest) return;
    if (liveConnect.approvedAccount.value && !liveConnect.state.canRetryWithApproval) return;
    // Retire the old socket before waiting for a replacement. An approval
    // for the previous QR must never win a race with Refresh session.
    cancelPairing();
    const request = requests.begin();
    const url = endpoint.value;
    connectBusy.value = true;
    try {
      if (!networkId.value) await runtime.refresh();
      if (!request.isCurrent()) return;
      if (!networkId.value) {
        throw new Error(runtime.error.value || 'Network verification failed. Check your network settings and try again.');
      }
      const registered = await createRegisteredConnectSession(url, networkId.value);
      if (!request.isCurrent()) {
        void retireConnectSession(url, registered).catch(() => {});
        return;
      }
      liveConnect.start(registered);
      connectPreview.value = registered.preview;
      connectResponse.value = registered.response;
    } catch (error) {
      if (!request.isCurrent()) return;
      liveConnect.close('Could not open wallet connection');
      connectError.value = error instanceof Error && error.name === 'TimeoutError'
        ? 'Wallet pairing timed out. Check your connection and try again.'
        : error instanceof Error ? error.message : String(error);
    } finally {
      if (request.isCurrent()) connectBusy.value = false;
    }
  };
  const ensurePairing = () => {
    if (!liveConnect.approvedAccount.value && !connectResponse.value) void generateConnect();
  };
  return {
    liveConnect, connectPreview, connectResponse, connectBusy, connectError,
    ensurePairing, generateConnect, cancelPairing
  };
};
