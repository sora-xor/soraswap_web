import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  buildCanonicalJsonRequest,
  ToriiClient,
  signEd25519,
} from '@iroha/iroha-js';
import { browserTransactionPayloadHashHex } from '@iroha/iroha-js/browser';
import { readCanonicalClientConfig } from './canonical-client-config.mjs';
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

const fetchJson = async (target, init) => {
  const response = await fetch(target, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.headers || {}),
    },
  });
  if (!response.ok) {
    const message = await response.text().catch(() => response.statusText);
    throw new Error(`${response.status} ${response.statusText}: ${message || 'request failed'}`);
  }
  return response.json();
};

const probeToriiStatus = async (baseUrl) => {
  const response = await fetch(new URL('/status', `${baseUrl}/`), {
    headers: { Accept: 'application/x-norito' },
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`${response.status} ${response.statusText}`);
  }
  await response.body?.cancel();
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
  return fetchJson(new URL('/v1/contracts/call', `${baseUrl}/`), request);
};

const resolveLocalContractDeployment = async (contractKey) => {
  const deploymentPath = path.join(localDeploymentsDir, `${contractKey}.deploy.json`);
  if (!(await exists(deploymentPath))) {
    throw new Error(`local deployment record is missing at ${deploymentPath}`);
  }

  const raw = await readFile(deploymentPath, 'utf8');
  return validateCurrentDeploymentRecord(JSON.parse(raw), {
    label: `Local deployment ${deploymentPath}`,
    expectedEnvironment: 'local',
    expectedContractKey: contractKey,
  });
};

const assertDraftDeploymentBinding = (draft, deployment) => {
  if (draft.ok !== true || draft.submitted !== false) {
    throw new Error('expected a successful unsigned contract-call draft response');
  }
  if (draft.dataspace !== deployment.dataspaceAlias) {
    throw new Error(
      `draft dataspace ${JSON.stringify(draft.dataspace)} does not match deployment alias ${JSON.stringify(deployment.dataspaceAlias)}`
    );
  }
  if (draft.contract_address !== deployment.contractAddress) {
    throw new Error(
      `draft contract_address ${JSON.stringify(draft.contract_address)} does not match deployment ${JSON.stringify(deployment.contractAddress)}`
    );
  }
  if (draft.code_hash_hex !== deployment.codeHashHex) {
    throw new Error(
      `draft code_hash_hex ${JSON.stringify(draft.code_hash_hex)} does not match deployment ${JSON.stringify(deployment.codeHashHex)}`
    );
  }
  if (draft.abi_hash_hex !== deployment.abiHashHex) {
    throw new Error(
      `draft abi_hash_hex ${JSON.stringify(draft.abi_hash_hex)} does not match deployment ${JSON.stringify(deployment.abiHashHex)}`
    );
  }

  const receipt = draft.operation_receipt;
  if (!receipt || typeof receipt !== 'object') {
    throw new Error('unsigned draft did not include operation_receipt');
  }
  if (
    receipt.dataspace !== deployment.dataspaceAlias
    || receipt.entrypoint !== 'main'
    || receipt.contract_address !== deployment.contractAddress
    || receipt.code_hash_hex !== deployment.codeHashHex
    || receipt.abi_hash_hex !== deployment.abiHashHex
  ) {
    throw new Error('unsigned draft operation_receipt does not repeat the exact deployment binding');
  }
};

const createAuthorityFeePayment = (chargeLimits = []) => ({
  payer: 'authority',
  value: {
    charge_limits: chargeLimits,
    gas_limit: gasLimit,
  },
});

const buildSmokeRequest = (authority, contractAddress, creationTimeMs, transactionTtlMs, feePayment) => ({
  authority,
  contract_address: contractAddress,
  entrypoint: 'main',
  payload: {},
  fee_payment: feePayment || createAuthorityFeePayment(),
  ...(creationTimeMs ? { creation_time_ms: creationTimeMs } : {}),
  ...(transactionTtlMs ? { transaction_ttl_ms: transactionTtlMs } : {}),
});

const validateDraft = (draft, deployment, networkPrefix) => {
  assertDraftDeploymentBinding(draft, deployment);
  const transactionPayloadB64 = String(draft.transaction_payload_b64 || '');
  const signingMessageB64 = String(draft.signing_message_b64 || '');
  const transactionPayload = Buffer.from(transactionPayloadB64, 'base64');
  const signingMessage = Buffer.from(signingMessageB64, 'base64');
  if (
    transactionPayload.length === 0 ||
    transactionPayload.toString('base64') !== transactionPayloadB64 ||
    signingMessage.length !== 32 ||
    signingMessage.toString('base64') !== signingMessageB64
  ) {
    throw new Error('contract-call draft did not return canonical payload and signing-message base64');
  }
  if (signingMessage.toString('hex') !== browserTransactionPayloadHashHex(transactionPayload, networkPrefix)) {
    throw new Error('contract-call signing message is not the exact transaction-payload hash');
  }
  const quotedFeePayment = draft.operation_receipt?.fee_payment;
  if (!quotedFeePayment) {
    throw new Error('contract-call draft did not expose operation_receipt.fee_payment');
  }
  return { signingMessage, quotedFeePayment };
};

const ensureApplied = async (client, hashHex, label) => {
  const status = await client.waitForTransactionStatusTyped(hashHex, {
    intervalMs: 250,
    timeoutMs: 15_000,
  });
  const kind = status?.content?.status?.kind;
  if (kind !== 'Applied' && kind !== 'Committed') {
    throw new Error(`${label} reached unexpected terminal pipeline status: ${kind || 'unknown'}`);
  }
  return kind;
};

const main = async () => {
  const { authority, publicKey, privateKey, networkId, toriiUrl, chainDiscriminant } = await readClientConfig();
  const client = new ToriiClient(toriiUrl);
  const hubDeployment = await resolveLocalContractDeployment('n3x.n3x_hub');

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
  await probeToriiStatus(toriiUrl);

  const detachedDraft = await postContractCall({
    baseUrl: toriiUrl,
    networkId,
    authority,
    privateKey,
    body: buildSmokeRequest(authority, hubDeployment.contractAddress),
  });
  const validatedDraft = validateDraft(detachedDraft, hubDeployment, chainDiscriminant);
  const detachedSignature = signEd25519(
    validatedDraft.signingMessage,
    privateKey,
  );
  const detachedSubmit = await postContractCall({
    baseUrl: toriiUrl,
    networkId,
    authority,
    privateKey,
    body: {
      ...buildSmokeRequest(
        authority,
        hubDeployment.contractAddress,
        detachedDraft.creation_time_ms,
        detachedDraft.transaction_ttl_ms,
        validatedDraft.quotedFeePayment
      ),
      public_key_hex: publicKey.toString('hex'),
      signature_b64: detachedSignature.toString('base64'),
    },
  });
  if (!detachedSubmit.tx_hash_hex) {
    throw new Error('detached submit did not return tx_hash_hex');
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
