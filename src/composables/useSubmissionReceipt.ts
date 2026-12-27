import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { waitForPipelineTransactionStatus } from '@/services/torii';
import {
  operationId, restorePending, savePending, scopeTags,
  type PendingIdentity, type ReceiptOwner, type ReceiptScope
} from '@/services/pendingSubmissions';
import type { PipelineStatusPollResult } from '@/types';

interface SubmittedCall {
  contractAddress: string;
  entrypoint: string;
  payloadDigest: string;
}

export type SubmissionReceipt = PendingIdentity & Pick<PipelineStatusPollResult, 'status' | 'outcome'> & {
  entrypoint: string | null;
  admission: 'sending' | 'unconfirmed' | 'accepted';
  checking: boolean;
  unavailable: boolean;
  checkedAt: number | null;
};

// Use the verified outcome in every view. An Applied observation from a cache
// still needs ledger confirmation and must never read as a successful call.
export const transactionStatusText = (item: SubmissionReceipt | Pick<SubmissionReceipt, 'status' | 'outcome'>) => {
  const status = item.status?.status;
  if (item.outcome === 'succeeded') return status?.block_height ? `Applied in block ${status.block_height}` : 'Applied on chain.';
  if (item.outcome === 'failed') return status ? `Transaction failed (${status.kind}).` : 'Transaction failed.';
  if ('admission' in item) {
    if (item.admission === 'sending') return 'Sending signed transaction…';
    if (item.unavailable) return 'Status unavailable. Check again before retrying.';
    if (item.admission === 'unconfirmed') return item.checkedAt
      ? 'No record found yet. Submission remains unconfirmed.'
      : 'Submission unconfirmed. Check before retrying.';
    if (!status) return 'Confirmation pending';
  }
  if (!status) return 'No record found on this network yet.';
  if (status.kind === 'Applied') return 'Awaiting ledger confirmation';
  return `${status.kind} · Confirmation pending`;
};

const pendingReceipt = (identity: PendingIdentity, entrypoint: string | null): SubmissionReceipt => ({
  ...identity, entrypoint, status: null, outcome: 'pending', admission: entrypoint ? 'sending' : 'unconfirmed',
  checking: false, unavailable: false, checkedAt: null
});

// A fetch can be interrupted after Torii has received the signed body.
// Retain the locally derived identity from dispatch, independently of the view.
export const useSubmissionReceipt = (scope: () => ReceiptScope, onApplied: (authority: string) => void) => {
  const restored = restorePending();
  const retained = ref<SubmissionReceipt[]>(restored?.calls.map(call => pendingReceipt(call, null)) ?? []);
  const owner = shallowRef<ReceiptOwner | null>(restored?.owner ?? null);
  const storageFailed = ref(false);
  const persist = () => {
    const pending = retained.value.filter(receipt => receipt.outcome === 'pending');
    storageFailed.value = !savePending(owner.value, pending) && pending.length > 0;
  };
  const tags = computed(() => scopeTags(scope()));
  const receipts = computed(() => {
    const { endpoint, account, network, key } = tags.value;
    const saved = owner.value;
    return saved && endpoint === saved.endpoint && network === saved.network &&
      account === saved.account && key === saved.key ? retained.value : [];
  });
  const suspended = computed(() => retained.value.length > 0 && !receipts.value.length);
  const active = new Map<string, AbortController>();

  const cancelReads = () => {
    for (const request of active.values()) request.abort();
    active.clear();
  };
  const release = () => {
    cancelReads();
    owner.value = null;
    retained.value = [];
  };
  const clear = () => {
    release();
    persist();
  };
  watch(tags, ({ endpoint, network, account, key }) => {
    const saved = owner.value;
    if (!saved) return;
    if (endpoint !== saved.endpoint || (network && network !== saved.network) ||
        (account && account !== saved.account) || (key && key !== saved.key)) {
      clear();
      return;
    }
    // A failed endpoint probe or socket loss clears Connect. Hide pending
    // hashes until the same network, account and signing key are proven again.
    if (!network || !account || !key) {
      cancelReads();
      retained.value = retained.value.filter(r => r.outcome === 'pending');
      for (const receipt of retained.value) {
        receipt.checking = false;
        if (receipt.admission === 'sending') receipt.admission = 'unconfirmed';
      }
    }
  }, { flush: 'sync', immediate: true });
  onScopeDispose(release);

  const recordDispatch = (hash: string, call: SubmittedCall, signal: AbortSignal) => {
    signal.throwIfAborted();
    const { endpoint, network, account, key } = tags.value;
    if (!network || !account || !key) {
      throw new DOMException('The wallet or network changed.', 'AbortError');
    }
    if (receipts.value.some(r => r.hash === hash)) throw new Error('This transaction was already sent. Check Wallet.');
    owner.value = { endpoint, network, account, key };
    // Retain older unresolved hashes. Resolved calls also appear in wallet activity.
    const identity = { hash, operationId: operationId(call.contractAddress, call.entrypoint, call.payloadDigest) };
    const receipt = pendingReceipt(identity, call.entrypoint);
    retained.value = [receipt, ...receipts.value.filter(r => r.outcome === 'pending')];
    // Synchronous with dispatch so even a reload during POST leaves a reminder.
    persist();
    const attempt = receipts.value[0];
    const markUnconfirmed = () => {
      signal.removeEventListener('abort', markUnconfirmed);
      if (attempt.admission === 'sending') attempt.admission = 'unconfirmed';
    };
    // Leaving a view can interrupt the handoff even after the HTTP promise resolves.
    signal.addEventListener('abort', markUnconfirmed, { once: true });
    return markUnconfirmed;
  };

  const readStatus = async (receipt: SubmissionReceipt, submissionSignal?: AbortSignal): Promise<SubmissionReceipt> => {
    const { toriiUrl, authority, networkId } = scope();
    if (!authority || !networkId) throw new DOMException('The wallet or network changed.', 'AbortError');
    submissionSignal?.throwIfAborted();
    const request = new AbortController();
    const { hash } = receipt;
    const signal = submissionSignal ? AbortSignal.any([submissionSignal, request.signal]) : request.signal;
    active.set(hash, request);
    receipt.checking = true;
    receipt.unavailable = false;
    try {
      const result = await waitForPipelineTransactionStatus(toriiUrl, hash, {
        maxAttempts: submissionSignal ? 6 : 1, maxDelayMs: 2000, signal
      }).catch(() => null);
      if (submissionSignal) signal.throwIfAborted();
      if (request.signal.aborted) return receipt;
      receipt.checkedAt = Date.now();
      if (!result) {
        receipt.unavailable = true;
        return receipt;
      }
      receipt.status = result.status;
      receipt.outcome = result.outcome;
      if (result.status) receipt.admission = 'accepted';
      if (result.outcome !== 'pending') persist();
      if (result.outcome === 'succeeded') onApplied(authority);
      return receipt;
    } finally {
      if (active.get(hash) === request) {
        active.delete(hash);
        receipt.checking = false;
      }
    }
  };

  const trackSubmission = async (hash: string, signal: AbortSignal) => {
    signal.throwIfAborted();
    const receipt = receipts.value.find(item => item.hash === hash);
    if (!receipt || receipt.admission !== 'sending') throw new Error('No matching signed call is awaiting admission.');
    receipt.admission = 'accepted';
    return readStatus(receipt, signal);
  };

  const checkReceipt = async (hash: string) => {
    const receipt = receipts.value.find(item => item.hash === hash);
    if (!receipt || receipt.checking || receipt.admission === 'sending' || receipt.outcome !== 'pending') return;
    await readStatus(receipt);
  };

  return { receipts, suspended, storageFailed, clear, recordDispatch, trackSubmission, checkReceipt };
};
