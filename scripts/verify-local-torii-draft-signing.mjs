import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  AccountAddress,
  ToriiClient,
  publicKeyFromPrivate,
  signEd25519,
} from '@iroha/iroha-js';
import { browserTransactionPayloadHashHex } from '@iroha/iroha-js/browser';
import { buildCanonicalJsonRequest, NetworkId } from '@iroha/iroha-js/canonical-request';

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
  const networkId = NetworkId.parse(
    readConfigField(config, /^network_id = "([^"]+)"/mu, 'network_id')
  );
  const chainDiscriminant = Number(
    readConfigField(
      config,
      /^\[account\][\s\S]*?^chain_discriminant\s*=\s*(\d+)/mu,
      'account.chain_discriminant'
    )
  );
  if (!Number.isSafeInteger(chainDiscriminant) || chainDiscriminant < 0 || chainDiscriminant > 65_535) {
    throw new Error('account.chain_discriminant must be a u16 integer');
  }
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
    publicKey,
  }).toI105(chainDiscriminant);

  return {
    authority,
    publicKey,
    privateKey,
    networkId,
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
  const deployment = JSON.parse(raw);
  const contractAlias = String(deployment.contract_alias || '').trim();
  const contractAddress = String(deployment.contract_address || '').trim();
  const dataspace = String(deployment.dataspace || '').trim();
  if (!contractAlias || !contractAddress || !dataspace) {
    throw new Error(`${deploymentPath} must contain contract_alias, contract_address, and dataspace`);
  }
  return { contractAlias, contractAddress, dataspace };
};

const authorityFeePayment = () => ({
  payer: 'authority',
  value: {
    charge_limits: [],
    gas_limit: gasLimit,
  },
});

const buildQuoteMintRequest = (authority, contractAddress, creationTimeMs) => ({
  authority,
  contract_address: contractAddress,
  entrypoint: 'quote_mint',
  payload: {
    usdt_in: 1,
    usdc_in: 2,
    kusd_in: 3,
  },
  fee_payment: authorityFeePayment(),
  ...(creationTimeMs ? { creation_time_ms: creationTimeMs } : {}),
});

const validateDraft = (draft, deployment) => {
  if (draft.ok !== true || draft.submitted !== false) {
    throw new Error('expected a successful authenticated contract-call draft');
  }
  if (draft.contract_address !== deployment.contractAddress || draft.entrypoint !== 'quote_mint') {
    throw new Error('contract-call draft is not bound to the requested contract and entrypoint');
  }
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
  if (signingMessage.toString('hex') !== browserTransactionPayloadHashHex(transactionPayload)) {
    throw new Error('contract-call signing message is not the exact transaction-payload hash');
  }
  return { signingMessage };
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
  const { authority, publicKey, privateKey, networkId, toriiUrl } = await readClientConfig();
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

  const detachedDraft = await postContractCall({
    baseUrl: toriiUrl,
    networkId,
    authority,
    privateKey,
    body: buildQuoteMintRequest(authority, hubDeployment.contractAddress),
  });
  const validatedDraft = validateDraft(detachedDraft, hubDeployment);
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
      ...buildQuoteMintRequest(
        authority,
        hubDeployment.contractAddress,
        detachedDraft.creation_time_ms
      ),
      public_key_hex: publicKey.toString('hex').toUpperCase(),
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
  process.stdout.write(`Dataspace: ${hubDeployment.dataspace}\n`);
  process.stdout.write(`n3x contract alias: ${hubDeployment.contractAlias}\n`);
  process.stdout.write(`n3x contract address: ${hubDeployment.contractAddress}\n`);
  process.stdout.write(`Detached submit hash: ${detachedSubmit.tx_hash_hex}\n`);
  process.stdout.write(`Detached submit status: ${detachedStatus}\n`);
};

await main();
