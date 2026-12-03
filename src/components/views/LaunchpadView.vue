<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { assetDefinitionIdFromSeed } from '@iroha/iroha-js/asset-identifiers';
import ExecutionInspector from '@/components/ExecutionInspector.vue';
import { canonicalizeQuantity } from '@/services/amounts';
import {
  resolveAssetDefinitionMetadata,
  type AssetDefinitionMetadata
} from '@/services/assets';
import { createAuthorityFeePayment, prepareContractCallDraft } from '@/services/contracts';
import { formatNumber } from '@/services/format';
import { createLatestRequestGate } from '@/services/latestRequest';
import {
  buildLaunchpadClaimIntent,
  buildLaunchpadCloseIntent,
  buildLaunchpadContributeIntent,
  buildLaunchpadCreateIntent,
  buildLaunchpadCreateTokenSaleIntent,
  buildLaunchpadRefundIntent,
  buildLaunchpadSeedIntent
} from '@/services/intents';
import {
  loadLaunchpadAllocations,
  loadLaunchpadSales
} from '@/services/liveSoraswap';
import {
  calculateLaunchpadVestedAmount,
  isLaunchpadAllocationClaimable,
  isLaunchpadAllocationRefundable,
  isLaunchpadSaleOwner,
  resolveLaunchpadActions,
  type LaunchpadAction
} from '@/services/launchpadLifecycle';
import { getContractRoleRegistryStatus } from '@/services/registry';
import { toriiClient } from '@/services/torii';
import type {
  ContractCallDraftRequest,
  ContractCallResponse,
  ContractCallSubmitResult,
  LiveLaunchpadAllocation,
  LiveLaunchpadSale,
  PipelineStatusOutcome,
  ToriiCanonicalJsonPost
} from '@/types';

const props = defineProps<{
  route: {
    mode: 'list' | 'create' | 'detail';
    id?: string;
  };
  writeGateReason: string;
  toriiUrl: string;
  networkId: string | null;
  authorityAccountId: string | null;
  connectReady: boolean;
  postCanonicalJson: ToriiCanonicalJsonPost;
  submitDraftViaConnect: (input: {
    request: ContractCallDraftRequest;
    draft: ContractCallResponse;
    signal: AbortSignal;
  }) => Promise<ContractCallSubmitResult>;
}>();

const emit = defineEmits<{
  (e: 'navigate', payload: { mode: 'list' | 'create' | 'detail'; id?: string; replace?: boolean }): void;
  (e: 'open-connect'): void;
}>();

const createSaleId = ref('sora-index');
const createToken = ref(true);
const tokenHandle = ref('sindex');
const owningDomain = 'soraswap.universal';
const initialSupply = ref('150000');
const claimInventory = ref('120000');
const seedInventory = ref('30000');
const createSaleAssetId = ref('');
const createPaymentAssetId = ref('xor#universal');
const createTreasuryAccountId = ref('');
const createUnitPrice = ref('1');
const createSoftCap = ref('1000');
const createHardCap = ref('120000');
const createClaimStartSlot = ref('0');
const createClaimEndSlot = ref('0');
const contributeAllocationId = ref('ui_alloc_' + Date.now());
const contributeAmount = ref('1000');
const seedClaimInventoryAmount = ref('0');
const selectedAllocationId = ref('');
const detailAction = ref<LaunchpadAction>('contribute');

const launchpadContractKey = 'launchpad.sale_factory';
const launchpadRegistryStatus = computed(() =>
  getContractRoleRegistryStatus('launchpadSaleFactory', props.networkId)
);
const launchpadContractAddress = computed(() =>
  launchpadRegistryStatus.value.ready ? launchpadRegistryStatus.value.contractAddress : null
);
const launchpadExecutionContextKey = computed(() => JSON.stringify([
  props.toriiUrl,
  props.networkId,
  props.authorityAccountId?.trim() || null,
  launchpadContractAddress.value
]));

const salesBusy = ref(false);
const salesError = ref<string | null>(null);
const sales = ref<LiveLaunchpadSale[]>([]);
const allocationsBusy = ref(false);
const allocationsError = ref<string | null>(null);
const allocations = ref<LiveLaunchpadAllocation[]>([]);
const currentSlot = ref<number | null>(null);
const assetMetadata = ref<Record<string, AssetDefinitionMetadata | null>>({});

const createIntent = ref('');
const reviewItems = ref<Array<{ label: string; value: string }>>([]);
const draftBusy = ref(false);
const draftError = ref<string | null>(null);
const draftResponseJson = ref('');
const draftRequest = ref<ContractCallDraftRequest | null>(null);
const draftResponse = ref<ContractCallResponse | null>(null);
const submitBusy = ref(false);
const submitError = ref<string | null>(null);
const submitResponseJson = ref('');
const submitPipelineJson = ref('');
const submitPipelineNote = ref('');
const submitPipelineOutcome = ref<PipelineStatusOutcome | null>(null);

let assetRequestId = 0;
let saleRequestId = 0;
let allocationRequestId = 0;
const intentRequests = createLatestRequestGate();
const draftRequests = createLatestRequestGate();
const submitRequests = createLatestRequestGate();

const resetExecutionState = (clearIntent = false) => {
  intentRequests.invalidate();
  draftRequests.invalidate();
  submitRequests.invalidate();
  draftBusy.value = false;
  submitBusy.value = false;
  draftError.value = null;
  draftResponseJson.value = '';
  draftRequest.value = null;
  draftResponse.value = null;
  submitError.value = null;
  submitResponseJson.value = '';
  submitPipelineJson.value = '';
  submitPipelineNote.value = '';
  submitPipelineOutcome.value = null;
  reviewItems.value = [];
  if (clearIntent) {
    createIntent.value = '';
  }
};

const saleStage = (sale: LiveLaunchpadSale) => {
  if (!sale.closed) return 'active';
  if (!sale.successful) return 'failed';
  if (!sale.seeded) return 'successful';
  return 'seeded';
};

const stageTone = (stage: string) => {
  if (stage === 'active') return 'is-live';
  if (stage === 'failed') return 'is-danger';
  if (stage === 'seeded') return 'is-success';
  return 'is-warn';
};

const saleProgress = (sale: LiveLaunchpadSale) => {
  const raised = Number(sale.raised);
  const hardCap = Number(sale.hardCap);
  if (!Number.isFinite(raised) || !Number.isFinite(hardCap) || hardCap <= 0) return 0;
  return Math.min(1, Math.max(0, raised / hardCap));
};
const slotOffsetLabel = (targetSlot: number) => {
  if (currentSlot.value === null) return `slot ${targetSlot}`;
  const delta = targetSlot - currentSlot.value;
  if (delta > 0) return `in ${delta} slots`;
  if (delta === 0) return 'this slot';
  return `${Math.abs(delta)} slots ago`;
};
const claimWindowLabel = (sale: LiveLaunchpadSale) => {
  const claimStart = Number(sale.claimStartSlot);
  const claimEnd = Number(sale.claimEndSlot);
  if (!Number.isFinite(claimStart) || !Number.isFinite(claimEnd)) {
    return `Slots ${sale.claimStartSlot}-${sale.claimEndSlot}`;
  }
  if (currentSlot.value === null) {
    return `Slots ${sale.claimStartSlot}-${sale.claimEndSlot}`;
  }
  if (currentSlot.value < claimStart) {
    return `Opens ${slotOffsetLabel(claimStart)}`;
  }
  if (currentSlot.value <= claimEnd) {
    return `Live now · closes ${slotOffsetLabel(claimEnd)}`;
  }
  return `Closed ${slotOffsetLabel(claimEnd)}`;
};
const saleReadinessLabel = (
  sale: LiveLaunchpadSale,
  allocation?: LiveLaunchpadAllocation | null,
  hasAccountAllocation = Boolean(allocation)
) => {
  if (!sale.closed) return 'Contribution window open';
  if (!sale.successful) {
    if (allocation?.refunded) return 'Refund completed';
    if (allocation && isLaunchpadAllocationRefundable(sale, allocation)) return 'Refund available';
    return hasAccountAllocation ? 'No refundable allocation selected' : 'Sale closed without refund position';
  }
  if (!sale.seeded) return 'Owner activation required';
  if (allocation) {
    if (isLaunchpadAllocationClaimable(sale, allocation, currentSlot.value)) return 'Claim available';
    if (allocation.claimedAmount === allocation.saleAmount) return 'Allocation fully claimed';
    return 'No vested amount available to claim';
  }
  return hasAccountAllocation ? 'Choose an allocation' : 'Sale seeded';
};

const ensureAssetMetadata = async (assetIds: string[]) => {
  const uniqueIds = [...new Set(assetIds.map((id) => id.trim()).filter(Boolean))];
  const missingIds = uniqueIds.filter((id) => !(id in assetMetadata.value));
  if (!missingIds.length) return;

  const requestId = assetRequestId + 1;
  assetRequestId = requestId;

  const nextEntries = await Promise.all(
    missingIds.map(async (assetId) => {
      try {
        return [assetId, await resolveAssetDefinitionMetadata(props.toriiUrl, assetId)] as const;
      } catch {
        return [assetId, null] as const;
      }
    })
  );

  if (requestId !== assetRequestId) return;
  assetMetadata.value = {
    ...assetMetadata.value,
    ...Object.fromEntries(nextEntries)
  };
};

const assetLabel = (assetId: string) => {
  const metadata = assetMetadata.value[assetId];
  return metadata?.alias || metadata?.name || assetId;
};

const formatAssetQuantity = (amount: string, assetId: string, digits = 4) => {
  return `${formatNumber(amount, digits)} ${assetLabel(assetId)}`;
};

const loadSales = async () => {
  const requestId = ++saleRequestId;
  const baseUrl = props.toriiUrl;
  const registryStatus = launchpadRegistryStatus.value;
  salesBusy.value = true;
  salesError.value = null;
  try {
    if (!registryStatus.ready || !registryStatus.contractAddress) {
      sales.value = [];
      salesError.value = registryStatus.reason;
      return;
    }
    const nextSales = await loadLaunchpadSales(baseUrl, registryStatus.contractAddress);
    if (requestId !== saleRequestId) return;
    sales.value = nextSales;
    await ensureAssetMetadata(nextSales.flatMap((sale) => [sale.saleAssetId, sale.paymentAssetId]));
  } catch (caught) {
    if (requestId === saleRequestId) {
      salesError.value = caught instanceof Error ? caught.message : String(caught);
    }
  } finally {
    if (requestId === saleRequestId) salesBusy.value = false;
  }
};

const loadAllocations = async () => {
  const requestId = allocationRequestId + 1;
  allocationRequestId = requestId;
  const baseUrl = props.toriiUrl;
  const buyerAccountId = props.authorityAccountId;
  allocationsBusy.value = true;
  allocationsError.value = null;
  try {
    if (!buyerAccountId) return;
    const registryStatus = launchpadRegistryStatus.value;
    if (!registryStatus.ready || !registryStatus.contractAddress) {
      allocationsError.value = registryStatus.reason;
      return;
    }
    const nextAllocations = await loadLaunchpadAllocations(
      baseUrl,
      registryStatus.contractAddress,
      buyerAccountId
    );
    if (requestId === allocationRequestId) allocations.value = nextAllocations;
  } catch (caught) {
    if (requestId === allocationRequestId) {
      allocationsError.value = caught instanceof Error ? caught.message : String(caught);
    }
  } finally {
    if (requestId === allocationRequestId) allocationsBusy.value = false;
  }
};

const loadCurrentSlot = async () => {
  try {
    const metrics = await toriiClient.fetchExplorerMetrics(props.toriiUrl);
    currentSlot.value = metrics.blockHeight || null;
    if (
      currentSlot.value !== null &&
      createClaimStartSlot.value === '0' &&
      createClaimEndSlot.value === '0'
    ) {
      createClaimStartSlot.value = String(currentSlot.value + 100);
      createClaimEndSlot.value = String(currentSlot.value + 1_000);
    }
  } catch {
    currentSlot.value = null;
  }
};

watch(
  () => [props.toriiUrl, props.networkId] as const,
  async () => {
    await Promise.all([loadSales(), loadCurrentSlot()]);
  },
  { immediate: true }
);

watch(
  () => [props.toriiUrl, props.networkId, props.authorityAccountId] as const,
  () => {
    allocations.value = [];
    selectedAllocationId.value = '';
    loadAllocations();
  },
  { immediate: true }
);

watch(
  () => [
    props.route.mode,
    props.route.id,
    detailAction.value,
    createSaleId.value,
    createToken.value,
    tokenHandle.value,
    initialSupply.value,
    claimInventory.value,
    seedInventory.value,
    createSaleAssetId.value,
    createPaymentAssetId.value,
    createTreasuryAccountId.value,
    createUnitPrice.value,
    createSoftCap.value,
    createHardCap.value,
    createClaimStartSlot.value,
    createClaimEndSlot.value,
    selectedAllocationId.value,
    contributeAllocationId.value,
    contributeAmount.value,
    seedClaimInventoryAmount.value,
    props.authorityAccountId,
    launchpadExecutionContextKey.value
  ],
  () => {
    resetExecutionState(true);
  },
  { flush: 'sync' }
);

onBeforeUnmount(() => {
  intentRequests.invalidate();
  draftRequests.invalidate();
  submitRequests.invalidate();
});

const selected = computed(() => sales.value.find((sale) => sale.id === props.route.id) || null);
const saleAllocations = computed(() =>
  allocations.value.filter((allocation) => allocation.saleId === selected.value?.id)
);

watch(
  [selected, saleAllocations],
  () => {
    const options = saleAllocations.value;
    if (options.length === 1) {
      selectedAllocationId.value = options[0].id;
      return;
    }
    if (!options.some((allocation) => allocation.id === selectedAllocationId.value)) {
      selectedAllocationId.value = '';
    }
  },
  { immediate: true }
);

const selectedAllocation = computed(
  () => saleAllocations.value.find((allocation) => allocation.id === selectedAllocationId.value) || null
);
const selectedVestedAmount = computed(() => {
  if (!selected.value || !selectedAllocation.value) return null;
  return calculateLaunchpadVestedAmount(selected.value, selectedAllocation.value, currentSlot.value);
});
const selectedSaleOwnedByAuthority = computed(() =>
  selected.value ? isLaunchpadSaleOwner(selected.value, props.authorityAccountId) : false
);

const availableActions = computed<LaunchpadAction[]>(() => {
  const sale = selected.value;
  if (!sale) return [];
  return resolveLaunchpadActions(
    sale,
    selectedAllocation.value,
    currentSlot.value,
    props.authorityAccountId
  );
});

watch(
  [selected, selectedAllocation, availableActions],
  () => {
    if (!availableActions.value.length) return;
    if (availableActions.value.includes('claim')) {
      detailAction.value = 'claim';
      return;
    }
    if (availableActions.value.includes('refund')) {
      detailAction.value = 'refund';
      return;
    }
    if (!availableActions.value.includes(detailAction.value)) {
      detailAction.value = availableActions.value[0];
    }
  },
  { immediate: true }
);

const currentFlowLabel = computed(() => {
  if (props.route.mode === 'create') return 'Create sale';
  if (props.route.mode === 'detail' && selected.value) {
    return `${detailAction.value} ${selected.value.id}`;
  }
  return 'Live sales';
});

const currentSummary = computed(() => {
  if (props.route.mode === 'create') {
    return 'Configure a sale with live asset metadata, normalize the on-chain quantities, and keep draft plus signature flow in one place.';
  }
  if (props.route.mode === 'detail' && selected.value) {
    return 'Review the live sale state, your allocation, and the next executable sale action without leaving the page.';
  }
  return 'The list now comes from live launchpad state instead of a static campaign catalog.';
});

const allocationSelectionRequired = computed(
  () =>
    props.route.mode === 'detail' &&
    Boolean(selected.value?.closed && (!selected.value.successful || selected.value.seeded)) &&
    saleAllocations.value.length > 1 &&
    !selectedAllocation.value
);
const detailActionAvailable = computed(
  () => props.route.mode !== 'detail' || availableActions.value.includes(detailAction.value)
);

const executionState = computed(() => {
  if (props.route.mode === 'list') return 'Choose a sale or create one';
  if (!launchpadRegistryStatus.value.ready) return 'Contract unavailable';
  if (!props.authorityAccountId) return 'Account needed';
  if (allocationSelectionRequired.value) return 'Allocation selection needed';
  if (!detailActionAvailable.value) return 'No executable action';
  if (!draftResponse.value) return 'Draft not prepared';
  if (!props.connectReady) return 'Wallet session needed';
  return 'Ready to sign';
});

const nextActionHint = computed(() => {
  if (props.route.mode === 'list') {
    return 'Browse a live sale, open the create flow, or connect an account to load your allocations.';
  }
  if (!launchpadRegistryStatus.value.ready) {
    return launchpadRegistryStatus.value.reason || 'Launchpad is unavailable on the selected network.';
  }
  if (!props.authorityAccountId) {
    return 'Connect a wallet or choose a watch account before preparing a sale action.';
  }
  if (allocationSelectionRequired.value) {
    return 'Choose the allocation you want to claim or refund; no position is selected implicitly.';
  }
  if (!detailActionAvailable.value) {
    if (selected.value && !selectedSaleOwnedByAuthority.value && selected.value.closed && !selected.value.seeded) {
      return 'Activation is restricted to the account that created this sale.';
    }
    return 'The live sale and allocation state do not currently permit an action for this account.';
  }
  if (!draftResponse.value) {
    return 'Review the sale state and prepare the next contract-call draft.';
  }
  if (!props.connectReady) {
    return 'Open or resume the wallet session so the prepared launchpad draft can be signed.';
  }
  return 'The draft is ready. Sign it from the connected wallet when you want to submit.';
});
const launchpadInspectorSummary = computed(() => [
  { label: 'Contract', value: launchpadContractKey, mono: true },
  { label: 'Authority', value: props.authorityAccountId || '--', mono: Boolean(props.authorityAccountId) },
  { label: 'Wallet session', value: props.connectReady ? 'Ready' : 'Needed' },
  { label: 'Current slot', value: currentSlot.value === null ? '--' : String(currentSlot.value) }
]);
const launchpadInspectorEntries = computed(() => [
  { label: 'Intent payload', value: createIntent.value },
  { label: 'Draft response', value: draftResponseJson.value },
  { label: 'Submitted response', value: submitResponseJson.value },
  { label: 'Pipeline status', value: submitPipelineJson.value }
]);

const primaryActionLabel = computed(() => {
  if (props.route.mode === 'list') return 'Choose a sale';
  if (!launchpadRegistryStatus.value.ready) return 'Launchpad unavailable';
  if (!props.authorityAccountId) return 'Connect wallet or watch account';
  if (allocationSelectionRequired.value) return 'Choose an allocation';
  if (!detailActionAvailable.value) return 'No executable action';
  if (!draftResponse.value) return draftBusy.value ? 'Preparing draft…' : 'Prepare draft';
  if (!props.connectReady) return 'Open wallet session';
  return submitBusy.value ? 'Submitting…' : 'Sign and submit';
});
const executionActionDisabled = computed(
  () =>
    draftBusy.value ||
    submitBusy.value ||
    !launchpadRegistryStatus.value.ready ||
    !detailActionAvailable.value
);

type ExecutionRequestGuard = () => boolean;

const assertCurrentExecutionRequest = (isCurrent: ExecutionRequestGuard) => {
  if (!isCurrent()) {
    throw new DOMException('The launchpad operation changed while its request was being prepared.', 'AbortError');
  }
};

const buildCreateIntent = async (isCurrent: ExecutionRequestGuard) => {
  assertCurrentExecutionRequest(isCurrent);
  const claimStartSlot = createClaimStartSlot.value.trim();
  if (!/^\d+$/.test(claimStartSlot)) {
    throw new Error('Claim start slot must be a non-negative integer.');
  }
  if (currentSlot.value === null) {
    throw new Error('The current Torii slot is unavailable, so a future claim window cannot be verified.');
  }
  if (BigInt(claimStartSlot) <= BigInt(currentSlot.value)) {
    throw new Error(`Claim start slot must be greater than the current slot ${currentSlot.value}.`);
  }
  const [saleAssetMeta, paymentAssetMeta] = await Promise.all([
    createToken.value
      ? { id: assetDefinitionIdFromSeed({ domain: owningDomain, name: tokenHandle.value.trim() }), alias: null }
      : resolveAssetDefinitionMetadata(props.toriiUrl, createSaleAssetId.value, 'Sale asset'),
    resolveAssetDefinitionMetadata(props.toriiUrl, createPaymentAssetId.value, 'Payment asset')
  ]);
  assertCurrentExecutionRequest(isCurrent);
  const paymentScale = paymentAssetMeta.scale ?? 28;
  const unitPrice = canonicalizeQuantity(createUnitPrice.value, 28, 'Unit price');
  const softCap = canonicalizeQuantity(createSoftCap.value, paymentScale, 'Soft cap');
  const hardCap = canonicalizeQuantity(createHardCap.value, paymentScale, 'Hard cap');
  const sale = {
    saleId: createSaleId.value,
    saleAssetId: saleAssetMeta.id,
    paymentAssetId: paymentAssetMeta.id,
    treasuryAccountId: createTreasuryAccountId.value,
    unitPrice,
    softCap,
    hardCap,
    claimStartSlot,
    claimEndSlot: createClaimEndSlot.value
  };
  const intent = createToken.value
    ? buildLaunchpadCreateTokenSaleIntent({
        ...sale, owningDomain,
        initialSupply: initialSupply.value,
        claimInventory: claimInventory.value,
        seedInventory: seedInventory.value
      })
    : buildLaunchpadCreateIntent(sale);
  reviewItems.value = [
    { label: 'Sale asset', value: saleAssetMeta.alias || saleAssetMeta.id },
    { label: 'Payment asset', value: paymentAssetMeta.alias || paymentAssetMeta.id },
    { label: 'Unit price', value: `${createUnitPrice.value} -> ${unitPrice}` },
    { label: 'Soft cap', value: `${createSoftCap.value} -> ${softCap}` },
    { label: 'Hard cap', value: `${createHardCap.value} -> ${hardCap}` },
    { label: 'Claim slots', value: `${createClaimStartSlot.value} - ${createClaimEndSlot.value}` }
  ];
  createIntent.value = JSON.stringify(intent.payload, null, 2);
  return intent;
};

const buildDetailIntent = async (isCurrent: ExecutionRequestGuard) => {
  assertCurrentExecutionRequest(isCurrent);
  const sale = selected.value;
  if (!sale) {
    throw new Error('Choose a live sale before preparing a launchpad draft.');
  }
  if (!availableActions.value.includes(detailAction.value)) {
    if (allocationSelectionRequired.value) {
      throw new Error('Choose an allocation explicitly before preparing a claim or refund.');
    }
    throw new Error('The selected action is not permitted by the current sale and allocation state.');
  }

  switch (detailAction.value) {
    case 'contribute': {
      if (!props.authorityAccountId) {
        throw new Error('Choose an account before preparing a contribution.');
      }
      const paymentMeta = await resolveAssetDefinitionMetadata(props.toriiUrl, sale.paymentAssetId, 'Payment asset');
      assertCurrentExecutionRequest(isCurrent);
      const paymentScale = paymentMeta.scale ?? 28;
      const paymentAmount = canonicalizeQuantity(contributeAmount.value, paymentScale, 'Payment amount');
      const intent = buildLaunchpadContributeIntent({
        authorityAccountId: props.authorityAccountId,
        saleId: sale.id,
        allocationId: contributeAllocationId.value,
        paymentAmount
      });
      reviewItems.value = [
        { label: 'Sale', value: sale.id },
        { label: 'Allocation', value: contributeAllocationId.value.trim() },
        { label: 'Status', value: saleStage(sale) },
        { label: 'Payment amount', value: `${contributeAmount.value} -> ${paymentAmount}` }
      ];
      createIntent.value = JSON.stringify(intent.payload, null, 2);
      return intent;
    }
    case 'claim': {
      if (!props.authorityAccountId) {
        throw new Error('Choose an account before preparing a claim.');
      }
      if (!selectedAllocation.value) {
        throw new Error('No allocation was found for this sale on the selected account.');
      }
      if (!isLaunchpadAllocationClaimable(sale, selectedAllocation.value, currentSlot.value)) {
        throw new Error('This allocation has no newly vested amount available to claim.');
      }
      const vestedAmount = selectedVestedAmount.value;
      if (vestedAmount === null) {
        throw new Error('The current vesting state could not be verified.');
      }
      const intent = buildLaunchpadClaimIntent({
        authorityAccountId: props.authorityAccountId,
        allocationId: selectedAllocation.value.id
      });
      reviewItems.value = [
        { label: 'Allocation', value: selectedAllocation.value.id },
        { label: 'Vested total', value: formatAssetQuantity(vestedAmount, sale.saleAssetId) },
        { label: 'Already claimed', value: formatAssetQuantity(selectedAllocation.value.claimedAmount, sale.saleAssetId) }
      ];
      createIntent.value = JSON.stringify(intent.payload, null, 2);
      return intent;
    }
    case 'refund': {
      if (!props.authorityAccountId) {
        throw new Error('Choose an account before preparing a refund.');
      }
      if (!selectedAllocation.value) {
        throw new Error('No allocation was found for this sale on the selected account.');
      }
      if (!isLaunchpadAllocationRefundable(sale, selectedAllocation.value)) {
        throw new Error('This allocation is not refundable in the current sale state.');
      }
      const intent = buildLaunchpadRefundIntent({
        authorityAccountId: props.authorityAccountId,
        allocationId: selectedAllocation.value.id
      });
      reviewItems.value = [
        { label: 'Allocation', value: selectedAllocation.value.id },
        {
          label: 'Refund amount',
          value: formatAssetQuantity(selectedAllocation.value.paymentAmount, sale.paymentAssetId)
        }
      ];
      createIntent.value = JSON.stringify(intent.payload, null, 2);
      return intent;
    }
    case 'close': {
      if (!selectedSaleOwnedByAuthority.value) {
        throw new Error('Only the account that created this sale can close it.');
      }
      const intent = buildLaunchpadCloseIntent({
        saleId: sale.id
      });
      reviewItems.value = [
        { label: 'Sale', value: sale.id },
        { label: 'Raised', value: formatAssetQuantity(sale.raised, sale.paymentAssetId) }
      ];
      createIntent.value = JSON.stringify(intent.payload, null, 2);
      return intent;
    }
    case 'finalize': {
      if (!selectedSaleOwnedByAuthority.value) {
        throw new Error('Only the account that created this sale can finalize its activation.');
      }
      const saleAssetMeta = await resolveAssetDefinitionMetadata(props.toriiUrl, sale.saleAssetId, 'Sale asset');
      assertCurrentExecutionRequest(isCurrent);
      const claimInventoryAmount = canonicalizeQuantity(
        seedClaimInventoryAmount.value,
        saleAssetMeta.scale ?? 28,
        'Claim inventory amount',
        { allowZero: true }
      );
      const intent = buildLaunchpadSeedIntent({
        saleId: sale.id,
        claimInventoryAmount
      });
      reviewItems.value = [
        { label: 'Sale', value: sale.id },
        { label: 'Claim inventory amount', value: `${seedClaimInventoryAmount.value} -> ${claimInventoryAmount}` }
      ];
      createIntent.value = JSON.stringify(intent.payload, null, 2);
      return intent;
    }
  }
};

const buildIntent = async (isCurrent: ExecutionRequestGuard) => {
  assertCurrentExecutionRequest(isCurrent);
  if (props.route.mode === 'create') {
    return buildCreateIntent(isCurrent);
  }
  if (props.route.mode === 'detail') {
    return buildDetailIntent(isCurrent);
  }
  throw new Error('Choose a sale or switch to create before preparing a launchpad draft.');
};

const previewPayload = async () => {
  const request = intentRequests.begin();
  const contextKey = launchpadExecutionContextKey.value;
  const isCurrent = () => request.isCurrent() && launchpadExecutionContextKey.value === contextKey;
  draftError.value = null;
  try {
    await buildIntent(isCurrent);
  } catch (caught) {
    if (!isCurrent()) return;
    draftError.value = caught instanceof Error ? caught.message : String(caught);
  }
};

const prepareDraft = async () => {
  intentRequests.invalidate();
  submitRequests.invalidate();
  const draftAttempt = draftRequests.begin();
  const contextKey = launchpadExecutionContextKey.value;
  const toriiUrl = props.toriiUrl;
  const authorityAccountId = props.authorityAccountId?.trim() || null;
  const contractAddress = launchpadContractAddress.value;
  const isCurrent = () =>
    draftAttempt.isCurrent() && launchpadExecutionContextKey.value === contextKey;
  draftBusy.value = true;
  submitBusy.value = false;
  draftError.value = null;
  draftResponseJson.value = '';
  draftRequest.value = null;
  draftResponse.value = null;
  submitError.value = null;
  submitResponseJson.value = '';
  submitPipelineJson.value = '';
  submitPipelineNote.value = '';
  submitPipelineOutcome.value = null;
  try {
    if (!authorityAccountId) {
      throw new Error('Connect a wallet and choose an account before preparing a launchpad draft.');
    }
    if (!contractAddress) {
      throw new Error(
        `No deployed contract address is configured for ${launchpadContractKey}. Sync the registry from a live deployment before preparing Torii drafts.`
      );
    }
    const intent = await buildIntent(isCurrent);
    if (!isCurrent()) return;
    const request: ContractCallDraftRequest = {
      authority: authorityAccountId,
      contract_address: contractAddress,
      entrypoint: intent.entrypoint,
      payload: intent.payload,
      fee_payment: createAuthorityFeePayment()
    };
    const response = await prepareContractCallDraft(props.postCanonicalJson, request, draftAttempt.signal);
    if (!isCurrent()) return;
    draftRequest.value = request;
    draftResponse.value = response;
    draftResponseJson.value = JSON.stringify(response, null, 2);
  } catch (caught) {
    if (!isCurrent()) return;
    draftError.value = caught instanceof Error ? caught.message : String(caught);
  } finally {
    if (isCurrent()) draftBusy.value = false;
  }
};

const submitViaConnect = async () => {
  const request = draftRequest.value;
  const draft = draftResponse.value;
  const submitAttempt = submitRequests.begin();
  const contextKey = launchpadExecutionContextKey.value;
  const isCurrent = () =>
    submitAttempt.isCurrent() &&
    launchpadExecutionContextKey.value === contextKey &&
    draftRequest.value === request &&
    draftResponse.value === draft;
  submitBusy.value = true;
  submitError.value = null;
  submitResponseJson.value = '';
  submitPipelineJson.value = '';
  submitPipelineNote.value = '';
  submitPipelineOutcome.value = null;
  try {
    if (!request || !draft) {
      throw new Error('Prepare a draft before requesting a wallet signature.');
    }
    const response = await props.submitDraftViaConnect({
      request,
      draft,
      signal: submitAttempt.signal
    });
    if (!isCurrent()) return;
    submitResponseJson.value = JSON.stringify(response.response, null, 2);
    submitPipelineOutcome.value = response.pipelineOutcome;
    if (response.pipelineStatus) {
      submitPipelineJson.value = JSON.stringify(response.pipelineStatus, null, 2);
      submitPipelineNote.value = response.pipelineOutcome === 'failed'
        ? `Pipeline failed with ${response.pipelineStatus.status.kind}.`
        : response.pipelineOutcome === 'succeeded'
          ? `Pipeline confirmation reached ${response.pipelineStatus.status.kind}.`
          : `Latest pipeline status is ${response.pipelineStatus.status.kind}; waiting for Applied can continue after refresh.`;
    } else if (response.response.tx_hash_hex) {
      submitPipelineNote.value = 'Detached submit returned a transaction hash, but pipeline status is not visible yet.';
    }
    if (response.pipelineOutcome === 'succeeded') {
      await Promise.all([loadSales(), loadAllocations(), loadCurrentSlot()]);
      if (isCurrent() && props.route.mode === 'create' && sales.value.some((sale) => sale.id === request.payload?.sale)) {
        emit('navigate', { mode: 'detail', id: createSaleId.value.trim(), replace: true });
      }
    }
  } catch (caught) {
    if (!isCurrent()) return;
    submitError.value = caught instanceof Error ? caught.message : String(caught);
  } finally {
    if (isCurrent()) submitBusy.value = false;
  }
};

const handlePrimaryAction = async () => {
  if (props.route.mode === 'list') return;
  if (!launchpadRegistryStatus.value.ready) {
    draftError.value = launchpadRegistryStatus.value.reason || 'Launchpad is unavailable on the selected network.';
    return;
  }
  if (!props.authorityAccountId) {
    emit('open-connect');
    return;
  }
  if (!draftResponse.value) {
    await prepareDraft();
    return;
  }
  if (!props.connectReady) {
    emit('open-connect');
    return;
  }
  await submitViaConnect();
};
</script>

<template>
  <div class="view-frame stack">
    <section class="panel is-hero">
      <p class="eyebrow">Launchpad</p>
      <h2 class="panel-title">{{ currentFlowLabel }}</h2>
      <p class="panel-subtitle">{{ currentSummary }}</p>
      <div class="action-row">
        <button class="button is-ghost" type="button" @click="emit('navigate', { mode: 'list' })">Browse sales</button>
        <button class="button" type="button" @click="emit('navigate', { mode: 'create' })">Create sale</button>
      </div>
    </section>

    <div class="notice is-warn">{{ writeGateReason }}</div>
    <div v-if="salesError" class="notice is-danger">{{ salesError }}</div>
    <div v-if="allocationsError" class="notice is-danger">{{ allocationsError }}</div>

    <section v-if="route.mode === 'list'" class="list-grid">
      <article v-for="sale in sales" :key="sale.id" class="panel module-card">
        <div class="module-meta">
          <p class="eyebrow">{{ assetLabel(sale.saleAssetId) }}</p>
          <span class="tag" :class="stageTone(saleStage(sale))">
            {{ saleStage(sale) }}
          </span>
        </div>
        <h3 class="panel-title">{{ sale.id }}</h3>
        <p class="panel-subtitle">
          Raise {{ formatAssetQuantity(sale.hardCap, sale.paymentAssetId) }} against
          {{ assetLabel(sale.saleAssetId) }} inventory.
        </p>
        <div class="summary-list">
          <div>
            <span>Raised</span>
            <strong>{{ formatAssetQuantity(sale.raised, sale.paymentAssetId) }}</strong>
          </div>
          <div>
            <span>Sold</span>
            <strong>{{ formatAssetQuantity(sale.sold, sale.saleAssetId) }}</strong>
          </div>
          <div>
            <span>Claim window</span>
            <strong>{{ claimWindowLabel(sale) }}</strong>
          </div>
          <div>
            <span>Readiness</span>
            <strong>
              {{ saleReadinessLabel(sale, null, allocations.some((allocation) => allocation.saleId === sale.id)) }}
            </strong>
          </div>
        </div>
        <div class="progress">
          <span :style="{ width: `${saleProgress(sale) * 100}%` }"></span>
        </div>
        <button class="button" type="button" @click="emit('navigate', { mode: 'detail', id: sale.id })">
          Open sale
        </button>
      </article>

      <article v-if="!salesBusy && !sales.length" class="panel module-card">
        <div class="module-meta">
          <p class="eyebrow">Empty</p>
          <span class="tag is-muted">No live sales</span>
        </div>
        <h3 class="panel-title">No launchpad sales found</h3>
        <p class="panel-subtitle">
          This endpoint is readable, but no sale state was discovered under the launchpad factory yet.
        </p>
      </article>
    </section>

    <div v-else class="split-grid split-grid--trade">
      <section class="panel">
        <div v-if="!authorityAccountId" class="notice is-warn onboarding-note">
          <div class="stack stack--tight">
            <strong>Connect a wallet or choose a watch account before preparing a launchpad action.</strong>
            <span>{{ nextActionHint }}</span>
          </div>
          <button class="button is-soft" type="button" @click="emit('open-connect')">
            Open wallet and account setup
          </button>
        </div>

        <template v-if="route.mode === 'detail' && selected">
          <div class="section-head section-head--spread">
            <div>
              <p class="eyebrow">{{ assetLabel(selected.saleAssetId) }}</p>
              <h3 class="panel-title">{{ selected.id }}</h3>
              <p class="panel-subtitle">
                Raise {{ formatAssetQuantity(selected.hardCap, selected.paymentAssetId) }} using
                {{ assetLabel(selected.paymentAssetId) }}.
              </p>
            </div>
          </div>

          <div class="summary-list">
            <div>
              <span>Status</span>
              <strong>{{ saleStage(selected) }}</strong>
            </div>
            <div>
              <span>Sale owner</span>
              <strong class="mono">{{ selected.ownerAccountId || '--' }}</strong>
            </div>
            <div>
              <span>Raised</span>
              <strong>{{ formatAssetQuantity(selected.raised, selected.paymentAssetId) }}</strong>
            </div>
            <div>
              <span>Sold</span>
              <strong>{{ formatAssetQuantity(selected.sold, selected.saleAssetId) }}</strong>
            </div>
            <div>
              <span>Claim inventory</span>
              <strong>{{ formatAssetQuantity(selected.claimInventory, selected.saleAssetId) }}</strong>
            </div>
            <div>
              <span>Claim window</span>
              <strong>{{ claimWindowLabel(selected) }}</strong>
            </div>
            <div>
              <span>Next action</span>
              <strong>{{ saleReadinessLabel(selected, selectedAllocation) }}</strong>
            </div>
          </div>

          <label v-if="saleAllocations.length" class="field">
            <span>Your allocation</span>
            <select v-model="selectedAllocationId" class="input mono" :disabled="saleAllocations.length === 1">
              <option v-if="saleAllocations.length > 1" value="" disabled>Choose an allocation</option>
              <option v-for="allocation in saleAllocations" :key="allocation.id" :value="allocation.id">
                {{ allocation.id }}
              </option>
            </select>
          </label>
          <div v-if="allocationSelectionRequired" class="notice is-warn">
            This account has multiple allocations for the sale. Choose the exact position to claim or refund.
          </div>

          <div v-if="selectedAllocation" class="summary-list">
            <div>
              <span>Your allocation</span>
              <strong class="mono">{{ selectedAllocation.id }}</strong>
            </div>
            <div>
              <span>Payment</span>
              <strong>{{ formatAssetQuantity(selectedAllocation.paymentAmount, selected.paymentAssetId) }}</strong>
            </div>
            <div>
              <span>Sale amount</span>
              <strong>{{ formatAssetQuantity(selectedAllocation.saleAmount, selected.saleAssetId) }}</strong>
            </div>
            <div>
              <span>Claimed</span>
              <strong>{{ formatAssetQuantity(selectedAllocation.claimedAmount, selected.saleAssetId) }}</strong>
            </div>
            <div>
              <span>Vested now</span>
              <strong>
                {{
                  selectedVestedAmount === null
                    ? '--'
                    : formatAssetQuantity(selectedVestedAmount, selected.saleAssetId)
                }}
              </strong>
            </div>
            <div>
              <span>Refunded</span>
              <strong>{{ selectedAllocation.refunded ? 'yes' : 'no' }}</strong>
            </div>
          </div>

          <div v-if="availableActions.length" class="subtabs">
            <button
              v-for="action in availableActions"
              :key="action"
              class="subtab"
              :class="{ 'is-active': detailAction === action }"
              type="button"
              @click="detailAction = action"
            >
              {{ action === 'finalize' ? 'finalize activation' : action }}
            </button>
          </div>

          <div v-else-if="authorityAccountId" class="notice is-warn">
            {{ nextActionHint }}
          </div>

          <div v-if="detailAction === 'contribute' && detailActionAvailable" class="form-grid">
            <label class="field">
              <span>New allocation id</span>
              <input v-model="contributeAllocationId" class="input mono" placeholder="alloc-alpha" />
            </label>
            <label class="field">
              <span>Payment amount</span>
              <input v-model="contributeAmount" class="input" inputmode="decimal" />
            </label>
          </div>
          <label v-if="detailAction === 'finalize' && detailActionAvailable" class="field">
            <span>Claim inventory amount</span>
            <input v-model="seedClaimInventoryAmount" class="input" inputmode="decimal" />
          </label>
        </template>

        <template v-else-if="route.mode === 'create'">
          <div class="section-head section-head--spread">
            <div>
              <p class="eyebrow">Create</p>
              <h3 class="panel-title">Configure sale</h3>
              <p class="panel-subtitle">The fields stay human-readable while the normalized payload remains visible beside them.</p>
            </div>
          </div>

          <div class="form-grid">
            <label class="field">
              <span>Sale id</span>
              <input v-model="createSaleId" class="input" placeholder="sora-index" />
            </label>
            <label class="field">
              <span>Sale asset</span>
              <select v-model="createToken" class="input">
                <option :value="true">Create a token</option>
                <option :value="false">Use an existing asset</option>
              </select>
            </label>
            <template v-if="createToken">
              <label class="field"><span>Token handle in {{ owningDomain }}</span><input v-model="tokenHandle" class="input" /></label>
              <label class="field"><span>Initial supply</span><input v-model="initialSupply" class="input" inputmode="decimal" /></label>
              <label class="field"><span>Claim inventory</span><input v-model="claimInventory" class="input" inputmode="decimal" /></label>
              <label class="field"><span>Seed inventory</span><input v-model="seedInventory" class="input" inputmode="decimal" /></label>
            </template>
            <label v-else class="field">
              <span>Sale asset id or alias</span>
              <input v-model="createSaleAssetId" class="input mono" placeholder="Asset id or alias" />
            </label>
            <label class="field">
              <span>Payment asset id or alias</span>
              <input v-model="createPaymentAssetId" class="input mono" placeholder="xor#universal" />
            </label>
            <label class="field">
              <span>Treasury account</span>
              <input v-model="createTreasuryAccountId" class="input mono" placeholder="i105..." />
            </label>
            <label class="field">
              <span>Unit price</span>
              <input v-model="createUnitPrice" class="input" inputmode="decimal" />
            </label>
            <label class="field">
              <span>Soft cap</span>
              <input v-model="createSoftCap" class="input" inputmode="decimal" />
            </label>
            <label class="field">
              <span>Hard cap</span>
              <input v-model="createHardCap" class="input" inputmode="decimal" />
            </label>
            <label class="field">
              <span>Claim start slot</span>
              <input v-model="createClaimStartSlot" class="input mono" inputmode="numeric" />
            </label>
            <label class="field">
              <span>Claim end slot</span>
              <input v-model="createClaimEndSlot" class="input mono" inputmode="numeric" />
            </label>
          </div>
        </template>

        <div class="action-row action-row--trade">
          <button class="button is-ghost" type="button" :disabled="!detailActionAvailable" @click="previewPayload">
            Preview payload
          </button>
          <button class="button" type="button" :disabled="executionActionDisabled" @click="handlePrimaryAction">
            {{ primaryActionLabel }}
          </button>
        </div>

        <div v-if="draftError" class="notice is-danger">{{ draftError }}</div>
        <div v-if="submitError" class="notice is-danger">{{ submitError }}</div>
        <div
          v-if="submitPipelineNote"
          class="notice"
          :class="submitPipelineOutcome === 'failed'
            ? 'is-danger'
            : submitPipelineOutcome === 'succeeded'
              ? 'is-success'
              : 'is-warn'"
        >
          {{ submitPipelineNote }}
        </div>

        <div class="summary-list">
          <div>
            <span>State</span>
            <strong>{{ executionState }}</strong>
          </div>
          <div>
            <span>Next step</span>
            <strong>{{ nextActionHint }}</strong>
          </div>
          <div>
            <span>Current slot</span>
            <strong>{{ currentSlot ?? '--' }}</strong>
          </div>
        </div>
      </section>

      <section class="panel trade-sidebar">
        <div class="stack stack--tight">
          <p class="eyebrow">Review</p>
          <h3 class="panel-title">{{ currentFlowLabel }}</h3>
          <p class="panel-subtitle">Human-readable sale state stays first, and the raw payload plus responses remain visible underneath it.</p>
        </div>

        <div class="summary-list">
          <div>
            <span>Contract</span>
            <strong class="mono">{{ launchpadContractKey }}</strong>
          </div>
          <div>
            <span>Authority</span>
            <strong class="mono">{{ authorityAccountId || '--' }}</strong>
          </div>
          <div>
            <span>Connect</span>
            <strong>{{ connectReady ? 'ready' : 'needed' }}</strong>
          </div>
          <div>
            <span>Mode</span>
            <strong>{{ route.mode === 'detail' ? detailAction : route.mode }}</strong>
          </div>
        </div>

        <div v-if="reviewItems.length" class="summary-list">
          <div v-for="item in reviewItems" :key="item.label">
            <span>{{ item.label }}</span>
            <strong class="mono">{{ item.value }}</strong>
          </div>
        </div>
      </section>
    </div>

    <ExecutionInspector
      title="Launchpad inspector"
      subtitle="Human sale state stays in the main surface, while the raw payload and Torii responses remain visible here."
      :summary="launchpadInspectorSummary"
      :entries="launchpadInspectorEntries"
      empty-copy="Preview or prepare a launchpad flow and the payload stream will appear here."
    />
  </div>
</template>
