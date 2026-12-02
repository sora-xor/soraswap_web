import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { buildCanonicalJsonRequest, NetworkId as SigningNetworkId } from '@iroha/iroha-js';
import {
  NetworkId,
  createConnectSessionPreview,
  openConnectWebSocket,
  toBase64Url,
} from '@iroha/iroha-js/connect-browser';
import { blake2b } from '@noble/hashes/blake2b';
import { blake3 } from '@noble/hashes/blake3';
import { readCanonicalClientConfig } from './canonical-client-config.mjs';
import { validateCurrentContractManifest } from './contract-manifest.mjs';
import { validateCurrentDeploymentRecord } from './deployment-record.mjs';

export { readCanonicalClientConfig } from './canonical-client-config.mjs';

const DEFAULT_TIMEOUT_MS = 15_000;
const LOWER_HEX_32 = /^[0-9a-f]{64}$/u;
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
const CONTRACT_CODE_RECORD_FIELDS = new Set(['abi_hash', 'code_hash', 'manifest']);

export const REQUIRED_PUBLIC_ROUTES = Object.freeze([
  ['/health', 'get'],
  ['/readyz', 'get'],
  ['/openapi.json', 'get'],
  ['/v1/api/version', 'get'],
  ['/v1/explorer/blocks/{identifier}', 'get'],
  ['/v1/explorer/metrics', 'get'],
  ['/v1/accounts/{account_id}/assets', 'get'],
  ['/v1/accounts/{account_id}/transactions', 'get'],
  ['/v1/assets/aliases/resolve', 'post'],
  ['/v1/assets/definitions/{asset}', 'get'],
  ['/v1/connect/session', 'post'],
  ['/v1/connect/session/{sid}', 'delete'],
  ['/v1/connect/ws', 'get'],
  ['/v1/contracts/code/{code_hash}', 'get'],
  ['/v1/contracts/state', 'get'],
  ['/v1/contracts/view', 'post'],
  ['/v1/contracts/call', 'post'],
  ['/v1/soracles/defi/attestations/latest', 'get'],
  ['/v1/bridge/finality/{height}', 'get'],
  ['/v1/bridge/finality/bundle/{height}', 'get'],
  ['/v1/bridge/proofs/submit', 'post'],
  ['/v1/sccp/capabilities', 'get'],
  ['/v1/sccp/registry', 'get'],
  ['/v1/sccp/proofs/message/{message_id}', 'get'],
  ['/v1/sccp/proof-requests/{message_id}', 'get'],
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
  let networkId;
  if (blockHash.startsWith('hash:')) {
    networkId = NetworkId.parse(blockHash);
    const caps = await fetchJson(new URL('/v1/accounts/capabilities', base), options);
    if (block.prev_block_hash !== null || caps.network_id !== networkId.toString()) {
      throw new Error('Torii account capabilities do not match its genesis block');
    }
  } else {
    if (!LOWER_HEX_32.test(blockHash)) {
      throw new Error('Explorer genesis block hash must be exactly 32 lowercase hexadecimal bytes');
    }
    networkId = NetworkId.fromBytes(Buffer.from(blockHash, 'hex'));
  }

  return {
    health,
    readiness,
    apiVersion,
    openApiRouteCount: Object.keys(openApi.paths).length,
    genesisBlockHash: Buffer.from(networkId.toBytes()).toString('hex'),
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
  const payload = {
    sid: toBase64Url(preview.sidBytes),
    network_id: networkId.toString(),
    app_pk: toBase64Url(preview.appKeyPair.publicKey),
    nonce: toBase64Url(preview.nonce),
    node: base,
  };
  let rawSession;
  let appSocket;
  let probeError;
  let cleanupError;

  try {
    rawSession = await fetchJson(new URL('/v1/connect/session', `${base}/`), {
      ...requestOptions,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      body: JSON.stringify(payload),
    });
    validateConnectResponse(rawSession, payload, base);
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
    const sid = rawSession && typeof rawSession === 'object' ? rawSession.sid : '';
    const token = rawSession && typeof rawSession === 'object' ? rawSession.token_management : '';
    if (typeof sid === 'string' && sid && typeof token === 'string' && token) {
      try {
        await fetchText(
          new URL(`/v1/connect/session/${encodeURIComponent(sid)}`, `${base}/`),
          {
            ...requestOptions,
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

export const probeContractArtifact = async (baseUrl, deployment, options = {}) => {
  const record = requireRecord(
    await fetchJson(
      new URL(`/v1/contracts/code/${deployment.codeHashHex}`, `${baseUrl.replace(/\/+$/u, '')}/`),
      options
    ),
    `${deployment.contractKey} contract artifact`
  );
  requireExactFields(
    record,
    CONTRACT_CODE_RECORD_FIELDS,
    `${deployment.contractKey} contract artifact`
  );
  const codeHash = requireExactString(
    record.code_hash,
    `${deployment.contractKey} artifact code_hash`
  );
  const abiHash = requireExactString(
    record.abi_hash,
    `${deployment.contractKey} artifact abi_hash`
  );
  if (!LOWER_HEX_32.test(codeHash) || !LOWER_HEX_32.test(abiHash)) {
    throw new Error(`${deployment.contractKey} artifact hashes must be exact lowercase 32-byte hex`);
  }
  const manifest = validateCurrentContractManifest(record.manifest, {
    label: `${deployment.contractKey} on-chain manifest`,
    requireMain: true,
  });
  if (
    codeHash !== deployment.codeHashHex ||
    abiHash !== deployment.abiHashHex ||
    manifest.codeHashHex !== deployment.codeHashHex ||
    manifest.abiHashHex !== deployment.abiHashHex
  ) {
    throw new Error(`${deployment.contractKey} artifact hashes do not match its deployment record`);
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
  });
  const response = requireRecord(
    await fetchJson(new URL('/v1/contracts/call', `${baseUrl.replace(/\/+$/u, '')}/`), {
      ...signedRequest,
      fetchImpl,
      timeoutMs,
      signal,
      method: 'POST',
      headers: {
        ...signedRequest.headers,
        ...(headers || {}),
      },
    }),
    `${deployment.contractKey} contract draft`
  );
  rejectUnknownFields(response, CONTRACT_DRAFT_FIELDS, `${deployment.contractKey} contract draft`);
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
    receipt.dataspace !== deployment.dataspaceAlias ||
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
