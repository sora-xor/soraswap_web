import { NetworkId } from '@iroha/iroha-js/canonical-request';
import { deriveContractAddress } from '@iroha/iroha-js/smart-contract-deployment';

const DEPLOYMENT_RECORD_FIELDS = new Set([
  'abi_hash_hex',
  'chain_fingerprint',
  'code_hash_hex',
  'contract_address',
  'contract_alias',
  'contract_key',
  'contract_source',
  'dataspace_alias',
  'dataspace_id',
  'deploy_nonce',
  'deploy_strategy',
  'environment',
  'generated_at',
  'response',
]);
const CHAIN_FINGERPRINT_FIELDS = new Set(['block_1_hash', 'chain', 'torii_url']);
const DEPLOY_RESPONSE_FIELDS = new Set([
  'authority',
  'chain_discriminant',
  'chain_id',
  'code_hash_hex',
  'commit_deployment_tx_hash',
  'contract_address',
  'contract_alias',
  'contract_subject_account',
  'dataspace',
  'deploy_nonce',
  'deployment_state',
  'expected_previous_contract_address',
  'fee_quotes',
  'final',
  'next_deploy_nonce',
  'ok',
  'operation_receipt',
  'register_bytes_chunk_count',
  'register_bytes_chunk_size',
  'register_bytes_stage_tx_hashes',
  'register_bytes_tx_hash',
  'register_bytes_tx_strategy',
  'register_manifest_tx_hash',
  'submitted',
  'terminal_kind',
  'torii_url',
]);
const DEPLOYMENT_STATE_FIELDS = new Set([
  'authority',
  'chain_discriminant',
  'contract_alias',
  'dataspace_alias',
  'dataspace_id',
  'deploy_nonce',
  'ledger_time_ms',
  'observed_block_hash',
  'observed_block_height',
  'previous_contract_address',
]);
const OPERATION_RECEIPT_FIELDS = new Set([
  'abi_hash_hex',
  'authority',
  'chain_discriminant',
  'chain_id',
  'code_hash_hex',
  'contract_address',
  'contract_alias',
  'contract_subject_account',
  'dataspace',
  'deployment_state',
  'entrypoint',
  'entrypoint_hash_hex',
  'fee_payment',
  'fee_quotes',
  'gas_limit',
  'gas_used',
  'operation_kind',
  'payload_digest_hex',
  'status',
  'torii_url',
  'transport',
  'tx_hash_hex',
]);
const FINAL_FIELDS = new Set(['hash', 'kind']);
const FEE_QUOTE_FIELDS = new Set([
  'capacities',
  'components',
  'decision',
  'intent',
  'observation',
]);
const FEE_INTENT_FIELDS = new Set(['payer', 'value']);
const FEE_VALUE_FIELDS = new Set(['charge_limits', 'gas_limit']);
const FEE_COMPONENT_FIELDS = new Set(['asset_definition_id', 'kind', 'max_amount']);
const FEE_KIND_FIELDS = new Set(['kind', 'value']);
const FEE_OBSERVATION_FIELDS = new Set([
  'ledger_time_ms',
  'next_block_height',
  'route_dataspace_id',
]);
const FEE_DECISION_FIELDS = new Set(['status', 'value']);
const FEE_DECISION_VALUE_FIELDS = new Set(['debit_source']);
const FEE_DEBIT_SOURCE_FIELDS = new Set(['kind', 'value']);
const CURRENT_ENVIRONMENTS = new Set(['local', 'testnet', 'production']);

const requireRecord = (value, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value;
};

const requireExactFields = (value, expected, label) => {
  const actual = Object.keys(value);
  const missing = [...expected].filter((field) => !Object.hasOwn(value, field));
  const unsupported = actual.filter((field) => !expected.has(field));
  if (missing.length > 0 || unsupported.length > 0) {
    throw new Error(
      `${label} does not match the current deployment schema` +
        (missing.length > 0 ? `; missing: ${missing.join(', ')}` : '') +
        (unsupported.length > 0 ? `; unsupported: ${unsupported.join(', ')}` : '') +
        '.',
    );
  }
};

const requireExactString = (value, label) => {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new Error(`${label} must be a non-empty exact string.`);
  }
  return value;
};

const requireSafeUnsignedInteger = (value, label, { positive = false } = {}) => {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < (positive ? 1 : 0)
  ) {
    throw new Error(`${label} must be a ${positive ? 'positive' : 'non-negative'} safe integer.`);
  }
  return value;
};

const requireCanonicalUnsignedIntegerString = (value, label) => {
  const exact = requireExactString(value, label);
  if (!/^(?:0|[1-9][0-9]*)$/u.test(exact)) {
    throw new Error(`${label} must be a canonical non-negative integer string.`);
  }
  return exact;
};

const requireExactArray = (value, label) => {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array.`);
  return value;
};

const equalJson = (left, right) => {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => equalJson(value, right[index]))
    );
  }
  if (left && right && typeof left === 'object' && typeof right === 'object') {
    const leftKeys = Object.keys(left).sort();
    const rightKeys = Object.keys(right).sort();
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every(
        (key, index) => key === rightKeys[index] && equalJson(left[key], right[key]),
      )
    );
  }
  return false;
};

export const requireLowerHashHex = (value, label) => {
  const exact = requireExactString(value, label);
  if (!/^[0-9a-f]{64}$/u.test(exact) || /^0{64}$/u.test(exact)) {
    throw new Error(`${label} must be an exact nonzero lowercase 32-byte hash.`);
  }
  return exact;
};

const irohaLiteralCrc16 = (tag, body) => {
  let crc = 0xffff;
  for (const byte of Buffer.from(`${tag}:${body}`, 'ascii')) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) !== 0
        ? ((crc << 1) ^ 0x1021) & 0xffff
        : (crc << 1) & 0xffff;
    }
  }
  return crc;
};

export const requireCanonicalHashLiteral = (value, label) => {
  const exact = requireExactString(value, label);
  const match = /^hash:([0-9A-F]{64})#([0-9A-F]{4})$/u.exec(exact);
  if (!match || /^0{64}$/u.test(match[1])) {
    throw new Error(`${label} must be a canonical nonzero checksummed hash literal.`);
  }
  const expectedChecksum = irohaLiteralCrc16('hash', match[1])
    .toString(16)
    .toUpperCase()
    .padStart(4, '0');
  if (match[2] !== expectedChecksum) {
    throw new Error(`${label} has an invalid canonical hash checksum.`);
  }
  return match[1].toLowerCase();
};

const validateFeeComponent = (value, label) => {
  const component = requireRecord(value, label);
  requireExactFields(component, FEE_COMPONENT_FIELDS, label);
  requireExactString(component.asset_definition_id, `${label}.asset_definition_id`);
  const kind = requireRecord(component.kind, `${label}.kind`);
  requireExactFields(kind, FEE_KIND_FIELDS, `${label}.kind`);
  if ((kind.kind !== 'nexus' && kind.kind !== 'pipeline_gas') || kind.value !== null) {
    throw new Error(`${label}.kind must be the exact current fee-component tag.`);
  }
  const quantity = requireExactString(component.max_amount, `${label}.max_amount`);
  if (
    !/^(?:0\.[0-9]{0,27}[1-9]|[1-9][0-9]{0,153}(?:\.[0-9]{0,27}[1-9])?)$/u.test(
      quantity,
    ) ||
    quantity.replace('.', '').length > 154
  ) {
    throw new Error(`${label}.max_amount must be a positive canonical Quantity.`);
  }
  return kind.kind;
};

const validateAuthorityFeeIntent = (value, label) => {
  const intent = requireRecord(value, label);
  requireExactFields(intent, FEE_INTENT_FIELDS, label);
  if (intent.payer !== 'authority') {
    throw new Error(`${label}.payer must be authority.`);
  }
  const payment = requireRecord(intent.value, `${label}.value`);
  requireExactFields(payment, FEE_VALUE_FIELDS, `${label}.value`);
  const limits = requireExactArray(payment.charge_limits, `${label}.value.charge_limits`);
  if (limits.length > 2) {
    throw new Error(`${label}.value.charge_limits exceeds the current two-component bound.`);
  }
  const kinds = limits.map((limit, index) =>
    validateFeeComponent(limit, `${label}.value.charge_limits[${index}]`),
  );
  const supportedOrders = [
    [],
    ['nexus'],
    ['pipeline_gas'],
    ['nexus', 'pipeline_gas'],
  ];
  if (!supportedOrders.some((order) => equalJson(order, kinds))) {
    throw new Error(`${label}.value.charge_limits are not in canonical component order.`);
  }
  requireSafeUnsignedInteger(payment.gas_limit, `${label}.value.gas_limit`, {
    positive: true,
  });
  return intent;
};

const validateAuthorityFeeQuote = (value, label) => {
  const quote = requireRecord(value, label);
  requireExactFields(quote, FEE_QUOTE_FIELDS, label);
  const intent = validateAuthorityFeeIntent(quote.intent, `${label}.intent`);
  const components = requireExactArray(quote.components, `${label}.components`);
  components.forEach((component, index) =>
    validateFeeComponent(component, `${label}.components[${index}]`),
  );
  if (!equalJson(components, intent.value.charge_limits)) {
    throw new Error(`${label}.components must equal the quoted fee intent limits.`);
  }
  if (!Array.isArray(quote.capacities) || quote.capacities.length !== 0) {
    throw new Error(`${label}.capacities must be the exact empty first-release array.`);
  }
  const observation = requireRecord(quote.observation, `${label}.observation`);
  requireExactFields(observation, FEE_OBSERVATION_FIELDS, `${label}.observation`);
  requireSafeUnsignedInteger(
    observation.ledger_time_ms,
    `${label}.observation.ledger_time_ms`,
  );
  requireSafeUnsignedInteger(
    observation.next_block_height,
    `${label}.observation.next_block_height`,
    { positive: true },
  );
  requireSafeUnsignedInteger(
    observation.route_dataspace_id,
    `${label}.observation.route_dataspace_id`,
  );
  const decision = requireRecord(quote.decision, `${label}.decision`);
  requireExactFields(decision, FEE_DECISION_FIELDS, `${label}.decision`);
  if (decision.status !== 'accepted') {
    throw new Error(`${label}.decision.status must be accepted.`);
  }
  const decisionValue = requireRecord(decision.value, `${label}.decision.value`);
  requireExactFields(decisionValue, FEE_DECISION_VALUE_FIELDS, `${label}.decision.value`);
  const debitSource = requireRecord(
    decisionValue.debit_source,
    `${label}.decision.value.debit_source`,
  );
  requireExactFields(debitSource, FEE_DEBIT_SOURCE_FIELDS, `${label}.decision.value.debit_source`);
  if (debitSource.kind !== 'account') {
    throw new Error(`${label}.decision debit source must be account.`);
  }
  requireExactString(debitSource.value, `${label}.decision.value.debit_source.value`);
};

export const validateCurrentDeploymentResponse = (
  value,
  deployment,
  fingerprint,
  label = 'Deployment response',
) => {
  const response = requireRecord(value, label);
  requireExactFields(response, DEPLOY_RESPONSE_FIELDS, label);
  if (
    response.ok !== true ||
    response.submitted !== true ||
    response.terminal_kind !== 'Committed'
  ) {
    throw new Error(`${label} must be a successful committed deployment.`);
  }
  if (response.torii_url !== fingerprint.torii_url || response.chain_id !== fingerprint.chain) {
    throw new Error(`${label} is not bound to its exact chain fingerprint.`);
  }
  requireExactString(response.authority, `${label}.authority`);
  requireExactString(response.contract_subject_account, `${label}.contract_subject_account`);
  requireCanonicalUnsignedIntegerString(response.dataspace, `${label}.dataspace`);
  const chainDiscriminant = requireSafeUnsignedInteger(
    response.chain_discriminant,
    `${label}.chain_discriminant`,
  );
  if (chainDiscriminant > 0xffff) {
    throw new Error(`${label}.chain_discriminant exceeds u16.`);
  }
  const deployNonce = requireSafeUnsignedInteger(
    deployment.deploy_nonce,
    'Deployment deploy_nonce',
  );
  requireSafeUnsignedInteger(response.deploy_nonce, `${label}.deploy_nonce`);
  requireSafeUnsignedInteger(response.next_deploy_nonce, `${label}.next_deploy_nonce`);
  if (
    response.dataspace !== deployment.dataspace_id ||
    response.contract_alias !== deployment.contract_alias ||
    response.contract_address !== deployment.contract_address ||
    response.deploy_nonce !== deployNonce ||
    response.next_deploy_nonce !== deployNonce + 1 ||
    response.code_hash_hex !== deployment.code_hash_hex
  ) {
    throw new Error(`${label} does not match the exact deployment record.`);
  }
  if (
    response.expected_previous_contract_address !== null &&
    (typeof response.expected_previous_contract_address !== 'string' ||
      response.expected_previous_contract_address.length === 0 ||
      response.expected_previous_contract_address.trim() !==
        response.expected_previous_contract_address)
  ) {
    throw new Error(`${label}.expected_previous_contract_address is malformed.`);
  }
  const commitHashHex = requireCanonicalHashLiteral(
    response.commit_deployment_tx_hash,
    `${label}.commit_deployment_tx_hash`,
  );
  requireCanonicalHashLiteral(
    response.register_manifest_tx_hash,
    `${label}.register_manifest_tx_hash`,
  );
  const final = requireRecord(response.final, `${label}.final`);
  requireExactFields(final, FINAL_FIELDS, `${label}.final`);
  if (final.kind !== 'Committed' || final.hash !== response.commit_deployment_tx_hash) {
    throw new Error(`${label}.final is not bound to the committed deployment hash.`);
  }
  if (
    response.register_bytes_tx_strategy !== 'native_chunks' ||
    response.register_bytes_chunk_size !== 65_536
  ) {
    throw new Error(`${label} does not use the current native-chunks registration strategy.`);
  }
  const chunkCount = requireSafeUnsignedInteger(
    response.register_bytes_chunk_count,
    `${label}.register_bytes_chunk_count`,
    { positive: true },
  );
  const stageHashes = requireExactArray(
    response.register_bytes_stage_tx_hashes,
    `${label}.register_bytes_stage_tx_hashes`,
  );
  stageHashes.forEach((hash, index) =>
    requireLowerHashHex(hash, `${label}.register_bytes_stage_tx_hashes[${index}]`),
  );
  if (stageHashes.length + 1 !== chunkCount) {
    throw new Error(`${label} registration chunk evidence is inconsistent.`);
  }
  requireLowerHashHex(response.register_bytes_tx_hash, `${label}.register_bytes_tx_hash`);

  const feeQuotes = requireExactArray(response.fee_quotes, `${label}.fee_quotes`);
  if (feeQuotes.length !== chunkCount + 2) {
    throw new Error(`${label}.fee_quotes does not cover every deployment transaction.`);
  }
  feeQuotes.forEach((quote, index) =>
    validateAuthorityFeeQuote(quote, `${label}.fee_quotes[${index}]`),
  );

  const deploymentState = requireRecord(response.deployment_state, `${label}.deployment_state`);
  requireExactFields(deploymentState, DEPLOYMENT_STATE_FIELDS, `${label}.deployment_state`);
  if (
    deploymentState.authority !== response.authority ||
    deploymentState.contract_alias !== response.contract_alias ||
    deploymentState.deploy_nonce !== String(deployNonce) ||
    deploymentState.dataspace_alias !== deployment.dataspace_alias ||
    deploymentState.dataspace_id !== deployment.dataspace_id ||
    deploymentState.previous_contract_address !== response.expected_previous_contract_address ||
    deploymentState.chain_discriminant !== String(chainDiscriminant)
  ) {
    throw new Error(`${label}.deployment_state is not bound to the deployment response.`);
  }
  requireCanonicalUnsignedIntegerString(
    deploymentState.observed_block_height,
    `${label}.deployment_state.observed_block_height`,
  );
  requireLowerHashHex(
    deploymentState.observed_block_hash,
    `${label}.deployment_state.observed_block_hash`,
  );
  requireCanonicalUnsignedIntegerString(
    deploymentState.ledger_time_ms,
    `${label}.deployment_state.ledger_time_ms`,
  );

  const receipt = requireRecord(response.operation_receipt, `${label}.operation_receipt`);
  requireExactFields(receipt, OPERATION_RECEIPT_FIELDS, `${label}.operation_receipt`);
  if (
    receipt.operation_kind !== 'contract_deploy' ||
    receipt.status !== 'committed' ||
    receipt.transport !== 'ivm-contract-deploy-helper' ||
    receipt.torii_url !== response.torii_url ||
    receipt.chain_id !== response.chain_id ||
    receipt.authority !== response.authority ||
    receipt.chain_discriminant !== chainDiscriminant ||
    receipt.dataspace !== response.dataspace ||
    receipt.contract_alias !== response.contract_alias ||
    receipt.contract_address !== response.contract_address ||
    receipt.contract_subject_account !== response.contract_subject_account ||
    receipt.code_hash_hex !== response.code_hash_hex ||
    receipt.abi_hash_hex !== null ||
    receipt.tx_hash_hex !== commitHashHex ||
    receipt.entrypoint !== null ||
    receipt.entrypoint_hash_hex !== null ||
    receipt.gas_used !== null
  ) {
    throw new Error(`${label}.operation_receipt is not exact committed deployment evidence.`);
  }
  requireSafeUnsignedInteger(receipt.gas_limit, `${label}.operation_receipt.gas_limit`, {
    positive: true,
  });
  const receiptFeePayment = validateAuthorityFeeIntent(
    receipt.fee_payment,
    `${label}.operation_receipt.fee_payment`,
  );
  if (
    !equalJson(receiptFeePayment, feeQuotes.at(-1)?.intent) ||
    !equalJson(receipt.fee_quotes, feeQuotes) ||
    !equalJson(receipt.deployment_state, deploymentState)
  ) {
    throw new Error(`${label}.operation_receipt does not bind the deployment evidence.`);
  }
  requireLowerHashHex(receipt.payload_digest_hex, `${label}.operation_receipt.payload_digest_hex`);
  return response;
};

export const validateCurrentDeploymentRecord = (value, options = {}) => {
  const label = options.label || 'Deployment record';
  const deployment = requireRecord(value, label);
  requireExactFields(deployment, DEPLOYMENT_RECORD_FIELDS, label);

  const environment = requireExactString(deployment.environment, `${label} environment`);
  if (!CURRENT_ENVIRONMENTS.has(environment)) {
    throw new Error(`${label} environment is not a current deployment environment.`);
  }
  if (options.expectedEnvironment && environment !== options.expectedEnvironment) {
    throw new Error(`${label} is not bound to ${options.expectedEnvironment}.`);
  }
  const contractKey = requireExactString(deployment.contract_key, `${label} contract_key`);
  if (options.expectedContractKey && contractKey !== options.expectedContractKey) {
    throw new Error(`${label} contract_key does not match ${options.expectedContractKey}.`);
  }
  const contractSource = requireExactString(
    deployment.contract_source,
    `${label} contract_source`,
  );
  const contractAlias = requireExactString(deployment.contract_alias, `${label} contract_alias`);
  const contractAddress = requireExactString(
    deployment.contract_address,
    `${label} contract_address`,
  );
  const generatedAt = requireExactString(deployment.generated_at, `${label} generated_at`);
  const dataspaceAlias = requireExactString(
    deployment.dataspace_alias,
    `${label} dataspace_alias`,
  );
  const dataspaceId = requireCanonicalUnsignedIntegerString(
    deployment.dataspace_id,
    `${label} dataspace_id`,
  );
  if (dataspaceAlias !== 'universal' || dataspaceId !== '0') {
    throw new Error(`${label} must bind dataspace alias "universal" separately from numeric ID "0".`);
  }
  if (
    !contractAlias.endsWith(`.${dataspaceAlias}`) &&
    !contractAlias.endsWith(`::${dataspaceAlias}`)
  ) {
    throw new Error(`${label} contract_alias is not bound to its exact dataspace alias.`);
  }
  requireSafeUnsignedInteger(deployment.deploy_nonce, `${label} deploy_nonce`);
  if (deployment.deploy_strategy !== 'ivm_contract_deploy') {
    throw new Error(`${label} deploy_strategy must be ivm_contract_deploy.`);
  }
  const codeHashHex = requireLowerHashHex(deployment.code_hash_hex, `${label} code_hash_hex`);
  const abiHashHex = requireLowerHashHex(deployment.abi_hash_hex, `${label} abi_hash_hex`);

  const fingerprint = requireRecord(deployment.chain_fingerprint, `${label} chain_fingerprint`);
  requireExactFields(fingerprint, CHAIN_FINGERPRINT_FIELDS, `${label} chain_fingerprint`);
  const genesisHashHex = requireLowerHashHex(
    fingerprint.block_1_hash,
    `${label} chain_fingerprint.block_1_hash`,
  );
  const chain = requireExactString(fingerprint.chain, `${label} chain_fingerprint.chain`);
  const fingerprintToriiUrl = requireExactString(
    fingerprint.torii_url,
    `${label} chain_fingerprint.torii_url`,
  );
  const response = validateCurrentDeploymentResponse(
    deployment.response,
    deployment,
    fingerprint,
    `${label} response`,
  );
  if (
    options.expectedChainDiscriminant !== undefined &&
    response.chain_discriminant !== options.expectedChainDiscriminant
  ) {
    throw new Error(
      `${label} response.chain_discriminant is not bound to the expected chain discriminant ${options.expectedChainDiscriminant}.`,
    );
  }
  let expectedContractAddress;
  try {
    expectedContractAddress = deriveContractAddress({
      networkId: NetworkId.fromBytes(Buffer.from(genesisHashHex, 'hex')),
      chainDiscriminant: response.chain_discriminant,
      authority: response.authority,
      deployNonce: deployment.deploy_nonce,
      dataspaceId,
    });
  } catch (error) {
    throw new Error(
      `${label} contract_address inputs are not exact current canonical deployment inputs: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (contractAddress !== expectedContractAddress) {
    throw new Error(
      `${label} contract_address is not the exact canonical V1 address derived from its NetworkId, chain discriminant, authority, deploy nonce, and dataspace ID.`,
    );
  }

  return {
    environment,
    contractKey,
    contractAddress,
    contractAlias,
    contractSource,
    generatedAt,
    dataspaceAlias,
    dataspaceId,
    codeHashHex,
    abiHashHex,
    genesisHashHex,
    chain,
    fingerprintToriiUrl,
    chainDiscriminant: response.chain_discriminant,
  };
};
