<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { fetchBridgeCapabilities, type BridgeCapabilities } from '@/services/bridge';

const props = defineProps<{ toriiUrl: string }>();
const capabilities = ref<BridgeCapabilities | null>(null);
const busy = ref(false);
const error = ref<string | null>(null);
let requestId = 0;
let controller: AbortController | null = null;

const capabilityStatus = computed(() => {
  if (busy.value) return 'Checking endpoint';
  if (!capabilities.value) return 'Unavailable';
  return capabilities.value.initialized ? 'Reported by endpoint' : 'Not initialized';
});

const refresh = async () => {
  const currentRequest = ++requestId;
  controller?.abort();
  controller = new AbortController();
  capabilities.value = null;
  error.value = null;
  busy.value = true;
  try {
    const result = await fetchBridgeCapabilities(props.toriiUrl, controller.signal);
    if (currentRequest === requestId) capabilities.value = result;
  } catch (caught) {
    if (currentRequest === requestId) {
      error.value = caught instanceof Error ? caught.message : String(caught);
    }
  } finally {
    if (currentRequest === requestId) busy.value = false;
  }
};

watch(() => props.toriiUrl, refresh, { immediate: true });
onBeforeUnmount(() => {
  requestId += 1;
  controller?.abort();
});
</script>

<template>
  <div class="view-frame stack">
    <section class="panel is-hero">
      <p class="eyebrow">Crosschain</p>
      <h2 class="panel-title">Network capabilities</h2>
      <p class="panel-subtitle">
        Check the crosschain capabilities reported by your Sora endpoint. Transfers and proof submission are not available in SoraSwap yet.
      </p>
      <div class="metric-grid">
        <article class="metric-card">
          <span class="metric-label">Capabilities</span>
          <strong class="metric-value">{{ capabilityStatus }}</strong>
        </article>
        <article class="metric-card">
          <span class="metric-label">Chain</span>
          <strong class="metric-value">{{ capabilities?.chainId || '--' }}</strong>
        </article>
        <article class="metric-card">
          <span class="metric-label">Committed height</span>
          <strong class="metric-value">{{ capabilities?.committedHeight ?? '--' }}</strong>
        </article>
        <article class="metric-card">
          <span class="metric-label">Bridge generation</span>
          <strong class="metric-value">{{ capabilities?.currentGeneration ?? '--' }}</strong>
        </article>
      </div>
      <div class="action-row">
        <button class="button" type="button" :disabled="busy" @click="refresh">
          {{ busy ? 'Checking capabilities…' : 'Refresh capabilities' }}
        </button>
      </div>
    </section>

    <div v-if="error" class="notice is-danger" role="alert">{{ error }}</div>

    <section class="panel">
      <p class="eyebrow">Availability</p>
      <h3 class="panel-title">Crosschain prerequisites</h3>
      <p class="panel-subtitle">
        These are the endpoint's reported prerequisites. They do not establish that a transfer route is deployed or that a proof is verified.
      </p>
      <div class="summary-list">
        <div>
          <span>Qualified governance ballot</span>
          <strong>{{ capabilities ? (capabilities.parliamentBindingBallotAvailable ? 'Reported available' : 'Unavailable') : 'Unknown' }}</strong>
        </div>
        <div>
          <span>Reconciliation</span>
          <strong>{{ capabilities ? (capabilities.reconciliationAvailable ? 'Reported available' : 'Unavailable') : 'Unknown' }}</strong>
        </div>
        <div>
          <span>SoraSwap transfers</span>
          <strong>Unavailable</strong>
        </div>
        <div>
          <span>Sora endpoint</span>
          <strong class="mono">{{ toriiUrl }}</strong>
        </div>
      </div>
    </section>
  </div>
</template>
