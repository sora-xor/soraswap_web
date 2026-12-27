import { isDeepStrictEqual } from 'node:util';
import { NetworkId, deriveContractAddress } from './iroha-node.mjs';
import taira from '../src/data/taira.json' with { type: 'json' };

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
const SHARED_DEPLOYMENT_FIELDS = [
  'network_id', 'chain_id', 'chain_discriminant', 'authority', 'contract_alias',
  'contract_address', 'dataspace_id', 'code_hash', 'abi_hash',
];
const PREFLIGHT_FIELDS = new Set([
  ...SHARED_DEPLOYMENT_FIELDS, 'authorization', 'deploy_nonce', 'previous_contract_address',
  'observed_block_height', 'observed_block_hash', 'fee_quotes', 'transaction_hashes',
]);
const RECEIPT_FIELDS = new Set([
  ...SHARED_DEPLOYMENT_FIELDS, 'version', 'contract_subject_account', 'commit', 'stages',
  'readback_block_height', 'readback_block_hash', 'stored_artifact_matches',
]);
const APPLIED_FIELDS = new Set(['hash', 'terminal_kind', 'block_height', 'scope', 'resolved_from', 'charge']);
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
const FEE_DECISION_VALUE_FIELDS = new Set(['debit_source', 'program_revision']);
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

export const requireLowerHashHex = (value, label) => {
  const exact = requireExactString(value, label);
  if (!/^[0-9a-f]{63}[13579bdf]$/u.test(exact)) {
    throw new Error(`${label} must be an exact nonzero lowercase 32-byte hash with the Iroha marker.`);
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
  if (!match || (Number.parseInt(match[1].slice(-2), 16) & 1) !== 1) {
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

export const validateAuthorityFeeIntent = (value, label) => {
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
  if (!supportedOrders.some((order) => isDeepStrictEqual(order, kinds))) {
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
  if (!isDeepStrictEqual(components, intent.value.charge_limits)) {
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
  if (decisionValue.program_revision !== null) throw new Error(`${label} authority fee revision must be null.`);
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

const validateAppliedStage = (stage, expectedHash, label) => {
  requireExactFields(requireRecord(stage, label), APPLIED_FIELDS, label);
  requireLowerHashHex(expectedHash, `${label}.hash`);
  if (stage.hash !== expectedHash || stage.terminal_kind !== 'Applied' ||
      stage.scope !== 'global' || stage.resolved_from !== 'state') {
    throw new Error(`${label} lacks exact state-resolved global Applied evidence.`);
  }
  requireSafeUnsignedInteger(stage.block_height, `${label}.block_height`, { positive: true });
  if (stage.charge !== null) {
    const charge = requireRecord(stage.charge, `${label}.charge`);
    requireExactFields(charge, new Set(['gas_used', 'fee_asset', 'fee_amount']), `${label}.charge`);
    requireSafeUnsignedInteger(charge.gas_used, `${label}.charge.gas_used`);
    requireExactString(charge.fee_asset, `${label}.charge.fee_asset`);
    if (!/^[0-9]+(?:\.[0-9]+)?$/u.test(requireExactString(charge.fee_amount, `${label}.charge.fee_amount`))) {
      throw new Error(`${label}.charge.fee_amount must be a decimal quantity.`);
    }
  }
};

const validateCurrentDeploymentResponse = (value, deployment, fingerprint, label) => {
  const response = requireRecord(value, label);
  requireExactFields(response, new Set(['journal', 'preflight', 'receipt']), label);
  requireExactString(response.journal, `${label}.journal`);
  const plan = requireRecord(response.preflight, `${label}.preflight`);
  const receipt = requireRecord(response.receipt, `${label}.receipt`);
  requireExactFields(plan, PREFLIGHT_FIELDS, `${label}.preflight`);
  requireExactFields(receipt, RECEIPT_FIELDS, `${label}.receipt`);
  const networkId = NetworkId.fromBytes(Buffer.from(fingerprint.block_1_hash, 'hex')).toString();
  if (SHARED_DEPLOYMENT_FIELDS.some((key) => receipt[key] !== plan[key]) ||
      receipt.version !== 1 || plan.network_id !== networkId || plan.chain_id !== fingerprint.chain ||
      plan.contract_alias !== deployment.contract_alias || plan.contract_address !== deployment.contract_address ||
      plan.dataspace_id !== Number(deployment.dataspace_id) || plan.deploy_nonce !== deployment.deploy_nonce ||
      requireCanonicalHashLiteral(plan.code_hash, `${label}.code_hash`) !== deployment.code_hash_hex ||
      requireCanonicalHashLiteral(plan.abi_hash, `${label}.abi_hash`) !== deployment.abi_hash_hex) {
    throw new Error(`${label} does not match the exact deployment record.`);
  }
  requireExactString(plan.authority, `${label}.authority`);
  requireExactString(receipt.contract_subject_account, `${label}.contract_subject_account`);
  requireSafeUnsignedInteger(plan.chain_discriminant, `${label}.chain_discriminant`, { positive: true });
  if (plan.chain_discriminant > 65535) throw new Error(`${label}.chain_discriminant must fit u16.`);
  requireSafeUnsignedInteger(plan.observed_block_height, `${label}.observed_block_height`, { positive: true });
  requireLowerHashHex(plan.observed_block_hash, `${label}.observed_block_hash`);
  if (plan.previous_contract_address !== null &&
      !/^irohac1[a-z0-9]+$/u.test(requireExactString(plan.previous_contract_address, `${label}.previous_contract_address`))) {
    throw new Error(`${label}.previous_contract_address must be a contract address.`);
  }
  const authorization = requireRecord(plan.authorization, `${label}.authorization`);
  requireExactFields(authorization, new Set(['account_exists', 'manage_alias_permission']), `${label}.authorization`);
  const permission = requireRecord(authorization.manage_alias_permission, `${label}.manage_alias_permission`);
  requireExactFields(permission, new Set(['name', 'payload']), `${label}.manage_alias_permission`);
  requireRecord(permission.payload, `${label}.manage_alias_permission.payload`);
  if (authorization.account_exists !== true || permission.name !== 'CanManageAccountAlias') {
    throw new Error(`${label} lacks deployment authorization evidence.`);
  }

  const quotes = requireExactArray(plan.fee_quotes, `${label}.fee_quotes`);
  const hashes = requireExactArray(plan.transaction_hashes, `${label}.transaction_hashes`);
  const stages = requireExactArray(receipt.stages, `${label}.stages`);
  if (!hashes.length || hashes.length !== quotes.length || hashes.length !== stages.length ||
      new Set(hashes).size !== hashes.length || !isDeepStrictEqual(receipt.commit, stages.at(-1))) {
    throw new Error(`${label} does not bind the commit and stages to the signed preflight transactions.`);
  }
  stages.forEach((stage, index) => {
    validateAppliedStage(stage, hashes[index], `${label}.stages[${index}]`);
    const quote = quotes[index];
    validateAuthorityFeeQuote(quote, `${label}.fee_quotes[${index}]`);
    if (quote.observation.route_dataspace_id !== plan.dataspace_id ||
        quote.decision.value.debit_source.value !== plan.authority) {
      throw new Error(`${label} fee quote does not bind the deployment authority and dataspace.`);
    }
  });
  requireSafeUnsignedInteger(receipt.readback_block_height, `${label}.readback_block_height`, { positive: true });
  requireLowerHashHex(receipt.readback_block_hash, `${label}.readback_block_hash`);
  if (receipt.readback_block_height < receipt.commit.block_height || receipt.stored_artifact_matches !== true) {
    throw new Error(`${label} lacks verified post-commit artifact readback.`);
  }
  return receipt;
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
  if (deployment.deploy_strategy !== 'soraswap_contract_deploy') {
    throw new Error(`${label} deploy_strategy must be soraswap_contract_deploy.`);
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
  // A coherent receipt can still belong to a retired chain.
  if (environment === 'testnet') {
    if (chain !== taira.chain || response.network_id !== taira.networkId) {
      throw new Error(`${label} does not match the current Taira chain and NetworkId.`);
    }
    if (response.chain_discriminant !== taira.accountPrefix) {
      throw new Error(`${label} response.chain_discriminant is not bound to the expected chain discriminant ${taira.accountPrefix}.`);
    }
  }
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
