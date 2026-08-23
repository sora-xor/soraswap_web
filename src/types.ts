export type ViewType = 'wallet' | 'defi' | 'swap' | 'launchpad' | 'crosschain' | 'more';
export type TradeMode = 'Spot' | 'Perps' | 'Options';
export type ThemeMode = 'night' | 'paper';
export type LaunchpadMode = 'list' | 'create' | 'detail';
export type ModuleStatus = 'blocked' | 'adapted' | 'ported' | 'reference-only';
export type RuntimePresetId = 'taira' | 'local';

export interface AppRuntimeConfig {
  toriiUrl: string;
  connectAppName: string;
  connectAppUrl: string;
  refreshMs: number;
}

export interface RuntimePreset {
  id: RuntimePresetId;
  label: string;
  description: string;
  config: Pick<AppRuntimeConfig, 'toriiUrl'>;
}

export interface RouteState {
  view: ViewType;
  swapFrom?: string;
  swapTo?: string;
  launchpadMode?: LaunchpadMode;
  launchpadId?: string;
}

export interface BridgeDomainDescriptor {
  id: number;
  key: string;
  label: string;
  family: string;
  direction: 'remote' | 'local';
  shortLabel: string;
}

export type RegistrySourceEnv = 'testnet' | 'local';

export interface SoraswapRegistryEntry {
  moduleId: string;
  contractKey: string;
  contractAlias: string;
  contractAddress: string;
  codeHashHex: string;
  abiHashHex: string;
  dataspace: string;
  entrypoints: string[];
  sourcePath: string;
}

export interface SoraswapContractRegistry {
  sourceEnv: RegistrySourceEnv;
  networkId: string;
  generatedAt: string;
  sourceRoot: string;
  contracts: SoraswapRegistryEntry[];
}

export interface RegistryCoverageSummary {
  networkId: string;
  networkMatches: boolean;
  manifestTotal: number;
  configuredRoleTotal: number;
  missingContractKeys: string[];
}

export interface ModuleRegistrySummary {
  moduleId: string;
  networkMatches: boolean;
  requiredRoleTotal: number;
  configuredRoleTotal: number;
}

export interface AccountAssetItem {
  asset_id: string;
  quantity: string;
}

export interface AccountAssetPage {
  items: AccountAssetItem[];
  total: number;
}

export interface AccountTransactionItem {
  authority?: string;
  entrypoint_hash: string;
  result_ok: boolean;
  timestamp_ms?: number;
}

export interface AccountTransactionPage {
  items: AccountTransactionItem[];
  total: number;
}

export interface RuntimeSnapshot {
  endpoint: {
    healthy: true;
    ready: true;
    latencyMs: number;
    genesisHashHex: string;
    networkId: string;
  } | null;
  lastUpdatedAt: number | null;
}

export interface WatchAccountState {
  accountId: string | null;
  assets: AccountAssetItem[];
  transactions: AccountTransactionItem[];
  loading: boolean;
  error: string | null;
  lastLoadedAt: number | null;
}

export interface ConnectPreview {
  sid: string;
  publicKeyHex: string;
  walletUri: string;
  wsUrl: string;
  createdAt: number;
}

export interface ConnectSessionResponse {
  sid: string;
  wallet_uri: string;
}

export type ConnectSocketState = 'closed' | 'opening' | 'open';
export type ConnectLivePhase =
  | 'idle'
  | 'registered'
  | 'opening'
  | 'awaiting_approval'
  | 'approved'
  | 'rejected'
  | 'closed'
  | 'error';

export interface ConnectWalletSignature {
  algorithmCode: number;
  algorithmLabel: string;
  signatureHex: string;
  signatureBase64: string;
}

export interface LiveConnectState {
  phase: ConnectLivePhase;
  socketState: ConnectSocketState;
  sessionId: string | null;
  approvedAccountId: string | null;
  signingPublicKeyHex: string | null;
  pendingRequest: boolean;
  lastError: string | null;
  lastUpdatedAt: number | null;
}

export interface ModuleSpec {
  id: string;
  label: string;
  contract: string;
  status: ModuleStatus;
  summary: string;
  capability: string;
}

export interface FeeChargeLimit {
  kind: {
    kind: 'nexus' | 'pipeline_gas';
    value: null;
  };
  asset_definition_id: string;
  max_amount: string;
}

export type FeePaymentIntent =
  | {
      payer: 'authority';
      value: {
        charge_limits: FeeChargeLimit[];
        gas_limit: number;
      };
    }
  | {
      payer: 'sponsor';
      value: {
        program_id: {
          sponsor: string;
          name: string;
        };
        program_revision: number;
        charge_limits: FeeChargeLimit[];
        gas_limit: number;
      };
    };

export interface ContractCallDraftRequest {
  authority: string;
  contract_address: string;
  entrypoint: string;
  payload?: Record<string, unknown> | null;
  creation_time_ms?: number;
  transaction_ttl_ms?: number;
  fee_payment: FeePaymentIntent;
  public_key_hex?: string;
  signature_b64?: string;
}

export interface ContractViewRequest {
  authority: string;
  contract_address: string;
  entrypoint?: string;
  payload?: Record<string, unknown> | null;
  gas_limit: number;
}

export interface ContractStateQuery {
  contract_address?: string;
  contract_alias?: string;
  path?: string;
  paths?: string;
  prefix?: string;
  include_value?: boolean;
  offset?: number;
  limit?: number;
  decode?: 'json';
}

export interface ContractCallResponse {
  ok: boolean;
  submitted: boolean;
  dataspace: string;
  contract_address?: string | null;
  code_hash_hex: string;
  abi_hash_hex: string;
  creation_time_ms: number;
  transaction_ttl_ms?: number | null;
  tx_hash_hex?: string | null;
  pipeline_status?: PipelineTransactionStatusResponse | null;
  entrypoint_hash_hex?: string | null;
  transaction_payload_b64?: string | null;
  signing_message_b64?: string | null;
  entrypoint?: string | null;
  operation_receipt: {
    operation_kind: string;
    status: string;
    transport: string;
    dataspace: string;
    contract_alias?: string | null;
    contract_address?: string | null;
    code_hash_hex?: string | null;
    abi_hash_hex?: string | null;
    tx_hash_hex?: string | null;
    entrypoint?: string | null;
    entrypoint_hash_hex?: string | null;
    fee_payment?: FeePaymentIntent | null;
    gas_limit?: number | null;
    gas_used?: number | null;
    payload_digest_hex: string;
  };
}

export interface ContractCallSubmissionResponse extends ContractCallResponse {
  submitted: true;
  tx_hash_hex: string;
  pipeline_status: PipelineTransactionStatusResponse;
  entrypoint_hash_hex: string;
  transaction_payload_b64?: null;
  signing_message_b64?: null;
}

export interface DetachedSignablePayload {
  signing_message_b64?: string | null;
}

export interface ContractViewResponse {
  ok: boolean;
  dataspace: string;
  contract_id: string;
  contract_address?: string | null;
  code_hash_hex: string;
  abi_hash_hex: string;
  entrypoint: string;
  result: unknown;
}

export interface ContractStateEntry {
  path: string;
  found: boolean;
  value_b64?: string | null;
  value_len?: number | null;
  value_json?: unknown;
  decode_error?: string | null;
}

export interface ContractStateResponse {
  contract_address?: string | null;
  contract_alias?: string | null;
  path?: string | null;
  paths?: string[] | null;
  prefix?: string | null;
  entries: ContractStateEntry[];
  offset: number;
  limit: number;
  next_offset?: number | null;
}

export interface ExplorerMetrics {
  peers: number;
  domains: number;
  accounts: number;
  assets: number;
  transactionsAccepted: number;
  transactionsRejected: number;
  blockHeight: number;
  blockCreatedAt: string | null;
  finalizedBlockHeight: number;
  averageCommitTimeMs: number | null;
  averageBlockTimeMs: number | null;
}

export interface DlmmPoolConfig {
  baseAssetId: string;
  quoteAssetId: string;
  vaultAccountId: string;
  feePips: number;
  binStep: number;
  activeBin: number;
}

export interface DlmmMirrorState {
  poolInitialized: boolean;
  activeBin: number;
  feePips: number;
  binStep: number;
  reserveBase: string;
  reserveQuote: string;
  totalReserves: string;
  binShareSupply: string;
  impactCapBps: string;
  minReserveBase: string;
  minReserveQuote: string;
  maxBinsPerSwap: string;
  binLiquidityCap: string;
}

export interface FarmConfig {
  stakeAssetId: string;
  rewardAssetId: string;
  treasuryAccountId: string;
  rewardRate: number;
}

export interface CoverManagerConfig {
  settlementAssetId: string;
  riskVaultContractHex: string | null;
  initialized: boolean;
  withdrawalOnly: boolean;
  defaultRequiredObservations: string;
  oracleStaleSlots: string;
  observationJobId: string;
  automationCadence: string;
  automationBacklogCap: string;
}

export interface LiveLaunchpadSale {
  id: string;
  ownerAccountId: string;
  saleAssetId: string;
  paymentAssetId: string;
  treasuryAccountId: string;
  unitPrice: string;
  softCap: string;
  hardCap: string;
  raised: string;
  sold: string;
  seedInventory: string;
  seededPaymentUsed: string;
  seededSaleUsed: string;
  claimInventory: string;
  claimedSupply: string;
  refundedPayment: string;
  closed: boolean;
  successful: boolean;
  seeded: boolean;
  claimStartSlot: string;
  claimEndSlot: string;
}

export interface LiveLaunchpadAllocation {
  id: string;
  saleId: string;
  buyerAccountId: string;
  paymentAmount: string;
  saleAmount: string;
  claimedAmount: string;
  refunded: boolean;
}

export interface LiveOptionSeries {
  id: string;
  underlyingAssetId: string;
  settlementAssetId: string;
  kind: string;
  maxNotional: string;
  openNotional: string;
  utilisationBps: string;
  collateralMultiplierBps: string;
  status: string;
  settlementReady: boolean;
  strikePrice: string;
  premium: string;
  expirySlot: string;
  active: boolean;
}

export interface LiveOptionTicket {
  id: string;
  ownerAccountId: string;
  seriesId: string;
  kind: string;
  status: string;
  active: boolean;
  premiumPaid: string;
  notional: string;
  collateralLocked: string;
  recordedPayout: string;
  settlementReady: boolean;
}

export interface LivePerpsPosition {
  id: string;
  ownerAccountId: string;
  marketId: string;
  size: string;
  collateral: string;
  margin: string;
  entryPrice: string;
  markPrice: string;
  indexPrice: string;
  fundingAccrued: string;
  realizedPnl: string;
  status: string;
  queuedSlot: string;
  activeSlot: string;
  liquidated: boolean;
}

export interface LiveFarmPosition {
  id: string;
  ownerAccountId: string;
  stakeAmount: string;
  accruedRewards: string;
  claimedRewards: string;
}

export interface LiveCoverPolicy {
  id: string;
  ownerAccountId: string;
  lowerBound: string;
  upperBound: string;
  payoutAmount: string;
  monitoringWindowSlots: string;
  requiredObservations: string;
  coveredNotional: string;
  premiumPaid: string;
  registrationSlot: string;
  breachElapsed: string;
  observationCount: string;
  lastOracleSlot: string;
  lastObservedPrice: string;
  claimPayout: string;
  status: string;
  active: boolean;
  expired: boolean;
}

export interface LiveAutomationJob {
  id: string;
  ownerAccountId: string;
  executorAccountId: string | null;
  payloadHash: string;
  status: string;
  retryCount: string;
  nextSlot: string;
  cronIntervalSlots: string;
  maxRetries: string;
  retryDelaySlots: string;
  lastRunSlot: string;
  runCount: string;
}

export interface AssetAliasResolveResponse {
  alias: string;
  asset_definition_id: string;
  asset_name: string;
  alias_binding?: Record<string, unknown>;
  source?: string;
}

export interface AssetNumericSpec {
  scale: number | null;
}

export interface AssetDefinitionResponse {
  id: string;
  name?: string;
  description?: string | null;
  alias?: string;
  spec: AssetNumericSpec;
  mintable?: string;
  logo?: string | null;
  metadata?: Record<string, unknown>;
  owned_by?: string;
  total_quantity?: string;
  alias_binding?: Record<string, unknown>;
}

export type PipelineStatusScope = 'local' | 'auto' | 'global';
export type PipelineTransactionKind = 'Queued' | 'Approved' | 'Committed' | 'Applied' | 'Rejected' | 'Expired';
export type PipelineStatusOutcome = 'pending' | 'succeeded' | 'failed';

export interface PipelineTransactionStatusResponse {
  hash: string;
  status: {
    kind: PipelineTransactionKind;
    block_height?: number;
  };
  scope: PipelineStatusScope;
  resolved_from: 'cache' | 'queue' | 'state';
}

export interface PipelineStatusPollResult {
  status: PipelineTransactionStatusResponse | null;
  outcome: PipelineStatusOutcome;
  attempts: number;
}

export interface ContractCallSubmitResult {
  response: ContractCallResponse;
  pipelineStatus: PipelineTransactionStatusResponse | null;
  pipelineOutcome: PipelineStatusOutcome;
}
