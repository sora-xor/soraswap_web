import { AccountIdBytes, NetworkId, deriveContractAddress } from '../scripts/iroha-node.mjs';

export const FIXTURE_GENESIS_HASH =
  '2536f59628ad89451c8b54a43ad37d59c7a002381d38041a682624624ffaee5b';
const FIXTURE_SIGNING_PUBLIC_KEY = Buffer.from(
  'ea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c',
  'hex',
);
const fixtureAccount = AccountIdBytes.singleKey('ed25519', FIXTURE_SIGNING_PUBLIC_KEY);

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
      program_revision: null,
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
  const chain = options.chain || 'fc56984b-2be7-431d-840e-21514d1883f0';
  const genesisHashHex = options.genesisHashHex || FIXTURE_GENESIS_HASH;
  const deployNonce = options.deployNonce ?? 4;
  const codeHashHex = options.codeHashHex || '1'.repeat(64);
  const abiHashHex = options.abiHashHex || '23'.repeat(32);
  const chainDiscriminant = options.chainDiscriminant ?? 369;
  const authority = options.authority || fixtureAccount.toI105(chainDiscriminant);
  const contractAddress = options.contractAddress || deriveContractAddress({
    networkId: NetworkId.fromBytes(Buffer.from(genesisHashHex, 'hex')),
    chainDiscriminant,
    authority,
    deployNonce,
    dataspaceId: 0,
  });
  const identity = {
    network_id: canonicalHashLiteral(genesisHashHex),
    chain_id: chain,
    chain_discriminant: chainDiscriminant,
    authority,
    contract_alias: contractAlias,
    contract_address: contractAddress,
    dataspace_id: 0,
    code_hash: canonicalHashLiteral(codeHashHex),
    abi_hash: canonicalHashLiteral(abiHashHex),
  };
  const stages = ['ab', 'cd', 'ef'].map((byte, index) => ({
    hash: byte.repeat(32), terminal_kind: 'Applied', block_height: 2 + index,
    scope: 'global', resolved_from: 'state', charge: null,
  }));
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
    deploy_strategy: 'soraswap_contract_deploy',
    environment,
    generated_at: generatedAt,
    response: {
      journal: 'deployments/fixture.journal',
      preflight: {
        ...identity,
        authorization: {
          account_exists: true,
          manage_alias_permission: { name: 'CanManageAccountAlias', payload: {} },
        },
        deploy_nonce: deployNonce,
        previous_contract_address: null,
        observed_block_height: 1,
        observed_block_hash: genesisHashHex,
        transaction_hashes: stages.map(({ hash }) => hash),
        fee_quotes: stages.map(() => authorityFeeQuote(authority)),
      },
      receipt: {
        ...identity,
        version: 1,
        contract_subject_account: authority,
        commit: stages.at(-1),
        stages,
        readback_block_height: stages.at(-1).block_height,
        readback_block_hash: 'ed'.repeat(32),
        stored_artifact_matches: true,
      },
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
      authorization: { kind: 'Anyone', value: null },
      read_keys: [],
      return_schema: { nodes: [{ kind: 'Leaf', value: { kind: 'Int', value: null } }] },
      return_type: 'int',
      triggers: [],
      write_keys: [],
    },
  ],
  environment: deployment.environment,
  permissions: [],
  events: [],
  enum_types: [],
  error_types: [],
  error_messages: [],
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
