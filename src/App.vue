<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import IrohaConnectModal from '@/components/IrohaConnectModal.vue';
import Layout from '@/components/Layout.vue';
import CrosschainView from '@/components/views/CrosschainView.vue';
import DefiView from '@/components/views/DefiView.vue';
import LaunchpadView from '@/components/views/LaunchpadView.vue';
import MoreView from '@/components/views/MoreView.vue';
import SwapView from '@/components/views/SwapView.vue';
import WalletView from '@/components/views/WalletView.vue';
import { useLiveConnectSession } from '@/composables/useLiveConnectSession';
import { useRuntimeConfig } from '@/composables/useRuntimeConfig';
import { useToriiRuntime } from '@/composables/useToriiRuntime';
import { useWalletWatch } from '@/composables/useWalletWatch';
import {
  buildBridgeProofSubmitRequest,
  prepareBridgeProofSubmit,
  submitBridgeProofDetached
} from '@/services/bridge';
import { createRegisteredConnectSession, retireConnectSession } from '@/services/connect';
import { bytesToBase64 } from '@/services/connectSignature';
import { submitContractCallDetached } from '@/services/contracts';
import { resolveRuntimePreset, STORAGE_KEYS } from '@/services/env';
import { createLatestRequestGate, throwIfRequestObsolete } from '@/services/latestRequest';
import { isRegistryNetworkMatch, summarizeRegistryCoverage } from '@/services/registry';
import { waitForPipelineTransactionStatus } from '@/services/torii';
import { buildPath, getRoutePathFromLocation, isHashRouting, parseRoute, resolveHashRoutingEntryPath } from '@/viewRoutes';
import type {
  AppRuntimeConfig,
  BridgeProofSubmitResult,
  ConnectPreview,
  ConnectSessionResponse,
  ContractCallDraftRequest,
  ContractCallResponse,
  ContractCallSubmitResult,
  DetachedSignablePayload,
  RouteState,
  RuntimePresetId,
  ThemeMode,
  ViewType
} from '@/types';

const safeGetItem = (key: string) => {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const safeSetItem = (key: string, value: string) => {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore storage failures
  }
};

const useHashRouting = isHashRouting();
const initialPath = typeof window !== 'undefined' ? getRoutePathFromLocation(window.location) : '/swap';
const routeState = ref<RouteState>(parseRoute(initialPath));
const activeView = computed(() => routeState.value.view);
const walletConnectOpen = ref(false);

const toHistoryState = (state: RouteState): RouteState => ({
  view: state.view,
  ...(state.swapFrom ? { swapFrom: state.swapFrom } : {}),
  ...(state.swapTo ? { swapTo: state.swapTo } : {}),
  ...(state.launchpadMode ? { launchpadMode: state.launchpadMode } : {}),
  ...(state.launchpadId ? { launchpadId: state.launchpadId } : {})
});

const syncUrl = (nextState: RouteState, replace = false) => {
  if (typeof window === 'undefined') return;
  const path = buildPath(nextState);
  const targetPath = useHashRouting
    ? `${resolveHashRoutingEntryPath(window.location.pathname)}${window.location.search}${path}`
    : `${path}${window.location.search}${window.location.hash}`;
  const currentPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  window.history[replace || currentPath === targetPath ? 'replaceState' : 'pushState'](
    toHistoryState(nextState),
    '',
    targetPath
  );
};

const applyRoute = (path: string, replace = false) => {
  const parsed = parseRoute(path);
  routeState.value = parsed;
  syncUrl(parsed, replace);
};

const changeView = (view: ViewType, meta: Partial<RouteState> = {}, replace = false) => {
  routeState.value = {
    view,
    swapFrom: view === 'swap' ? meta.swapFrom ?? routeState.value.swapFrom : routeState.value.swapFrom,
    swapTo: view === 'swap' ? meta.swapTo ?? routeState.value.swapTo : routeState.value.swapTo,
    launchpadMode: view === 'launchpad' ? meta.launchpadMode ?? routeState.value.launchpadMode : undefined,
    launchpadId: view === 'launchpad' ? meta.launchpadId ?? routeState.value.launchpadId : undefined
  };
  syncUrl(routeState.value, replace);
};

const handlePopState = () => {
  if (typeof window === 'undefined') return;
  applyRoute(getRoutePathFromLocation(window.location), true);
};

const theme = ref<ThemeMode>((safeGetItem(STORAGE_KEYS.theme) as ThemeMode) || 'night');

watch(
  theme,
  (next) => {
    const isDark = next === 'night';
    document.body.dataset.theme = next;
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
    document.documentElement.classList.toggle('dark', isDark);
    document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
    safeSetItem(STORAGE_KEYS.theme, next);
  },
  { immediate: true }
);

onMounted(() => {
  if (typeof window === 'undefined') return;
  applyRoute(getRoutePathFromLocation(window.location), true);
  window.addEventListener('popstate', handlePopState);
  if (useHashRouting) {
    window.addEventListener('hashchange', handlePopState);
  }
});

onBeforeUnmount(() => {
  if (typeof window === 'undefined') return;
  window.removeEventListener('popstate', handlePopState);
  if (useHashRouting) {
    window.removeEventListener('hashchange', handlePopState);
  }
});

const runtimeConfigStore = useRuntimeConfig();
const runtimeConfig = runtimeConfigStore.config;
const runtimePreset = computed(() => resolveRuntimePreset(runtimeConfig.value));

const runtime = useToriiRuntime(
  computed(() => runtimeConfig.value.toriiUrl),
  computed(() => runtimeConfig.value.refreshMs)
);
const walletWatch = useWalletWatch(computed(() => runtimeConfig.value.toriiUrl));
const runtimeSnapshot = runtime.snapshot;
const runtimeLoading = runtime.loading;
const runtimeError = runtime.error;
const walletState = walletWatch.state;
const liveNetworkId = computed(() => runtimeSnapshot.value.endpoint?.networkId ?? null);
const registryCoverage = computed(() =>
  summarizeRegistryCoverage(liveNetworkId.value)
);
const liveConnect = useLiveConnectSession(computed(() => runtimeConfig.value.toriiUrl), {
  appName: computed(() => runtimeConfig.value.connectAppName),
  appUrl: computed(() => runtimeConfig.value.connectAppUrl)
});

const connectPreview = ref<ConnectPreview | null>(null);
const connectResponse = ref<ConnectSessionResponse | null>(null);
const connectBusy = ref(false);
const connectError = ref<string | null>(null);
let connectRequestGeneration = 0;

watch(
  () =>
    [
      runtimeConfig.value.toriiUrl,
      runtimeConfig.value.connectAppName,
      runtimeConfig.value.connectAppUrl,
      liveNetworkId.value
    ] as const,
  () => {
    connectRequestGeneration += 1;
    liveConnect.close('runtime settings changed');
    connectPreview.value = null;
    connectResponse.value = null;
    connectError.value = null;
    connectBusy.value = false;
  }
);

const generateConnect = async () => {
  const generation = ++connectRequestGeneration;
  connectBusy.value = true;
  connectError.value = null;
  try {
    const networkId = liveNetworkId.value;
    if (!networkId) {
      throw new Error('Torii block 1 must prove the endpoint NetworkId before creating a Connect session.');
    }
    const endpoint = runtimeConfig.value.toriiUrl;
    const registered = await createRegisteredConnectSession(
      endpoint,
      networkId,
      runtimeConfig.value.toriiUrl
    );
    if (generation !== connectRequestGeneration) {
      void retireConnectSession(endpoint, registered).catch(() => {});
      return;
    }
    connectPreview.value = registered.preview;
    connectResponse.value = registered.response;
    try {
      liveConnect.start(registered);
    } catch (error) {
      liveConnect.close('Could not open wallet connection');
      throw error;
    }
  } catch (caught) {
    if (generation !== connectRequestGeneration) return;
    connectError.value = caught instanceof Error ? caught.message : String(caught);
  } finally {
    if (generation === connectRequestGeneration) {
      connectBusy.value = false;
    }
  }
};

const needsFreshConnectSession = () => {
  if (!connectPreview.value || !connectResponse.value) return true;
  return liveConnect.state.phase === 'idle' || liveConnect.state.phase === 'closed' || liveConnect.state.phase === 'error' || liveConnect.state.phase === 'rejected';
};

const openWalletConnect = () => {
  walletConnectOpen.value = true;
  if (!connectBusy.value && needsFreshConnectSession()) {
    void generateConnect();
  }
};

const closeWalletConnect = () => {
  walletConnectOpen.value = false;
  if (liveConnect.state.phase === 'approved') return;

  connectRequestGeneration += 1;
  connectBusy.value = false;
  connectError.value = null;
  connectPreview.value = null;
  connectResponse.value = null;
  liveConnect.close('connect modal closed');
};

const disconnectWallet = () => {
  liveConnect.close('Disconnected by user');
  closeWalletConnect();
};

const refreshAll = async () => {
  await Promise.all([runtime.refresh(), walletWatch.refresh()]);
};

const writeGateReason = computed(() => {
  if (!runtimeSnapshot.value.endpoint || !liveNetworkId.value) {
    return `The selected Torii endpoint has not passed its health, readiness, and block-1 network proof. Contract reads, writes, and wallet pairing remain disabled.`;
  }
  if (registryCoverage.value.status === 'unavailable') {
    return 'This build has no current deployment evidence. Contract reads and writes are disabled until the release registry is regenerated from exact deployment manifests.';
  }
  if (!registryCoverage.value.networkMatches) {
    return `This release registry is bound to ${registryCoverage.value.networkId}, not the endpoint-proven network ${liveNetworkId.value}. Contract reads and writes are disabled until deployment evidence is regenerated for this chain.`;
  }
  return 'Release-registry addresses are only inputs. Before any wallet signature, Torii must return an unsigned draft matching the exact address, code hash, ABI hash, dataspace, entrypoint, fee, and canonical signing bytes.';
});

const mutationAuthority = computed(() =>
  liveConnect.state.phase === 'approved' && liveConnect.state.canSignTransactions && liveConnect.state.canAuthorizeTorii
    ? liveConnect.state.approvedAccountId
    : null
);
const connectReady = computed(() => Boolean(mutationAuthority.value));
const mutationWalletAssets = computed(() =>
  walletState.value.accountId === mutationAuthority.value
    ? walletState.value.assets
    : []
);

const approvedSigningPublicKeyHex = computed(() =>
  liveConnect.state.phase === 'approved'
    ? liveConnect.state.signingPublicKeyHex || ''
    : ''
);
const contractSubmissions = createLatestRequestGate();

watch(
  () => [
    runtimeConfig.value.toriiUrl,
    liveNetworkId.value,
    liveConnect.state.phase,
    liveConnect.state.approvedAccountId,
    liveConnect.state.signingPublicKeyHex
  ] as const,
  () => contractSubmissions.invalidate(),
  { flush: 'sync' }
);

onBeforeUnmount(() => contractSubmissions.invalidate());

const requestDetachedConnectSignature = async (
  authority: string,
  draft: DetachedSignablePayload
) => {
  if (liveConnect.state.phase !== 'approved' || liveConnect.state.approvedAccountId !== authority) {
    throw new Error('The contract authority must be the account approved by the active Connect session.');
  }
  const publicKeyHex = liveConnect.state.signingPublicKeyHex;
  if (!publicKeyHex) {
    throw new Error('Connect approval did not expose its verified Ed25519 signing key.');
  }
  const signature = await liveConnect.signPreparedTransaction(draft, authority);
  return {
    publicKeyHex,
    signatureBase64: bytesToBase64(signature)
  };
};

const submitDraftViaConnect = async (input: {
  request: ContractCallDraftRequest;
  draft: ContractCallResponse;
  signal: AbortSignal;
}): Promise<ContractCallSubmitResult> => {
  const submission = contractSubmissions.begin();
  const toriiUrl = runtimeConfig.value.toriiUrl;
  const networkId = liveNetworkId.value;
  const authority = mutationAuthority.value;
  const signingPublicKeyHex = approvedSigningPublicKeyHex.value;
  const signal = AbortSignal.any([input.signal, submission.signal]);
  const assertCurrent = () => {
    input.signal.throwIfAborted();
    throwIfRequestObsolete(submission, 'The wallet or runtime context changed before submission completed.');
    if (
      runtimeConfig.value.toriiUrl !== toriiUrl ||
      liveNetworkId.value !== networkId ||
      mutationAuthority.value !== authority ||
      approvedSigningPublicKeyHex.value !== signingPublicKeyHex
    ) {
      throw new DOMException('The wallet or runtime context changed before submission completed.', 'AbortError');
    }
  };

  assertCurrent();
  if (!isRegistryNetworkMatch(networkId)) {
    throw new Error('The release registry is not bound to the NetworkId proven by Torii block 1.');
  }
  const feePayment = input.draft.operation_receipt.fee_payment;
  if (!feePayment) {
    throw new Error('Torii draft did not expose its exact quoted fee payment.');
  }
  const signature = await requestDetachedConnectSignature(
    input.request.authority,
    input.draft
  );
  assertCurrent();
  const response = await submitContractCallDetached(
    liveConnect.postCanonicalJson,
    {
      ...input.request,
      creation_time_ms: input.draft.creation_time_ms,
      ...(input.draft.transaction_ttl_ms
        ? { transaction_ttl_ms: input.draft.transaction_ttl_ms }
        : {}),
      fee_payment: feePayment,
      public_key_hex: signature.publicKeyHex,
      signature_b64: signature.signatureBase64
    },
    input.draft.operation_receipt.payload_digest_hex,
    signal
  );
  assertCurrent();
  const pipeline = await waitForPipelineTransactionStatus(toriiUrl, response.tx_hash_hex, {
    maxAttempts: 6,
    baseDelayMs: 250,
    maxDelayMs: 2000,
    signal
  });
  assertCurrent();
  return {
    response,
    pipelineStatus: pipeline.status,
    pipelineOutcome: pipeline.outcome
  };
};

const submitBridgeProofViaConnect = async (input: {
  destinationProofBase64: string;
}): Promise<BridgeProofSubmitResult> => {
  const submission = contractSubmissions.begin();
  const toriiUrl = runtimeConfig.value.toriiUrl;
  const networkId = liveNetworkId.value;
  const authority = mutationAuthority.value;
  const signingPublicKeyHex = approvedSigningPublicKeyHex.value;
  const assertCurrent = () => {
    throwIfRequestObsolete(submission, 'The wallet or runtime context changed before bridge submission completed.');
    if (
      runtimeConfig.value.toriiUrl !== toriiUrl ||
      liveNetworkId.value !== networkId ||
      mutationAuthority.value !== authority ||
      approvedSigningPublicKeyHex.value !== signingPublicKeyHex
    ) {
      throw new DOMException('The wallet or runtime context changed before bridge submission completed.', 'AbortError');
    }
  };

  assertCurrent();
  if (!authority) {
    throw new Error('Approve the submitting Sora account through Iroha Connect first.');
  }
  const request = buildBridgeProofSubmitRequest({
    authority,
    destinationProofBase64: input.destinationProofBase64
  });
  const draft = await prepareBridgeProofSubmit(liveConnect.postCanonicalJson, request);
  assertCurrent();
  const signature = await liveConnect.signPreparedTransaction(draft, authority);
  assertCurrent();
  if (!draft.transaction_payload_b64) {
    throw new Error('Torii bridge preparation did not return its canonical transaction payload.');
  }
  const response = await submitBridgeProofDetached(liveConnect.postCanonicalJson, {
    ...request,
    creation_time_ms: draft.creation_time_ms,
    transaction_payload_b64: draft.transaction_payload_b64,
    signature_b64: bytesToBase64(signature)
  });
  assertCurrent();
  if (!response.tx_hash_hex) {
    return {
      response,
      pipelineStatus: null,
      pipelineOutcome: 'pending'
    };
  }
  const pipeline = await waitForPipelineTransactionStatus(toriiUrl, response.tx_hash_hex, {
    maxAttempts: 6,
    baseDelayMs: 250,
    maxDelayMs: 2000,
    signal: submission.signal
  });
  assertCurrent();
  return {
    response,
    pipelineStatus: pipeline.status,
    pipelineOutcome: pipeline.outcome
  };
};

const saveRuntimeConfig = async (input: Partial<AppRuntimeConfig>) => {
  runtimeConfigStore.update(input);
  await refreshAll();
};

const applyRuntimePreset = async (presetId: RuntimePresetId) => {
  runtimeConfigStore.applyPreset(presetId);
  await refreshAll();
};

const resetRuntimeConfig = async () => {
  runtimeConfigStore.reset();
  await refreshAll();
};

let previousWatchAccount: string | null = null;
watch(
  () => liveConnect.state.approvedAccountId,
  (next, prior) => {
    if (prior && walletState.value.accountId === prior) walletWatch.setAccountId(previousWatchAccount);
    if (next) {
      previousWatchAccount = walletState.value.accountId;
      walletWatch.setAccountId(next);
    }
  }
);

watch(
  () => liveConnect.state.phase,
  (next) => {
    if (next === 'approved') {
      walletConnectOpen.value = false;
    }
  }
);
</script>

<template>
  <Layout
    :active-view="activeView"
    :runtime="runtimeSnapshot"
    :runtime-loading="runtimeLoading"
    :runtime-error="runtimeError"
    :torii-url="runtimeConfig.toriiUrl"
    :theme="theme"
    :watch-account-id="walletState.accountId"
    :approved-account-id="liveConnect.state.approvedAccountId"
    :swap-signing-ready="connectReady"
    :connect-phase="liveConnect.state.phase"
    @change-view="changeView"
    @request-connect="openWalletConnect"
    @toggle-theme="theme = theme === 'night' ? 'paper' : 'night'"
    @refresh-runtime="refreshAll"
  >
    <Transition name="view-stage" mode="out-in">
      <div :key="activeView" class="view-transition-shell">
        <WalletView
          v-if="activeView === 'wallet'"
          :account-state="walletState"
          :torii-url="runtimeConfig.toriiUrl"
          @navigate="changeView"
          @open-connect="openWalletConnect"
        />
        <DefiView
          v-else-if="activeView === 'defi'"
          :write-gate-reason="writeGateReason"
          :torii-url="runtimeConfig.toriiUrl"
          :network-id="liveNetworkId"
          :authority-account-id="mutationAuthority"
          :connect-ready="connectReady"
          :post-canonical-json="liveConnect.postCanonicalJson"
          :submit-draft-via-connect="submitDraftViaConnect"
          @open-connect="openWalletConnect"
        />
        <SwapView
          v-else-if="activeView === 'swap'"
          :pay-token="routeState.swapFrom"
          :receive-token="routeState.swapTo"
          :write-gate-reason="writeGateReason"
          :torii-url="runtimeConfig.toriiUrl"
          :network-id="liveNetworkId"
          :authority-account-id="mutationAuthority"
          :connect-ready="connectReady"
          :wallet-assets="mutationWalletAssets"
          :post-canonical-json="liveConnect.postCanonicalJson"
          :submit-draft-via-connect="submitDraftViaConnect"
          @update-route="({ swapFrom, swapTo, replace }) => changeView('swap', { swapFrom, swapTo }, replace)"
          @open-connect="openWalletConnect"
        />
        <LaunchpadView
          v-else-if="activeView === 'launchpad'"
          :route="{ mode: routeState.launchpadMode || 'list', id: routeState.launchpadId }"
          :write-gate-reason="writeGateReason"
          :torii-url="runtimeConfig.toriiUrl"
          :network-id="liveNetworkId"
          :authority-account-id="mutationAuthority"
          :connect-ready="connectReady"
          :post-canonical-json="liveConnect.postCanonicalJson"
          :submit-draft-via-connect="submitDraftViaConnect"
          @navigate="({ replace, ...meta }) => changeView('launchpad', { launchpadMode: meta.mode, launchpadId: meta.id }, replace)"
          @open-connect="openWalletConnect"
        />
        <CrosschainView
          v-else-if="activeView === 'crosschain'"
          :torii-url="runtimeConfig.toriiUrl"
          :authority-account-id="mutationAuthority"
          :connect-ready="connectReady"
          :submit-bridge-proof-via-connect="submitBridgeProofViaConnect"
          @open-connect="openWalletConnect"
        />
        <MoreView
          v-else
          :runtime="runtimeSnapshot"
          :runtime-error="runtimeError"
          :watch-account-id="walletState.accountId"
          :connect-preview="connectPreview"
          :connect-busy="connectBusy"
          :connect-error="connectError"
          :live-connect="liveConnect.state"
          :theme="theme"
          :approved-signing-public-key-hex="approvedSigningPublicKeyHex"
          :runtime-config="runtimeConfig"
          :runtime-preset-label="runtimePreset?.label || 'Custom'"
          :write-gate-reason="writeGateReason"
          :registry-manifest-total="registryCoverage.manifestTotal"
          :registry-configured-role-total="registryCoverage.configuredRoleTotal"
          :registry-missing-contract-keys="registryCoverage.missingContractKeys"
          :registry-status="registryCoverage.status"
          :registry-network-id="registryCoverage.networkId"
          :registry-network-matches="registryCoverage.networkMatches"
          @generate-connect="openWalletConnect"
          @set-account="walletWatch.setAccountId"
          @clear-account="walletWatch.setAccountId(null)"
          @set-theme="theme = $event"
          @refresh-runtime="refreshAll"
          @save-runtime-config="saveRuntimeConfig"
          @apply-runtime-preset="applyRuntimePreset"
          @reset-runtime-config="resetRuntimeConfig"
        />
      </div>
    </Transition>
  </Layout>

  <IrohaConnectModal
    :open="walletConnectOpen"
    :connect-preview="connectPreview"
    :connect-response="connectResponse"
    :connect-busy="connectBusy"
    :connect-error="connectError"
    :live-connect="liveConnect.state"
    :runtime-config="runtimeConfig"
    @disconnect="disconnectWallet"
    @close="closeWalletConnect"
    @generate-connect="generateConnect"
    @set-account="walletWatch.setAccountId"
  />
</template>
