import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { AccountAddress } from '@iroha/iroha-js';
import {
  NetworkId,
  createConnectSessionPreview,
  toBase64Url,
} from '@iroha/iroha-js/connect-browser';
import { blake2b } from '@noble/hashes/blake2b';
import { blake3 } from '@noble/hashes/blake3';

const DEFAULT_TIMEOUT_MS = 15_000;
const LOWER_HEX_32 = /^[0-9a-f]{64}$/u;
const HEX_32 = /^[0-9a-f]{64}$/iu;
const CONNECT_TOKEN = /^[A-Za-z0-9_-]{43}$/u;
const STANDARD_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;

const CONNECT_RESPONSE_FIELDS = new Set([
  'sid',
  'network_id',
  'app_pk',
  'nonce',
  'wallet_uri',
  'app_uri',
  'token_app',
  'token_wallet',
  'token_management',
  'token_relay',
]);
const CONNECT_URI_FIELDS = new Set([
  'sid',
  'network_id',
  'app_pk',
  'nonce',
  'node',
  'v',
  'role',
  'token',
  'relay',
]);
const CONTRACT_DRAFT_FIELDS = new Set([
  'ok',
  'submitted',
  'dataspace',
  'contract_address',
  'code_hash_hex',
  'abi_hash_hex',
  'creation_time_ms',
  'transaction_ttl_ms',
  'tx_hash_hex',
  'pipeline_status',
  'entrypoint_hash_hex',
  'transaction_payload_b64',
  'signing_message_b64',
  'entrypoint',
  'operation_receipt',
]);
const CONTRACT_RECEIPT_FIELDS = new Set([
  'operation_kind',
  'status',
  'transport',
  'dataspace',
  'contract_alias',
  'contract_address',
  'code_hash_hex',
  'abi_hash_hex',
  'tx_hash_hex',
  'entrypoint',
  'entrypoint_hash_hex',
  'gas_limit',
  'gas_used',
  'fee_payment',
  'payload_digest_hex',
]);

export const REQUIRED_PUBLIC_ROUTES = Object.freeze([
  ['/health', 'get'],
  ['/readyz', 'get'],
  ['/openapi.json', 'get'],
  ['/v1/api/version', 'get'],
  ['/v1/explorer/blocks/{identifier}', 'get'],
  ['/v1/connect/session', 'post'],
  ['/v1/connect/session/{sid}', 'delete'],
  ['/v1/contracts/code/{code_hash}', 'get'],
  ['/v1/contracts/call', 'post'],
  ['/v1/pipeline/transactions/status', 'get'],
]);

const asErrorMessage = (error) => error instanceof Error ? error.message : String(error);

const requireRecord = (value, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value;
};

const requireExactString = (value, label) => {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new Error(`${label} must be an exact non-empty string`);
  }
  return value;
};

const rejectUnknownFields = (record, supported, label) => {
  const unknown = Object.keys(record).filter((field) => !supported.has(field));
  if (unknown.length > 0) {
    throw new Error(`${label} contains unsupported fields: ${unknown.join(', ')}`);
  }
};

const requireExactNull = (value, label) => {
  if (value !== null) {
    throw new Error(`${label} must be exactly null`);
  }
};

const requireAbsent = (record, field, label) => {
  if (Object.prototype.hasOwnProperty.call(record, field)) {
    throw new Error(`${label} must be absent`);
  }
};

const requestSignal = (timeoutMs) => {
  if (typeof AbortSignal?.timeout !== 'function') return undefined;
  return AbortSignal.timeout(timeoutMs);
};

const responseError = (response, body) => {
  const detail = body.trim().replace(/\s+/gu, ' ').slice(0, 500);
  const status = `${response.status}${response.statusText ? ` ${response.statusText}` : ''}`;
  return `${status}${detail ? `: ${detail}` : ''}`;
};

export const fetchText = async (target, options = {}) => {
  const {
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    ...init
  } = options;
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch implementation is required');
  }
  const response = await fetchImpl(target, {
    ...init,
    signal: init.signal || requestSignal(timeoutMs),
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`${new URL(target).pathname} returned ${responseError(response, body)}`);
  }
  return body;
};

export const fetchJson = async (target, options = {}) => {
  const body = await fetchText(target, {
    ...options,
    headers: {
      Accept: 'application/json',
      ...(options.headers || {}),
    },
  });
  try {
    return JSON.parse(body);
  } catch (error) {
    throw new Error(`${new URL(target).pathname} returned invalid JSON: ${asErrorMessage(error)}`);
  }
};

const routeSupports = (openApi, route, method) => {
  const pathItem = requireRecord(openApi.paths?.[route], `OpenAPI route ${route}`);
  if (!pathItem[method] || typeof pathItem[method] !== 'object') {
    throw new Error(`OpenAPI route ${route} does not expose ${method.toUpperCase()}`);
  }
};

export const probeToriiPublicSurface = async (baseUrl, options = {}) => {
  const base = `${requireExactString(baseUrl, 'Torii URL').replace(/\/+$/u, '')}/`;
  const [healthBody, readyBody, apiVersionBody, openApi, genesisBlock] = await Promise.all([
    fetchText(new URL('/health', base), options),
    fetchText(new URL('/readyz', base), options),
    fetchText(new URL('/v1/api/version', base), options),
    fetchJson(new URL('/openapi.json', base), options),
    fetchJson(new URL('/v1/explorer/blocks/1', base), options),
  ]);

  const health = healthBody.trim();
  const readiness = readyBody.trim();
  const apiVersion = apiVersionBody.trim();
  if (health !== 'Healthy') {
    throw new Error(`/health returned ${JSON.stringify(health)} instead of "Healthy"`);
  }
  if (readiness !== 'Ready') {
    throw new Error(`/readyz returned ${JSON.stringify(readiness)} instead of "Ready"`);
  }
  if (!/^[1-9][0-9]*$/u.test(apiVersion)) {
    throw new Error(`/v1/api/version returned a non-canonical version: ${JSON.stringify(apiVersion)}`);
  }

  requireRecord(openApi, 'OpenAPI document');
  requireRecord(openApi.paths, 'OpenAPI paths');
  for (const [route, method] of REQUIRED_PUBLIC_ROUTES) {
    routeSupports(openApi, route, method);
  }

  const block = requireRecord(genesisBlock, 'Explorer genesis block');
  if (block.height !== 1) {
    throw new Error('Explorer genesis block response is not bound to height 1');
  }
  const blockHash = requireExactString(block.hash, 'Explorer genesis block hash');
  if (!HEX_32.test(blockHash)) {
    throw new Error('Explorer genesis block hash must be exactly 32 hexadecimal bytes');
  }
  const networkId = NetworkId.fromBytes(Buffer.from(blockHash, 'hex'));

  return {
    health,
    readiness,
    apiVersion,
    openApiRouteCount: Object.keys(openApi.paths).length,
    genesisBlockHash: blockHash.toLowerCase(),
    networkId,
    networkIdLiteral: networkId.toString(),
  };
};

const requireConnectToken = (value, label) => {
  const token = requireExactString(value, label);
  if (!CONNECT_TOKEN.test(token)) {
    throw new Error(`${label} must be canonical 32-byte unpadded base64url`);
  }
  return token;
};

const validateConnectUri = (literal, role, identity, node, token, relay) => {
  const uri = requireExactString(literal, `Connect ${role} URI`);
  let parsed;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error(`Connect ${role} URI must be absolute`);
  }
  if (parsed.protocol !== 'iroha:' || parsed.host !== 'connect' || parsed.pathname || parsed.hash) {
    throw new Error(`Connect ${role} URI must use iroha://connect without a path or fragment`);
  }

  const query = new Map();
  for (const [key, value] of parsed.searchParams) {
    if (!CONNECT_URI_FIELDS.has(key)) {
      throw new Error(`Connect ${role} URI contains unsupported parameter ${key}`);
    }
    if (query.has(key)) {
      throw new Error(`Connect ${role} URI contains duplicate parameter ${key}`);
    }
    query.set(key, value);
  }
  const expected = {
    ...identity,
    node,
    v: '1',
    role,
    token,
    relay,
  };
  for (const field of CONNECT_URI_FIELDS) {
    if (query.get(field) !== expected[field]) {
      throw new Error(`Connect ${role} URI substituted canonical parameter ${field}`);
    }
  }
};

const validateConnectResponse = (value, expected, node) => {
  const session = requireRecord(value, 'Connect session response');
  rejectUnknownFields(session, CONNECT_RESPONSE_FIELDS, 'Connect session response');
  const identity = {
    sid: requireExactString(session.sid, 'Connect session sid'),
    network_id: requireExactString(session.network_id, 'Connect session NetworkId'),
    app_pk: requireExactString(session.app_pk, 'Connect session app key'),
    nonce: requireExactString(session.nonce, 'Connect session nonce'),
  };
  for (const field of Object.keys(identity)) {
    if (identity[field] !== expected[field]) {
      throw new Error(`Connect session substituted canonical field ${field}`);
    }
  }
  const tokens = {
    app: requireConnectToken(session.token_app, 'Connect app token'),
    wallet: requireConnectToken(session.token_wallet, 'Connect wallet token'),
    management: requireConnectToken(session.token_management, 'Connect management token'),
    relay: requireConnectToken(session.token_relay, 'Connect relay token'),
  };
  validateConnectUri(session.wallet_uri, 'wallet', identity, node, tokens.wallet, tokens.relay);
  validateConnectUri(session.app_uri, 'app', identity, node, tokens.app, tokens.relay);
  return session;
};

export const probeConnectSession = async (baseUrl, networkId, options = {}) => {
  const base = requireExactString(baseUrl, 'Torii URL').replace(/\/+$/u, '');
  const preview = createConnectSessionPreview({ networkId, node: base });
  const payload = {
    sid: toBase64Url(preview.sidBytes),
    network_id: networkId.toString(),
    app_pk: toBase64Url(preview.appKeyPair.publicKey),
    nonce: toBase64Url(preview.nonce),
    node: base,
  };
  let rawSession;
  let probeError;
  let cleanupError;

  try {
    rawSession = await fetchJson(new URL('/v1/connect/session', `${base}/`), {
      ...options,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      body: JSON.stringify(payload),
    });
    validateConnectResponse(rawSession, payload, base);
  } catch (error) {
    probeError = error;
  } finally {
    const sid = rawSession && typeof rawSession === 'object' ? rawSession.sid : '';
    const token = rawSession && typeof rawSession === 'object' ? rawSession.token_management : '';
    if (typeof sid === 'string' && sid && typeof token === 'string' && token) {
      try {
        await fetchText(
          new URL(`/v1/connect/session/${encodeURIComponent(sid)}`, `${base}/`),
          {
            ...options,
            method: 'DELETE',
            headers: {
              Accept: 'application/json',
              Authorization: `Bearer ${token}`,
              ...(options.headers || {}),
            },
          }
        );
      } catch (error) {
        cleanupError = error;
      }
    }
  }

  if (probeError && cleanupError) {
    throw new Error(`${asErrorMessage(probeError)}; Connect probe cleanup also failed: ${asErrorMessage(cleanupError)}`);
  }
  if (probeError) throw probeError;
  if (cleanupError) throw new Error(`Connect probe cleanup failed: ${asErrorMessage(cleanupError)}`);
  return { networkId: networkId.toString(), cleanedUp: true };
};

export const readDeploymentRecords = async (directory, options = {}) => {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = entries
    .filter((entry) =>
      entry.isFile() &&
      entry.name.endsWith('.deploy.json') &&
      !entry.name.endsWith('.bundle.deploy.json')
    )
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));

  const deployments = [];
  for (const fileName of files) {
    const filePath = path.join(directory, fileName);
    const deployment = requireRecord(JSON.parse(await readFile(filePath, 'utf8')), filePath);
    const environment = requireExactString(deployment.environment, `${filePath} environment`);
    if (options.expectedEnvironment && environment !== options.expectedEnvironment) {
      throw new Error(`${filePath} is not bound to ${options.expectedEnvironment}`);
    }
    const contractKey = requireExactString(deployment.contract_key, `${filePath} contract_key`);
    const contractAlias = requireExactString(deployment.contract_alias, `${filePath} contract_alias`);
    const contractAddress = requireExactString(deployment.contract_address, `${filePath} contract_address`);
    const dataspace = requireExactString(deployment.dataspace, `${filePath} dataspace`);
    const codeHashHex = requireExactString(deployment.code_hash_hex, `${filePath} code_hash_hex`);
    const abiHashHex = requireExactString(deployment.abi_hash_hex, `${filePath} abi_hash_hex`);
    const chainFingerprint = requireRecord(
      deployment.chain_fingerprint,
      `${filePath} chain_fingerprint`
    );
    const genesisHashHex = requireExactString(
      chainFingerprint.block_1_hash,
      `${filePath} chain_fingerprint.block_1_hash`
    );
    if (!LOWER_HEX_32.test(codeHashHex) || !LOWER_HEX_32.test(abiHashHex)) {
      throw new Error(`${filePath} must contain exact lowercase code and ABI hashes`);
    }
    if (!LOWER_HEX_32.test(genesisHashHex)) {
      throw new Error(`${filePath} must contain an exact lowercase genesis block hash`);
    }
    deployments.push({
      environment,
      contractKey,
      contractAddress,
      contractAlias,
      dataspace,
      codeHashHex,
      abiHashHex,
      genesisHashHex,
      filePath,
    });
  }
  return deployments;
};

export const assertDeploymentNetworkBinding = (deployments, liveGenesisHashHex) => {
  const expected = requireExactString(liveGenesisHashHex, 'Live genesis block hash').toLowerCase();
  if (!LOWER_HEX_32.test(expected)) {
    throw new Error('Live genesis block hash must be exactly 32 hexadecimal bytes');
  }
  const mismatches = deployments.filter((deployment) => deployment.genesisHashHex !== expected);
  if (mismatches.length > 0) {
    throw new Error(
      `deployment records target a different genesis block: ${mismatches.map((item) => item.contractKey).join(', ')}`
    );
  }
  return expected;
};

const readQuotedTomlField = (config, sectionName, field, label) => {
  let activeSection = '';
  for (const line of config.split(/\r?\n/u)) {
    const section = line.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/u);
    if (section) {
      activeSection = section[1];
      continue;
    }
    if (activeSection !== sectionName) continue;
    const assignment = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*"([^"]*)"\s*(?:#.*)?$/u);
    if (assignment?.[1] === field) return assignment[2];
  }
  throw new Error(`${label} is missing`);
};

const decodeEd25519PublicKey = (literal) => {
  const hex = requireExactString(literal, 'account.public_key').toUpperCase().replace(/^0X/u, '');
  if (/^[0-9A-F]{64}$/u.test(hex)) return Buffer.from(hex, 'hex');
  if (/^ED0120[0-9A-F]{64}$/u.test(hex)) return Buffer.from(hex.slice(6), 'hex');
  throw new Error('account.public_key must be a raw or ed0120-prefixed 32-byte Ed25519 key');
};

export const readPublicClientConfig = async (filePath, options = {}) => {
  const config = await readFile(filePath, 'utf8');
  const toriiUrl = readQuotedTomlField(config, '', 'torii_url', `${filePath} torii_url`).replace(/\/+$/u, '');
  const publicKey = decodeEd25519PublicKey(
    readQuotedTomlField(config, 'account', 'public_key', `${filePath} account.public_key`)
  );
  const chainDiscriminant = options.chainDiscriminant ?? 753;
  const authority = AccountAddress.fromAccount({ publicKey }).toI105(chainDiscriminant);
  return { authority, toriiUrl };
};

export const probeContractArtifact = async (baseUrl, deployment, options = {}) => {
  const record = requireRecord(
    await fetchJson(
      new URL(`/v1/contracts/code/${deployment.codeHashHex}`, `${baseUrl.replace(/\/+$/u, '')}/`),
      options
    ),
    `${deployment.contractKey} contract artifact`
  );
  if (record.code_hash !== deployment.codeHashHex || record.abi_hash !== deployment.abiHashHex) {
    throw new Error(`${deployment.contractKey} artifact hashes do not match its deployment record`);
  }
  requireRecord(record.manifest, `${deployment.contractKey} on-chain manifest`);
  return record;
};

const decodeCanonicalBase64 = (value, label) => {
  const literal = requireExactString(value, label);
  if (literal.length % 4 !== 0 || !STANDARD_BASE64.test(literal)) {
    throw new Error(`${label} must be canonical standard base64`);
  }
  const bytes = Buffer.from(literal, 'base64');
  if (bytes.toString('base64') !== literal) {
    throw new Error(`${label} must be canonical standard base64`);
  }
  return bytes;
};

const validateDraftFeePayment = (value, gasLimit) => {
  const feePayment = requireRecord(value, 'Contract draft receipt fee_payment');
  if (feePayment.payer !== 'authority') {
    throw new Error('Contract draft changed the authority fee payer');
  }
  const intent = requireRecord(feePayment.value, 'Contract draft authority fee intent');
  if (intent.gas_limit !== gasLimit || !Array.isArray(intent.charge_limits)) {
    throw new Error('Contract draft returned an invalid quoted authority fee intent');
  }
  return feePayment;
};

export const probeContractDraft = async (baseUrl, authority, deployment, options = {}) => {
  const { gasLimit = 5000, ...requestOptions } = options;
  if (!Number.isSafeInteger(gasLimit) || gasLimit <= 0) {
    throw new Error('Contract draft gas limit must be a positive safe integer');
  }
  const request = {
    authority: requireExactString(authority, 'Contract draft authority'),
    contract_address: deployment.contractAddress,
    entrypoint: 'main',
    fee_payment: {
      payer: 'authority',
      value: {
        charge_limits: [],
        gas_limit: gasLimit,
      },
    },
  };
  const response = requireRecord(
    await fetchJson(new URL('/v1/contracts/call', `${baseUrl.replace(/\/+$/u, '')}/`), {
      ...requestOptions,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(requestOptions.headers || {}),
      },
      body: JSON.stringify(request),
    }),
    `${deployment.contractKey} contract draft`
  );
  rejectUnknownFields(response, CONTRACT_DRAFT_FIELDS, `${deployment.contractKey} contract draft`);
  if (response.ok !== true || response.submitted !== false) {
    throw new Error(`${deployment.contractKey} did not return a successful unsigned draft`);
  }
  if (
    response.dataspace !== deployment.dataspace ||
    response.contract_address !== deployment.contractAddress ||
    response.entrypoint !== 'main' ||
    response.code_hash_hex !== deployment.codeHashHex ||
    response.abi_hash_hex !== deployment.abiHashHex
  ) {
    throw new Error(`${deployment.contractKey} draft is not bound to the deployment record`);
  }
  if (!Number.isSafeInteger(response.creation_time_ms) || response.creation_time_ms < 0) {
    throw new Error(`${deployment.contractKey} draft has an invalid creation time`);
  }
  requireAbsent(response, 'transaction_ttl_ms', `${deployment.contractKey} draft TTL`);
  requireExactNull(response.tx_hash_hex, `${deployment.contractKey} draft transaction hash`);
  requireExactNull(response.entrypoint_hash_hex, `${deployment.contractKey} draft entrypoint hash`);
  requireAbsent(response, 'pipeline_status', `${deployment.contractKey} draft pipeline status`);

  const transactionPayload = decodeCanonicalBase64(
    response.transaction_payload_b64,
    `${deployment.contractKey} transaction payload`
  );
  const signingMessage = decodeCanonicalBase64(
    response.signing_message_b64,
    `${deployment.contractKey} signing message`
  );
  if (signingMessage.length !== 32) {
    throw new Error(`${deployment.contractKey} signing message must be exactly 32 bytes`);
  }
  const expectedSigningMessage = blake2b(transactionPayload, { dkLen: 32 });
  expectedSigningMessage[31] |= 1;
  if (!Buffer.from(expectedSigningMessage).equals(signingMessage)) {
    throw new Error(`${deployment.contractKey} signing message is not the canonical payload prehash`);
  }

  const receipt = requireRecord(response.operation_receipt, `${deployment.contractKey} draft receipt`);
  rejectUnknownFields(receipt, CONTRACT_RECEIPT_FIELDS, `${deployment.contractKey} draft receipt`);
  if (
    receipt.operation_kind !== 'contract_call' ||
    receipt.status !== 'pending_signature' ||
    receipt.transport !== 'torii' ||
    receipt.dataspace !== deployment.dataspace ||
    receipt.contract_address !== deployment.contractAddress ||
    receipt.entrypoint !== 'main' ||
    receipt.code_hash_hex !== deployment.codeHashHex ||
    receipt.abi_hash_hex !== deployment.abiHashHex ||
    receipt.gas_limit !== gasLimit
  ) {
    throw new Error(`${deployment.contractKey} draft receipt is not bound to the requested call`);
  }
  requireAbsent(
    receipt,
    'contract_alias',
    `${deployment.contractKey} receipt alias for an exact address target`
  );
  requireAbsent(receipt, 'tx_hash_hex', `${deployment.contractKey} receipt transaction hash`);
  requireAbsent(receipt, 'entrypoint_hash_hex', `${deployment.contractKey} receipt entrypoint hash`);
  requireAbsent(receipt, 'gas_used', `${deployment.contractKey} receipt gas used`);
  const absentPayloadDigestHex = Buffer.from(blake3(new Uint8Array())).toString('hex');
  if (receipt.payload_digest_hex !== absentPayloadDigestHex) {
    throw new Error(`${deployment.contractKey} receipt payload digest is not bound to the absent main payload`);
  }
  validateDraftFeePayment(receipt.fee_payment, gasLimit);
  return response;
};

export const runDeploymentProbes = async (deployments, probe, concurrency = 4) => {
  const results = new Array(deployments.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < deployments.length) {
      const index = cursor;
      cursor += 1;
      try {
        await probe(deployments[index]);
        results[index] = { deployment: deployments[index], ok: true, error: '' };
      } catch (error) {
        results[index] = {
          deployment: deployments[index],
          ok: false,
          error: asErrorMessage(error),
        };
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, concurrency), Math.max(1, deployments.length)) }, worker)
  );
  return results;
};
