import type {
  ContractCallResponse as IrohaContractCallResponse,
  NoritoFeePaymentIntent
} from '@iroha/iroha-js';
import type {
  SccpBridgeProofSubmitPayload,
  SccpBridgeSubmitResponse,
  SccpMessageBundle,
  SccpProofRequest,
  ToriiPipelineTransactionStatus
} from '@iroha/iroha-js/sccp';

export type ViewType = 'wallet' | 'defi' | 'swap' | 'launchpad' | 'crosschain' | 'more';
export type TradeMode = 'Spot' | 'Perps' | 'Options';
export type ThemeMode = 'night' | 'paper';
export type LaunchpadMode = 'list' | 'create' | 'detail';
export type ModuleStatus = 'blocked' | 'adapted' | 'ported' | 'reference-only';
export type RuntimePresetId = 'taira' | 'local';
export type BridgeLookupKind = 'message' | 'proof_request' | 'finality';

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
  npos_effects_hash: string | null;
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
  execution_context_hash: string | null;
}

export interface BridgeFinalityConsensusMode {
  mode: 'npos' | 'permissioned';
  details: null;
}

export interface BridgeFinalityValidatorPower {
  validator: string;
  power: 1;
}

export interface BridgeFinalityDualQuorum {
  min_signers: number;
  total_power: number;
}

export interface BridgeFinalityDataAvailabilityLayout {
  encoding: {
    encoding: 'reed_solomon16';
    details: null;
  };
  chunk_size_bytes: number;
  data_shards: number;
  parity_shards: number;
  max_payload_size_bytes: number;
  max_chunk_count: number;
}

export interface BridgeFinalityBlockSubject {
  parent_block_hash: string | null;
  block_hash: string;
  payload_hash: string;
}

export interface BridgeFinalityConsensusRound {
  context_id: [string];
  height: number;
  view: number;
}

export interface BridgeFinalityExecutionCommitment {
  parent_state_root: string;
  post_state_root: string;
  ordinary_writes_root: string;
  topup_anchor_root: string | null;
  topup_anchor_count: number;
  native_amx_application_manifest_version: 1;
  native_amx_application_manifest_root: string;
  native_amx_application_manifest_count: number;
  lane_finality_manifest: {
    root: string;
    leaf_count: number;
  } | null;
  merge_carrier: {
    version: 1;
    entry_hash: string;
  } | null;
  executed_block_wire_len: number;
  executed_block_wire_hash: string;
}

export interface BridgeFinalityCommitQuorumCertificate {
  round: BridgeFinalityConsensusRound;
  proposal_round: BridgeFinalityConsensusRound;
  phase: {
    phase: 'commit';
    details: null;
  };
  subject: BridgeFinalityBlockSubject;
  execution_commitment: BridgeFinalityExecutionCommitment;
  signers: number[];
  aggregate_signature: number[];
}

export interface BridgeFinalityNextEpochSnapshot {
  epoch: number;
  epoch_end_height: number;
  mode: BridgeFinalityConsensusMode;
  roster: BridgeFinalityValidatorPower[];
  validator_set_pops: number[][];
  quorum: BridgeFinalityDualQuorum;
  leader_seed: number[];
}

export interface BridgeFinalitySnapshotBootstrapAnchor {
  snapshot_height: number;
  snapshot_block_hash: string;
  snapshot_block_creation_time_ms: number;
  snapshot_state_hash: string;
}

export interface BridgeFinalityHeightContext {
  network_id: string;
  protocol_version: 4;
  height: number;
  epoch: number;
  epoch_end_height: number;
  next_epoch_snapshot: BridgeFinalityNextEpochSnapshot | null;
  mode: BridgeFinalityConsensusMode;
  parent_commit_qc: BridgeFinalityCommitQuorumCertificate | null;
  snapshot_bootstrap: BridgeFinalitySnapshotBootstrapAnchor | null;
  roster: BridgeFinalityValidatorPower[];
  quorum: BridgeFinalityDualQuorum;
  nexus_amx_context_hash: string;
  execution_policy_hash: string;
  da_layout: BridgeFinalityDataAvailabilityLayout;
  leader_seed: number[];
}

export interface BridgeFinalityArtifactResponse {
  format_version: 4;
  protocol_version: 4;
  height: number;
  height_context: BridgeFinalityHeightContext;
  subject: BridgeFinalityBlockSubject;
  block_hash: string;
  commit_qc: BridgeFinalityCommitQuorumCertificate;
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

export type RegistrySourceEnv = 'testnet' | 'local';

export interface SoraswapRegistryEntry {
  moduleId: string;
  contractKey: string;
  contractAlias: string;
  contractAddress: string;
  dataspaceAlias: string;
  dataspaceId: string;
  codeHashHex: string;
  abiHashHex: string;
  entrypoints: string[];
  sourcePath: string;
}

export interface ReadySoraswapContractRegistry {
  status: 'ready';
  sourceEnv: RegistrySourceEnv;
  networkId: string;
  generatedAt: string;
  sourceRoot: string;
  contracts: SoraswapRegistryEntry[];
}

export interface UnavailableSoraswapContractRegistry {
  status: 'unavailable';
  sourceEnv: RegistrySourceEnv;
  reason: 'current-deployment-evidence-required';
  contracts: [];
}

export type SoraswapContractRegistry =
  | ReadySoraswapContractRegistry
  | UnavailableSoraswapContractRegistry;

export interface RegistryCoverageSummary {
  status: SoraswapContractRegistry['status'];
  networkId: string | null;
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

export interface LiveConnectState {
  phase: ConnectLivePhase;
  socketState: ConnectSocketState;
  sessionId: string | null;
  approvedAccountId: string | null;
  signingPublicKeyHex: string | null;
  canSignTransactions: boolean;
  canAuthorizeTorii: boolean;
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

export type FeePaymentIntent = NoritoFeePaymentIntent;

export interface ContractCallDraftRequest {
  authority: string;
  contract_address: string;
  entrypoint: string;
  payload?: Record<string, unknown> | null;
  creation_time_ms?: number;
  transaction_ttl_ms?: number;
  fee_payment: NoritoFeePaymentIntent;
  public_key_hex?: string;
  signature_b64?: string;
}

export interface ContractCallSubmitRequest extends ContractCallDraftRequest {
  creation_time_ms: number;
  public_key_hex: string;
  signature_b64: string;
}

export interface ContractViewRequest {
  authority: string;
  contract_address: string;
  entrypoint: string;
  payload?: Record<string, unknown> | null;
  gas_limit: number;
}

export interface ContractStateQuery {
  contract_address: string;
  path?: string;
  paths?: string;
  prefix?: string;
  include_value?: boolean;
  offset?: number;
  limit?: number;
  decode?: 'json';
}

export type ContractCallResponse = Omit<IrohaContractCallResponse, 'pipeline_status'> & {
  pipeline_status?: PipelineTransactionStatusResponse | null;
};

export interface ContractCallSubmissionResponse extends ContractCallResponse {
  submitted: true;
  tx_hash_hex: string;
  pipeline_status: PipelineTransactionStatusResponse;
  entrypoint_hash_hex: string;
  transaction_payload_b64: null;
  signing_message_b64: null;
}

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
  settlementAssetId: string;
  kind: string;
  maxNotional: string;
  openNotional: string;
  utilisationBps: string;
  collateralMultiplierBps: string;
  status: string;
  settlementReady: boolean;
  strikeBps: string;
  premiumBps: string;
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
  lastOracleMarkBps: string;
  lastOracleSlot: string;
  lastAttestationHash: string;
}

export interface LivePerpsPosition {
  id: string;
  ownerAccountId: string;
  marketId: string;
  size: string;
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

export type PipelineStatusScope = ToriiPipelineTransactionStatus['scope'] | 'auto';
export type PipelineTransactionKind = 'Queued' | 'Approved' | 'Committed' | 'Applied' | 'Rejected' | 'Expired';
export type PipelineStatusOutcome = 'pending' | 'succeeded' | 'failed';
export type PipelineTransactionStatusResponse = Omit<ToriiPipelineTransactionStatus, 'scope'> & { scope: PipelineStatusScope };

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

export interface BridgeProofSubmitResult {
  response: BridgeProofSubmitResponse;
  pipelineStatus: PipelineTransactionStatusResponse | null;
  pipelineOutcome: PipelineStatusOutcome;
}
