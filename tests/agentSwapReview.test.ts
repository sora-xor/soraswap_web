import { createRenderer, h, nextTick, ssrContextKey } from 'vue';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import AgentSwapReview from '@/components/AgentSwapReview.vue';
import type { AgentSwapReview as Review } from '@/services/agentTrading';

// The test runtime has no browser. Give the component a native dialog stand-in
// and drive the same exposed confirmation API that App uses.
function mount() {
  const dialog = {
    open: false,
    showModal: vi.fn(() => { dialog.open = true; }),
    close: vi.fn(() => { dialog.open = false; })
  };
  const renderer = createRenderer<object, object>({
    createElement: () => dialog, createText: () => ({}), createComment: () => ({}),
    insert() {}, remove() {}, patchProp() {}, setText() {}, setElementText() {},
    parentNode: () => null, nextSibling: () => null
  });
  const app = renderer.createApp({ ...AgentSwapReview, render: () => h('dialog', { ref: 'dialog' }) });
  app.provide(ssrContextKey, { modules: new Set() });
  const { confirm } = app.mount({}) as InstanceType<typeof AgentSwapReview>;
  const terms: Review = {
    authority: 'alice', networkId: 'local', router: 'router', pay: 'XOR', receive: 'USDT',
    payAssetId: 'base', receiveAssetId: 'counter', amountIn: '1', expectedOut: '10', minimumOut: '9.95',
    slippageBps: 50, gasLimit: 5_000_000, feePayment: null, expiresAtMs: Date.now() + 1000
  };
  const caller = new AbortController();
  return { dialog, confirm: () => confirm(terms, caller.signal), caller, unmount: () => app.unmount() };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', globalThis);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('never opens a review after the caller has cancelled', async () => {
  const { dialog, confirm, caller, unmount } = mount();
  const pending = confirm();
  caller.abort();
  expect(await pending).toBe(false);
  expect(await confirm()).toBe(false);
  expect(dialog.showModal).not.toHaveBeenCalled();
  unmount();
});

test('refuses concurrent requests and dismisses on cancellation, expiry or unmount', async () => {
  for (const reason of ['abort', 'expire', 'unmount']) {
    const { dialog, confirm, caller, unmount } = mount();
    const pending = confirm();
    expect(await confirm()).toBe(false);
    await nextTick();
    expect(dialog.open).toBe(true);
    expect(dialog.showModal).toHaveBeenCalledOnce();
    if (reason === 'abort') caller.abort();
    if (reason === 'expire') vi.advanceTimersByTime(1000);
    if (reason === 'unmount') unmount();
    expect(await pending).toBe(false);
    expect(dialog.close).toHaveBeenCalledOnce();
    expect(dialog.open).toBe(false);
    if (reason !== 'unmount') unmount();
  }
});
