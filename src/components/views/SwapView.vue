<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import ExecutionInspector from '@/components/ExecutionInspector.vue';
import { Icons } from '@/components/ui/Icons';
import { DEFAULT_SWAP_TOKENS, TOKEN_ASSET_ALIASES, TOKEN_SYMBOLS } from '@/data/soraswap';
import {
  resolveAssetDefinitionMetadata,
  resolveTokenAssetMetadata,
  type TokenAssetMetadata
} from '@/services/assets';
import {
  canonicalizeInteger,
  canonicalizeQuantity,
  floorQuantityByRatio,
  isPositiveQuantity,
  quantityToScaledInteger
} from '@/services/amounts';
import {
  createAuthorityFeePayment,
  fetchDlmmMirrorState,
  fetchDlmmPoolConfig,
  prepareContractCallDraft,
  quoteDlmmActiveBin
} from '@/services/contracts';
import { formatNumber } from '@/services/format';
import { buildDlmmAddLiquidityIntent, buildSwapIntent, type PerpsSwapIntentInput } from '@/services/intents';
import { createLatestRequestGate } from '@/services/latestRequest';
import {
  loadOptionSeries,
  loadOptionTickets,
  loadPerpsPositions
} from '@/services/liveSoraswap';
import {
  getContractRoleRegistryStatus,
  type ContractRole
} from '@/services/registry';
import type {
  AccountAssetItem,
  ContractCallDraftRequest,
  ContractCallResponse,
  ContractCallSubmitResult,
  DlmmMirrorState,
  DlmmPoolConfig,
  LiveOptionSeries,
  LiveOptionTicket,
  LivePerpsPosition,
  PipelineStatusOutcome,
  ToriiCanonicalJsonPost,
  TradeMode
} from '@/types';

type TokenSymbol = (typeof TOKEN_SYMBOLS)[number];
type PickerTarget = 'pay' | 'receive' | null;
type RecentPair = { from: TokenSymbol; to: TokenSymbol };

interface TokenBalanceDetail {
  token: TokenSymbol;
  metadata: TokenAssetMetadata | null;
  quantity: string;
  formattedQuantity: string;
  sortableQuantity: number;
  scale: number | null;
  canUseShortcuts: boolean;
}

const STORAGE_KEYS = {
  favoriteTokens: 'soraswap.favoriteTokens',
  recentPairs: 'soraswap.recentPairs',
  tradeMode: 'soraswap.tradeMode'
} as const;

const readStoredJson = <T,>(key: string, fallback: T): T => {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

const writeStoredJson = (key: string, value: unknown) => {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage failures
  }
};

const props = defineProps<{
  payToken?: string;
  receiveToken?: string;
  writeGateReason: string;
  toriiUrl: string;
  networkId: string | null;
  authorityAccountId: string | null;
  connectReady: boolean;
  walletAssets: AccountAssetItem[];
  postCanonicalJson: ToriiCanonicalJsonPost;
  submitDraftViaConnect: (input: {
    request: ContractCallDraftRequest;
    draft: ContractCallResponse;
    signal: AbortSignal;
  }) => Promise<ContractCallSubmitResult>;
}>();

const emit = defineEmits<{
  (e: 'update-route', payload: { swapFrom: string; swapTo: string; replace?: boolean }): void;
  (e: 'open-connect'): void;
}>();

const TRADE_MODE_ROLE: Record<TradeMode, ContractRole> = {
  Spot: 'spotPool',
  Perps: 'perpsEngine',
  Options: 'optionsFactory'
};
const getModeRegistryStatus = (tradeMode: TradeMode) =>
  getContractRoleRegistryStatus(TRADE_MODE_ROLE[tradeMode], props.networkId);

const tokens = [...TOKEN_SYMBOLS] as TokenSymbol[];
const tokenAliasSymbols = tokens.filter((token) => Boolean(TOKEN_ASSET_ALIASES[token]));

const resolveToken = (value: string | undefined, fallback: TokenSymbol): TokenSymbol => {
  const normalized = (value || '').toUpperCase();
  return tokens.some((token) => token === normalized) ? (normalized as TokenSymbol) : fallback;
};

const resolveStoredMode = () => {
  const stored = readStoredJson<string | null>(STORAGE_KEYS.tradeMode, null);
  return stored === 'Perps' || stored === 'Options' || stored === 'Spot' ? stored : 'Spot';
};

const payToken = ref<TokenSymbol>(resolveToken(props.payToken, DEFAULT_SWAP_TOKENS.pay));
const receiveToken = ref<TokenSymbol>(resolveToken(props.receiveToken, DEFAULT_SWAP_TOKENS.receive));
const mode = ref<TradeMode>(resolveStoredMode());
const spotAction = ref<'swap' | 'liquidity'>('swap');
const addingLiquidity = computed(() => mode.value === 'Spot' && spotAction.value === 'liquidity');
const positionId = ref('ui_lp_' + Date.now());
const liquidityBin = ref('');
const baseDeposit = ref('1');
const quoteDeposit = ref('1');
const minimumShares = ref('1');
const activeMutationStatus = computed(() => {
  const status = getModeRegistryStatus(mode.value);
  if (status.ready && mode.value === 'Spot' && spotAction.value === 'swap') {
    return getContractRoleRegistryStatus('spotRouter', props.networkId);
  }
  return status;
});
const amountIn = ref('100');
const slippage = ref('0.50');
const perpsDirection = ref<'Long' | 'Short'>('Long');
const perpsAction = ref<'open' | 'modify' | 'addMargin' | 'removeMargin' | 'close' | 'syncFunding' | 'liquidationPass'>('open');
const perpsMarketId = ref('1');
const perpsPositionId = ref('');
const perpsSize = ref('300');
const perpsLeverageBps = ref('10000');
const perpsMaxPositions = ref('10');
const optionsAction = ref<'buyShout' | 'buyOutperformance' | 'exerciseShout' | 'exerciseOutperformance'>('buyShout');
const optionsSeriesId = ref('');
const optionsTicketId = ref('');
const optionsContracts = ref('1');
const pickerTarget = ref<PickerTarget>(null);
const pickerSearch = ref('');
const favoriteTokens = ref<TokenSymbol[]>(
  readStoredJson<string[]>(STORAGE_KEYS.favoriteTokens, []).filter((token) => tokens.includes(token as TokenSymbol)) as TokenSymbol[]
);
const recentPairs = ref<RecentPair[]>(
  readStoredJson<RecentPair[]>(STORAGE_KEYS.recentPairs, []).filter(
    (pair) => tokens.includes(pair.from as TokenSymbol) && tokens.includes(pair.to as TokenSymbol)
  )
);
const intentJson = ref('');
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
const tokenMetadataLoaded = ref(false);
const tokenMetadata = ref<Record<string, TokenAssetMetadata | null>>(
  Object.fromEntries(tokens.map((token) => [token, null]))
);
const spotPoolConfig = ref<DlmmPoolConfig | null>(null);
const spotMirrorState = ref<DlmmMirrorState | null>(null);
const spotPoolConfigError = ref<string | null>(null);
const spotQuoteQuantity = ref<string | null>(null);
const spotQuoteError = ref<string | null>(null);
const livePerpsPositions = ref<LivePerpsPosition[]>([]);
const livePerpsError = ref<string | null>(null);
const liveOptionSeries = ref<LiveOptionSeries[]>([]);
const optionSeriesError = ref<string | null>(null);
const optionTicketsError = ref<string | null>(null);
const liveOptionsError = computed(() => optionSeriesError.value || optionTicketsError.value);
const liveOptionTickets = ref<LiveOptionTicket[]>([]);

let tokenMetadataRequestId = 0;
let spotPoolRequestId = 0;
let spotQuoteRequestId = 0;
let optionSeriesRequestId = 0;
let optionTicketsRequestId = 0;
let perpsPositionsRequestId = 0;
const intentRequests = createLatestRequestGate();
const draftRequests = createLatestRequestGate();
const submitRequests = createLatestRequestGate();

const createRemoteStateKey = (...parts: Array<string | null>) => JSON.stringify(parts);
const approvedAuthorityAccountId = computed(() => props.authorityAccountId?.trim() || null);
const configuredContractAddress = (role: ContractRole) => {
  const status = getContractRoleRegistryStatus(role, props.networkId);
  return status.ready ? status.contractAddress : null;
};

const spotPoolLoadContext = computed(() => {
  const contractAddress = configuredContractAddress('spotPool');
  return {
    key: createRemoteStateKey(props.toriiUrl, approvedAuthorityAccountId.value, contractAddress),
    toriiUrl: props.toriiUrl,
    authorityAccountId: approvedAuthorityAccountId.value,
    contractAddress
  };
});

const optionSeriesLoadContext = computed(() => {
  const factoryContractAddress = configuredContractAddress('optionsFactory');
  return {
    key: createRemoteStateKey(props.toriiUrl, factoryContractAddress),
    toriiUrl: props.toriiUrl,
    factoryContractAddress
  };
});

const optionTicketsLoadContext = computed(() => {
  const contractAddress = configuredContractAddress('optionsFactory');
  return {
    key: createRemoteStateKey(props.toriiUrl, approvedAuthorityAccountId.value, contractAddress),
    toriiUrl: props.toriiUrl,
    authorityAccountId: approvedAuthorityAccountId.value,
    contractAddress
  };
});

const perpsPositionsLoadContext = computed(() => {
  const contractAddress = configuredContractAddress('perpsEngine');
  return {
    key: createRemoteStateKey(props.toriiUrl, approvedAuthorityAccountId.value, contractAddress),
    toriiUrl: props.toriiUrl,
    authorityAccountId: approvedAuthorityAccountId.value,
    contractAddress
  };
});

const spotQuoteLoadContext = computed(() => {
  const contractAddress = configuredContractAddress('spotRouter');
  return {
    key: createRemoteStateKey(props.toriiUrl, approvedAuthorityAccountId.value, contractAddress),
    toriiUrl: props.toriiUrl,
    authorityAccountId: approvedAuthorityAccountId.value,
    contractAddress
  };
});

const executionContextKey = computed(() =>
  createRemoteStateKey(
    props.toriiUrl,
    props.networkId,
    approvedAuthorityAccountId.value,
    configuredContractAddress('spotPool'),
    configuredContractAddress('spotRouter'),
    configuredContractAddress('perpsEngine'),
    configuredContractAddress('optionsFactory')
  )
);

const selectAlternateToken = (selected: TokenSymbol, source: readonly TokenSymbol[]) =>
  source.find((token) => token !== selected) || selected;

const formatTokenQuantity = (quantity: string, _scale: number | null, digits = 4) =>
  formatNumber(quantity, digits);

watch(
  () => props.toriiUrl,
  async (nextToriiUrl) => {
    const requestId = tokenMetadataRequestId + 1;
    tokenMetadataRequestId = requestId;
    tokenMetadataLoaded.value = false;

    const nextMetadata = Object.fromEntries(tokens.map((token) => [token, null])) as Record<string, TokenAssetMetadata | null>;
    tokenMetadata.value = nextMetadata;
    await Promise.all(
      tokenAliasSymbols.map(async (token) => {
        try {
          nextMetadata[token] = await resolveTokenAssetMetadata(nextToriiUrl, token);
        } catch {
          nextMetadata[token] = null;
        }
      })
    );

    if (requestId !== tokenMetadataRequestId) return;
    tokenMetadata.value = nextMetadata;
    tokenMetadataLoaded.value = true;
  },
  { immediate: true }
);

watch(
  () => spotPoolLoadContext.value.key,
  async () => {
    const context = spotPoolLoadContext.value;
    const requestId = spotPoolRequestId + 1;
    spotPoolRequestId = requestId;
    spotPoolConfig.value = null;
    spotMirrorState.value = null;
    spotPoolConfigError.value = null;

    if (!context.authorityAccountId || !context.contractAddress) {
      return;
    }

    try {
      const config = await fetchDlmmPoolConfig(
        props.postCanonicalJson,
        context.authorityAccountId,
        context.contractAddress
      );
      if (requestId !== spotPoolRequestId) return;
      const mirrorState = await fetchDlmmMirrorState(
        props.postCanonicalJson,
        context.authorityAccountId,
        context.contractAddress
      );
      if (requestId !== spotPoolRequestId) return;
      spotPoolConfig.value = config;
      spotMirrorState.value = mirrorState;
      spotPoolConfigError.value = null;
    } catch (caught) {
      if (requestId !== spotPoolRequestId) return;
      spotPoolConfigError.value = caught instanceof Error ? caught.message : String(caught);
    }
  },
  { immediate: true }
);

watch(
  () => optionSeriesLoadContext.value.key,
  async () => {
    const context = optionSeriesLoadContext.value;
    const requestId = optionSeriesRequestId + 1;
    optionSeriesRequestId = requestId;
    liveOptionSeries.value = [];
    optionSeriesError.value = null;
    optionsSeriesId.value = '';

    if (!context.factoryContractAddress) {
      return;
    }

    try {
      const series = await loadOptionSeries(context.toriiUrl, context.factoryContractAddress);
      if (requestId !== optionSeriesRequestId) return;
      liveOptionSeries.value = series;
    } catch (caught) {
      if (requestId !== optionSeriesRequestId) return;
      optionSeriesError.value = caught instanceof Error ? caught.message : String(caught);
    }
  },
  { immediate: true }
);

watch(
  () => optionTicketsLoadContext.value.key,
  async () => {
    const context = optionTicketsLoadContext.value;
    const requestId = optionTicketsRequestId + 1;
    optionTicketsRequestId = requestId;
    liveOptionTickets.value = [];
    optionTicketsError.value = null;
    optionsTicketId.value = '';
    if (optionsAction.value.startsWith('exercise')) {
      optionsSeriesId.value = '';
    }

    if (!context.authorityAccountId || !context.contractAddress) {
      return;
    }

    try {
      const tickets = await loadOptionTickets(
        context.toriiUrl,
        context.contractAddress,
        context.authorityAccountId
      );
      if (requestId !== optionTicketsRequestId) return;
      liveOptionTickets.value = tickets;
    } catch (caught) {
      if (requestId !== optionTicketsRequestId) return;
      optionTicketsError.value = caught instanceof Error ? caught.message : String(caught);
    }
  },
  { immediate: true }
);

watch(
  () => perpsPositionsLoadContext.value.key,
  async () => {
    const context = perpsPositionsLoadContext.value;
    const requestId = perpsPositionsRequestId + 1;
    perpsPositionsRequestId = requestId;
    livePerpsPositions.value = [];
    livePerpsError.value = null;
    perpsPositionId.value = '';

    if (!context.authorityAccountId || !context.contractAddress) {
      return;
    }

    try {
      const positions = await loadPerpsPositions(
        context.toriiUrl,
        context.contractAddress,
        context.authorityAccountId
      );
      if (requestId !== perpsPositionsRequestId) return;
      livePerpsPositions.value = positions;
    } catch (caught) {
      if (requestId !== perpsPositionsRequestId) return;
      livePerpsError.value = caught instanceof Error ? caught.message : String(caught);
    }
  },
  { immediate: true }
);

watch(
  () => [props.payToken, props.receiveToken],
  ([nextPay, nextReceive]) => {
    payToken.value = resolveToken(nextPay, DEFAULT_SWAP_TOKENS.pay);
    receiveToken.value = resolveToken(nextReceive, DEFAULT_SWAP_TOKENS.receive);
  },
  { immediate: true }
);

const recordRecentPair = (from: TokenSymbol, to: TokenSymbol) => {
  if (!from || !to || from === to) return;
  recentPairs.value = [{ from, to }, ...recentPairs.value.filter((pair) => pair.from !== from || pair.to !== to)].slice(0, 6);
  writeStoredJson(STORAGE_KEYS.recentPairs, recentPairs.value);
};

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
  if (clearIntent) {
    intentJson.value = '';
  }
};

watch([payToken, receiveToken], ([from, to]) => {
  if (from === to) {
    receiveToken.value = from === DEFAULT_SWAP_TOKENS.receive ? DEFAULT_SWAP_TOKENS.pay : DEFAULT_SWAP_TOKENS.receive;
    return;
  }
  emit('update-route', { swapFrom: from, swapTo: to });
  recordRecentPair(from, to);
});

watch(mode, (next) => {
  writeStoredJson(STORAGE_KEYS.tradeMode, next);
});

watch(
  [
    mode,
    spotAction,
    positionId,
    liquidityBin,
    baseDeposit,
    quoteDeposit,
    minimumShares,
    amountIn,
    slippage,
    perpsDirection,
    perpsAction,
    perpsMarketId,
    perpsPositionId,
    perpsSize,
    perpsLeverageBps,
    perpsMaxPositions,
    optionsAction,
    optionsSeriesId,
    optionsTicketId,
    optionsContracts,
    executionContextKey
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

const favoriteSet = computed(() => new Set(favoriteTokens.value));

const flipPair = () => {
  if (mode.value === 'Spot' && spotPickerTokens.value.length < 2) {
    return;
  }
  const currentPay = payToken.value;
  payToken.value = receiveToken.value;
  receiveToken.value = currentPay;
};

const openTokenPicker = (target: Exclude<PickerTarget, null>) => {
  pickerTarget.value = target;
  pickerSearch.value = '';
};

const closeTokenPicker = () => {
  pickerTarget.value = null;
  pickerSearch.value = '';
};

const toggleFavoriteToken = (token: TokenSymbol) => {
  favoriteTokens.value = favoriteSet.value.has(token)
    ? favoriteTokens.value.filter((item) => item !== token)
    : [token, ...favoriteTokens.value.filter((item) => item !== token)].slice(0, 6);
  writeStoredJson(STORAGE_KEYS.favoriteTokens, favoriteTokens.value);
};

const selectToken = (token: TokenSymbol) => {
  if (pickerTarget.value === 'pay') {
    payToken.value = token;
  } else if (pickerTarget.value === 'receive') {
    receiveToken.value = token;
  }
  closeTokenPicker();
};

const applyRecentPair = (pair: RecentPair) => {
  payToken.value = pair.from;
  receiveToken.value = pair.to;
};

const walletAssetsByDefinitionId = computed(() => {
  const map = new Map<string, AccountAssetItem>();
  props.walletAssets.forEach((asset) => {
    map.set(asset.asset, asset);
    if (asset.asset_alias) {
      map.set(asset.asset_alias, asset);
    }
  });
  return map;
});

const tokenBalanceDetails = computed<Record<string, TokenBalanceDetail>>(() =>
  Object.fromEntries(
    tokens.map((token) => {
      const metadata = tokenMetadata.value[token] || null;
      const matchedAsset = metadata
        ? walletAssetsByDefinitionId.value.get(metadata.id) || (metadata.alias ? walletAssetsByDefinitionId.value.get(metadata.alias) : undefined)
        : undefined;
      const quantity = matchedAsset?.quantity || '0';
      const scale = metadata?.scale ?? null;
      const sortableQuantity = Number(quantity);

      return [
        token,
        {
          token,
          metadata,
          quantity,
          formattedQuantity: formatTokenQuantity(quantity, scale),
          sortableQuantity: Number.isFinite(sortableQuantity) ? sortableQuantity : 0,
          scale,
          canUseShortcuts: scale !== null && isPositiveQuantity(quantity)
        } satisfies TokenBalanceDetail
      ];
    })
  )
);

const balanceNumber = (token: TokenSymbol) => tokenBalanceDetails.value[token]?.sortableQuantity || 0;
const currentPayBalanceDetail = computed(() => tokenBalanceDetails.value[payToken.value]);
const canUseAmountShortcuts = computed(
  () => mode.value !== 'Options' && (currentPayBalanceDetail.value?.canUseShortcuts || false)
);
const currentPayBalanceLabel = computed(() => {
  if (!props.authorityAccountId) {
    return 'Set an account to load balances';
  }
  const detail = currentPayBalanceDetail.value;
  return `${detail.formattedQuantity} ${payToken.value}`;
});

const applyAmountShortcut = (percent: number) => {
  const detail = currentPayBalanceDetail.value;
  if (!detail || detail.scale === null) return;
  amountIn.value = floorQuantityByRatio(
    detail.quantity,
    BigInt(percent),
    100n,
    detail.scale,
    `${detail.token} balance`
  );
};

const tokenByDefinitionId = computed(() =>
  Object.fromEntries(
    tokenAliasSymbols
      .map((token) => {
        const metadata = tokenMetadata.value[token];
        return metadata ? [metadata.id, token] : null;
      })
      .filter(Boolean) as Array<[string, TokenSymbol]>
  )
);

const liveSpotPair = computed<readonly TokenSymbol[]>(() => {
  const config = spotPoolConfig.value;
  if (!config) return [];
  const baseToken = tokenByDefinitionId.value[config.baseAssetId];
  const quoteToken = tokenByDefinitionId.value[config.quoteAssetId];
  return baseToken && quoteToken && baseToken !== quoteToken ? [baseToken, quoteToken] : [];
});

const spotPickerTokens = computed<readonly TokenSymbol[]>(() => {
  if (liveSpotPair.value.length === 2) {
    return liveSpotPair.value;
  }
  const resolvedTokens = tokenAliasSymbols.filter((token) => Boolean(tokenMetadata.value[token]));
  if (resolvedTokens.length >= 2) {
    return resolvedTokens;
  }
  return tokenAliasSymbols;
});

watch(
  [mode, spotPickerTokens],
  () => {
    if (mode.value !== 'Spot' || spotPickerTokens.value.length === 0) return;

    const allowedTokens = new Set(spotPickerTokens.value);
    let nextPay = payToken.value;
    let nextReceive = receiveToken.value;

    if (!allowedTokens.has(nextPay)) {
      nextPay = spotPickerTokens.value.includes(DEFAULT_SWAP_TOKENS.pay) ? DEFAULT_SWAP_TOKENS.pay : spotPickerTokens.value[0];
    }
    if (!allowedTokens.has(nextReceive) || nextReceive === nextPay) {
      nextReceive = selectAlternateToken(nextPay, spotPickerTokens.value);
    }

    if (nextPay !== payToken.value) {
      payToken.value = nextPay;
    }
    if (nextReceive !== receiveToken.value) {
      receiveToken.value = nextReceive;
    }
  },
  { immediate: true }
);

const displayedRecentPairs = computed(() => {
  if (mode.value !== 'Spot') return recentPairs.value;
  const allowedTokens = new Set(spotPickerTokens.value);
  return recentPairs.value.filter((pair) => allowedTokens.has(pair.from) && allowedTokens.has(pair.to) && pair.from !== pair.to);
});
const spotPairLocked = computed(() => mode.value === 'Spot' && liveSpotPair.value.length === 2);

const visibleFavoriteTokens = computed(() => {
  if (mode.value !== 'Spot') return favoriteTokens.value;
  const allowedTokens = new Set(spotPickerTokens.value);
  return favoriteTokens.value.filter((token) => allowedTokens.has(token));
});

const pickerHeading = computed(() => (pickerTarget.value === 'pay' ? 'Choose pay token' : 'Choose receive token'));
const pickerTokens = computed(() => {
  const search = pickerSearch.value.trim().toLowerCase();
  const sourceTokens = mode.value === 'Spot' ? [...spotPickerTokens.value] : [...tokens];
  return sourceTokens
    .filter((token) => {
      if (!search) return true;
      const alias = tokenMetadata.value[token]?.alias || TOKEN_ASSET_ALIASES[token] || '';
      return token.toLowerCase().includes(search) || alias.toLowerCase().includes(search);
    })
    .sort((left, right) => {
      const favoriteDiff = Number(favoriteSet.value.has(right)) - Number(favoriteSet.value.has(left));
      if (favoriteDiff) return favoriteDiff;
      const balanceDiff = balanceNumber(right) - balanceNumber(left);
      if (balanceDiff) return balanceDiff;
      return tokens.indexOf(left) - tokens.indexOf(right);
    });
});

const selectedPerpsPosition = computed(
  () => livePerpsPositions.value.find((position) => position.id === perpsPositionId.value) || null
);
const selectedOptionsSeries = computed(
  () => liveOptionSeries.value.find((series) => series.id === optionsSeriesId.value) || null
);
const selectedOptionsTicket = computed(
  () => liveOptionTickets.value.find((ticket) => ticket.id === optionsTicketId.value) || null
);
const optionSeriesForPurchase = computed(() =>
  liveOptionSeries.value.filter((series) =>
    optionsAction.value === 'buyShout' ? series.kind === '1' : series.kind === '2'
  )
);

const hasPublishedShoutMark = (ticket: LiveOptionTicket) => {
  try {
    return BigInt(ticket.lastOracleSlot) >= 0n && BigInt(ticket.lastAttestationHash) > 0n;
  } catch {
    return false;
  }
};

const exercisableOptionTickets = computed(() =>
  liveOptionTickets.value.filter((ticket) => {
    const expectedKind = optionsAction.value === 'exerciseShout' ? '1' : '2';
    return ticket.kind === expectedKind && ticket.active && (
      expectedKind === '1' ? hasPublishedShoutMark(ticket) : ticket.settlementReady
    );
  })
);

watch(
  livePerpsPositions,
  (positions) => {
    if (!perpsPositionId.value && positions.length) {
      perpsPositionId.value = positions[0].id;
    }
  },
  { immediate: true }
);

watch(
  optionSeriesForPurchase,
  (series) => {
    if (optionsAction.value.startsWith('buy') && !series.some((item) => item.id === optionsSeriesId.value)) {
      optionsSeriesId.value = series[0]?.id || '';
    }
  },
  { immediate: true }
);

watch(
  [selectedPerpsPosition, perpsAction],
  ([position]) => {
    if (!position) return;
    if (!perpsMarketId.value || perpsMarketId.value === '1') {
      perpsMarketId.value = position.marketId || perpsMarketId.value;
    }
  },
  { immediate: true }
);

watch(
  [exercisableOptionTickets, optionsAction],
  ([tickets, action]) => {
    if (
      action.startsWith('exercise') &&
      !tickets.some((ticket) => ticket.id === optionsTicketId.value)
    ) {
      optionsTicketId.value = tickets[0]?.id || '';
      optionsSeriesId.value = tickets[0]?.seriesId || '';
    }
  },
  { immediate: true }
);

watch(
  [selectedOptionsSeries, tokenByDefinitionId],
  ([series]) => {
    if (!series || mode.value !== 'Options') return;
    const nextPay = tokenByDefinitionId.value[series.settlementAssetId];
    if (nextPay) {
      payToken.value = nextPay;
    }
  },
  { immediate: true }
);

const marketTitle = computed(() => `${payToken.value} / ${receiveToken.value}`);
const liveSpotPairLabel = computed(() => (liveSpotPair.value.length === 2 ? `${liveSpotPair.value[0]} / ${liveSpotPair.value[1]}` : null));
const tradeDeskTitle = computed(() => {
  if (mode.value === 'Perps') return 'Perps desk';
  if (mode.value === 'Options') return 'Options desk';
  return 'Spot desk';
});
const tradePayLabel = computed(() => {
  if (mode.value === 'Perps') return 'Collateral';
  if (mode.value === 'Options') return optionsAction.value === 'exerciseOutperformance' ? 'Position' : 'Notional';
  return 'You pay';
});
const tradeOutputHelper = computed(() => {
  if (mode.value === 'Spot') {
    return 'Updates from the live active-bin quote and your slippage guard.';
  }
  if (mode.value === 'Perps') {
    return 'The selected position card and action state drive the payload.';
  }
  return optionsAction.value.startsWith('buy')
    ? 'Live factory series cards set the contract context before you size the trade.'
    : 'Owned factory position cards set the exercise context before you submit.';
});
const modeSubtitle = computed(() => {
  switch (mode.value) {
    case 'Perps':
      return 'Open and manage live positions directly from the engine state instead of typing ad-hoc position ids.';
    case 'Options':
      return 'Work from live factory series and owned positions, then buy or exercise from the same trade surface.';
    default:
      return 'Quote the live deployed DLMM pool, see balances immediately, and move through the next required step without guessing.';
  }
});
const marketSupportCopy = computed(() => {
  if (!activeMutationStatus.value.ready) {
    return activeMutationStatus.value.reason || `${mode.value} execution is unavailable on the selected runtime.`;
  }
  if (mode.value === 'Spot') {
    if (liveSpotPairLabel.value) {
      return `Spot execution on this endpoint is pinned to the live DLMM pool ${liveSpotPairLabel.value}. Quotes come from the deployed active bin, so the main trade card only shows the executable market.`;
    }
    if (!props.authorityAccountId) {
      return 'Choose an account to resolve the live DLMM pair on this endpoint. Until then the trade surface stays in discovery mode.';
    }
    if (spotPoolConfigError.value) {
      return 'The app could not resolve the live DLMM pool from this endpoint yet, so Spot stays unavailable until pool metadata is readable.';
    }
    return 'Resolving the live DLMM pair and active-bin quote so Spot can clamp to the executable market before you submit.';
  }
  if (mode.value === 'Perps') {
    return 'Live position state comes from the perps engine, and the trade desk targets the selected position lifecycle step.';
  }
  return 'Live series and owned positions come from the options factory, so buy and exercise stay tied to contract-assigned ids.';
});
const amountNumeric = computed(() => {
  const numeric = Number(amountIn.value);
  return Number.isFinite(numeric) ? numeric : null;
});
const slippageBps = computed<bigint | null>(() => {
  try {
    const basisPoints = quantityToScaledInteger(slippage.value, 2, 'Slippage %', { allowZero: true });
    return basisPoints <= 10000n ? basisPoints : null;
  } catch {
    return null;
  }
});

watch(
  [mode, spotAction, () => spotQuoteLoadContext.value.key, payToken, receiveToken, amountIn, () => spotPoolConfig.value, () => spotMirrorState.value],
  async () => {
    const context = spotQuoteLoadContext.value;
    const requestId = spotQuoteRequestId + 1;
    spotQuoteRequestId = requestId;
    spotQuoteQuantity.value = null;
    spotQuoteError.value = null;

    if (
      mode.value !== 'Spot' || addingLiquidity.value ||
      !context.authorityAccountId ||
      !context.contractAddress ||
      !spotPoolConfig.value ||
      !spotMirrorState.value
    ) {
      return;
    }

    try {
      const [payAssetMeta, receiveAssetMeta] = await Promise.all([
        tokenMetadata.value[payToken.value] || resolveTokenAssetMetadata(context.toriiUrl, payToken.value),
        tokenMetadata.value[receiveToken.value] || resolveTokenAssetMetadata(context.toriiUrl, receiveToken.value)
      ]);
      const poolConfig = spotPoolConfig.value;
      const mirrorState = spotMirrorState.value;
      if (!poolConfig || !mirrorState) return;

      const supportedAssets = new Set([poolConfig.baseAssetId, poolConfig.quoteAssetId]);
      if (!supportedAssets.has(payAssetMeta.id) || !supportedAssets.has(receiveAssetMeta.id) || payAssetMeta.id === receiveAssetMeta.id) {
        return;
      }

      const amountInQuantity = canonicalizeQuantity(
        amountIn.value,
        payAssetMeta.scale ?? 28,
        `${payToken.value} amount`
      );
      const quote = await quoteDlmmActiveBin(props.postCanonicalJson, context.authorityAccountId, context.contractAddress, {
        reserveBase: mirrorState.reserveBase,
        reserveQuote: mirrorState.reserveQuote,
        amountIn: amountInQuantity,
        feePips: poolConfig.feePips,
        activeBin: poolConfig.activeBin,
        binStep: poolConfig.binStep,
        inputIsBase: payAssetMeta.id === poolConfig.baseAssetId,
        minReserveBase: mirrorState.minReserveBase,
        minReserveQuote: mirrorState.minReserveQuote
      });
      if (requestId !== spotQuoteRequestId) return;
      spotQuoteQuantity.value = quote;
    } catch (caught) {
      if (requestId !== spotQuoteRequestId) return;
      spotQuoteError.value = caught instanceof Error ? caught.message : String(caught);
    }
  },
  { immediate: true }
);

const spotMinOutQuantity = computed(() => {
  if (spotQuoteQuantity.value === null || slippageBps.value === null) return null;
  const receiveScale = tokenBalanceDetails.value[receiveToken.value]?.scale ?? 28;
  return floorQuantityByRatio(
    spotQuoteQuantity.value,
    10000n - slippageBps.value,
    10000n,
    receiveScale,
    'Quoted output'
  );
});
const liveSpotMid = computed(() => {
  const receiveScale = tokenBalanceDetails.value[receiveToken.value]?.scale;
  if (spotQuoteQuantity.value === null || receiveScale === null || amountNumeric.value === null || amountNumeric.value <= 0) {
    return null;
  }
  const quoteOut = Number(spotQuoteQuantity.value);
  if (!Number.isFinite(quoteOut) || quoteOut <= 0) return null;
  return quoteOut / amountNumeric.value;
});
const estimatedOutDisplay = computed(() => {
  if (spotQuoteQuantity.value === null) return '--';
  const receiveScale = tokenBalanceDetails.value[receiveToken.value]?.scale;
  if (receiveScale === null) {
    return `${spotQuoteQuantity.value} ${receiveToken.value}`;
  }
  return `${formatTokenQuantity(spotQuoteQuantity.value, receiveScale, 6)} ${receiveToken.value}`;
});
const spotMinOutDisplay = computed(() => {
  const receiveScale = tokenBalanceDetails.value[receiveToken.value]?.scale;
  if (receiveScale === null || spotMinOutQuantity.value === null) return '--';
  return `${formatTokenQuantity(spotMinOutQuantity.value, receiveScale, 6)} ${receiveToken.value}`;
});
const tradeOutputLabel = computed(() => {
  switch (mode.value) {
    case 'Perps':
      return perpsAction.value === 'open' || perpsAction.value === 'modify'
        ? 'Position size'
        : perpsAction.value === 'close' || perpsAction.value === 'syncFunding' || perpsAction.value === 'liquidationPass'
          ? 'Oracle source'
          : 'Margin delta';
    case 'Options':
      return optionsAction.value.startsWith('buy') ? 'Premium' : 'Settlement';
    default:
      return 'Estimated receive';
  }
});
const tradeOutputValue = computed(() => {
  switch (mode.value) {
    case 'Perps':
      return perpsAction.value === 'open' || perpsAction.value === 'modify'
        ? perpsSize.value || '--'
        : perpsAction.value === 'close' || perpsAction.value === 'syncFunding' || perpsAction.value === 'liquidationPass'
          ? 'Latest published market mark'
          : amountIn.value || '--';
    case 'Options':
      return optionsAction.value.startsWith('buy')
        ? selectedOptionsSeries.value
          ? `${selectedOptionsSeries.value.premiumBps} bps`
          : '--'
        : 'Contract-quoted payout';
    default:
      return estimatedOutDisplay.value;
  }
});
const nextActionHint = computed(() => {
  if (!activeMutationStatus.value.ready) {
    return activeMutationStatus.value.reason || `${mode.value} execution is unavailable on the selected runtime.`;
  }
  if (!props.authorityAccountId) {
    return mode.value === 'Spot'
      ? 'Choose an account first so the app can load balances, resolve the live DLMM pair, and quote the active bin.'
      : 'Choose an account first so the app can load balances and prepare a real trade draft.';
  }
  if (mode.value === 'Spot' && !liveSpotPairLabel.value && !spotPoolConfigError.value) {
    return 'The app is resolving the live DLMM pair on this endpoint before locking Spot to the executable market.';
  }
  if (mode.value === 'Spot' && !addingLiquidity.value && !spotQuoteQuantity.value && !spotQuoteError.value) {
    return 'The app is quoting the active bin on the deployed DLMM pool.';
  }
  if (!draftResponse.value) {
    return addingLiquidity.value ? 'Review the deposit amounts and minimum shares before preparing your position.' : 'Prepare the trade once the pair and amount look right.';
  }
  if (!props.connectReady) {
    return 'Open a wallet session to sign the prepared draft.';
  }
  return 'The draft is ready. Sign it from your wallet when you are ready to submit.';
});
const executionState = computed(() => {
  if (!activeMutationStatus.value.ready) return 'Contract unavailable';
  if (!props.authorityAccountId) return 'Account needed';
  if (mode.value === 'Spot' && !liveSpotPairLabel.value && !spotPoolConfigError.value) return 'Resolving live pair';
  if (mode.value === 'Spot' && !addingLiquidity.value && !spotQuoteQuantity.value && !spotQuoteError.value) return 'Quoting live pool';
  if (!draftResponse.value) return 'Trade not prepared';
  if (!props.connectReady) return 'Wallet session needed';
  return 'Ready to sign';
});
const primaryActionLabel = computed(() => {
  if (!activeMutationStatus.value.ready) return `${mode.value} unavailable`;
  if (!props.authorityAccountId) return 'Connect wallet or watch account';
  if (!draftResponse.value) return draftBusy.value ? 'Preparing…' : addingLiquidity.value ? 'Prepare liquidity' : 'Prepare trade';
  if (!props.connectReady) return 'Open wallet session';
  return submitBusy.value ? 'Submitting…' : 'Sign and submit';
});

const liveSpotReserveLabel = computed(() => {
  const config = spotPoolConfig.value;
  const mirrorState = spotMirrorState.value;
  if (!config || !mirrorState) return '--';
  const baseToken = tokenByDefinitionId.value[config.baseAssetId];
  const quoteToken = tokenByDefinitionId.value[config.quoteAssetId];
  const baseScale = baseToken ? tokenBalanceDetails.value[baseToken]?.scale ?? null : null;
  const quoteScale = quoteToken ? tokenBalanceDetails.value[quoteToken]?.scale ?? null : null;
  const baseReserve = baseScale === null ? mirrorState.reserveBase : formatTokenQuantity(mirrorState.reserveBase, baseScale, 4);
  const quoteReserve = quoteScale === null ? mirrorState.reserveQuote : formatTokenQuantity(mirrorState.reserveQuote, quoteScale, 4);
  return `${baseReserve} ${baseToken || 'base'} / ${quoteReserve} ${quoteToken || 'quote'}`;
});

const marketHighlights = computed(() => {
  if (mode.value === 'Spot') {
    return [
      { label: 'Live pair', value: liveSpotPairLabel.value || '--' },
      { label: 'Mid price', value: formatNumber(liveSpotMid.value, 6) },
      { label: 'Fee', value: spotPoolConfig.value ? `${spotPoolConfig.value.feePips} pips` : '--' },
      { label: 'Active bin', value: spotPoolConfig.value ? String(spotPoolConfig.value.activeBin) : '--' }
    ];
  }
  if (mode.value === 'Perps') {
    return [
      { label: 'Open positions', value: String(livePerpsPositions.value.length) },
      { label: 'Selected', value: perpsPositionId.value || '--' },
      { label: 'Margin', value: selectedPerpsPosition.value?.margin || '--' },
      { label: 'Realized PnL', value: selectedPerpsPosition.value?.realizedPnl || '--' }
    ];
  }
  return [
    { label: 'Live series', value: String(liveOptionSeries.value.length) },
    { label: 'Owned positions', value: String(liveOptionTickets.value.length) },
    { label: 'Selected series', value: optionsSeriesId.value || '--' },
    { label: 'Premium bps', value: selectedOptionsSeries.value?.premiumBps || '--' }
  ];
});
const tradeInspectorSummary = computed(() => [
  { label: 'Account', value: props.authorityAccountId || '--', mono: Boolean(props.authorityAccountId) },
  { label: 'Wallet session', value: props.connectReady ? 'Ready' : 'Needed' },
  { label: 'Prepared trade', value: draftResponse.value ? 'Yes' : 'No' },
  { label: 'Pipeline', value: submitPipelineJson.value ? 'Visible' : 'Waiting' }
]);
const tradeInspectorEntries = computed(() => [
  { label: 'Intent payload', value: intentJson.value },
  { label: 'Prepared trade', value: draftResponseJson.value },
  { label: 'Submitted response', value: submitResponseJson.value },
  { label: 'Pipeline status', value: submitPipelineJson.value }
]);

const tokenAliasLabel = (token: TokenSymbol) =>
  tokenMetadata.value[token]?.alias || TOKEN_ASSET_ALIASES[token] || 'Reference token';

const tokenBalanceLabel = (token: TokenSymbol) => {
  if (!props.authorityAccountId) return '--';
  return tokenBalanceDetails.value[token]?.formattedQuantity || '--';
};

type ExecutionRequestGuard = () => boolean;

const assertCurrentExecutionRequest = (isCurrent: ExecutionRequestGuard) => {
  if (!isCurrent()) {
    throw new DOMException('The trade changed while its request was being prepared.', 'AbortError');
  }
};

const resolveSpotPoolConfiguration = async (isCurrent: ExecutionRequestGuard) => {
  assertCurrentExecutionRequest(isCurrent);
  if (spotPoolConfig.value && spotMirrorState.value) {
    return spotPoolConfig.value;
  }
  if (!props.authorityAccountId) {
    throw new Error('Choose an account before preparing a live spot trade.');
  }
  const spotPoolStatus = getContractRoleRegistryStatus('spotPool', props.networkId);
  if (!spotPoolStatus.ready || !spotPoolStatus.contractAddress) {
    throw new Error(spotPoolStatus.reason || 'The live spot pool is unavailable on the selected runtime.');
  }
  const spotPoolContractAddress = spotPoolStatus.contractAddress;
  const config = await fetchDlmmPoolConfig(
    props.postCanonicalJson,
    props.authorityAccountId,
    spotPoolContractAddress
  );
  assertCurrentExecutionRequest(isCurrent);
  const mirrorState = await fetchDlmmMirrorState(
    props.postCanonicalJson,
    props.authorityAccountId,
    spotPoolContractAddress
  );
  assertCurrentExecutionRequest(isCurrent);
  spotPoolConfig.value = config;
  spotMirrorState.value = mirrorState;
  spotPoolConfigError.value = null;
  return config;
};

const buildSpotMinimumOut = () => {
  if (spotQuoteQuantity.value === null || !isPositiveQuantity(spotQuoteQuantity.value)) {
    throw new Error('No live quote is available for this pair yet, so minimum output cannot be derived.');
  }
  const basisPoints = slippageBps.value;
  if (basisPoints === null) {
    throw new Error('Slippage must be a plain percent between 0 and 100.');
  }
  const receiveScale = tokenBalanceDetails.value[receiveToken.value]?.scale ?? 28;
  const minOut = floorQuantityByRatio(
    spotQuoteQuantity.value,
    10000n - basisPoints,
    10000n,
    receiveScale,
    'Quoted output'
  );
  if (!isPositiveQuantity(minOut)) {
    throw new Error('The estimated minimum output is zero. Increase the amount or reduce slippage.');
  }
  return minOut;
};

const buildIntentInput = () => ({
  authorityAccountId: props.authorityAccountId || '<authority-account-id>',
  payToken: payToken.value,
  receiveToken: receiveToken.value,
  amountIn: amountIn.value,
  slippage: spotMinOutQuantity.value ?? '',
  perpsDirection: perpsDirection.value,
  perpsMarketId: perpsMarketId.value,
  perpsPositionId: perpsPositionId.value,
  perpsSize: perpsSize.value,
  perpsLeverageBps: perpsLeverageBps.value,
  perpsMaxPositions: perpsMaxPositions.value,
  optionsAction: optionsAction.value,
  optionsSeriesId: optionsSeriesId.value,
  optionsPositionId: optionsTicketId.value,
  optionsNotional: optionsContracts.value
});

const buildPerpsIntentInput = (
  input: ReturnType<typeof buildIntentInput>
): PerpsSwapIntentInput => {
  const action = perpsAction.value;
  const margin = () => canonicalizeInteger(amountIn.value, `${payToken.value} margin`);
  const size = () => canonicalizeInteger(perpsSize.value, 'Position size');
  switch (action) {
    case 'open':
      return {
        ...input,
        mode: 'Perps',
        perpsAction: 'open',
        perpsMargin: margin(),
        perpsSize: size()
      };
    case 'modify':
      return {
        ...input,
        mode: 'Perps',
        perpsAction: 'modify',
        perpsMargin: margin(),
        perpsSize: size()
      };
    case 'addMargin':
      return {
        ...input,
        mode: 'Perps',
        perpsAction: 'addMargin',
        perpsMargin: margin()
      };
    case 'removeMargin':
      return {
        ...input,
        mode: 'Perps',
        perpsAction: 'removeMargin',
        perpsMargin: margin()
      };
    case 'close':
      return { ...input, mode: 'Perps', perpsAction: 'close' };
    case 'syncFunding':
      return { ...input, mode: 'Perps', perpsAction: 'syncFunding' };
    case 'liquidationPass':
      return { ...input, mode: 'Perps', perpsAction: 'liquidationPass' };
  }
};

const buildIntent = async (isCurrent: ExecutionRequestGuard) => {
  assertCurrentExecutionRequest(isCurrent);
  if (addingLiquidity.value) {
    const pool = await resolveSpotPoolConfiguration(isCurrent);
    const [base, quote] = await Promise.all([
      resolveAssetDefinitionMetadata(props.toriiUrl, pool.baseAssetId),
      resolveAssetDefinitionMetadata(props.toriiUrl, pool.quoteAssetId)
    ]);
    assertCurrentExecutionRequest(isCurrent);
    const intent = buildDlmmAddLiquidityIntent({
      positionId: positionId.value,
      binId: liquidityBin.value.trim() || String(pool.activeBin),
      baseAmount: canonicalizeQuantity(baseDeposit.value, base.scale ?? 28, 'Base deposit', { allowZero: true }),
      quoteAmount: canonicalizeQuantity(quoteDeposit.value, quote.scale ?? 28, 'Quote deposit', { allowZero: true }),
      minSharesOut: minimumShares.value
    });
    intentJson.value = JSON.stringify(intent.payload, null, 2);
    return intent;
  }
  const intentInput = buildIntentInput();
  if (mode.value === 'Perps') {
    const intent = buildSwapIntent(buildPerpsIntentInput(intentInput));
    assertCurrentExecutionRequest(isCurrent);
    intentJson.value = JSON.stringify(intent.payload, null, 2);
    return intent;
  }

  if (mode.value === 'Options') {
    let optionsNotional = intentInput.optionsNotional;
    const series = liveOptionSeries.value.find((item) => item.id === selectedOptionsTicket.value?.seriesId) || selectedOptionsSeries.value;
    if (optionsAction.value.startsWith('buy')) {
      if (!series) {
        throw new Error('Choose a live option series before preparing a purchase.');
      }
      const settlementMeta = await resolveAssetDefinitionMetadata(
        props.toriiUrl,
        series.settlementAssetId,
        'Settlement asset'
      );
      assertCurrentExecutionRequest(isCurrent);
      optionsNotional = canonicalizeQuantity(
        optionsContracts.value,
        settlementMeta.scale ?? 28,
        'Notional'
      );
    }
    const intent = buildSwapIntent({ ...intentInput, mode: 'Options', optionsNotional });
    assertCurrentExecutionRequest(isCurrent);
    intentJson.value = JSON.stringify(intent.payload, null, 2);
    return intent;
  }

  if (!props.authorityAccountId) {
    throw new Error('Choose an account before preparing a live spot trade.');
  }

  const [payAssetMeta, receiveAssetMeta, poolConfig] = await Promise.all([
    tokenMetadata.value[payToken.value] || resolveTokenAssetMetadata(props.toriiUrl, payToken.value),
    tokenMetadata.value[receiveToken.value] || resolveTokenAssetMetadata(props.toriiUrl, receiveToken.value),
    resolveSpotPoolConfiguration(isCurrent)
  ]);
  assertCurrentExecutionRequest(isCurrent);

  const supportedAssets = new Set([poolConfig.baseAssetId, poolConfig.quoteAssetId]);
  if (!supportedAssets.has(payAssetMeta.id) || !supportedAssets.has(receiveAssetMeta.id) || payAssetMeta.id === receiveAssetMeta.id) {
    throw new Error('The live DLMM pool on this endpoint only supports its deployed base and quote pair.');
  }

  const amountInQuantity = canonicalizeQuantity(
    amountIn.value,
    payAssetMeta.scale ?? 28,
    `${payToken.value} amount`
  );
  const minOut = buildSpotMinimumOut();

  const intent = buildSwapIntent({
    ...intentInput,
    mode: 'Spot',
    authorityAccountId: props.authorityAccountId,
    payAssetId: payAssetMeta.id,
    receiveAssetId: receiveAssetMeta.id,
    spotBaseAssetId: poolConfig.baseAssetId,
    spotQuoteAssetId: poolConfig.quoteAssetId,
    amountIn: amountInQuantity,
    slippage: minOut
  });
  assertCurrentExecutionRequest(isCurrent);
  intentJson.value = JSON.stringify(intent.payload, null, 2);
  return intent;
};

const previewPayload = async () => {
  const request = intentRequests.begin();
  const contextKey = executionContextKey.value;
  const isCurrent = () => request.isCurrent() && executionContextKey.value === contextKey;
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
  const contextKey = executionContextKey.value;
  const toriiUrl = props.toriiUrl;
  const authorityAccountId = approvedAuthorityAccountId.value;
  const isCurrent = () =>
    draftAttempt.isCurrent() && executionContextKey.value === contextKey;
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
    if (!activeMutationStatus.value.ready) {
      throw new Error(activeMutationStatus.value.reason || `${mode.value} execution is unavailable on the selected runtime.`);
    }
    if (!authorityAccountId) {
      throw new Error('Choose an account before preparing a trade.');
    }
    const intent = await buildIntent(isCurrent);
    if (!isCurrent()) return;
    if (!intent.contractAddress) {
      throw new Error(`No deployed contract address is configured for ${intent.contractKey} yet.`);
    }
    const request: ContractCallDraftRequest = {
      authority: authorityAccountId,
      contract_address: intent.contractAddress,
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
  const contextKey = executionContextKey.value;
  const isCurrent = () =>
    submitAttempt.isCurrent() &&
    executionContextKey.value === contextKey &&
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
      throw new Error('Prepare a trade before requesting a wallet signature.');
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
          : `Latest pipeline status is ${response.pipelineStatus.status.kind}.`;
    } else if (response.response.tx_hash_hex) {
      submitPipelineNote.value = 'Detached submit returned a transaction hash, but pipeline status is not visible yet.';
    }
  } catch (caught) {
    if (!isCurrent()) return;
    submitError.value = caught instanceof Error ? caught.message : String(caught);
  } finally {
    if (isCurrent()) submitBusy.value = false;
  }
};

const handlePrimaryAction = async () => {
  if (!activeMutationStatus.value.ready) {
    draftError.value = activeMutationStatus.value.reason || `${mode.value} execution is unavailable on the selected runtime.`;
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

const perpsActionTabs: Array<{ value: typeof perpsAction.value; label: string }> = [
  { value: 'open', label: 'Open' },
  { value: 'modify', label: 'Modify' },
  { value: 'addMargin', label: 'Add margin' },
  { value: 'removeMargin', label: 'Remove margin' },
  { value: 'close', label: 'Close' },
  { value: 'syncFunding', label: 'Funding' },
  { value: 'liquidationPass', label: 'Liquidation' }
];

const selectPerpsPosition = (positionId: string) => {
  perpsPositionId.value = positionId;
  if (perpsAction.value === 'open') {
    perpsAction.value = 'addMargin';
  }
};

const selectOptionsSeries = (seriesId: string) => {
  const series = liveOptionSeries.value.find((item) => item.id === seriesId);
  optionsAction.value = series?.kind === '2' ? 'buyOutperformance' : 'buyShout';
  optionsSeriesId.value = seriesId;
};

const selectOptionsTicket = (ticketId: string) => {
  const ticket = liveOptionTickets.value.find((item) => item.id === ticketId);
  optionsAction.value = ticket?.kind === '1' ? 'exerciseShout' : 'exerciseOutperformance';
  optionsTicketId.value = ticketId;
  if (ticket?.seriesId) {
    optionsSeriesId.value = ticket.seriesId;
  }
};
</script>

<template>
  <div class="view-frame stack">
    <section class="panel is-hero market-hero">
      <div class="hero-grid">
        <div class="hero-copy">
          <p class="eyebrow">Swap</p>
          <h2 class="panel-title">{{ marketTitle }}</h2>
          <p class="panel-subtitle">{{ modeSubtitle }}</p>
        </div>

        <div class="stat-ticker">
          <article class="stat-chip">
            <span>{{ marketHighlights[0].label }}</span>
            <strong>{{ marketHighlights[0].value }}</strong>
          </article>
          <article class="stat-chip">
            <span>{{ marketHighlights[1].label }}</span>
            <strong>{{ marketHighlights[1].value }}</strong>
          </article>
          <article class="stat-chip">
            <span>{{ marketHighlights[2].label }}</span>
            <strong>{{ marketHighlights[2].value }}</strong>
          </article>
          <article class="stat-chip">
            <span>{{ marketHighlights[3].label }}</span>
            <strong>{{ marketHighlights[3].value }}</strong>
          </article>
        </div>
      </div>

      <div v-if="displayedRecentPairs.length" class="chip-row">
        <button
          v-for="pair in displayedRecentPairs"
          :key="`${pair.from}-${pair.to}`"
          class="pair-chip"
          :class="{ 'is-active': pair.from === payToken && pair.to === receiveToken }"
          type="button"
          @click="applyRecentPair(pair)"
        >
          {{ pair.from }}/{{ pair.to }}
        </button>
      </div>
    </section>

    <div class="split-grid split-grid--trade">
      <section class="panel trade-panel">
        <div class="section-head section-head--spread">
          <div>
            <p class="eyebrow">Trade</p>
            <h3 class="panel-title">{{ tradeDeskTitle }}</h3>
          </div>

          <div class="subtabs">
            <button
              v-for="tab in ['Spot', 'Perps', 'Options']"
              :key="tab"
              class="subtab"
              :class="{ 'is-active': mode === tab }"
              type="button"
              :disabled="!getModeRegistryStatus(tab as TradeMode).ready"
              :title="getModeRegistryStatus(tab as TradeMode).reason || `${tab} is included in the release registry`"
              @click="mode = tab as TradeMode"
            >
              {{ tab }}{{ getModeRegistryStatus(tab as TradeMode).ready ? '' : ' · unavailable' }}
            </button>
          </div>
        </div>

        <label v-if="mode === 'Spot'" class="field">
          <span>Pool action</span>
          <select v-model="spotAction" class="input">
            <option value="swap">Swap</option>
            <option value="liquidity">Add liquidity</option>
          </select>
        </label>

        <div v-if="!addingLiquidity" class="balance-strip">
          <div>
            <span class="balance-strip__label">Available</span>
            <strong>{{ currentPayBalanceLabel }}</strong>
          </div>
          <div class="shortcut-row">
            <button class="shortcut-chip" type="button" :disabled="!canUseAmountShortcuts" @click="applyAmountShortcut(25)">
              25%
            </button>
            <button class="shortcut-chip" type="button" :disabled="!canUseAmountShortcuts" @click="applyAmountShortcut(50)">
              50%
            </button>
            <button class="shortcut-chip" type="button" :disabled="!canUseAmountShortcuts" @click="applyAmountShortcut(100)">
              Max
            </button>
          </div>
        </div>

        <div v-if="!activeMutationStatus.ready" class="notice is-warn">
          {{ activeMutationStatus.reason }}
        </div>

        <div v-if="!authorityAccountId && activeMutationStatus.ready" class="notice is-warn onboarding-note">
          <div class="stack stack--tight">
            <strong>Connect a wallet or choose a watch account to load balances and prepare a trade.</strong>
            <span>{{ nextActionHint }}</span>
          </div>
          <button class="button is-soft" type="button" @click="emit('open-connect')">
            Open wallet and account setup
          </button>
        </div>

        <div v-if="addingLiquidity" class="form-grid">
          <label class="field"><span>Position id</span><input v-model="positionId" class="input" /></label>
          <label class="field"><span>Bin id</span><input v-model="liquidityBin" class="input" :placeholder="String(spotPoolConfig?.activeBin ?? 'Active bin')" /></label>
          <label class="field"><span>Base deposit · {{ spotPoolConfig && (tokenByDefinitionId[spotPoolConfig.baseAssetId] || spotPoolConfig.baseAssetId) }}</span><input v-model="baseDeposit" class="input" inputmode="decimal" /></label>
          <label class="field"><span>Quote deposit · {{ spotPoolConfig && (tokenByDefinitionId[spotPoolConfig.quoteAssetId] || spotPoolConfig.quoteAssetId) }}</span><input v-model="quoteDeposit" class="input" inputmode="decimal" /></label>
          <label class="field"><span>Minimum shares out</span><input v-model="minimumShares" class="input" inputmode="decimal" /></label>
        </div>
        <div v-else class="trade-stack">
          <section class="token-panel">
            <div class="token-panel__top">
              <span class="token-panel__label">{{ tradePayLabel }}</span>
              <span class="token-panel__meta">{{ payToken }}</span>
            </div>
            <div class="token-panel__body">
              <input
                v-if="mode === 'Options' && optionsAction.startsWith('buy')"
                v-model="optionsContracts"
                class="input input--amount"
                inputmode="decimal"
              />
              <input
                v-else-if="mode === 'Options'"
                :value="optionsTicketId || 'Choose an owned settled position'"
                class="input input--amount mono"
                readonly
              />
              <input
                v-else
                v-model="amountIn"
                class="input input--amount"
                :inputmode="mode === 'Spot' ? 'decimal' : 'numeric'"
              />
              <button class="token-trigger" type="button" :disabled="spotPairLocked" @click="openTokenPicker('pay')">
                <span class="token-trigger__label">{{ spotPairLocked ? 'Live route' : 'Token' }}</span>
                <strong>{{ payToken }}</strong>
              </button>
            </div>
          </section>

          <button class="swap-arrow-button" type="button" aria-label="Flip pair" @click="flipPair">
            <component :is="Icons.Swap" :size="18" />
          </button>

          <section class="token-panel token-panel--receive">
            <div class="token-panel__top">
              <span class="token-panel__label">{{ tradeOutputLabel }}</span>
              <span class="token-panel__meta">{{ receiveToken }}</span>
            </div>
            <div class="token-panel__body token-panel__body--output">
              <div class="token-panel__output">
                <strong>{{ tradeOutputValue }}</strong>
                <span class="token-panel__output-label">{{ tradeOutputHelper }}</span>
              </div>
              <button class="token-trigger" type="button" :disabled="spotPairLocked" @click="openTokenPicker('receive')">
                <span class="token-trigger__label">{{ spotPairLocked ? 'Live route' : 'Token' }}</span>
                <strong>{{ receiveToken }}</strong>
              </button>
            </div>
          </section>

          <div class="form-grid form-grid--trade-meta">
            <label v-if="mode === 'Spot'" class="field">
              <span>Slippage %</span>
              <input v-model="slippage" class="input" inputmode="decimal" />
            </label>

            <div v-if="mode === 'Perps'" class="field">
              <span>Action</span>
              <div class="subtabs">
                <button
                  v-for="action in perpsActionTabs"
                  :key="action.value"
                  class="subtab"
                  :class="{ 'is-active': perpsAction === action.value }"
                  type="button"
                  @click="perpsAction = action.value"
                >
                  {{ action.label }}
                </button>
              </div>
            </div>

            <div v-if="mode === 'Perps'" class="field">
              <span>Direction</span>
              <div class="subtabs">
                <button
                  class="subtab"
                  :class="{ 'is-active': perpsDirection === 'Long' }"
                  type="button"
                  :disabled="perpsAction !== 'open'"
                  @click="perpsDirection = 'Long'"
                >
                  Long
                </button>
                <button
                  class="subtab"
                  :class="{ 'is-active': perpsDirection === 'Short' }"
                  type="button"
                  :disabled="perpsAction !== 'open'"
                  @click="perpsDirection = 'Short'"
                >
                  Short
                </button>
              </div>
            </div>

            <label v-if="mode === 'Perps'" class="field">
              <span>Market id</span>
              <input v-model="perpsMarketId" class="input mono" inputmode="numeric" />
            </label>

            <label v-if="mode === 'Perps' && perpsAction !== 'open' && perpsAction !== 'syncFunding' && perpsAction !== 'liquidationPass'" class="field">
              <span>Selected position</span>
              <input :value="perpsPositionId || 'Choose from live positions'" class="input mono" readonly />
            </label>

            <label v-if="mode === 'Perps' && (perpsAction === 'open' || perpsAction === 'modify')" class="field">
              <span>Position size</span>
              <input v-model="perpsSize" class="input" inputmode="decimal" />
            </label>

            <label v-if="mode === 'Perps' && (perpsAction === 'open' || perpsAction === 'modify')" class="field">
              <span>Leverage bps</span>
              <input v-model="perpsLeverageBps" class="input mono" inputmode="numeric" />
            </label>

            <label v-if="mode === 'Perps' && perpsAction === 'liquidationPass'" class="field">
              <span>Max positions</span>
              <input v-model="perpsMaxPositions" class="input mono" inputmode="numeric" />
            </label>

            <div v-if="mode === 'Perps' && perpsAction !== 'addMargin'" class="field">
              <span>Oracle source</span>
              <input value="Latest fresh mark published on-chain" class="input" readonly />
            </div>

            <div v-if="mode === 'Options'" class="field">
              <span>Action</span>
              <div class="subtabs">
                <button
                  class="subtab"
                  :class="{ 'is-active': optionsAction === 'buyShout' }"
                  type="button"
                  @click="optionsAction = 'buyShout'"
                >
                  Buy shout
                </button>
                <button
                  class="subtab"
                  :class="{ 'is-active': optionsAction === 'buyOutperformance' }"
                  type="button"
                  @click="optionsAction = 'buyOutperformance'"
                >
                  Buy outperf
                </button>
                <button
                  class="subtab"
                  :class="{ 'is-active': optionsAction === 'exerciseShout' }"
                  type="button"
                  @click="optionsAction = 'exerciseShout'"
                >
                  Exercise shout
                </button>
                <button
                  class="subtab"
                  :class="{ 'is-active': optionsAction === 'exerciseOutperformance' }"
                  type="button"
                  @click="optionsAction = 'exerciseOutperformance'"
                >
                  Exercise outperf
                </button>
              </div>
            </div>

            <label v-if="mode === 'Options'" class="field">
              <span>Series</span>
              <input :value="optionsSeriesId || 'Choose from live series'" class="input mono" readonly />
            </label>

            <label v-if="mode === 'Options' && optionsAction.startsWith('exercise')" class="field">
              <span>Position</span>
              <input :value="optionsTicketId || 'Choose from owned positions'" class="input mono" readonly />
            </label>

            <div v-if="mode === 'Options' && optionsAction.startsWith('buy')" class="field">
              <span>Contract pricing</span>
              <input
                :value="selectedOptionsSeries ? `${selectedOptionsSeries.premiumBps} premium bps / ${selectedOptionsSeries.collateralMultiplierBps} collateral bps` : 'Choose a live series'"
                class="input mono"
                readonly
              />
            </div>
          </div>
        </div>

        <div class="action-row action-row--trade">
          <button class="button is-ghost" type="button" @click="previewPayload">Preview payload</button>
          <button
            class="button"
            type="button"
            :disabled="!activeMutationStatus.ready || draftBusy || submitBusy"
            @click="handlePrimaryAction"
          >
            {{ primaryActionLabel }}
          </button>
        </div>

        <p class="panel-copy">{{ nextActionHint }}</p>
      </section>

      <section class="panel trade-sidebar">
        <p class="eyebrow">Trade details</p>
        <h3 class="panel-title">Price, route, and readiness</h3>
        <p class="panel-subtitle">{{ marketSupportCopy }}</p>

        <div v-if="mode === 'Spot' && spotPoolConfigError" class="notice is-warn">
          {{ spotPoolConfigError }}
        </div>
        <div v-if="mode === 'Spot' && spotQuoteError" class="notice is-warn">
          {{ spotQuoteError }}
        </div>
        <div v-if="mode === 'Perps' && livePerpsError" class="notice is-warn">
          {{ livePerpsError }}
        </div>
        <div v-if="mode === 'Options' && liveOptionsError" class="notice is-warn">
          {{ liveOptionsError }}
        </div>

        <div class="summary-list summary-list--dense">
          <div v-if="mode === 'Spot'">
            <span>Live pair</span>
            <strong>{{ liveSpotPairLabel || '--' }}</strong>
          </div>
          <div v-if="mode === 'Spot'">
            <span>Active reserves</span>
            <strong>{{ liveSpotReserveLabel }}</strong>
          </div>
          <div v-if="mode === 'Perps'">
            <span>Selected position</span>
            <strong>{{ perpsPositionId || '--' }}</strong>
          </div>
          <div v-if="mode === 'Options'">
            <span>Selected series</span>
            <strong>{{ optionsSeriesId || '--' }}</strong>
          </div>
          <div v-if="!addingLiquidity">
            <span>Amount in</span>
            <strong>{{ formatNumber(amountNumeric, 4) }} {{ payToken }}</strong>
          </div>
          <div v-if="!addingLiquidity">
            <span>{{ mode === 'Spot' ? 'Estimated out' : tradeOutputLabel }}</span>
            <strong>{{ mode === 'Spot' ? estimatedOutDisplay : tradeOutputValue }}</strong>
          </div>
          <div v-if="mode === 'Spot' && !addingLiquidity">
            <span>Min out</span>
            <strong>{{ spotMinOutDisplay }}</strong>
          </div>
          <div>
            <span>Fee</span>
            <strong>{{ spotPoolConfig ? `${spotPoolConfig.feePips} pips` : '--' }}</strong>
          </div>
          <div>
            <span>Status</span>
            <strong>{{ executionState }}</strong>
          </div>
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

        <div class="market-list">
          <article v-if="mode === 'Spot'" class="market-list__item is-active">
            <div>
              <span class="market-list__pair">{{ liveSpotPairLabel || '--' }}</span>
              <span class="market-list__route">active bin quote</span>
            </div>
            <div class="market-list__stats">
              <strong>{{ formatNumber(liveSpotMid, 6) }}</strong>
              <span>{{ liveSpotReserveLabel }}</span>
            </div>
          </article>
          <button
            v-for="position in mode === 'Perps' ? livePerpsPositions : []"
            :key="position.id"
            class="market-list__item"
            :class="{ 'is-active': position.id === perpsPositionId }"
            type="button"
            @click="selectPerpsPosition(position.id)"
          >
            <div>
              <span class="market-list__pair">{{ position.id }}</span>
              <span class="market-list__route">position</span>
            </div>
            <div class="market-list__stats">
              <strong>{{ position.size }}</strong>
              <span>{{ position.margin }} margin</span>
            </div>
          </button>
          <button
            v-for="series in mode === 'Options' && optionsAction.startsWith('buy') ? optionSeriesForPurchase : []"
            :key="series.id"
            class="market-list__item"
            :class="{ 'is-active': series.id === optionsSeriesId && optionsAction.startsWith('buy') }"
            type="button"
            @click="selectOptionsSeries(series.id)"
          >
            <div>
              <span class="market-list__pair">{{ series.id }}</span>
              <span class="market-list__route">{{ series.active ? 'active' : 'inactive' }}</span>
            </div>
            <div class="market-list__stats">
              <strong>{{ series.premiumBps }} bps</strong>
              <span>{{ series.openNotional }} open</span>
            </div>
          </button>
          <button
            v-for="ticket in mode === 'Options' && optionsAction.startsWith('exercise') ? exercisableOptionTickets : []"
            :key="ticket.id"
            class="market-list__item"
            :class="{ 'is-active': ticket.id === optionsTicketId }"
            type="button"
            @click="selectOptionsTicket(ticket.id)"
          >
            <div>
              <span class="market-list__pair">{{ ticket.id }}</span>
              <span class="market-list__route">{{ ticket.seriesId }}</span>
            </div>
            <div class="market-list__stats">
              <strong>{{ ticket.notional }} notional</strong>
              <span>{{ ticket.collateralLocked }} locked</span>
            </div>
          </button>
        </div>
      </section>
    </div>

    <ExecutionInspector
      title="Trade inspector"
      subtitle="Raw Torii payloads stay visible here, but the trade decision path stays focused on market state and the next required action."
      :summary="tradeInspectorSummary"
      :entries="tradeInspectorEntries"
      empty-copy="Preview or prepare a trade and the live payload stream will appear here."
    />

    <Transition name="drawer-fade">
      <div v-if="pickerTarget" class="drawer-backdrop token-picker-backdrop" @click.self="closeTokenPicker">
        <section class="token-picker panel">
          <div class="drawer-head">
            <div>
              <p class="eyebrow">Token picker</p>
              <h3 class="panel-title">{{ pickerHeading }}</h3>
            </div>
            <button class="icon-button" type="button" aria-label="Close picker" @click="closeTokenPicker">
              <component :is="Icons.X" :size="18" />
            </button>
          </div>

          <label class="field">
            <span>Search</span>
            <div class="search-input">
              <component :is="Icons.Search" :size="16" />
              <input v-model="pickerSearch" class="input search-input__field" placeholder="Search symbol or alias" />
            </div>
          </label>

          <div v-if="visibleFavoriteTokens.length" class="chip-row chip-row--tight">
            <button
              v-for="token in visibleFavoriteTokens"
              :key="token"
              class="pair-chip"
              type="button"
              @click="selectToken(token)"
            >
              {{ token }}
            </button>
          </div>

          <div class="token-picker__list no-scrollbar">
            <div v-for="token in pickerTokens" :key="token" class="token-option">
              <button class="token-option__main" type="button" @click="selectToken(token)">
                <div class="token-option__copy">
                  <strong>{{ token }}</strong>
                  <span class="mono">{{ tokenAliasLabel(token) }}</span>
                </div>
                <div class="token-option__meta">
                  <span>{{ tokenBalanceLabel(token) }}</span>
                </div>
              </button>
              <button
                class="token-option__pin"
                :class="{ 'is-active': favoriteSet.has(token) }"
                type="button"
                :aria-label="favoriteSet.has(token) ? `Unpin ${token}` : `Pin ${token}`"
                @click="toggleFavoriteToken(token)"
              >
                <component :is="Icons.Star" :size="16" />
              </button>
            </div>
          </div>
        </section>
      </div>
    </Transition>
  </div>
</template>
