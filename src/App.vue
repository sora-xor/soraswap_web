<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AgentSwapReview from '@/components/AgentSwapReview.vue';
import IrohaConnectModal from '@/components/IrohaConnectModal.vue';
import Layout from '@/components/Layout.vue';
import CrosschainView from '@/components/views/CrosschainView.vue';
import DefiView from '@/components/views/DefiView.vue';
import LaunchpadView from '@/components/views/LaunchpadView.vue';
import MoreView from '@/components/views/MoreView.vue';
import SwapView from '@/components/views/SwapView.vue';
import WalletView from '@/components/views/WalletView.vue';
import { transactionStatusText, useSubmissionReceipt } from '@/composables/useSubmissionReceipt';
import { useWalletPairing } from '@/composables/useWalletPairing';
import { useRuntimeConfig } from '@/composables/useRuntimeConfig';
import { useToriiRuntime } from '@/composables/useToriiRuntime';
import { useWalletWatch } from '@/composables/useWalletWatch';
import { createAgentTrading } from '@/services/agentTrading';
import { bytesToBase64 } from '@/services/connectSignature';
import { submitReviewedContractCall } from '@/services/contracts';
import { resolveRuntimePreset, STORAGE_KEYS } from '@/services/env';
import { createLatestRequestGate, throwIfRequestObsolete } from '@/services/latestRequest';
import { isRegistryNetworkMatch, summarizeRegistryCoverage } from '@/services/registry';
import { registerWebMcp } from '@/services/webMcp';
import { buildPath, getRoutePathFromLocation, isHashRouting, parseRoute, resolveHashRoutingEntryPath } from '@/viewRoutes';
import type {
  AppRuntimeConfig,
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
const {
  liveConnect, connectPreview, connectResponse, connectBusy, connectError,
  generateConnect, ensurePairing, cancelPairing
} = useWalletPairing(runtimeConfig, liveNetworkId, runtime);
const { approvedAccount, mutationAuthority } = liveConnect;

const openWalletConnect = () => {
  walletConnectOpen.value = true;
  ensurePairing();
};

const closeWalletConnect = () => {
  walletConnectOpen.value = false;
  if (!approvedAccount.value) cancelPairing();
};

const showConnectedWallet = () => {
  if (!approvedAccount.value) return;
  walletWatch.setAccountId(approvedAccount.value);
  closeWalletConnect();
  changeView('wallet');
};

const disconnectWallet = () => {
  clearReceipts();
  walletConnectOpen.value = false;
  cancelPairing();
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
const {
  receipts, suspended: receiptsSuspended, storageFailed: receiptStorageFailed,
  clear: clearReceipts, recordDispatch, trackSubmission, checkReceipt
} = useSubmissionReceipt(
  () => ({
    toriiUrl: runtimeConfig.value.toriiUrl,
    networkId: liveNetworkId.value,
    authority: approvedAccount.value,
    signingKey: approvedSigningPublicKeyHex.value
  }),
  authority => { if (walletState.value.accountId === authority) void walletWatch.refresh(); }
);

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

let submitting = false;
const submitDraftViaConnect = async (input: {
  request: ContractCallDraftRequest;
  draft: ContractCallResponse;
  signal: AbortSignal;
  onDispatch?: (hash: string) => void;
  beforeDispatch?: () => void;
}): Promise<ContractCallSubmitResult> => {
  if (submitting) throw new Error('Wait for the current transaction to finish.');
  submitting = true;
  try {
    return await submitConnected(input);
  } finally {
    submitting = false;
  }
};

const submitConnected = async (input: Parameters<typeof submitDraftViaConnect>[0]) => {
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
  const response = await submitReviewedContractCall(
    liveConnect.postCanonicalJson, input.request, input.draft, requestDetachedConnectSignature,
    (hash, entrypoint) => {
      assertCurrent();
      input.beforeDispatch?.();
      const markUnconfirmed = recordDispatch(hash, {
        contractAddress: input.request.contract_address,
        entrypoint,
        payloadDigest: input.draft.operation_receipt.payload_digest_hex
      }, signal);
      input.onDispatch?.(hash);
      return markUnconfirmed;
    }, signal
  );
  assertCurrent();
  const pipeline = await trackSubmission(response.tx_hash_hex, signal);
  assertCurrent();
  return {
    response,
    pipelineStatus: pipeline.status,
    pipelineOutcome: pipeline.outcome
  };
};

const agentReview = ref<InstanceType<typeof AgentSwapReview>>();
const agentTrading = createAgentTrading(async () => {
  const pending = () => receipts.value.find(item => item.outcome === 'pending');
  return {
    toriiUrl: runtimeConfig.value.toriiUrl,
    networkId: liveNetworkId.value,
    authority: mutationAuthority.value,
    mode: 'connect',
    maxSlippageBps: 9999,
    networkIssue: !liveNetworkId.value ? 'Check Torii connectivity and the network proof in More.' : undefined,
    setupIssue: !mutationAuthority.value ? 'Connect a wallet with Torii authorization and transaction signing.' : undefined,
    pendingHash: pending()?.hash,
    lastHash: receipts.value[0]?.hash,
    post: liveConnect.postCanonicalJson,
    confirm: async (review, signal) => {
      if (walletConnectOpen.value || pending() || !agentReview.value) return false;
      return agentReview.value.confirm(review, signal);
    },
    submit: ({ review, ...input }) => {
      const beforeDispatch = () => {
        if (Date.now() >= review.expiresAtMs) throw new Error('Quote expired. Request a new quote.');
        if (pending()) throw new Error('Check the pending transaction in Wallet first.');
      };
      beforeDispatch();
      return submitDraftViaConnect({ ...input, beforeDispatch });
    },
    onOutcome: (hash, outcome) => {
      if (outcome !== 'pending' && pending()?.hash === hash) void checkReceipt(hash);
    }
  };
});
watch(() => [
  runtimeConfig.value.toriiUrl, liveNetworkId.value, mutationAuthority.value,
  liveConnect.state.sessionId, approvedSigningPublicKeyHex.value
], () => agentTrading.invalidate(), { flush: 'sync' });
let removeWebTools: (() => void) | undefined;
onMounted(() => {
  if (window.top === window) removeWebTools = registerWebMcp(agentTrading, document);
});
onBeforeUnmount(() => removeWebTools?.());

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
    if (next === 'approved' && mutationAuthority.value) {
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
    <section v-if="activeView === 'wallet' && (receipts.length || receiptsSuspended)" class="panel stack">
      <h2 class="panel-title">Wallet submissions</h2>
      <p v-if="receiptsSuspended" class="notice">Reconnect the signing wallet to check pending transactions.</p>
      <p v-if="receiptStorageFailed" class="notice is-warn">Save the pending transaction hashes before leaving this tab.</p>
      <div v-for="receipt in receipts" :key="receipt.hash" class="stack stack--tight">
        <span class="mono" style="overflow-wrap: anywhere">{{ receipt.hash }}</span>
        <span role="status">{{ transactionStatusText(receipt) }}</span>
        <div v-if="receipt.outcome === 'pending'" class="action-row">
          <button type="button" class="button is-ghost" :disabled="receipt.checking || receipt.admission === 'sending'" @click="checkReceipt(receipt.hash)">
            {{ receipt.checking ? 'Checking…' : 'Check status' }}
          </button>
        </div>
      </div>
    </section>
    <Transition name="view-stage" mode="out-in">
      <div :key="activeView" class="view-transition-shell">
        <WalletView
          v-if="activeView === 'wallet'"
          :account-state="walletState"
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

  <AgentSwapReview ref="agentReview" />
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
    @show-connected="showConnectedWallet"
  />
</template>
