import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  AccountAddress,
  ToriiClient,
  publicKeyFromPrivate,
  signEd25519,
} from '@iroha/iroha-js';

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

const normalizeHex = (value, label) => {
  const trimmed = String(value || '').trim().replace(/^0x/iu, '');
  if (!trimmed || !/^[0-9a-f]+$/iu.test(trimmed) || trimmed.length % 2 !== 0) {
    throw new Error(`${label} must be an even-length hex string`);
  }
  return trimmed.toUpperCase();
};

const decodeEd25519PublicKey = (literal) => {
  const hex = normalizeHex(literal, 'account.public_key');
  if (hex.length === 64) {
    return Buffer.from(hex, 'hex');
  }
  if (hex.startsWith('ED0120') && hex.length === 70) {
    return Buffer.from(hex.slice(6), 'hex');
  }
  throw new Error('account.public_key must be a raw 32-byte Ed25519 key or ed0120-prefixed multihash');
};

const decodeEd25519PrivateKey = (literal) => {
  const hex = normalizeHex(literal, 'account.private_key');
  if (hex.length === 64 || hex.length === 128) {
    return Buffer.from(hex, 'hex');
  }
  if (hex.startsWith('802620') && hex.length === 70) {
    return Buffer.from(hex.slice(6), 'hex');
  }
  throw new Error('account.private_key must be a raw 32/64-byte Ed25519 key or 802620-prefixed multihash');
};

const readConfigField = (config, pattern, label) => {
  const match = config.match(pattern);
  if (!match) {
    throw new Error(`${label} is missing from ${clientConfigPath}`);
  }
  return match[1];
};

const readClientConfig = async () => {
  if (!(await exists(clientConfigPath))) {
    throw new Error(`local client config is missing at ${clientConfigPath}`);
  }

  const config = await readFile(clientConfigPath, 'utf8');
  const toriiUrl = readConfigField(config, /^torii_url = "([^"]+)"/mu, 'torii_url').replace(/\/+$/u, '');
  const domain = readConfigField(config, /^\[account\][\s\S]*?^domain = "([^"]+)"/mu, 'account.domain');
  const publicKey = decodeEd25519PublicKey(
    readConfigField(config, /^\[account\][\s\S]*?^public_key *= "([^"]+)"/mu, 'account.public_key')
  );
  const privateKey = decodeEd25519PrivateKey(
    readConfigField(config, /^\[account\][\s\S]*?^private_key = "([^"]+)"/mu, 'account.private_key')
  );

  const derivedPublicKey = publicKeyFromPrivate(privateKey);
  if (!derivedPublicKey.equals(publicKey)) {
    throw new Error('account.private_key does not match account.public_key in the local client config');
  }

  const authority = AccountAddress.fromAccount({
    domain,
    publicKey,
  }).toI105();

  return {
    authority,
    publicKey,
    privateKey,
    toriiUrl,
  };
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
    headers: {
      Accept: 'application/x-norito',
    },
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`${response.status} ${response.statusText}`);
  }
  await response.body?.cancel();
};

const postContractCall = (baseUrl, body) =>
  fetchJson(new URL('/v1/contracts/call', `${baseUrl}/`), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

const requireExactDeploymentString = (value, label) => {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new Error(`${label} must be a non-empty exact string`);
  }
  return value;
};

const requireDeploymentHash = (value, label) => {
  const hash = requireExactDeploymentString(value, label);
  if (!/^[0-9a-f]{64}$/u.test(hash)) {
    throw new Error(`${label} must be an exact lowercase 32-byte hex digest`);
  }
  return hash;
};

const resolveLocalContractDeployment = async (contractKey) => {
  const deploymentPath = path.join(localDeploymentsDir, `${contractKey}.deploy.json`);
  if (!(await exists(deploymentPath))) {
    throw new Error(`local deployment record is missing at ${deploymentPath}`);
  }

  const raw = await readFile(deploymentPath, 'utf8');
  const deployment = JSON.parse(raw);
  return {
    contractAddress: requireExactDeploymentString(
      deployment.contract_address,
      'local deployment contract_address'
    ),
    dataspace: requireExactDeploymentString(deployment.dataspace, 'local deployment dataspace'),
    codeHashHex: requireDeploymentHash(deployment.code_hash_hex, 'local deployment code_hash_hex'),
    abiHashHex: requireDeploymentHash(deployment.abi_hash_hex, 'local deployment abi_hash_hex'),
  };
};

const assertDraftDeploymentBinding = (draft, deployment) => {
  if (draft.ok !== true || draft.submitted !== false) {
    throw new Error('expected a successful unsigned contract-call draft response');
  }
  if (draft.dataspace !== deployment.dataspace) {
    throw new Error(
      `draft dataspace ${JSON.stringify(draft.dataspace)} does not match deployment ${JSON.stringify(deployment.dataspace)}`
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
    receipt.contract_address !== deployment.contractAddress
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
  const { authority, publicKey, privateKey, toriiUrl } = await readClientConfig();
  const client = new ToriiClient(toriiUrl);
  const hubDeployment = await resolveLocalContractDeployment('n3x.n3x_hub');

  if (!hubDeployment.contractAddress) {
    throw new Error('n3x.n3x_hub deployment does not contain a contract_address');
  }
  await probeToriiStatus(toriiUrl);

  const detachedDraft = await postContractCall(
    toriiUrl,
    buildSmokeRequest(authority, hubDeployment.contractAddress)
  );
  assertDraftDeploymentBinding(detachedDraft, hubDeployment);
  if (!detachedDraft.signing_message_b64) {
    throw new Error('detached draft did not include signing_message_b64');
  }
  const quotedFeePayment = detachedDraft.operation_receipt?.fee_payment;
  if (!quotedFeePayment) {
    throw new Error('detached draft did not expose operation_receipt.fee_payment');
  }
  const detachedSignature = signEd25519(
    Buffer.from(detachedDraft.signing_message_b64, 'base64'),
    privateKey,
  );
  const detachedSubmit = await postContractCall(toriiUrl, {
    ...buildSmokeRequest(
      authority,
      hubDeployment.contractAddress,
      detachedDraft.creation_time_ms,
      detachedDraft.transaction_ttl_ms,
      quotedFeePayment
    ),
    public_key_hex: publicKey.toString('hex'),
    signature_b64: detachedSignature.toString('base64'),
  });
  if (!detachedSubmit.tx_hash_hex) {
    throw new Error('detached submit did not return tx_hash_hex');
  }
  const detachedStatus = await ensureApplied(client, detachedSubmit.tx_hash_hex, 'detached submit');

  process.stdout.write('Local Torii draft signing verification\n');
  process.stdout.write(`Client config: ${clientConfigPath}\n`);
  process.stdout.write(`Torii URL: ${toriiUrl}\n`);
  process.stdout.write(`Authority: ${authority}\n`);
  process.stdout.write(`Dataspace: ${hubDeployment.dataspace}\n`);
  process.stdout.write(`n3x contract address: ${hubDeployment.contractAddress}\n`);
  process.stdout.write(`n3x code hash: ${hubDeployment.codeHashHex}\n`);
  process.stdout.write(`n3x ABI hash: ${hubDeployment.abiHashHex}\n`);
  process.stdout.write(`Detached submit hash: ${detachedSubmit.tx_hash_hex}\n`);
  process.stdout.write(`Detached submit status: ${detachedStatus}\n`);
};

await main();
