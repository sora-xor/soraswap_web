import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { localSoraswapPaths } from './iroha-workspace.mjs';
import {
  buildCanonicalJsonRequest,
  signEd25519,
} from './iroha-node.mjs';
import { browserTransactionPayloadHashHex } from '@iroha/iroha-js/browser';
import {
  assertContractSigningPolicy,
  assertDeploymentNetworkBinding,
  fetchJson,
  loadBrowserProbes,
  probeContractArtifact,
  probeContractDraft,
  probeContractView,
  probeToriiNetworkIdentity,
  readCanonicalClientConfig,
} from './readiness-probes.mjs';
import { validateCurrentDeploymentRecord } from './deployment-record.mjs';

const gasLimit = Number(process.env.SORASWAP_SMOKE_GAS_LIMIT || 2_000_000);
const { clientConfigPath, localDeploymentDir } = localSoraswapPaths();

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
  const { contractRequestBody, assertDraftLive } = await loadBrowserProbes();
  const request = await buildCanonicalJsonRequest({
    accountId: authority,
    networkId,
    method: 'POST',
    path: '/v1/contracts/call',
    bodyText: contractRequestBody(body),
    privateKey,
  });
  assertDraftLive(body);
  return fetchJson(new URL('/v1/contracts/call', `${baseUrl}/`), { ...request, redirect: 'error' });
};

const resolveLocalContractDeployment = async (contractKey, chainDiscriminant) => {
  const deploymentPath = path.join(localDeploymentDir, `${contractKey}.deploy.json`);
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

const main = async () => {
  const { authority, publicKey, privateKey, canonicalAuth, networkId, toriiUrl, chainDiscriminant } = await readClientConfig();
  // sync_slot advances farm accounting. This smoke transaction is only for a local chain.
  const endpoint = new URL(toriiUrl);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)) {
    throw new Error('Local detached transaction verification requires a loopback Torii endpoint');
  }
  const { assertDraftLive, validateContractCallSubmission, waitForPipelineTransactionStatus } = await loadBrowserProbes();
  const [farmDeployment, identity] = await Promise.all([
    resolveLocalContractDeployment('farms.farm', chainDiscriminant),
    probeToriiNetworkIdentity(toriiUrl),
  ]);
  if (identity.networkIdLiteral !== networkId.toString()) {
    throw new Error('local signing config targets a different Torii network');
  }
  assertContractSigningPolicy(identity, chainDiscriminant);
  assertDeploymentNetworkBinding([farmDeployment], identity.genesisBlockHash, canonicalAuth.chain);

  const { manifest } = await probeContractArtifact(toriiUrl, canonicalAuth, farmDeployment);
  await probeContractView(toriiUrl, canonicalAuth, farmDeployment);
  const detachedDraft = await probeContractDraft(toriiUrl, canonicalAuth, farmDeployment, { gasLimit, manifest });
  if (detachedDraft.entrypoint !== 'sync_slot') {
    throw new Error('Only the local farm sync_slot call can be submitted by this verifier');
  }
  const transactionPayload = Buffer.from(detachedDraft.transaction_payload_b64, 'base64');
  const signingMessage = Buffer.from(detachedDraft.signing_message_b64, 'base64');
  if (signingMessage.toString('hex') !== browserTransactionPayloadHashHex(transactionPayload, chainDiscriminant)) {
    throw new Error('unsigned draft does not bind the signing message to the exact transaction payload');
  }
  assertDraftLive(detachedDraft);
  const detachedSignature = signEd25519(signingMessage, privateKey);
  const body = {
    authority,
    contract_address: farmDeployment.contractAddress,
    entrypoint: 'sync_slot',
    fee_payment: detachedDraft.operation_receipt.fee_payment,
    creation_time_ms: detachedDraft.creation_time_ms,
    transaction_ttl_ms: detachedDraft.transaction_ttl_ms,
    transaction_payload_b64: detachedDraft.transaction_payload_b64,
    public_key_hex: publicKey.toString('hex'),
    signature_b64: detachedSignature.toString('base64'),
  };
  const detachedSubmit = validateContractCallSubmission(
    await postContractCall({ baseUrl: toriiUrl, networkId, authority, privateKey, body }),
    body,
    detachedDraft.operation_receipt.payload_digest_hex,
    farmDeployment
  );
  const finality = await waitForPipelineTransactionStatus(toriiUrl, detachedSubmit.tx_hash_hex, {
    maxAttempts: 36,
    signal: AbortSignal.timeout(120_000),
  });
  if (finality.outcome !== 'succeeded') {
    throw new Error(`Local detached submit ${detachedSubmit.tx_hash_hex} did not reach global Applied status (${finality.status?.status.kind ?? 'pending'})`);
  }

  process.stdout.write('Local Torii draft signing verification\n');
  process.stdout.write(`Client config: ${clientConfigPath}\n`);
  process.stdout.write(`Torii URL: ${toriiUrl}\n`);
  process.stdout.write(`Authority: ${authority}\n`);
  process.stdout.write(`Dataspace alias: ${farmDeployment.dataspaceAlias}\n`);
  process.stdout.write(`Dataspace ID: ${farmDeployment.dataspaceId}\n`);
  process.stdout.write(`farm contract alias: ${farmDeployment.contractAlias}\n`);
  process.stdout.write(`farm contract address: ${farmDeployment.contractAddress}\n`);
  process.stdout.write(`farm code hash: ${farmDeployment.codeHashHex}\n`);
  process.stdout.write(`farm ABI hash: ${farmDeployment.abiHashHex}\n`);
  process.stdout.write(`Detached submit hash: ${detachedSubmit.tx_hash_hex}\n`);
  process.stdout.write(`Detached submit status: ${finality.status.status.kind} at block ${finality.status.status.block_height}\n`);
};

await main();
