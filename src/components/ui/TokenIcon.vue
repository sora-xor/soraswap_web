<script lang="ts">
const colors: Record<string, string> = {
  XOR: '#ee2233',
  USDT: '#26a17b',
  USDC: '#2775ca',
  N3X: '#7056da',
  KUSD: '#147c93',
  SORA: '#c43971',
  VAL: '#b65b16'
};

export const tokenColor = (symbol: string) => colors[symbol] || '#58647b';
</script>

<script setup lang="ts">
defineProps<{ symbol: string }>();
</script>

<template>
  <svg class="token-icon" viewBox="0 0 28 28" width="28" height="28" fill="white" aria-hidden="true" focusable="false">
    <circle cx="14" cy="14" r="14" :fill="tokenColor(symbol)" />
    <path v-if="symbol === 'XOR'"
      d="M5.45 7h17.1v2.3h-7.4v2.4h7.4V14h-7.4L24 27.2l-1.9 1.3L14 16.4 5.9 28.5 4 27.2 12.85 14h-7.4v-2.3h7.4V9.3h-7.4Z" />
    <g v-else-if="symbol === 'USDT'">
      <path d="M6.8 6h14.4v3.4h-5.4v5.1h-3.6V9.4H6.8Zm5.4 9.3h3.6v7.5h-3.6Z" />
      <path fill-rule="evenodd"
        d="M14 11.2a10.5 2.45 0 1 1 0 4.9 10.5 2.45 0 1 1 0-4.9Zm0 .45a9.4 1.7 0 1 0 0 3.4 9.4 1.7 0 1 0 0-3.4Z" />
    </g>
    <g v-else-if="symbol === 'USDC'" fill="none" stroke="white" stroke-width="1.9" stroke-linecap="round">
      <path d="M10.3 4.7a10 10 0 0 0 0 18.6M17.7 4.7a10 10 0 0 1 0 18.6" />
      <path d="M17.5 11.2c-.9-3.4-7-3-7 .2 0 3.6 7.2 1.3 7.2 5.2 0 3.2-6.8 3.7-7.6-.2M14 7v2m0 10v2" />
    </g>
    <text v-else x="14" y="19.5" font-size="15" font-weight="700" text-anchor="middle">{{ symbol.slice(0, 1) }}</text>
  </svg>
</template>

<style scoped>
.token-icon {
  flex: none;
  border-radius: 50%;
  overflow: hidden;
}
</style>
