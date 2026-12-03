<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { SORASWAP_DATASPACE_ALIAS, SORASWAP_DATASPACE_ID } from '@/services/env';
import { getRegistrySourceLabel } from '@/services/registry';
import type {
  AppRuntimeConfig,
  ConnectPreview,
  LiveConnectState,
  RuntimePresetId,
  RuntimeSnapshot,
  ThemeMode
} from '@/types';

const props = defineProps<{
  runtime: RuntimeSnapshot | null;
  runtimeError: string | null;
  watchAccountId: string | null;
  approvedSigningPublicKeyHex: string;
  connectPreview: ConnectPreview | null;
  connectBusy: boolean;
  connectError: string | null;
  liveConnect: LiveConnectState;
  theme: ThemeMode;
  runtimeConfig: AppRuntimeConfig;
  runtimePresetLabel: string;
  writeGateReason: string;
  registryManifestTotal: number;
  registryConfiguredRoleTotal: number;
  registryMissingContractKeys: string[];
  registryStatus: 'ready' | 'unavailable';
  registryNetworkId: string | null;
  registryNetworkMatches: boolean;
}>();

const emit = defineEmits<{
  (e: 'generate-connect'): void;
  (e: 'set-account', value: string): void;
  (e: 'clear-account'): void;
  (e: 'set-theme', value: ThemeMode): void;
  (e: 'refresh-runtime'): void;
  (e: 'save-runtime-config', value: Partial<AppRuntimeConfig>): void;
  (e: 'apply-runtime-preset', value: RuntimePresetId): void;
  (e: 'reset-runtime-config'): void;
}>();

const accountInput = ref(props.watchAccountId || '');
const toriiUrlInput = ref(props.runtimeConfig.toriiUrl);
const appNameInput = ref(props.runtimeConfig.connectAppName);
const appUrlInput = ref(props.runtimeConfig.connectAppUrl);
const refreshMsInput = ref(String(props.runtimeConfig.refreshMs));
const copyState = ref('');

watch(
  () => props.watchAccountId,
  (next) => {
    accountInput.value = next || '';
  }
);

watch(
  () => props.runtimeConfig,
  (next) => {
    toriiUrlInput.value = next.toriiUrl;
    appNameInput.value = next.connectAppName;
    appUrlInput.value = next.connectAppUrl;
    refreshMsInput.value = String(next.refreshMs);
  },
  { deep: true }
);

const registrySourceLabel = getRegistrySourceLabel();
const endpointCheckedAtLabel = computed(() =>
  props.runtime?.lastUpdatedAt ? new Date(props.runtime.lastUpdatedAt).toLocaleTimeString() : '--'
);

const copy = async (value: string, label: string) => {
  try {
    await navigator.clipboard.writeText(value);
    copyState.value = `${label} copied`;
    window.setTimeout(() => {
      if (copyState.value === `${label} copied`) copyState.value = '';
    }, 1500);
  } catch {
    copyState.value = `${label} copy failed`;
  }
};

const saveRuntimeConfig = () => {
  const refreshMs = Number.parseInt(refreshMsInput.value, 10);
  emit('save-runtime-config', {
    toriiUrl: toriiUrlInput.value,
    connectAppName: appNameInput.value,
    connectAppUrl: appUrlInput.value,
    refreshMs: Number.isFinite(refreshMs) ? refreshMs : props.runtimeConfig.refreshMs
  });
};

</script>

<template>
  <div class="view-frame stack">
    <section class="panel is-hero">
      <p class="eyebrow">More</p>
      <h2 class="panel-title">Connect, diagnostics, and runtime controls</h2>
      <p class="panel-subtitle">
        This app supports Iroha Connect approval and detached signing, direct watch mode, and runtime-editable Torii reads. Writes require the selected endpoint to match this bundle's deployment registry exactly.
      </p>
      <div class="action-row">
        <button class="button" type="button" :disabled="connectBusy" @click="emit('generate-connect')">
          {{ connectBusy ? 'Creating session…' : 'Create Iroha Connect session' }}
        </button>
        <button class="button is-ghost" type="button" @click="emit('refresh-runtime')">Refresh runtime</button>
      </div>
    </section>

    <div v-if="copyState" class="notice is-success">{{ copyState }}</div>
    <div v-if="connectError" class="notice is-danger">{{ connectError }}</div>
    <div v-if="runtimeError" class="notice is-danger">{{ runtimeError }}</div>
    <div v-if="liveConnect.lastError" class="notice is-danger">{{ liveConnect.lastError }}</div>
    <div class="notice is-warn">{{ writeGateReason }}</div>
    <div v-if="liveConnect.phase === 'approved' && liveConnect.approvedAccountId" class="notice is-success">
      Wallet approval received for {{ liveConnect.approvedAccountId }}.
    </div>

    <div class="split-grid">
      <section class="panel">
        <p class="eyebrow">Endpoint</p>
        <h3 class="panel-title">Runtime Torii target</h3>
        <p class="panel-subtitle">
          Current preset: {{ runtimePresetLabel }}. Changing any of these values resets the active Connect session and refreshes endpoint health.
        </p>
        <div class="form-grid">
          <label class="field">
            <span>Torii URL</span>
            <input v-model="toriiUrlInput" class="input mono" placeholder="https://taira.sora.org" />
          </label>
          <label class="field">
            <span>Refresh ms</span>
            <input v-model="refreshMsInput" class="input" inputmode="numeric" />
          </label>
          <label class="field">
            <span>Connect app name</span>
            <input v-model="appNameInput" class="input" placeholder="SoraSwap" />
          </label>
          <label class="field">
            <span>Connect app url</span>
            <input v-model="appUrlInput" class="input mono" placeholder="https://ipfs-gateway.example/ipfs/..." />
          </label>
        </div>
        <div class="action-row">
          <button class="button" type="button" @click="saveRuntimeConfig">Save runtime config</button>
          <button class="button is-ghost" type="button" @click="emit('apply-runtime-preset', 'taira')">Use TAIRA</button>
          <button class="button is-ghost" type="button" @click="emit('apply-runtime-preset', 'local')">Use local</button>
          <button class="button is-ghost" type="button" @click="emit('reset-runtime-config')">Reset defaults</button>
        </div>
      </section>

      <section class="panel">
        <p class="eyebrow">Watch mode</p>
        <h3 class="panel-title">Read any account directly</h3>
        <p class="panel-subtitle">A watched account is read-only and never becomes the mutation identity without a separate wallet approval.</p>
        <label class="field">
          <span>Read-only account ID</span>
          <input
            v-model="accountInput"
            class="input mono"
            placeholder="i105..."
          />
        </label>
        <div class="action-row">
          <button class="button" type="button" @click="emit('set-account', accountInput)">
            Save watch account
          </button>
          <button class="button is-ghost" type="button" @click="emit('clear-account')">
            Clear
          </button>
        </div>
        <div class="summary-list">
          <div>
            <span>Watched account</span>
            <strong class="mono">{{ watchAccountId || '--' }}</strong>
          </div>
          <div>
            <span>Authority</span>
            <strong>Reads only</strong>
          </div>
        </div>
      </section>
    </div>

    <div class="split-grid">
      <section class="panel">
        <p class="eyebrow">Display</p>
        <h3 class="panel-title">Theme and deployment metadata</h3>
        <div class="summary-list">
          <div>
            <span>Theme</span>
            <strong>{{ theme === 'night' ? 'Dark' : 'Light' }}</strong>
          </div>
          <div>
            <span>App name</span>
            <strong>{{ runtimeConfig.connectAppName }}</strong>
          </div>
          <div>
            <span>App URL</span>
            <strong class="mono">{{ runtimeConfig.connectAppUrl || '--' }}</strong>
          </div>
        </div>
        <div class="action-row">
          <button class="button is-ghost" type="button" @click="emit('set-theme', 'night')">Dark</button>
          <button class="button is-ghost" type="button" @click="emit('set-theme', 'paper')">Light</button>
        </div>
      </section>

      <section class="panel">
        <p class="eyebrow">Runtime</p>
        <h3 class="panel-title">Current endpoint diagnostics</h3>
        <div class="summary-list">
          <div>
            <span>Torii URL</span>
            <strong class="mono">{{ runtimeConfig.toriiUrl }}</strong>
          </div>
          <div>
            <span>SoraSwap dataspace alias</span>
            <strong class="mono">{{ SORASWAP_DATASPACE_ALIAS }}</strong>
          </div>
          <div>
            <span>SoraSwap numeric dataspace id</span>
            <strong class="mono">{{ SORASWAP_DATASPACE_ID }}</strong>
          </div>
          <div>
            <span>Endpoint health</span>
            <strong>{{ runtime?.endpoint ? 'healthy and ready' : 'unknown' }}</strong>
          </div>
          <div>
            <span>Probe latency</span>
            <strong>{{ runtime?.endpoint ? `${runtime.endpoint.latencyMs} ms` : '--' }}</strong>
          </div>
          <div>
            <span>Endpoint NetworkId</span>
            <strong class="mono">{{ runtime?.endpoint?.networkId || '--' }}</strong>
          </div>
          <div>
            <span>Last health check</span>
            <strong>{{ endpointCheckedAtLabel }}</strong>
          </div>
          <div>
            <span>Connect phase</span>
            <strong>{{ liveConnect.phase }}</strong>
          </div>
        </div>
      </section>
    </div>

    <section class="panel" v-if="connectPreview">
      <p class="eyebrow">Connect session</p>
      <h3 class="panel-title">Wallet pairing bootstrap and app channel</h3>
      <div class="summary-list">
        <div>
          <span>SID</span>
          <strong class="mono">{{ connectPreview.sid }}</strong>
        </div>
        <div>
          <span>WebSocket</span>
          <strong class="mono">{{ connectPreview.wsUrl }}</strong>
        </div>
        <div>
          <span>Transport phase</span>
          <strong>{{ liveConnect.phase }}</strong>
        </div>
        <div>
          <span>Socket</span>
          <strong>{{ liveConnect.socketState }}</strong>
        </div>
      </div>
      <div class="action-row">
        <button class="button is-ghost" type="button" @click="copy(connectPreview.sid, 'SID')">Copy SID</button>
      </div>
    </section>

    <section class="panel" v-if="connectPreview || liveConnect.phase === 'approved'">
      <p class="eyebrow">Connect approval</p>
      <h3 class="panel-title">Mutation identity and request state</h3>
      <div class="summary-list">
        <div>
          <span>Approved mutation account</span>
          <strong class="mono">{{ liveConnect.approvedAccountId || '--' }}</strong>
        </div>
        <div>
          <span>Approved signing key</span>
          <strong class="mono">{{ approvedSigningPublicKeyHex || '--' }}</strong>
        </div>
        <div>
          <span>Pending sign request</span>
          <strong>{{ liveConnect.pendingRequest ? 'yes' : 'no' }}</strong>
        </div>
      </div>
    </section>

    <section class="panel">
      <p class="eyebrow">Registry</p>
      <h3 class="panel-title">SoraSwap deployment manifest coverage</h3>
      <div class="summary-list">
        <div>
          <span>Manifest source</span>
          <strong>{{ registrySourceLabel }}</strong>
        </div>
        <div>
          <span>Registry status</span>
          <strong :class="registryStatus === 'ready' ? 'text-success' : 'text-danger'">
            {{ registryStatus }}
          </strong>
        </div>
        <div>
          <span>Registry network</span>
          <strong class="mono">{{ registryNetworkId || '--' }}</strong>
        </div>
        <div>
          <span>Live endpoint match</span>
          <strong :class="registryNetworkMatches ? 'text-success' : 'text-danger'">
            {{ registryNetworkMatches ? 'yes' : 'no' }}
          </strong>
        </div>
        <div>
          <span>Deploy-address-backed contracts</span>
          <strong>{{ registryManifestTotal }}</strong>
        </div>
        <div>
          <span>Product roles configured</span>
          <strong>{{ registryConfiguredRoleTotal }}</strong>
        </div>
      </div>
      <p class="panel-subtitle">
        Runtime code and ABI hashes are verified against these manifests on every unsigned write draft, before signing.
      </p>
      <div v-if="registryMissingContractKeys.length" class="code-block mono">
        {{ registryMissingContractKeys.join('\n') }}
      </div>
    </section>
  </div>
</template>
