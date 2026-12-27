<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, shallowRef } from 'vue';
import { Icons } from '@/components/ui/Icons';
import TokenIcon from '@/components/ui/TokenIcon.vue';
import type { AgentSwapReview } from '@/services/agentTrading';

const dialog = ref<HTMLDialogElement>();
const review = shallowRef<AgentSwapReview>();
let settle: ((approve: boolean) => void) | undefined;

const dismiss = () => settle?.(false);

function confirm(terms: AgentSwapReview, signal: AbortSignal): Promise<boolean> {
  const modal = dialog.value;
  const remaining = terms.expiresAtMs - Date.now();
  if (!modal || modal.open || settle || signal.aborted || !Number.isSafeInteger(remaining) || remaining <= 0) {
    return Promise.resolve(false);
  }

  return new Promise(resolve => {
    const timeout = window.setTimeout(dismiss, remaining);
    const finish = (approve: boolean) => {
      const accepted = approve && modal.open && !signal.aborted && Date.now() < terms.expiresAtMs;
      window.clearTimeout(timeout);
      signal.removeEventListener('abort', dismiss);
      settle = undefined;
      review.value = undefined;
      if (modal.open) modal.close();
      resolve(accepted);
    };

    settle = finish;
    signal.addEventListener('abort', dismiss, { once: true });
    review.value = terms;
    // Render the amounts and initial focus target before opening the native dialog.
    nextTick(() => {
      if (settle !== finish) return;
      try { modal.showModal(); } catch { finish(false); }
    });
  });
}

onBeforeUnmount(dismiss);
defineExpose({ confirm });
</script>

<template>
  <dialog ref="dialog" class="agent-review" aria-labelledby="agent-swap-title" aria-describedby="agent-swap-description"
    @cancel.prevent="dismiss" @close="!dialog?.open && dismiss()" @click.self="dismiss">
    <section v-if="review" class="panel stack">
      <header>
        <div class="heading">
          <h2 id="agent-swap-title" class="panel-title" tabindex="-1" autofocus>Review agent swap</h2>
          <button class="icon-button" type="button" aria-label="Cancel swap request" @click="dismiss">
            <component :is="Icons.X" :size="18" aria-hidden="true" />
          </button>
        </div>
        <p id="agent-swap-description" class="panel-subtitle">
          Check the amounts and fees before signing in your wallet.
        </p>
      </header>
      <dl class="transaction-review">
        <div>
          <dt>You pay</dt>
          <dd class="amount"><TokenIcon :symbol="review.pay" />{{ review.amountIn }} {{ review.pay }}</dd>
        </div>
        <div>
          <dt>Estimated output</dt>
          <dd class="amount"><TokenIcon :symbol="review.receive" />{{ review.expectedOut }} {{ review.receive }}</dd>
        </div>
        <div v-if="review.quotedOut && review.quotedOut !== review.expectedOut">
          <dt>Original quote</dt><dd>{{ review.quotedOut }} {{ review.receive }}</dd>
        </div>
        <div><dt>Minimum received</dt><dd>{{ review.minimumOut }} {{ review.receive }}</dd></div>
        <div><dt>Slippage from quote</dt><dd>{{ review.slippageBps / 100 }}%</dd></div>
        <div><dt>Gas limit</dt><dd>{{ review.gasLimit.toLocaleString() }}</dd></div>
        <div v-if="review.feePayment?.payer === 'sponsor'">
          <dt>Fee sponsor</dt><dd class="mono">{{ review.feePayment.value.program_id.sponsor }}</dd>
        </div>
        <div v-if="!review.feePayment?.value.charge_limits.length"><dt>Fee limits</dt><dd>None quoted</dd></div>
        <div v-for="limit in review.feePayment?.value.charge_limits" :key="limit.kind.kind">
          <dt>{{ limit.kind.kind === 'nexus' ? 'Nexus fee limit' : 'Gas fee limit' }}</dt>
          <dd>{{ limit.max_amount }} <span class="mono">{{ limit.asset_definition_id }}</span></dd>
        </div>
        <div><dt>Expires</dt><dd>{{ new Date(review.expiresAtMs).toLocaleTimeString(undefined, { timeZoneName: 'short' }) }}</dd></div>
        <div><dt>Paying and receiving account</dt><dd class="mono">{{ review.authority }}</dd></div>
      </dl>
      <details>
        <summary>Network, router and asset IDs</summary>
        <dl class="transaction-review">
          <div><dt>Network ID</dt><dd class="mono">{{ review.networkId }}</dd></div>
          <div><dt>Router contract</dt><dd class="mono">{{ review.router }}</dd></div>
          <div><dt>{{ review.pay }} asset ID</dt><dd class="mono">{{ review.payAssetId }}</dd></div>
          <div><dt>{{ review.receive }} asset ID</dt><dd class="mono">{{ review.receiveAssetId }}</dd></div>
        </dl>
      </details>
      <footer class="action-row">
        <button class="button is-ghost" type="button" @click="dismiss">Cancel</button>
        <button class="button" type="button" @click="$event.isTrusted && settle?.(true)">
          Request wallet signature
        </button>
      </footer>
    </section>
  </dialog>
</template>

<style scoped>
:global(body:has(.agent-review[open])) { overflow: hidden; }
.agent-review {
  padding: 0;
  border: 0;
  border-radius: var(--radius-xl);
  color: var(--text);
  background: var(--bg-elevated);
  box-shadow: var(--shadow-lg);
  width: min(560px, 100vw - 24px);
  max-height: calc(100dvh - 28px);
  overscroll-behavior: contain;
}
.agent-review::backdrop { background: rgb(4 8 18 / 66%); backdrop-filter: blur(10px); }
.panel { padding: clamp(16px, 4vw, 24px); }
.heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.heading h2:focus { outline: none; }
.transaction-review > div {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px 14px;
  flex-wrap: wrap;
}
.transaction-review dt { color: var(--text-muted); }
.transaction-review {
  display: grid;
  gap: 10px;
  border-block: 1px solid var(--border);
  padding-block: 14px;
  margin: 0;
  font-size: .92rem;
}
.transaction-review dd {
  margin: 0 0 0 auto;
  max-width: 100%;
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}
summary { cursor: pointer; font-size: .92rem; }
details .transaction-review { border-top: 0; }
.amount { display: flex; align-items: center; gap: 8px; font-size: 1.08rem; }
.mono { font-size: .82rem; }
.action-row { justify-content: flex-end; }
.action-row .button { padding-block: 8px; }
</style>
