import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  buildCanonicalJsonRequest,
  signEd25519,
} from './iroha-node.mjs';
import { ToriiBrowserClient } from '@iroha/iroha-js/torii-browser';
import { browserTransactionPayloadHashHex } from '@iroha/iroha-js/browser';
import {
  assertDeploymentNetworkBinding,
  fetchJson,
  probeContractDraft,
  probeToriiNetworkIdentity,
  readCanonicalClientConfig,
} from './readiness-probes.mjs';
import { validateCurrentDeploymentRecord } from './deployment-record.mjs';

const repoRoot = process.cwd();
const gasLimit = Number(process.env.SORASWAP_SMOKE_GAS_LIMIT || 5000);
const defaultClientConfigPath = path.resolve(repoRoot, '../soraswap/tmp/iroha-localnet/client.toml');
const clientConfigPath = process.env.SORASWAP_CLIENT_CONFIG || defaultClientConfigPath;
const localDeploymentsDir = path.resolve(repoRoot, '../soraswap/deployments/local');

const exists = async (targetPath) => {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
};

const readClientConfig = async () => {
  if (!(await exists(clientConfigPath))) {
    throw new Error(`local client config is missing at ${clientConfigPath}`);
  }
  return readCanonicalClientConfig(clientConfigPath, {
    expectedEnvironment: 'local',
  });
};

const postContractCall = async ({ baseUrl, networkId, authority, privateKey, body }) => {
  if (body.authority !== authority) {
    throw new Error('contract-call body authority must match the canonical HTTP signer');
  }
  const request = await buildCanonicalJsonRequest({
    accountId: authority,
    networkId,
    method: 'POST',
    path: '/v1/contracts/call',
    body,
    privateKey,
  });
  return fetchJson(new URL('/v1/contracts/call', `${baseUrl}/`), { ...request, redirect: 'error' });
};

const resolveLocalContractDeployment = async (contractKey, chainDiscriminant) => {
  const deploymentPath = path.join(localDeploymentsDir, `${contractKey}.deploy.json`);
  if (!(await exists(deploymentPath))) {
    throw new Error(`local deployment record is missing at ${deploymentPath}`);
  }

  const raw = await readFile(deploymentPath, 'utf8');
  return validateCurrentDeploymentRecord(JSON.parse(raw), {
    label: `Local deployment ${deploymentPath}`,
    expectedEnvironment: 'local',
    expectedContractKey: contractKey,
    expectedChainDiscriminant: chainDiscriminant,
  });
};

const ensureApplied = async (client, hashHex, label) => {
  const status = await client.waitForTransactionStatus(hashHex, {
    intervalMs: 250,
    timeoutMs: 15_000,
  });
  const kind = status.status.kind;
  if (kind !== 'Applied') {
    throw new Error(`${label} reached unexpected terminal pipeline status: ${kind || 'unknown'}`);
  }
  return kind;
};

const main = async () => {
  const { authority, publicKey, privateKey, canonicalAuth, networkId, toriiUrl, chainDiscriminant } = await readClientConfig();
  const client = new ToriiBrowserClient(toriiUrl);
  const [hubDeployment, identity] = await Promise.all([
    resolveLocalContractDeployment('n3x.n3x_hub', chainDiscriminant),
    probeToriiNetworkIdentity(toriiUrl),
  ]);
  if (identity.networkIdLiteral !== networkId.toString()) {
    throw new Error('local signing config targets a different Torii network');
  }
  assertDeploymentNetworkBinding([hubDeployment], identity.genesisBlockHash);

  const stateUrl = new URL('/v1/contracts/state', `${toriiUrl}/`);
  stateUrl.searchParams.set('contract_alias', hubDeployment.contractAlias);
  stateUrl.searchParams.set('path', 'Config');
  stateUrl.searchParams.set('include_value', 'false');
  stateUrl.searchParams.set('limit', '1');
  const state = await fetchJson(stateUrl);
  if (
    state.contract_alias !== hubDeployment.contractAlias ||
    state.contract_address !== hubDeployment.contractAddress
  ) {
    throw new Error(
      `alias ${hubDeployment.contractAlias} does not resolve to ${hubDeployment.contractAddress} on ${toriiUrl}`
    );
  }

  const detachedDraft = await probeContractDraft(toriiUrl, canonicalAuth, hubDeployment, { gasLimit });
  const transactionPayload = Buffer.from(detachedDraft.transaction_payload_b64, 'base64');
  const signingMessage = Buffer.from(detachedDraft.signing_message_b64, 'base64');
  if (signingMessage.toString('hex') !== browserTransactionPayloadHashHex(transactionPayload, chainDiscriminant)) {
    throw new Error('unsigned draft does not bind the signing message to the exact transaction payload');
  }
  const detachedSignature = signEd25519(signingMessage, privateKey);
  const detachedSubmit = await postContractCall({
    baseUrl: toriiUrl,
    networkId,
    authority,
    privateKey,
    body: {
      authority,
      contract_address: hubDeployment.contractAddress,
      entrypoint: 'main',
      fee_payment: detachedDraft.operation_receipt.fee_payment,
      creation_time_ms: detachedDraft.creation_time_ms,
      transaction_payload_b64: detachedDraft.transaction_payload_b64,
      public_key_hex: publicKey.toString('hex'),
      signature_b64: detachedSignature.toString('base64'),
    },
  });
  if (detachedSubmit.ok !== true || detachedSubmit.submitted !== true ||
      detachedSubmit.contract_address !== hubDeployment.contractAddress ||
      detachedSubmit.code_hash_hex !== hubDeployment.codeHashHex ||
      detachedSubmit.abi_hash_hex !== hubDeployment.abiHashHex ||
      detachedSubmit.operation_receipt?.tx_hash_hex !== detachedSubmit.tx_hash_hex ||
      !/^[0-9a-f]{64}$/u.test(detachedSubmit.tx_hash_hex)) {
    throw new Error('detached submit did not confirm the signed deployment and transaction hash');
  }
  const detachedStatus = await ensureApplied(client, detachedSubmit.tx_hash_hex, 'detached submit');

  process.stdout.write('Local Torii draft signing verification\n');
  process.stdout.write(`Client config: ${clientConfigPath}\n`);
  process.stdout.write(`Torii URL: ${toriiUrl}\n`);
  process.stdout.write(`Authority: ${authority}\n`);
  process.stdout.write(`Dataspace alias: ${hubDeployment.dataspaceAlias}\n`);
  process.stdout.write(`Dataspace ID: ${hubDeployment.dataspaceId}\n`);
  process.stdout.write(`n3x contract alias: ${hubDeployment.contractAlias}\n`);
  process.stdout.write(`n3x contract address: ${hubDeployment.contractAddress}\n`);
  process.stdout.write(`n3x code hash: ${hubDeployment.codeHashHex}\n`);
  process.stdout.write(`n3x ABI hash: ${hubDeployment.abiHashHex}\n`);
  process.stdout.write(`Detached submit hash: ${detachedSubmit.tx_hash_hex}\n`);
  process.stdout.write(`Detached submit status: ${detachedStatus}\n`);
};

await main();
