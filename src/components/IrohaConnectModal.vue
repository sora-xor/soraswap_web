<script setup lang="ts">
import QRCode from 'qrcode';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { Icons } from '@/components/ui/Icons';
import { resolveWalletConnectLaunchUri } from '@/services/connect';
import type {
  AppRuntimeConfig,
  ConnectPreview,
  ConnectSessionResponse,
  LiveConnectState
} from '@/types';

interface SakuraPetal {
  id: number;
  left: number;
  size: number;
  duration: number;
  delay: number;
  drift: number;
  rotate: number;
  opacity: string;
}

const props = defineProps<{
  open: boolean;
  connectPreview: ConnectPreview | null;
  connectResponse: ConnectSessionResponse | null;
  connectBusy: boolean;
  connectError: string | null;
  liveConnect: LiveConnectState;
  runtimeConfig: AppRuntimeConfig;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'disconnect'): void;
  (e: 'generate-connect'): void;
  (e: 'show-connected'): void;
}>();

const qrDataUrl = ref('');
const qrError = ref<string | null>(null);
const copyState = ref('');
const sakuraPetals = ref<SakuraPetal[]>([]);

let qrGeneration = 0;
let sakuraPetalId = 0;
let sakuraEmissionTimer: number | undefined;
let sakuraSeedTimers: number[] = [];
let sakuraRemovalTimers: number[] = [];

const approvedAccount = computed(() =>
  props.liveConnect.phase === 'approved' ? props.liveConnect.approvedAccountId : null
);
const readOnly = computed(() => !!approvedAccount.value &&
  (!props.liveConnect.canSignTransactions || !props.liveConnect.canAuthorizeTorii));
const sessionId = computed(() => props.connectPreview?.sid === props.liveConnect.sessionId
  ? props.liveConnect.sessionId : null);
// The preview alone is not a registered wallet link. Only expose the link
// while its own app socket is listening for this exact approval.
const walletPairingUri = computed(() => {
  if (!props.open || props.connectBusy || props.connectError || !sessionId.value ||
      props.liveConnect.phase !== 'awaiting_approval' || props.liveConnect.socketState !== 'open' ||
      props.connectResponse?.sid !== sessionId.value) return '';
  return props.connectResponse.wallet_uri;
});
watch(walletPairingUri, () => { copyState.value = ''; });
const walletLaunchUri = computed(() => walletPairingUri.value
  ? resolveWalletConnectLaunchUri(props.connectPreview, props.connectResponse) : '');
const statusKind = computed<'idle' | 'creating' | 'waiting' | 'connected' | 'failed'>(() => {
  if (props.connectBusy) return 'creating';
  if (approvedAccount.value) return 'connected';
  if (props.connectError || ['error', 'closed', 'rejected'].includes(props.liveConnect.phase)) return 'failed';
  if (walletPairingUri.value) return 'waiting';
  if (sessionId.value) return 'creating';
  return 'idle';
});

const statusText = computed(() => {
  if (statusKind.value === 'creating') return sessionId.value ? 'Opening connection…' : 'Preparing session…';
  if (statusKind.value === 'connected') return readOnly.value ? 'Connected for viewing only' : 'Wallet connected';
  if (statusKind.value === 'failed') {
    if (props.liveConnect.phase === 'rejected') return 'Wallet declined the connection';
    if (props.connectError) return props.connectError;
    if (props.liveConnect.phase === 'closed') return 'Session ended. Try again to get a new code.';
    return props.liveConnect.lastError || 'Connection failed. Try again.';
  }
  if (statusKind.value === 'waiting') return 'Waiting for wallet approval';
  return 'Create a session';
});

const sessionButtonLabel = computed(() => {
  if (props.connectBusy) return 'Preparing session…';
  if (statusKind.value === 'failed') return 'Try again';
  return sessionId.value ? 'Refresh session' : 'Create connect session';
});

watch(
  walletPairingUri,
  async (uri) => {
    const generation = ++qrGeneration;
    qrDataUrl.value = '';
    qrError.value = null;
    if (!uri) return;

    try {
      const dataUrl = await QRCode.toDataURL(uri, {
        errorCorrectionLevel: 'L',
        margin: 4,
        width: 480,
        color: {
          dark: '#111111',
          light: '#ffffff'
        }
      });
      if (generation === qrGeneration) {
        qrDataUrl.value = dataUrl;
      }
    } catch {
      if (generation === qrGeneration) {
        qrError.value = 'Unable to render the IrohaConnect QR code.';
      }
    }
  },
  { immediate: true }
);

watch(
  () => props.open,
  (isOpen) => {
    if (typeof window === 'undefined') return;
    if (isOpen) {
      startSakuraEmission();
    } else {
      stopSakuraEmission();
      copyState.value = '';
    }
  },
  { immediate: true }
);

const copy = async (value: string, label: string) => {
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    copyState.value = `${label} copied`;
    window.setTimeout(() => {
      if (copyState.value === `${label} copied`) {
        copyState.value = '';
      }
    }, 1500);
  } catch {
    copyState.value = `${label} copy failed`;
  }
};

function emitSakuraPetal() {
  if (!props.open) return;

  const id = ++sakuraPetalId;
  const duration = 5200 + Math.random() * 3200;
  sakuraPetals.value = [
    ...sakuraPetals.value.slice(-54),
    {
      id,
      left: Math.random() * 100,
      size: 24 + Math.random() * 18,
      duration,
      delay: Math.random() * 140,
      drift: -90 + Math.random() * 180,
      rotate: Math.random() * 360,
      opacity: String(0.64 + Math.random() * 0.3)
    }
  ];

  const timer = window.setTimeout(() => {
    sakuraPetals.value = sakuraPetals.value.filter((petal) => petal.id !== id);
    sakuraRemovalTimers = sakuraRemovalTimers.filter((activeTimer) => activeTimer !== timer);
  }, duration + 900);
  sakuraRemovalTimers.push(timer);
}

function queueSakuraSeed(delay: number) {
  const timer = window.setTimeout(() => {
    sakuraSeedTimers = sakuraSeedTimers.filter((activeTimer) => activeTimer !== timer);
    emitSakuraPetal();
  }, delay);
  sakuraSeedTimers.push(timer);
}

function startSakuraEmission() {
  stopSakuraEmission();
  for (let index = 0; index < 14; index += 1) {
    queueSakuraSeed(index * 80);
  }
  sakuraEmissionTimer = window.setInterval(emitSakuraPetal, 360);
}

function stopSakuraEmission() {
  if (sakuraEmissionTimer !== undefined) {
    window.clearInterval(sakuraEmissionTimer);
    sakuraEmissionTimer = undefined;
  }
  for (const timer of sakuraSeedTimers) {
    window.clearTimeout(timer);
  }
  sakuraSeedTimers = [];
}

onBeforeUnmount(() => {
  stopSakuraEmission();
  for (const timer of sakuraRemovalTimers) {
    window.clearTimeout(timer);
  }
});
</script>

<template>
  <Teleport to="body">
    <div v-if="open || sakuraPetals.length > 0" class="connect-modal-layer">
      <div v-if="open" class="connect-modal-backdrop" @click="emit('close')"></div>
      <div v-if="sakuraPetals.length > 0" class="connect-sakura-field" aria-hidden="true">
        <svg
          v-for="petal in sakuraPetals"
          :key="petal.id"
          class="connect-sakura-petal"
          viewBox="-12 -16 24 34"
          :style="{
            '--petal-left': `${petal.left}%`,
            '--petal-size': `${petal.size}px`,
            '--petal-duration': `${petal.duration}ms`,
            '--petal-delay': `${petal.delay}ms`,
            '--petal-drift': `${petal.drift}px`,
            '--petal-rotate': `${petal.rotate}deg`,
            '--petal-opacity': petal.opacity
          }"
        >
          <path
            d="M0-10.7C2.1-14.2 6.3-13.1 7.7-7.6C10.2-1.1 6.8 5.8 2.4 13.2C1 15.3 .3 16.4 0 16.8C-.7 15.9-2.4 14-4.1 11.9C-9.1 5.5-10.6-.5-7.4-7.9C-6.1-12.7-2.2-14.1 0-10.7Z"
          />
        </svg>
      </div>

      <Transition name="connect-modal-pop">
        <section
          v-if="open"
          class="connect-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="connect-modal-title"
        >
          <header class="connect-modal-header">
            <div class="connect-brand-lockup">
              <span class="connect-logo-badge" aria-hidden="true">
                <component :is="Icons.Wallet" :size="34" />
              </span>
              <div class="connect-title-stack">
                <p class="eyebrow">TAIRA wallet pairing</p>
                <h2 id="connect-modal-title">IROHA CONNECT</h2>
              </div>
            </div>
            <button class="connect-modal-close" type="button" aria-label="Close connect wallet" @click="emit('close')">
              <component :is="Icons.X" :size="18" />
            </button>
          </header>

          <div class="connect-modal-body">
            <div v-if="connectError || liveConnect.lastError || qrError || copyState" class="connect-modal-notices">
              <div v-if="copyState" class="notice is-success">{{ copyState }}</div>
              <div v-if="connectError" class="notice is-danger">{{ connectError }}</div>
              <div v-if="liveConnect.lastError" class="notice is-danger">{{ liveConnect.lastError }}</div>
              <div v-if="qrError" class="notice is-danger">{{ qrError }}</div>
            </div>

            <div v-if="walletPairingUri" class="connect-qr-stack">
              <div class="connect-qr-stage">
                <div class="connect-qr-surface">
                  <img
                    v-if="qrDataUrl"
                    :src="qrDataUrl"
                    alt="IrohaConnect wallet QR"
                    class="connect-qr-image"
                  />
                  <div v-else class="connect-qr-placeholder">
                    Rendering QR
                  </div>
                </div>
              </div>
              <div class="connect-session-actions">
                <a
                  class="button"
                  v-if="walletLaunchUri"
                  :href="walletLaunchUri"
                >
                  <component :is="Icons.External" :size="16" />
                  Open Fearless
                </a>
                <button class="button is-soft" type="button" @click="copy(walletPairingUri, 'Pairing link')">
                  <component :is="Icons.Copy" :size="16" />
                  Copy pairing link
                </button>
              </div>
            </div>

            <div class="connect-session-grid">
              <div class="connect-session-cell connect-status-cell" :data-state="statusKind">
                <span>Wallet status</span>
                <strong>{{ statusText }}</strong>
              </div>
              <div class="connect-session-cell">
                <span>Endpoint</span>
                <strong class="mono">{{ runtimeConfig.toriiUrl }}</strong>
              </div>
              <div v-if="sessionId" class="connect-session-cell">
                <span>Session</span>
                <strong class="mono">{{ sessionId }}</strong>
              </div>
              <div class="connect-session-cell">
                <span>App public key</span>
                <strong class="mono">{{ connectPreview?.publicKeyHex || '--' }}</strong>
              </div>
              <button v-if="!approvedAccount || liveConnect.canRetryWithApproval" class="button is-ghost" type="button"
                :disabled="connectBusy || liveConnect.pendingRequest" @click="emit('generate-connect')">
                <component :is="Icons.Refresh" :size="16" />
                {{ approvedAccount ? 'Reconnect to sign' : sessionButtonLabel }}
              </button>
            </div>

            <div class="connect-account-panel">
              <span>Connected account</span>
              <button v-if="approvedAccount" type="button" class="button is-ghost" @click="emit('disconnect')">Disconnect</button>
              <p v-if="liveConnect.transactionSigningBlocker">{{ liveConnect.transactionSigningBlocker }}</p>
              <p v-else-if="readOnly && !liveConnect.lastError">Approve Torii requests and transaction signing to trade.</p>
              <strong class="mono">{{ approvedAccount || 'No wallet connected' }}</strong>
              <div class="connect-account-actions">
                <button
                  class="button is-soft"
                  type="button"
                  :disabled="!liveConnect.approvedAccountId"
                  @click="emit('show-connected')"
                >
                  View in Wallet
                </button>
              </div>
            </div>
          </div>
        </section>
      </Transition>
    </div>
  </Teleport>
</template>
