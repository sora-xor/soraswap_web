import { AccountAddress } from '@iroha/iroha-js';
import { NetworkId } from '@iroha/iroha-js/canonical-request';
import { deriveContractAddress } from '@iroha/iroha-js/smart-contract-deployment';

export const FIXTURE_GENESIS_HASH =
  'd78dd3be4dcd8150ca50b9fa0184a77e16c1042e2e4ce60bdd588c42a49e6c43';
const FIXTURE_SIGNING_PUBLIC_KEY = Buffer.from(
  'ea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c',
  'hex',
);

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

export const canonicalHashLiteral = (hashHex) => {
  const body = hashHex.toUpperCase();
  return `hash:${body}#${irohaLiteralCrc16('hash', body)
    .toString(16)
    .toUpperCase()
    .padStart(4, '0')}`;
};

const authorityFeeQuote = (authority) => ({
  capacities: [],
  components: [],
  decision: {
    status: 'accepted',
    value: {
      debit_source: {
        kind: 'account',
        value: authority,
      },
    },
  },
  intent: {
    payer: 'authority',
    value: {
      charge_limits: [],
      gas_limit: 2_000_000,
    },
  },
  observation: {
    ledger_time_ms: 1_000,
    next_block_height: 2,
    route_dataspace_id: 0,
  },
});

export const currentDeploymentRecord = (options = {}) => {
  const contractKey = options.contractKey || 'n3x.n3x_hub';
  const contractAlias = options.contractAlias || 'n3x_hub::n3x.universal';
  const contractSource = options.contractSource || 'contracts/n3x/n3x_hub.ko';
  const environment = options.environment || 'testnet';
  const generatedAt = options.generatedAt || '20260826T000000Z';
  const toriiUrl = options.toriiUrl || 'https://torii.example/';
  const chain = options.chain || 'taira-chain';
  const genesisHashHex = options.genesisHashHex || FIXTURE_GENESIS_HASH;
  const deployNonce = options.deployNonce ?? 4;
  const codeHashHex = options.codeHashHex || '1'.repeat(64);
  const abiHashHex = options.abiHashHex || '2'.repeat(64);
  const chainDiscriminant = options.chainDiscriminant ?? 369;
  const authority = options.authority || AccountAddress.fromAccount({
    publicKey: FIXTURE_SIGNING_PUBLIC_KEY,
  }).toI105(chainDiscriminant);
  const contractAddress = options.contractAddress || deriveContractAddress({
    networkId: NetworkId.fromBytes(Buffer.from(genesisHashHex, 'hex')),
    chainDiscriminant,
    authority,
    deployNonce,
    dataspaceId: 0,
  });
  const commitHashHex = 'a'.repeat(64);
  const commitHash = canonicalHashLiteral(commitHashHex);
  const deploymentState = {
    authority,
    chain_discriminant: String(chainDiscriminant),
    contract_alias: contractAlias,
    dataspace_alias: 'universal',
    dataspace_id: '0',
    deploy_nonce: String(deployNonce),
    ledger_time_ms: '1000',
    observed_block_hash: 'e'.repeat(64),
    observed_block_height: '1',
    previous_contract_address: null,
  };
  const feeQuotes = [
    authorityFeeQuote(authority),
    authorityFeeQuote(authority),
    authorityFeeQuote(authority),
  ];
  const operationReceipt = {
    abi_hash_hex: null,
    authority,
    chain_discriminant: chainDiscriminant,
    chain_id: chain,
    code_hash_hex: codeHashHex,
    contract_address: contractAddress,
    contract_alias: contractAlias,
    contract_subject_account: contractAddress,
    dataspace: '0',
    deployment_state: deploymentState,
    entrypoint: null,
    entrypoint_hash_hex: null,
    fee_payment: feeQuotes.at(-1).intent,
    fee_quotes: feeQuotes,
    gas_limit: 2_000_000,
    gas_used: null,
    operation_kind: 'contract_deploy',
    payload_digest_hex: 'd'.repeat(64),
    status: 'committed',
    torii_url: toriiUrl,
    transport: 'ivm-contract-deploy-helper',
    tx_hash_hex: commitHashHex,
  };

  return {
    abi_hash_hex: abiHashHex,
    chain_fingerprint: {
      block_1_hash: genesisHashHex,
      chain,
      torii_url: toriiUrl,
    },
    code_hash_hex: codeHashHex,
    contract_address: contractAddress,
    contract_alias: contractAlias,
    contract_key: contractKey,
    contract_source: contractSource,
    dataspace_alias: 'universal',
    dataspace_id: '0',
    deploy_nonce: deployNonce,
    deploy_strategy: 'ivm_contract_deploy',
    environment,
    generated_at: generatedAt,
    response: {
      authority,
      chain_discriminant: chainDiscriminant,
      chain_id: chain,
      code_hash_hex: codeHashHex,
      commit_deployment_tx_hash: commitHash,
      contract_address: contractAddress,
      contract_alias: contractAlias,
      contract_subject_account: contractAddress,
      dataspace: '0',
      deploy_nonce: deployNonce,
      deployment_state: deploymentState,
      expected_previous_contract_address: null,
      fee_quotes: feeQuotes,
      final: {
        hash: commitHash,
        kind: 'Committed',
      },
      next_deploy_nonce: deployNonce + 1,
      ok: true,
      operation_receipt: operationReceipt,
      register_bytes_chunk_count: 1,
      register_bytes_chunk_size: 65_536,
      register_bytes_stage_tx_hashes: [],
      register_bytes_tx_hash: 'c'.repeat(64),
      register_bytes_tx_strategy: 'native_chunks',
      register_manifest_tx_hash: canonicalHashLiteral('b'.repeat(64)),
      submitted: true,
      terminal_kind: 'Committed',
      torii_url: toriiUrl,
    },
  };
};

export const currentDeploymentManifest = (deployment = currentDeploymentRecord()) => ({
  abi_hash: canonicalHashLiteral(deployment.abi_hash_hex),
  access_set_hints: {
    dynamic_reads: [],
    dynamic_writes: [],
    read_keys: [],
    write_keys: [],
  },
  code_hash: canonicalHashLiteral(deployment.code_hash_hex),
  compiler_fingerprint: 'kotodama_lang/2.0.0-rc.2.0',
  contract_key: deployment.contract_key,
  contract_source: deployment.contract_source,
  entrypoints: [
    {
      access_hints_complete: true,
      access_hints_skipped: [],
      argument_schema: null,
      kind: {
        kind: 'View',
        value: null,
      },
      name: 'main',
      params: [],
      permission: null,
      read_keys: [],
      return_schema: null,
      return_type: 'int',
      triggers: [],
      write_keys: [],
    },
  ],
  environment: deployment.environment,
  error_codes: [],
  features_bitmap: 0,
  generated_at: deployment.generated_at,
  kotoba: null,
  provenance: null,
  seiyaku_name: 'Fixture',
  states: [],
});

export const currentContractManifest = (deployment = currentDeploymentRecord()) => {
  const {
    contract_key: _contractKey,
    contract_source: _contractSource,
    environment: _environment,
    generated_at: _generatedAt,
    ...manifest
  } = currentDeploymentManifest(deployment);
  return manifest;
};
