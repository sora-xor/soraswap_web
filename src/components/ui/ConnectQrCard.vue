<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import QRCode from 'qrcode';

const props = withDefaults(
  defineProps<{
    value: string;
    label?: string;
    description?: string;
    emptyTitle?: string;
    emptyDescription?: string;
  }>(),
  {
    label: 'Wallet pairing',
    description: 'Scan with Iroha Connect on another device, or open the launch URI directly on this device.',
    emptyTitle: 'Session pending',
    emptyDescription: 'Start a wallet session to generate a scannable handoff.'
  }
);

const qrMarkup = ref('');
const qrError = ref('');

const compactValue = computed(() => {
  const value = props.value?.trim();
  if (!value) return '';
  if (value.length <= 72) return value;
  return `${value.slice(0, 34)}…${value.slice(-24)}`;
});

const protocolLabel = computed(() => {
  const value = props.value?.trim();
  if (!value) return 'Waiting';
  try {
    return new URL(value).protocol.replace(':', '');
  } catch {
    return 'Launch URI';
  }
});

watch(
  () => props.value,
  async (next, _previous, onCleanup) => {
    const value = next?.trim();
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });

    if (!value) {
      qrMarkup.value = '';
      qrError.value = '';
      return;
    }

    try {
      const svg = await QRCode.toString(value, {
        type: 'svg',
        errorCorrectionLevel: 'M',
        margin: 1,
        width: 280,
        color: {
          dark: '#161110',
          light: '#0000'
        }
      });
      if (cancelled) return;
      qrMarkup.value = svg;
      qrError.value = '';
    } catch {
      if (cancelled) return;
      qrMarkup.value = '';
      qrError.value = 'Unable to render QR for this launch URI.';
    }
  },
  { immediate: true }
);
</script>

<template>
  <article class="connect-qr-card" :class="{ 'is-empty': !value }">
    <div class="connect-qr-card__visual">
      <div class="connect-qr-card__halo" aria-hidden="true"></div>
      <div class="connect-qr-card__frame">
        <div v-if="qrMarkup" class="connect-qr-card__svg" v-html="qrMarkup"></div>
        <div v-else class="connect-qr-card__empty">
          <strong>{{ emptyTitle }}</strong>
          <span>{{ emptyDescription }}</span>
        </div>
        <span v-if="qrMarkup" class="connect-qr-card__scanline" aria-hidden="true"></span>
      </div>
    </div>

    <div class="connect-qr-card__copy">
      <p class="eyebrow">{{ label }}</p>
      <strong class="connect-qr-card__title">
        {{ value ? 'Scan to open Iroha Connect' : emptyTitle }}
      </strong>
      <p class="connect-qr-card__description">
        {{ value ? description : emptyDescription }}
      </p>
      <div class="connect-qr-card__meta">
        <span class="tag is-muted">{{ protocolLabel }}</span>
        <strong class="mono">{{ compactValue || '--' }}</strong>
      </div>
      <p v-if="qrError" class="inline-error">{{ qrError }}</p>
    </div>
  </article>
</template>

<style scoped>
.connect-qr-card {
  display: grid;
  grid-template-columns: minmax(220px, 252px) minmax(0, 1fr);
  gap: 20px;
  align-items: center;
  padding: 20px;
  border-radius: 24px;
  border: 1px solid var(--border);
  background:
    radial-gradient(circle at top right, rgba(var(--accent-rgb), 0.1), transparent 42%),
    linear-gradient(180deg, rgba(255, 255, 255, 0.04), transparent 100%),
    color-mix(in srgb, var(--surface-strong) 90%, transparent);
}

.connect-qr-card.is-empty {
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.02), transparent 100%),
    color-mix(in srgb, var(--surface-muted) 90%, transparent);
}

.connect-qr-card__visual {
  position: relative;
  display: grid;
  place-items: center;
}

.connect-qr-card__halo {
  position: absolute;
  inset: 16px;
  border-radius: 28px;
  background: radial-gradient(circle, rgba(var(--accent-rgb), 0.22), transparent 68%);
  filter: blur(18px);
  opacity: 0.88;
}

.connect-qr-card__frame {
  position: relative;
  display: grid;
  place-items: center;
  width: min(100%, 252px);
  aspect-ratio: 1;
  padding: 16px;
  overflow: hidden;
  border-radius: 28px;
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.96), rgba(248, 240, 233, 0.94));
  border: 1px solid rgba(var(--accent-rgb), 0.14);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.76),
    0 24px 48px -34px rgba(var(--lava-glow-rgb), 0.38);
}

.connect-qr-card__svg {
  position: relative;
  z-index: 2;
  width: 100%;
  height: 100%;
}

.connect-qr-card__svg :deep(svg) {
  display: block;
  width: 100%;
  height: 100%;
}

.connect-qr-card__empty {
  position: relative;
  z-index: 2;
  display: grid;
  gap: 8px;
  padding: 18px;
  text-align: center;
  color: #5c4a42;
}

.connect-qr-card__empty strong {
  font-size: 1rem;
}

.connect-qr-card__empty span {
  font-size: 0.88rem;
  line-height: 1.5;
}

.connect-qr-card__scanline {
  position: absolute;
  inset: 10% 10%;
  border-radius: 20px;
  background: linear-gradient(180deg, transparent, rgba(var(--accent-rgb), 0.12), transparent);
  mix-blend-mode: multiply;
  opacity: 0.8;
  pointer-events: none;
  animation: connect-scan 3.1s ease-in-out infinite;
}

.connect-qr-card__copy {
  display: grid;
  gap: 12px;
  min-width: 0;
}

.connect-qr-card__title {
  font-size: 1.06rem;
  line-height: 1.25;
}

.connect-qr-card__description {
  margin: 0;
  color: var(--text-muted);
}

.connect-qr-card__meta {
  display: grid;
  gap: 10px;
}

.connect-qr-card__meta strong {
  overflow-wrap: anywhere;
  font-size: 0.86rem;
  line-height: 1.55;
}

@keyframes connect-scan {
  0% {
    transform: translate3d(0, -58%, 0);
  }
  50% {
    transform: translate3d(0, 62%, 0);
  }
  100% {
    transform: translate3d(0, -58%, 0);
  }
}

@media (max-width: 760px) {
  .connect-qr-card {
    grid-template-columns: 1fr;
  }

  .connect-qr-card__frame {
    width: min(100%, 232px);
  }
}
</style>
