import type {
  ContractCallResponse as IrohaContractCallResponse,
  NoritoFeePaymentIntent,
  SccpBridgeProofSubmitPayload,
  SccpBridgeSubmitResponse,
  SccpMessageBundle,
  SccpProofRequest,
  ToriiPipelineTransactionStatus
} from '@iroha/iroha-js';
import type {
  BrowserConnectSessionPreview,
  BrowserConnectSessionResponse
} from '@iroha/iroha-js/connect-browser';

export type ViewType = 'wallet' | 'defi' | 'swap' | 'launchpad' | 'crosschain' | 'more';
export type TradeMode = 'Spot' | 'Perps' | 'Options';
export type ThemeMode = 'night' | 'paper';
export type LaunchpadMode = 'list' | 'create' | 'detail';
export type ModuleStatus = 'blocked' | 'adapted' | 'ported' | 'reference-only';
export type RuntimePresetId = 'taira' | 'local';
export type BridgeLookupKind = 'message' | 'proof_request' | 'finality';

export interface AppRuntimeConfig {
  toriiUrl: string;
  dataspaceAlias: string;
  dataspaceId: string;
  connectNetworkId: string;
  connectAppName: string;
  connectAppUrl: string;
  refreshMs: number;
}

export interface RuntimePreset {
  id: RuntimePresetId;
  label: string;
  description: string;
  config: Pick<AppRuntimeConfig, 'toriiUrl' | 'dataspaceAlias' | 'dataspaceId' | 'connectNetworkId'>;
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

export interface BridgeLookupRecord {
  kind: BridgeLookupKind;
  value: string;
  label: string;
  subtitle: string;
  success: boolean;
  lookedUpAt: number;
}

export interface BridgeFinalityProofBlockHeader {
  height: number;
  prev_block_hash: string | null;
  merkle_root: string | null;
  result_merkle_root: string | null;
  da_proof_policies_hash: string | null;
  da_commitments_hash: string | null;
  da_pin_intents_hash: string | null;
  npos_effects_hash?: string;
  sccp_commitment_root: string | null;
  creation_time_ms: number;
  view_change_index: number;
  confidential_features: {
    vk_set_hash: number[] | null;
    poseidon_params_id: number | null;
    pedersen_params_id: number | null;
    conf_rules_version: number | null;
    zk_policy_hash: number[] | null;
  } | null;
  execution_context_hash?: string;
}

export interface BridgeFinalityArtifactResponse {
  format_version: 4;
  protocol_version: 4;
  height: number;
  height_context: Record<string, unknown>;
  subject: {
    block_hash: string;
    parent_block_hash?: string;
    payload_hash: string;
  };
  block_hash: string;
  commit_qc: Record<string, unknown>;
  validator_set_pops: number[][];
}

export interface BridgeFinalityProofResponse {
  version: 2;
  block_header: BridgeFinalityProofBlockHeader;
  finality_artifact: BridgeFinalityArtifactResponse;
}

export interface BridgeFinalityBundleResponse {
  commitment: {
    network_id: string;
    height_context_id: [string];
    block_height: number;
    block_hash: string;
  };
  finality_proof: BridgeFinalityProofResponse;
}

export type SccpMessageBundleResponse = SccpMessageBundle;
export type SccpProofRequestResponse = SccpProofRequest;
export type BridgeProofSubmitRequest = SccpBridgeProofSubmitPayload;
export type BridgeProofSubmitResponse = SccpBridgeSubmitResponse;

export interface ContractInstance {
  contract_key: string;
  contract_alias: string;
  contract_address: string;
}

export type RegistrySourceEnv = 'testnet' | 'local' | 'compiled';

export interface SoraswapRegistryEntry {
  moduleId: string;
  contractKey: string;
  contractAlias: string;
  codeHashHex: string;
  abiHashHex: string;
  entrypoints: string[];
  sourcePath: string;
}

export interface SoraswapContractRegistry {
  sourceEnv: RegistrySourceEnv;
  generatedAt: string;
  sourceRoot: string;
  dataspaceAlias: string;
  dataspaceId: string;
  contracts: SoraswapRegistryEntry[];
}

export interface RegistryCoverageSummary {
  expectedTotal: number;
  discoveredTotal: number;
  verifiedTotal: number;
  missingContractAliases: string[];
}

export interface ModuleRegistrySummary {
  moduleId: string;
  expectedTotal: number;
  discoveredTotal: number;
  verifiedTotal: number;
}

export interface ContractInstancesResponse {
  dataspaceAlias: string;
  dataspaceId: string;
  instances: ContractInstance[];
  total: number;
  offset: number;
  limit: number;
}

export interface ApiVersion {
  version: string;
}

export interface AccountAssetItem {
  asset: string;
  account_id: string;
  scope: string;
  asset_name: string;
  asset_alias: string | null;
  quantity: string;
  primary_alias: null;
  primary_alias_name: null;
  primary_alias_dataspace: null;
  primary_alias_domain: null;
  has_primary_alias: false;
}

export interface AccountAssetPage {
  items: AccountAssetItem[];
  has_more: boolean;
  count_mode: 'bounded' | 'exact';
  total?: number | null;
}

export interface AccountTransactionItem {
  authority?: string;
  entrypoint_hash: string;
  result_ok: boolean;
  timestamp_ms?: number;
  memo?: string;
}

export interface AccountTransactionPage {
  items: AccountTransactionItem[];
  has_more: boolean;
  count_mode: 'bounded' | 'exact';
  total?: number | null;
}

export interface RuntimeSnapshot {
  version: ApiVersion | null;
  contracts: ContractInstancesResponse | null;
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

export type ConnectPreview = BrowserConnectSessionPreview;
export type ConnectSessionResponse = BrowserConnectSessionResponse;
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

export interface LiveConnectState {
  phase: ConnectLivePhase;
  socketState: ConnectSocketState;
  sessionId: string | null;
  approvedAccountId: string | null;
  approvedSigningPublicKeyHex: string | null;
  walletPublicKeyHex: string | null;
  pendingRequest: boolean;
  lastError: string | null;
  lastUpdatedAt: number | null;
}

export type ToriiCanonicalJsonPost = (input: {
  path: string;
  authority: string;
  body: unknown;
}) => Promise<Response>;

export interface ModuleSpec {
  id: string;
  label: string;
  contract: string;
  status: ModuleStatus;
  summary: string;
  capability: string;
}

export interface ContractCallDraftRequest {
  authority: string;
  contract_alias: string;
  entrypoint: string;
  payload?: Record<string, unknown> | null;
  creation_time_ms?: number;
  transaction_ttl_ms?: number;
  fee_payment: NoritoFeePaymentIntent;
}

export interface ContractCallSubmitRequest extends ContractCallDraftRequest {
  creation_time_ms: number;
  public_key_hex: string;
  signature_b64: string;
}

export interface ContractViewRequest {
  authority: string;
  contract_alias: string;
  entrypoint: string;
  payload?: Record<string, unknown> | null;
  gas_limit: number;
}

export interface ContractStateQuery {
  contract_alias: string;
  path?: string;
  paths?: string;
  prefix?: string;
  include_value?: boolean;
  offset?: number;
  limit?: number;
  decode?: 'json';
}

export type ContractCallResponse = IrohaContractCallResponse;

export interface DetachedSignablePayload {
  transaction_payload_b64?: string | null;
  signing_message_b64?: string | null;
}

export interface ContractViewResponse {
  ok: boolean;
  dataspace: string;
  contract_address?: string | null;
  code_hash_hex: string;
  abi_hash_hex: string;
  entrypoint: string;
  result: unknown;
}

export interface ContractStateEntry {
  path: string;
  found: boolean;
  value_b64?: string;
  value_len?: number;
  value_json?: unknown;
}

export interface ContractStateResponse {
  contract_address?: string;
  contract_alias?: string;
  path?: string;
  paths?: string[];
  prefix?: string;
  entries: ContractStateEntry[];
  offset: number;
  limit: number;
  next_offset?: number;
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
  rewardRate: string;
}

export interface CoverManagerConfig {
  settlementAssetId: string;
  coverAccountId: string;
  oracleAuthorityAccountId: string;
  withdrawalOnly: boolean;
  defaultRequiredObservations: string;
  oracleStaleSlots: string;
  observationJobId: string;
  automationCadence: string;
  automationBacklogCap: string;
}

export interface LiveLaunchpadSale {
  id: string;
  saleAssetId: string;
  paymentAssetId: string;
  treasuryAccountId: string | null;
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
  treasuryAccountId: string | null;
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
  ticketsIssued: string;
  ticketsExercised: string;
  ticketsVoided: string;
  collateralInventory: string;
  collateralReserved: string;
}

export interface LiveOptionTicket {
  id: string;
  ownerAccountId: string;
  seriesId: string;
  kind: string;
  status: string;
  active: boolean;
  premiumPaid: string;
  contracts: string;
  notional: string;
  collateralReserved: string;
  collateralLocked: string;
  payoutPaid: string;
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
  settlementAssetId: string;
  vaultAccountId: string | null;
  ownerAccountId: string | null;
  lowerBound: string;
  upperBound: string;
  payoutAmount: string;
  durationSlots: string;
  monitoringWindowSlots: string;
  requiredObservations: string;
  payoutBps: string;
  premium: string;
  notional: string;
  coveredNotional: string;
  premiumPaid: string;
  registrationSlot: string;
  breachElapsed: string;
  observationCount: string;
  lastObservationSlot: string;
  lastObservedPrice: string;
  claimPayout: string;
  claimCount: string;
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
  alias_binding?: AssetAliasBinding;
  description?: string;
  logo?: string;
  source?: string;
}

export interface AssetAliasBinding {
  alias: string;
  status: 'permanent' | 'leased_active' | 'leased_grace' | 'expired_pending_cleanup';
  bound_at_ms: number;
  lease_expiry_ms?: number;
  grace_until_ms?: number;
}

export interface AssetNumericSpec {
  scale: number | null;
}

export interface AssetDefinitionResponse {
  id: string;
  name: string;
  description: string | null;
  alias: string | null;
  spec: AssetNumericSpec;
  mintable: unknown;
  logo: string | null;
  metadata: Record<string, unknown>;
  balance_scope_policy: 'Global' | 'DataspaceRestricted';
  owning_domain: string | null;
  owned_by: string;
  total_quantity: string;
  confidential_policy: Record<string, unknown>;
  alias_binding?: AssetAliasBinding;
}

export type PipelineStatusScope = 'local' | 'global';
export type PipelineTransactionKind = 'Queued' | 'Approved' | 'Committed' | 'Applied' | 'Rejected' | 'Expired';
export type PipelineTransactionStatusResponse = ToriiPipelineTransactionStatus;

export interface PipelineStatusPollResult {
  status: PipelineTransactionStatusResponse | null;
  completed: boolean;
  attempts: number;
}

export interface ContractCallSubmitResult {
  response: ContractCallResponse;
  pipelineStatus: PipelineTransactionStatusResponse | null;
  pipelineCompleted: boolean;
}

export interface BridgeProofSubmitResult {
  response: BridgeProofSubmitResponse;
  pipelineStatus: PipelineTransactionStatusResponse | null;
  pipelineCompleted: boolean;
}
