<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import ExecutionInspector from '@/components/ExecutionInspector.vue';
import { BRIDGE_DOMAINS } from '@/services/bridge';
import { formatTimestamp, shorten } from '@/services/format';
import { toriiClient } from '@/services/torii';
import type {
  SccpCapabilities,
  SccpRecentMessages,
  SccpRegistry
} from '@iroha/iroha-js/sccp';

const props = defineProps<{
  toriiUrl: string;
}>();

const capabilities = ref<SccpCapabilities | null>(null);
const registry = ref<SccpRegistry | null>(null);
const recentMessages = ref<SccpRecentMessages | null>(null);
const loading = ref(false);
const errors = ref<string[]>([]);
const loadedAt = ref<number | null>(null);
let requestGeneration = 0;

const labelNetwork = (network: string) =>
  network
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');

const routeRows = computed(() =>
  (registry.value?.lanes || []).flatMap((lane) =>
    lane.routes.map((route) => ({
      key: `${lane.lane_id.source.network}:${lane.lane_id.target.network}:${route.route_id}:${route.asset_key}:${route.revision}`,
      source: labelNetwork(lane.lane_id.source.network),
      target: labelNetwork(lane.lane_id.target.network),
      routeId: route.route_id,
      assetKey: route.asset_key,
      revision: route.revision,
      activation: route.activation.activation
    }))
  )
);

const activeRouteCount = computed(
  () =>
    routeRows.value.filter(
      (route) => route.activation === 'bidirectional' || route.activation === 'inbound_only'
    ).length
);

const inspectorSummary = computed(() => [
  { label: 'Torii endpoint', value: props.toriiUrl, mono: true },
  { label: 'SCCP version', value: capabilities.value ? `V${capabilities.value.version}` : '--' },
  { label: 'Registry revision', value: capabilities.value?.registry_revision || '--', mono: true },
  { label: 'Last refresh', value: formatTimestamp(loadedAt.value) }
]);

const inspectorEntries = computed(() => [
  {
    label: 'SCCP capabilities',
    value: capabilities.value ? JSON.stringify(capabilities.value, null, 2) : ''
  },
  {
    label: 'SCCP registry',
    value: registry.value ? JSON.stringify(registry.value, null, 2) : ''
  },
  {
    label: 'Recent SCCP messages',
    value: recentMessages.value ? JSON.stringify(recentMessages.value, null, 2) : ''
  }
]);

const refreshCapabilities = async () => {
  const generation = ++requestGeneration;
  loading.value = true;
  errors.value = [];

  const [nextCapabilities, nextRegistry, nextMessages] = await Promise.allSettled([
    toriiClient.fetchSccpCapabilities(props.toriiUrl),
    toriiClient.fetchSccpRegistry(props.toriiUrl),
    toriiClient.fetchSccpRecentMessages(props.toriiUrl, 12)
  ]);

  if (generation !== requestGeneration) return;

  capabilities.value = nextCapabilities.status === 'fulfilled' ? nextCapabilities.value : null;
  registry.value = nextRegistry.status === 'fulfilled' ? nextRegistry.value : null;
  recentMessages.value = nextMessages.status === 'fulfilled' ? nextMessages.value : null;
  errors.value = [nextCapabilities, nextRegistry, nextMessages]
    .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
    .map((result) =>
      result.reason instanceof Error ? result.reason.message : String(result.reason)
    );
  loadedAt.value = Date.now();
  loading.value = false;
};

watch(
  () => props.toriiUrl,
  () => {
    capabilities.value = null;
    registry.value = null;
    recentMessages.value = null;
    loadedAt.value = null;
    void refreshCapabilities();
  },
  { immediate: true }
);

onBeforeUnmount(() => {
  requestGeneration += 1;
});
</script>

<template>
  <div class="view-frame stack">
    <section class="panel is-hero">
      <p class="eyebrow">Crosschain</p>
      <h2 class="panel-title">SCCP capability explorer</h2>
      <p class="panel-subtitle">
        Inspect the exact routes and recent transfer messages published by Torii. Crosschain
        execution is intentionally unavailable until Nexus exposes a complete, user-verifiable
        bridge flow.
      </p>

      <div class="metric-grid">
        <article class="metric-card">
          <span class="metric-label">Protocol</span>
          <strong class="metric-value">SCCP V1</strong>
        </article>
        <article class="metric-card">
          <span class="metric-label">Closed domains</span>
          <strong class="metric-value">{{ BRIDGE_DOMAINS.length }}</strong>
        </article>
        <article class="metric-card">
          <span class="metric-label">Published routes</span>
          <strong class="metric-value">{{ routeRows.length }}</strong>
        </article>
        <article class="metric-card">
          <span class="metric-label">Executable here</span>
          <strong class="metric-value">No</strong>
        </article>
      </div>

      <div class="notice">
        This surface is read-only. A Torii proof-submit endpoint appearing in capability discovery
        does not make it a supported SoraSwap product flow.
      </div>

      <div class="action-row">
        <button class="button is-ghost" type="button" :disabled="loading" @click="refreshCapabilities">
          {{ loading ? 'Refreshing capabilities...' : 'Refresh live capabilities' }}
        </button>
      </div>
    </section>

    <p v-if="errors.length" class="inline-error">
      {{ errors.join(' ') }}
    </p>

    <div class="split-grid">
      <section class="panel">
        <p class="eyebrow">Protocol scope</p>
        <h3 class="panel-title">First-release domain inventory</h3>
        <p class="panel-subtitle">
          SCCP V1 accepts only these domain identifiers. Reserved domain 4 and retired chain
          aliases are not presented as compatible routes.
        </p>

        <div class="market-list">
          <article
            v-for="domain in BRIDGE_DOMAINS"
            :key="domain.id"
            class="market-list__item is-active"
          >
            <div>
              <span class="market-list__pair">{{ domain.label }}</span>
              <span class="market-list__route">{{ domain.family }} family</span>
            </div>
            <div class="market-list__stats">
              <strong>{{ domain.shortLabel }}</strong>
              <span>Domain {{ domain.id }} · {{ domain.direction }}</span>
            </div>
          </article>
        </div>
      </section>

      <section class="panel">
        <p class="eyebrow">Live discovery</p>
        <h3 class="panel-title">Torii capability contract</h3>
        <p class="panel-subtitle">
          The selected endpoint is the source of truth for route availability. SoraSwap does not
          infer a bridge from a static chain list.
        </p>

        <div class="summary-list summary-list--dense">
          <div>
            <span>Endpoint</span>
            <strong class="mono">{{ toriiUrl }}</strong>
          </div>
          <div>
            <span>Registry revision</span>
            <strong class="mono">{{ capabilities?.registry_revision || '--' }}</strong>
          </div>
          <div>
            <span>Registry path</span>
            <strong class="mono">{{ capabilities?.registry_path || '/v1/sccp/registry' }}</strong>
          </div>
          <div>
            <span>Message bundle path</span>
            <strong class="mono">{{ capabilities?.message_bundle_path || '--' }}</strong>
          </div>
          <div>
            <span>Active routes</span>
            <strong>{{ activeRouteCount }}</strong>
          </div>
          <div>
            <span>Recent messages</span>
            <strong>{{ recentMessages?.items.length || 0 }}</strong>
          </div>
        </div>
      </section>
    </div>

    <section class="panel">
      <p class="eyebrow">Governed routes</p>
      <h3 class="panel-title">Routes published by the selected Torii</h3>
      <p class="panel-subtitle">
        Activation is displayed exactly as the SCCP registry reports it. This list is evidence of
        protocol configuration, not an execution affordance.
      </p>

      <div v-if="routeRows.length" class="market-list">
        <article v-for="route in routeRows" :key="route.key" class="market-list__item is-active">
          <div>
            <span class="market-list__pair">{{ route.source }} → {{ route.target }}</span>
            <span class="market-list__route">
              {{ route.routeId }} · {{ route.assetKey }} · revision {{ route.revision }}
            </span>
          </div>
          <div class="market-list__stats">
            <strong>{{ route.activation }}</strong>
            <span>Registry governed</span>
          </div>
        </article>
      </div>
      <p v-else class="panel-subtitle">
        {{ loading ? 'Loading the live route registry...' : 'No governed SCCP routes were published by this endpoint.' }}
      </p>
    </section>

    <section class="panel">
      <p class="eyebrow">Recent transfers</p>
      <h3 class="panel-title">Committed SCCP messages</h3>
      <p class="panel-subtitle">
        Newest-first transfer metadata comes directly from Torii. Message inspection remains
        read-only in this release.
      </p>

      <div v-if="recentMessages?.items.length" class="market-list">
        <article
          v-for="message in recentMessages.items"
          :key="message.message_id_hex"
          class="market-list__item is-active"
        >
          <div>
            <span class="market-list__pair">
              {{ labelNetwork(message.source_profile) }} → {{ labelNetwork(message.target_profile) }}
            </span>
            <span class="market-list__route">
              {{ message.route_id || 'Unlabelled route' }} · block {{ message.height }}
            </span>
            <strong class="mono">{{ shorten(message.message_id_hex, 18, 10) }}</strong>
          </div>
          <div class="market-list__stats">
            <strong class="mono">{{ message.amount }}</strong>
            <span>{{ message.asset_id || 'Asset id unavailable' }}</span>
          </div>
        </article>
      </div>
      <p v-else class="panel-subtitle">
        {{ loading ? 'Loading recent SCCP messages...' : 'No recent SCCP transfers were reported by this endpoint.' }}
      </p>
    </section>

    <ExecutionInspector
      eyebrow="Capability inspector"
      title="Raw SCCP discovery payloads"
      subtitle="The normalized capability, registry, and recent-message payloads remain visible for verification."
      :summary="inspectorSummary"
      :entries="inspectorEntries"
      empty-copy="Refresh a reachable Torii endpoint to inspect its SCCP discovery payloads."
    />
  </div>
</template>
