<script setup lang="ts">
import { onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { fetchBridgeSnapshot } from '@/services/bridge';
import { createLatestRequestGate } from '@/services/latestRequest';

const props = defineProps<{ toriiUrl: string }>();
const direction = ref<'inbound' | 'outbound'>('outbound');
const snapshot = shallowRef<Awaited<ReturnType<typeof fetchBridgeSnapshot>> | null>(null);
const busy = ref(false);
const error = ref('');
const requests = createLatestRequestGate();

const refresh = async () => {
  const request = requests.begin();
  snapshot.value = null;
  busy.value = true;
  error.value = '';
  try {
    const result = await fetchBridgeSnapshot(props.toriiUrl, direction.value, request.signal);
    if (request.isCurrent()) snapshot.value = result;
  } catch (caught) {
    if (request.isCurrent()) error.value = caught instanceof Error ? caught.message : String(caught);
  } finally {
    if (request.isCurrent()) busy.value = false;
  }
};

watch([() => props.toriiUrl, direction], refresh, { immediate: true });
onBeforeUnmount(() => requests.invalidate());
</script>

<template>
  <div class="view-frame stack">
    <section class="panel is-hero">
      <p class="eyebrow">Crosschain</p>
      <h2 class="panel-title">Transfer routes</h2>
      <p class="panel-subtitle">
        View XOR routes and transfer activity reported by Torii. Sending funds requires a deployed SoraSwap settlement adapter.
      </p>
      <div v-if="snapshot" class="metric-grid">
        <article class="metric-card">
          <span class="metric-label">Committed height</span>
          <strong class="metric-value">{{ snapshot.capabilities.committed_height }}</strong>
        </article>
        <article class="metric-card">
          <span class="metric-label">Registered routes</span>
          <strong class="metric-value">{{ snapshot.routes.length }}</strong>
        </article>
      </div>
      <div v-if="snapshot" class="summary-list">
        <div v-for="route in snapshot.routes" :key="route.route_id">
          <span>{{ route.route_id }}</span>
          <strong class="mono">{{ route.escrow }}</strong>
        </div>
      </div>
      <button class="button" type="button" :disabled="busy" @click="refresh">
        {{ busy ? 'Loading routes…' : 'Refresh routes' }}
      </button>
    </section>
    <p v-if="error" class="notice is-danger" role="alert">{{ error }}</p>
    <section class="panel">
      <h3 class="panel-title">Recent transfers</h3>
      <label class="field">
        <span>Direction</span>
        <select v-model="direction" class="input">
          <option value="outbound">From Sora</option>
          <option value="inbound">To Sora</option>
        </select>
      </label>
      <div v-if="snapshot?.messages.length" class="summary-list">
        <div v-for="message in snapshot.messages" :key="message.detail.message_id">
          <span class="mono">{{ message.detail.message_id }}</span>
          <strong>{{ message.detail.record.status.status }}</strong>
        </div>
      </div>
      <p v-else-if="snapshot" class="panel-subtitle">Torii returned no recent transfers in this direction.</p>
    </section>
  </div>
</template>
