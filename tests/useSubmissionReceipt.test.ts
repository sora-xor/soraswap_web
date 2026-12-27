import { effectScope, reactive } from 'vue';
import { afterEach, expect, test, vi } from 'vitest';
import { useSubmissionReceipt } from '@/composables/useSubmissionReceipt';
import { toriiClient } from '@/services/torii';
import { STORAGE_KEYS } from '@/services/env';
import type { ReceiptScope } from '@/services/pendingSubmissions';
import type { PipelineTransactionStatusResponse } from '@/types';

const hash = 'ab'.repeat(32);
const call = { entrypoint: 'route_swap', contractAddress: 'pool', payloadDigest: 'dc'.repeat(32) };
const otherHash = 'cd'.repeat(32);
const applied = (hash: string): PipelineTransactionStatusResponse => ({
  hash, scope: 'global', resolved_from: 'state', status: { kind: 'Applied', block_height: 42 }
});
const delayedStatus = () => {
  let resolve!: (value: PipelineTransactionStatusResponse) => void;
  const promise = new Promise<PipelineTransactionStatusResponse>(done => { resolve = done; });
  return { promise, resolve };
};

let dispose: () => void;
const setup = (initial: Partial<ReceiptScope> = {}) => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new Error('Status service offline')));
  const scope = effectScope();
  dispose = () => scope.stop();
  const context = reactive({
    authority: 'alice' as string | null, networkId: 'local' as string | null, toriiUrl: 'https://torii.example',
    signingKey: 'alice-key', watchAccountId: 'alice', ...initial
  });
  const refresh = vi.fn();
  const receipt = scope.run(() => useSubmissionReceipt(() => context, refresh))!;
  const track = async (id: string, signal: AbortSignal) => {
    signal.throwIfAborted();
    receipt.recordDispatch(id, call, signal);
    return receipt.trackSubmission(id, signal);
  };
  return { ...receipt, context, refresh, track };
};

afterEach(() => {
  dispose?.();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const tab = () => {
  const values = new Map<string, string>();
  const sessionStorage = {
    setItem: vi.fn((key: string, value: string) => values.set(key, value)),
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    removeItem: vi.fn((key: string) => values.delete(key))
  };
  vi.stubGlobal('window', { sessionStorage });
  return { ...sessionStorage, saved: () => values.get(STORAGE_KEYS.pendingSubmissions) };
};

test('persists a minimal reminder before the POST returns and restores hashes only after reconnection', async () => {
  const storage = tab();
  const first = setup();
  first.recordDispatch(hash, call, new AbortController().signal);
  expect(first.receipts.value[0].admission).toBe('sending');
  const stored = storage.saved()!;
  expect(stored).toContain(hash);
  for (const text of ['alice', 'local', first.context.toriiUrl, ...Object.values(call)]) {
    expect(stored).not.toContain(text);
  }
  expect(Object.keys(JSON.parse(stored).calls[0])).toEqual(['hash', 'operationId']);
  dispose();
  const next = setup({ authority: null, signingKey: '', networkId: null });
  expect(next.suspended.value).toBe(true);
  next.context.networkId = 'local';
  next.context.authority = 'alice';
  expect(next.receipts.value).toEqual([]);
  await next.checkReceipt(hash);
  next.context.signingKey = 'alice-key';
  expect(next.receipts.value).toMatchObject([{
    hash, entrypoint: null, outcome: 'pending', admission: 'unconfirmed', status: null, checkedAt: null
  }]);
  expect(fetch).not.toHaveBeenCalled();
  expect(() => next.recordDispatch(hash, call, new AbortController().signal)).toThrow(/already sent/);
  await expect(next.trackSubmission(hash, new AbortController().signal)).rejects.toThrow(/No matching signed call/);
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(applied(hash)));
  await next.checkReceipt(hash);
  expect(next.receipts.value[0].outcome).toBe('succeeded');
  expect(next.refresh).toHaveBeenCalledExactlyOnceWith('alice');
  expect(storage.saved()).toBeUndefined();
});

test('restores each unresolved hash independently and never accepts an outcome from storage', async () => {
  const storage = tab();
  const first = setup();
  const signal = new AbortController().signal;
  first.recordDispatch(hash, call, signal)();
  await first.track(otherHash, signal);
  dispose();
  const saved = JSON.parse(storage.saved()!);
  saved.calls[0].admission = 'accepted';
  saved.calls[0].outcome = 'succeeded';
  saved.calls[0].status = applied(otherHash);
  saved.calls[0].entrypoint = 'fake_call';
  saved.calls.push(saved.calls[0], null, { hash: 'invalid', operationId: 'x' });
  storage.setItem(STORAGE_KEYS.pendingSubmissions, JSON.stringify(saved));
  const next = setup();
  expect(next.receipts.value.map(r => r.hash)).toEqual([otherHash, hash]);
  expect(next.receipts.value[0]).toMatchObject({
    admission: 'unconfirmed', entrypoint: null, outcome: 'pending', status: null
  });
  expect(next.refresh).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  vi.spyOn(toriiClient, 'fetchPipelineTransactionStatus')
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ ...applied(otherHash), status: { kind: 'Expired' } });
  await next.checkReceipt(hash);
  await next.checkReceipt(otherHash);
  expect(JSON.parse(storage.saved()!).calls.map((item: { hash: string }) => item.hash)).toEqual([hash]);
  dispose();
  expect(setup().receipts.value.map(r => r.hash)).toEqual([hash]);
});

test.each([
  { authority: 'other' }, { signingKey: 'new-key' }, { networkId: 'other' }, { toriiUrl: 'https://other.example' }
])('discards tab reminders on a different verified identity %o', changed => {
  const storage = tab();
  setup().recordDispatch(hash, call, new AbortController().signal);
  dispose();
  const next = setup(changed);
  expect(next.receipts.value).toEqual([]);
  expect(next.suspended.value).toBe(false);
  expect(storage.saved()).toBeUndefined();
  dispose();
  expect(setup().receipts.value).toEqual([]);
});

test('explicit disconnect forgets tab reminders even during a pending status read', async () => {
  const storage = tab();
  const wallet = setup();
  const delayed = delayedStatus();
  vi.spyOn(toriiClient, 'fetchPipelineTransactionStatus').mockReturnValueOnce(delayed.promise);
  wallet.recordDispatch(hash, call, new AbortController().signal)();
  const pending = wallet.checkReceipt(hash);
  wallet.clear();
  delayed.resolve(applied(hash));
  await pending;
  expect(wallet.refresh).not.toHaveBeenCalled();
  expect(storage.saved()).toBeUndefined();
  dispose();
  expect(setup().receipts.value).toEqual([]);
});

test('corrupt storage and blocked writes do not interfere with dispatch or status checks', async () => {
  const storage = tab();
  storage.setItem(STORAGE_KEYS.pendingSubmissions, '{');
  const wallet = setup();
  expect(wallet.receipts.value).toEqual([]);
  storage.setItem.mockImplementationOnce(() => { throw new DOMException('Quota exceeded', 'QuotaExceededError'); });
  wallet.recordDispatch(hash, call, new AbortController().signal)();
  expect(wallet.storageFailed.value).toBe(true);
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(applied(hash)));
  await wallet.checkReceipt(hash);
  expect(wallet.receipts.value[0].outcome).toBe('succeeded');
  expect(wallet.storageFailed.value).toBe(false);
});

test('keeps the accepted hash when status fails and retries only global reads until applied', async () => {
  const wallet = setup();
  const fetch = vi.mocked(globalThis.fetch);
  const pending = { hash, status: null, outcome: 'pending' };
  expect(await wallet.track(hash, new AbortController().signal)).toMatchObject(pending);
  expect(wallet.receipts.value[0]).toMatchObject(pending);
  expect(wallet.receipts.value[0]?.unavailable).toBe(true);
  fetch.mockResolvedValueOnce(Response.json(applied(otherHash)))
    .mockResolvedValueOnce(Response.json({ ...applied(hash), resolved_from: 'cache' }))
    .mockResolvedValueOnce(Response.json(applied(hash)));
  await wallet.checkReceipt(hash);
  expect(wallet.receipts.value[0]).toMatchObject(pending);
  expect(wallet.receipts.value[0]?.unavailable).toBe(true);
  await wallet.checkReceipt(hash);
  expect(wallet.receipts.value[0]?.outcome).toBe('pending');
  expect(wallet.receipts.value[0]?.unavailable).toBe(false);
  expect(wallet.refresh).not.toHaveBeenCalled();
  await wallet.checkReceipt(hash);
  expect(wallet.receipts.value[0]).toMatchObject({ hash, status: applied(hash), outcome: 'succeeded' });
  expect(wallet.refresh).toHaveBeenCalledExactlyOnceWith('alice');
  await wallet.checkReceipt(hash);
  expect(fetch).toHaveBeenCalledTimes(4);
  for (const [input] of fetch.mock.calls) {
    const url = new URL(String(input));
    expect(url.searchParams.get('scope')).toBe('global');
    expect(url.searchParams.get('hash')).toBe(hash);
  }
});

test('leaving a view cancels polling while retaining the accepted hash for a single manual check', async () => {
  const wallet = setup();
  const first = delayedStatus();
  const status = vi.spyOn(toriiClient, 'fetchPipelineTransactionStatus')
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ ...applied(hash), status: { kind: 'Rejected' } });
  const view = new AbortController();
  const pending = wallet.track(hash, view.signal);
  expect(wallet.receipts.value[0]?.hash).toBe(hash);
  view.abort();
  first.resolve(applied(hash));
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(wallet.receipts.value[0]?.checking).toBe(false);
  expect(wallet.receipts.value[0]).toMatchObject({ hash, status: null, outcome: 'pending' });
  await Promise.all([wallet.checkReceipt(hash), wallet.checkReceipt(hash)]);
  expect(wallet.receipts.value[0]?.outcome).toBe('failed');
  expect(status).toHaveBeenCalledTimes(2);
  expect(wallet.refresh).not.toHaveBeenCalled();
});

test('keeps each pending call independently checkable when an earlier read finishes later', async () => {
  const wallet = setup();
  await wallet.track(hash, new AbortController().signal);
  const aborted = new AbortController();
  aborted.abort();
  await expect(wallet.track(otherHash, aborted.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(wallet.receipts.value[0]?.hash).toBe(hash);
  const delayed = delayedStatus();
  vi.spyOn(toriiClient, 'fetchPipelineTransactionStatus').mockReturnValueOnce(delayed.promise)
    .mockResolvedValueOnce(applied(otherHash));
  const retry = wallet.checkReceipt(hash);
  await wallet.track(otherHash, new AbortController().signal);
  delayed.resolve(applied(hash));
  await retry;
  expect(wallet.receipts.value[0]).toMatchObject({ hash: otherHash, status: applied(otherHash), outcome: 'succeeded' });
  expect(wallet.receipts.value[1]).toMatchObject({ hash, outcome: 'succeeded' });
  expect(wallet.refresh).toHaveBeenCalledTimes(2);
});

test.each([
  { authority: 'bob' }, { authority: null }, { networkId: 'other' },
  { toriiUrl: 'https://other.example' }, { signingKey: 'new-key' }
])('clears the hash and ignores an old response after a scope change %o', async changed => {
  const wallet = setup();
  const delayed = delayedStatus();
  const status = vi.spyOn(toriiClient, 'fetchPipelineTransactionStatus').mockReturnValueOnce(delayed.promise);
  const pending = wallet.track(hash, new AbortController().signal);
  Object.assign(wallet.context, changed);
  expect(wallet.receipts.value).toEqual([]);
  expect(status.mock.calls[0][3]?.aborted).toBe(true);
  delayed.resolve(applied(hash));
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await wallet.checkReceipt(hash);
  expect(status).toHaveBeenCalledOnce();
  expect(wallet.receipts.value).toEqual([]);
  expect(wallet.refresh).not.toHaveBeenCalled();
});

test('losing network proof hides a dispatch until the same signer reconnects', async () => {
  const wallet = setup();
  const status = vi.spyOn(toriiClient, 'fetchPipelineTransactionStatus').mockResolvedValueOnce(applied(hash));
  wallet.recordDispatch(hash, call, new AbortController().signal);
  wallet.context.networkId = null;
  wallet.context.authority = null;
  wallet.context.signingKey = '';
  expect(wallet.receipts.value).toEqual([]);
  expect(wallet.suspended.value).toBe(true);
  await wallet.checkReceipt(hash);
  expect(status).not.toHaveBeenCalled();
  wallet.context.networkId = 'local';
  wallet.context.authority = 'alice';
  expect(wallet.receipts.value).toEqual([]);
  wallet.context.signingKey = 'alice-key';
  expect(wallet.suspended.value).toBe(false);
  expect(wallet.receipts.value[0]).toMatchObject({ hash, admission: 'unconfirmed' });
  await wallet.checkReceipt(hash);
  expect(wallet.receipts.value[0]).toMatchObject({ hash, outcome: 'succeeded' });
  expect(status).toHaveBeenCalledOnce();
});

test.each([
  { authority: 'bob' }, { networkId: 'other' }, { signingKey: 'new-key' },
  { toriiUrl: 'https://other.example' }, {}
])('a different identity or explicit disconnect forgets hidden hashes %o', changed => {
  const wallet = setup();
  const original = { ...wallet.context };
  wallet.recordDispatch(hash, call, new AbortController().signal);
  wallet.context.authority = null;
  if (Object.keys(changed).length) Object.assign(wallet.context, changed);
  else wallet.clear();
  expect(wallet.suspended.value).toBe(false);
  Object.assign(wallet.context, original);
  expect(wallet.receipts.value).toEqual([]);
});

test('a stale status response cannot end a new check after reconnecting', async () => {
  const wallet = setup();
  const first = delayedStatus();
  const second = delayedStatus();
  vi.spyOn(toriiClient, 'fetchPipelineTransactionStatus')
    .mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const initial = wallet.track(hash, new AbortController().signal);
  wallet.context.networkId = null;
  wallet.context.networkId = 'local';
  const current = wallet.checkReceipt(hash);
  first.resolve(applied(hash));
  await expect(initial).rejects.toMatchObject({ name: 'AbortError' });
  expect(wallet.receipts.value[0]).toMatchObject({ checking: true, outcome: 'pending', admission: 'accepted' });
  expect(wallet.refresh).not.toHaveBeenCalled();
  second.resolve(applied(hash));
  await current;
  expect(wallet.receipts.value[0]).toMatchObject({ checking: false, outcome: 'succeeded' });
  expect(wallet.refresh).toHaveBeenCalledOnce();
});

test('leaving the view during dispatch keeps the hash available for a read-only check', async () => {
  const wallet = setup();
  const controller = new AbortController();
  wallet.recordDispatch(hash, call, controller.signal);
  controller.abort();
  expect(wallet.receipts.value[0]).toMatchObject({ hash, admission: 'unconfirmed' });
  vi.spyOn(toriiClient, 'fetchPipelineTransactionStatus').mockResolvedValueOnce(applied(hash));
  await wallet.checkReceipt(hash);
  expect(wallet.receipts.value[0]).toMatchObject({ hash, outcome: 'succeeded' });
});

test('keeps interrupted dispatches separate from accepted calls and never guesses acceptance', async () => {
  const wallet = setup();
  const { signal } = new AbortController();
  const unknown = wallet.recordDispatch(hash, call, signal);
  const status = vi.spyOn(toriiClient, 'fetchPipelineTransactionStatus')
    .mockResolvedValueOnce(null).mockResolvedValueOnce(applied(otherHash)).mockResolvedValueOnce(applied(hash));
  await wallet.checkReceipt(hash);
  expect(status).not.toHaveBeenCalled();
  unknown();
  await wallet.checkReceipt(hash);
  expect(wallet.receipts.value[0]).toMatchObject({ hash, admission: 'unconfirmed', outcome: 'pending' });
  expect(() => wallet.recordDispatch(hash, call, signal)).toThrow(/already sent/);
  await wallet.track(otherHash, new AbortController().signal);
  expect(wallet.receipts.value.map(r => r.hash)).toEqual([otherHash, hash]);
  expect(wallet.receipts.value[0].admission).toBe('accepted');
  wallet.context.watchAccountId = 'bob';
  await wallet.checkReceipt(hash);
  expect(wallet.receipts.value[1]).toMatchObject({ hash, admission: 'accepted', outcome: 'succeeded' });
  expect(wallet.refresh).toHaveBeenCalledTimes(2);
  wallet.context.authority = null;
  expect(wallet.receipts.value).toEqual([]);
});
