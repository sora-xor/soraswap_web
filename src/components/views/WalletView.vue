<script setup lang="ts">
import { computed } from 'vue';
import { Icons } from '@/components/ui/Icons';
import { formatRelativeTime, formatTimestamp, shorten } from '@/services/format';
import type { ViewType, WatchAccountState } from '@/types';

const props = defineProps<{
  accountState: WatchAccountState;
}>();

const emit = defineEmits<{
  (e: 'navigate', view: ViewType): void;
  (e: 'open-connect'): void;
}>();

const successfulTransactions = computed(
  () => props.accountState.transactions.filter((item) => item.result_ok).length
);

</script>

<template>
  <div class="view-frame stack">
    <section class="panel is-hero">
      <p class="eyebrow">Wallet</p>
      <h2 class="panel-title">
        {{ accountState.accountId ? 'Direct account mirror' : 'Watch an account on Torii' }}
      </h2>
      <p class="panel-subtitle">
        No middleware. Balances and authored transaction history come straight from Sora Nexus account routes.
      </p>

      <div class="metric-grid">
        <article class="metric-card">
          <span class="metric-label">Tracked account</span>
          <strong class="metric-value mono">
            {{ accountState.accountId ? shorten(accountState.accountId, 16, 12) : 'Not set' }}
          </strong>
        </article>
        <article class="metric-card">
          <span class="metric-label">Assets loaded</span>
          <strong class="metric-value">{{ accountState.assets.length }}</strong>
        </article>
        <article class="metric-card">
          <span class="metric-label">Successful txs</span>
          <strong class="metric-value">{{ successfulTransactions }}</strong>
        </article>
        <article class="metric-card">
          <span class="metric-label">Last refresh</span>
          <strong class="metric-value">{{ formatRelativeTime(accountState.lastLoadedAt) }}</strong>
        </article>
      </div>

      <div class="action-row">
        <button class="button" type="button" @click="emit('open-connect')">
          <component :is="Icons.Wallet" :size="16" />
          Connect wallet
        </button>
        <button class="button is-ghost" type="button" @click="emit('navigate', 'swap')">
          <component :is="Icons.Swap" :size="16" />
          Spot surface
        </button>
        <button class="button is-ghost" type="button" @click="emit('navigate', 'defi')">
          <component :is="Icons.DeFi" :size="16" />
          Protocol modules
        </button>
      </div>
    </section>

    <div v-if="accountState.error" class="notice is-danger">
      {{ accountState.error }}
    </div>

      <section v-if="!accountState.accountId" class="panel empty-state">
        <p class="eyebrow">Read mode</p>
        <h3 class="panel-title">Connect a wallet or choose a read-only watch account</h3>
        <p class="panel-subtitle">
          Connect approval authorizes contract calls. A watch account only loads public balances and activity and can be set in More.
        </p>
        <div class="action-row">
          <button class="button" type="button" @click="emit('open-connect')">
            Connect wallet
          </button>
          <button class="button is-ghost" type="button" @click="emit('navigate', 'more')">
            Set watch account
          </button>
        </div>
      </section>

    <div v-else class="split-grid">
      <section class="panel">
        <div class="section-head">
          <div>
            <p class="eyebrow">Balances</p>
            <h3 class="panel-title">Account assets</h3>
          </div>
        </div>

        <div v-if="accountState.loading" class="notice">Loading account assets from Torii…</div>
        <div v-else-if="accountState.assets.length === 0" class="notice is-warn">
          No assets were returned for this account.
        </div>
        <div v-else class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>Asset</th>
                <th>Quantity</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="asset in accountState.assets" :key="asset.asset + '/' + asset.scope">
                <td>
                  <div class="stack stack--tight">
                    <strong>{{ asset.asset_alias || asset.asset_name || asset.asset }}</strong>
                    <span class="mono">{{ shorten(asset.asset, 16, 12) }}</span>
                  </div>
                </td>
                <td class="mono">{{ asset.quantity }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section class="panel">
        <div class="section-head">
          <div>
            <p class="eyebrow">History</p>
            <h3 class="panel-title">Authored transactions</h3>
          </div>
        </div>

        <div v-if="accountState.loading" class="notice">Loading authored transactions from Torii…</div>
        <div v-else-if="accountState.transactions.length === 0" class="notice is-warn">
          No transactions were returned for this account.
        </div>
        <div v-else class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>Hash</th>
                <th>Status</th>
                <th>Time</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="transaction in accountState.transactions" :key="transaction.entrypoint_hash">
                <td class="mono">{{ shorten(transaction.entrypoint_hash, 14, 10) }}</td>
                <td>
                  <span class="tag" :class="{ 'is-success': transaction.result_ok === true, 'is-danger': transaction.result_ok === false }">
                    {{ transaction.result_ok == null ? 'unknown' : transaction.result_ok ? 'ok' : 'failed' }}
                  </span>
                </td>
                <td :title="formatTimestamp(transaction.timestamp_ms)">
                  {{ formatRelativeTime(transaction.timestamp_ms) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  </div>
</template>
