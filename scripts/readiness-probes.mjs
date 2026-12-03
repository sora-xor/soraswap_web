import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { buildCanonicalJsonRequest, NetworkId as SigningNetworkId } from './iroha-node.mjs';
import {
  NetworkId,
  createConnectSessionPreview,
  openConnectWebSocket,
  registerConnectSession,
  deleteConnectSession,
} from '@iroha/iroha-js/connect-browser';
import { computeIvmArtifactHashes } from '@iroha/iroha-js/browser';
import { blake2b } from '@noble/hashes/blake2.js';
import { contractPayloadDigestHex } from '@iroha/iroha-js/contract-payload';
import { readCanonicalClientConfig } from './canonical-client-config.mjs';
import { validateCurrentContractManifest } from './contract-manifest.mjs';
import { validateAuthorityFeeIntent, validateCurrentDeploymentRecord } from './deployment-record.mjs';

export { readCanonicalClientConfig } from './canonical-client-config.mjs';

const DEFAULT_TIMEOUT_MS = 15_000;
const LOWER_HEX_32 = /^[0-9a-f]{64}$/u;
const CONNECT_TOKEN = /^[A-Za-z0-9_-]{43}$/u;
const STANDARD_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;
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
const CONTRACT_ARTIFACT_FIELDS = new Set(['network_id', 'artifact_id', 'manifest', 'abi_hash', 'code_hash', 'code_bytes']);

export const REQUIRED_TORII_ROUTES = Object.freeze([
  ['/health', 'get'],
  ['/readyz', 'get'],
  ['/openapi.json', 'get'],
  ['/v1/api/version', 'get'],
  ['/v1/explorer/blocks/{identifier}', 'get'],
  ['/v1/explorer/metrics', 'get'],
  ['/v1/accounts/capabilities', 'get'],
  ['/v1/accounts/{account_id}/assets/query', 'post'],
  ['/v1/accounts/{account_id}/transactions/query', 'post'],
  ['/v1/assets/aliases/resolve', 'post'],
  ['/v1/assets/definitions/{asset}', 'get'],
  ['/v1/connect/session', 'post'],
  ['/v1/connect/session/{sid}', 'delete'],
  ['/v1/connect/ws', 'get'],
  ['/v1/contracts/artifacts/{dataspace_id}/{code_hash}', 'get'],
  ['/v1/contracts/state', 'get'],
  ['/v1/contracts/view', 'post'],
  ['/v1/contracts/call', 'post'],
  ['/v1/sccp/capabilities', 'get'],
  ['/v1/sccp/registry', 'get'],
  ['/v1/sccp/messages/recent', 'get'],
  ['/v1/sorafs/pin/register', 'post'],
  ['/v1/sorafs/pin/{digest_hex}', 'get'],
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

const requireExactFields = (record, supported, label) => {
  const missing = [...supported].filter((field) => !Object.hasOwn(record, field));
  const unknown = Object.keys(record).filter((field) => !supported.has(field));
  if (missing.length > 0 || unknown.length > 0) {
    throw new Error(
      `${label} does not match the exact current fields` +
        (missing.length > 0 ? `; missing: ${missing.join(', ')}` : '') +
        (unknown.length > 0 ? `; unsupported: ${unknown.join(', ')}` : '')
    );
  }
};

const requireExactNull = (value, label) => {
  if (value !== null) {
    throw new Error(`${label} must be exactly null`);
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

export const probeToriiNetworkIdentity = async (base, options = {}) => {
  const [genesisBlock, caps] = await Promise.all([
    fetchJson(new URL('/v1/explorer/blocks/1', base), options),
    fetchJson(new URL('/v1/accounts/capabilities', base), options),
  ]);
  const block = requireRecord(genesisBlock, 'Explorer genesis block');
  if (block.height !== 1) {
    throw new Error('Explorer genesis block response is not bound to height 1');
  }
  const blockHash = requireExactString(block.hash, 'Explorer genesis block hash');
  const networkId = NetworkId.parse(blockHash);
  if (blockHash !== networkId.toString() || block.prev_block_hash !== null || caps.network_id !== blockHash) {
    throw new Error('Torii account capabilities do not match its canonical genesis block');
  }

  return {
    genesisBlockHash: Buffer.from(networkId.toBytes()).toString('hex'),
    networkId,
    networkIdLiteral: networkId.toString(),
  };
};

export const probeToriiPublicSurface = async (baseUrl, options = {}) => {
  const base = `${requireExactString(baseUrl, 'Torii URL').replace(/\/+$/u, '')}/`;
  const [healthBody, readyBody, apiVersionBody, openApi, identity] = await Promise.all([
    fetchText(new URL('/health', base), options),
    fetchText(new URL('/readyz', base), options),
    fetchText(new URL('/v1/api/version', base), options),
    fetchJson(new URL('/openapi.json', base), options),
    probeToriiNetworkIdentity(base, options),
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
  for (const [route, method] of REQUIRED_TORII_ROUTES) {
    routeSupports(openApi, route, method);
  }

  return {
    health,
    readiness,
    apiVersion,
    openApiRouteCount: Object.keys(openApi.paths).length,
    ...identity,
  };
};

const waitForConnectSocketOpen = (socket, timeoutMs) =>
  new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      socket.removeEventListener('open', onOpen);
      socket.removeEventListener('error', onError);
      socket.removeEventListener('close', onClose);
      callback(value);
    };
    const onOpen = () => finish(resolve);
    const onError = () => finish(reject, new Error('Connect app WebSocket failed to open'));
    const onClose = (event) =>
      finish(
        reject,
        new Error(
          `Connect app WebSocket closed before opening${event?.reason ? `: ${event.reason}` : ''}`
        )
      );
    const timeout = setTimeout(
      () => finish(reject, new Error(`Connect app WebSocket did not open within ${timeoutMs} ms`)),
      timeoutMs
    );
    socket.addEventListener('open', onOpen);
    socket.addEventListener('error', onError);
    socket.addEventListener('close', onClose);
  });

export const probeConnectSession = async (baseUrl, networkId, options = {}) => {
  const {
    webSocketImpl = globalThis.WebSocket,
    socketTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    ...requestOptions
  } = options;
  const base = requireExactString(baseUrl, 'Torii URL').replace(/\/+$/u, '');
  const preview = createConnectSessionPreview({ networkId, node: base });
  const fetchImpl = requestOptions.fetchImpl ?? globalThis.fetch;
  let managementToken;
  let appSocket;
  let probeError;
  let cleanupError;

  const sessionFetch = async (url, init) => {
    const response = await fetchImpl(url, {
      ...init,
      headers: { ...requestOptions.headers, ...init.headers },
      redirect: 'error',
      signal: requestOptions.signal ?? requestSignal(requestOptions.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    // Retain the cleanup capability even if another field fails SDK validation.
    if (init.method === 'POST' && response.ok) {
      const raw = await response.clone().json();
      if (raw?.sid === preview.sidBase64Url && typeof raw.token_management === 'string' &&
          CONNECT_TOKEN.test(raw.token_management)) managementToken = raw.token_management;
    }
    return response;
  };

  try {
    const rawSession = await registerConnectSession(base, preview, { node: base, fetchImpl: sessionFetch });
    appSocket = openConnectWebSocket(base, rawSession.sid, rawSession.token_app, 'app', {
      webSocketImpl,
      allowInsecure: new URL(base).protocol === 'http:',
    });
    await waitForConnectSocketOpen(appSocket, socketTimeoutMs);
  } catch (error) {
    probeError = error;
  } finally {
    try {
      appSocket?.close(1000, 'readiness probe complete');
    } catch {
      // The socket may already have closed after a transport failure.
    }
    if (managementToken) {
      try {
        await deleteConnectSession(base, preview.sidBase64Url, {
          tokenManagement: managementToken,
          fetchImpl: sessionFetch,
        });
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
  return { networkId: networkId.toString(), socketOpened: true, cleanedUp: true };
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
    const expectedContractKey = fileName.replace(/\.deploy\.json$/u, '');
    const normalized = validateCurrentDeploymentRecord(
      JSON.parse(await readFile(filePath, 'utf8')),
      {
        expectedEnvironment: options.expectedEnvironment,
        expectedContractKey,
        expectedChainDiscriminant: options.expectedChainDiscriminant,
        label: filePath,
      }
    );
    deployments.push({
      ...normalized,
      filePath,
    });
  }
  return deployments;
};

export const assertDeploymentNetworkBinding = (deployments, liveGenesisHashHex) => {
  const expected = requireExactString(liveGenesisHashHex, 'Live genesis block hash');
  if (!LOWER_HEX_32.test(expected)) {
    throw new Error('Live genesis block hash must be exactly 32 lowercase hexadecimal bytes');
  }
  const mismatches = deployments.filter((deployment) => deployment.genesisHashHex !== expected);
  if (mismatches.length > 0) {
    throw new Error(
      `deployment records target a different genesis block: ${mismatches.map((item) => item.contractKey).join(', ')}`
    );
  }
  return expected;
};

export const probeContractArtifact = async (baseUrl, canonicalAuth, deployment, options = {}) => {
  const label = `${deployment.contractKey} contract artifact`;
  const path = `/v1/contracts/artifacts/${deployment.dataspaceId}/${deployment.codeHashHex}`;
  const networkId = SigningNetworkId.parse(canonicalAuth.networkId.toString());
  const { headers } = await buildCanonicalJsonRequest({
    ...canonicalAuth, networkId, path, method: 'GET', headers: options.headers,
  });
  const record = requireRecord(await fetchJson(new URL(path, baseUrl), {
    ...options, method: 'GET', headers, redirect: 'error',
  }), label);
  rejectUnknownFields(record, CONTRACT_ARTIFACT_FIELDS, label);
  const artifactId = requireRecord(record.artifact_id, `${label} identity`);
  requireExactFields(artifactId, new Set(['dataspace_id', 'code_hash']), `${label} identity`);
  const manifest = validateCurrentContractManifest(record.manifest, {
    label: `${deployment.contractKey} on-chain manifest`, dataspaceId: deployment.dataspaceId, requireMain: true,
  });
  if (record.network_id !== networkId.toString() ||
      !Number.isSafeInteger(artifactId.dataspace_id) || String(artifactId.dataspace_id) !== deployment.dataspaceId ||
      artifactId.code_hash !== manifest.manifest.code_hash || manifest.codeHashHex !== deployment.codeHashHex ||
      manifest.abiHashHex !== deployment.abiHashHex ||
      (Object.hasOwn(record, 'code_hash') && record.code_hash !== deployment.codeHashHex) ||
      (Object.hasOwn(record, 'abi_hash') && record.abi_hash !== deployment.abiHashHex)) {
    throw new Error(`${label} does not match its authenticated network, dataspace, and deployment hashes`);
  }
  if (Object.hasOwn(record, 'code_bytes')) {
    const bytes = decodeCanonicalBase64(record.code_bytes, `${label} inline bytes`);
    if (computeIvmArtifactHashes(bytes).codeHashHex !== deployment.codeHashHex) {
      throw new Error(`${label} inline bytes differ from the deployed code hash`);
    }
  }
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

export const probeContractDraft = async (baseUrl, canonicalAuth, deployment, options = {}) => {
  const { gasLimit = 5000, fetchImpl, timeoutMs, signal, headers } = options;
  const auth = requireRecord(canonicalAuth, 'Contract draft canonical auth');
  if (!Number.isSafeInteger(gasLimit) || gasLimit <= 0) {
    throw new Error('Contract draft gas limit must be a positive safe integer');
  }
  const request = {
    authority: requireExactString(auth.accountId, 'Contract draft authority'),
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
  const signedRequest = await buildCanonicalJsonRequest({
    accountId: request.authority,
    networkId: SigningNetworkId.parse(auth.networkId.toString()),
    method: 'POST',
    path: '/v1/contracts/call',
    body: request,
    privateKey: auth.privateKey,
    headers,
  });
  const response = requireRecord(
    await fetchJson(new URL('/v1/contracts/call', `${baseUrl.replace(/\/+$/u, '')}/`), {
      ...signedRequest,
      fetchImpl,
      timeoutMs,
      signal,
      method: 'POST',
      redirect: 'error',
    }),
    `${deployment.contractKey} contract draft`
  );
  requireExactFields(response, CONTRACT_DRAFT_FIELDS, `${deployment.contractKey} contract draft`);
  if (response.ok !== true || response.submitted !== false) {
    throw new Error(`${deployment.contractKey} did not return a successful unsigned draft`);
  }
  if (
    response.dataspace !== deployment.dataspaceAlias ||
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
  requireExactNull(response.transaction_ttl_ms, `${deployment.contractKey} draft TTL`);
  requireExactNull(response.tx_hash_hex, `${deployment.contractKey} draft transaction hash`);
  requireExactNull(response.entrypoint_hash_hex, `${deployment.contractKey} draft entrypoint hash`);
  requireExactNull(response.pipeline_status, `${deployment.contractKey} draft pipeline status`);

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
  requireExactFields(receipt, CONTRACT_RECEIPT_FIELDS, `${deployment.contractKey} draft receipt`);
  if (
    receipt.operation_kind !== 'contract_call' ||
    receipt.status !== 'pending_signature' ||
    receipt.transport !== 'torii' ||
    receipt.dataspace !== deployment.dataspaceAlias ||
    receipt.contract_address !== deployment.contractAddress ||
    receipt.entrypoint !== 'main' ||
    receipt.code_hash_hex !== deployment.codeHashHex ||
    receipt.abi_hash_hex !== deployment.abiHashHex ||
    receipt.gas_limit !== gasLimit
  ) {
    throw new Error(`${deployment.contractKey} draft receipt is not bound to the requested call`);
  }
  requireExactNull(
    receipt.contract_alias,
    `${deployment.contractKey} receipt alias for an exact address target`
  );
  requireExactNull(receipt.tx_hash_hex, `${deployment.contractKey} receipt transaction hash`);
  requireExactNull(receipt.entrypoint_hash_hex, `${deployment.contractKey} receipt entrypoint hash`);
  requireExactNull(receipt.gas_used, `${deployment.contractKey} receipt gas used`);
  const absentPayloadDigestHex = contractPayloadDigestHex(undefined);
  if (receipt.payload_digest_hex !== absentPayloadDigestHex) {
    throw new Error(`${deployment.contractKey} receipt payload digest is not bound to the absent main payload`);
  }
  const intent = validateAuthorityFeeIntent(receipt.fee_payment, `${deployment.contractKey} draft fee_payment`);
  if (intent.value.gas_limit !== gasLimit) {
    throw new Error(`${deployment.contractKey} draft fee quote changed the requested gas limit`);
  }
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
