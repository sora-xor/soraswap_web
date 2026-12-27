import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  AccountIdBytes,
  buildCanonicalJsonRequest,
  NetworkId as SigningNetworkId,
  publicKeyFromPrivate,
} from './iroha-node.mjs';
import {
  NetworkId,
  createConnectSessionPreview,
  normalizeAccountSigningKey,
  openConnectWebSocket,
  registerConnectSession,
  deleteConnectSession,
} from '@iroha/iroha-js/connect-browser';
import { computeIvmArtifactHashes } from '@iroha/iroha-js/browser';
import { ToriiBrowserClient } from '@iroha/iroha-js/torii-browser';
import { readCanonicalClientConfig } from './canonical-client-config.mjs';
import { validateCurrentContractManifest } from './contract-manifest.mjs';
import { validateCurrentDeploymentRecord } from './deployment-record.mjs';

export { readCanonicalClientConfig } from './canonical-client-config.mjs';

// Load the production TypeScript validators once, including for parallel contract probes.
let browserProbes;
export const loadBrowserProbes = () => {
  browserProbes ??= import('vite').then(async ({ runnerImport }) => {
    const { module } = await runnerImport(path.join(import.meta.dirname, 'browser-probes.ts'), {
      resolve: { alias: { '@': path.resolve(import.meta.dirname, '../src') } },
    });
    return module;
  });
  return browserProbes;
};

export const checkSwapAssets = async (baseUrl, blockers) => {
  const { probeSwapAssets } = await loadBrowserProbes();
  const assets = await probeSwapAssets(baseUrl);
  for (const asset of assets) {
    if (!asset.ok) blockers.push(`swap asset ${asset.token} is unavailable: ${asset.error}`);
  }
  return `${assets.filter((asset) => asset.ok).length}/${assets.length}`;
};

const DEFAULT_TIMEOUT_MS = 15_000;
const LOWER_HEX_32 = /^[0-9a-f]{64}$/u;
const CONNECT_TOKEN = /^[A-Za-z0-9_-]{43}$/u;
const STANDARD_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;
const CONTRACT_ARTIFACT_FIELDS = new Set(['network_id', 'artifact_id', 'manifest', 'abi_hash', 'code_hash', 'code_bytes']);
const CONTRACT_VIEW_FIELDS = new Set([
  'ok', 'dataspace', 'contract_address', 'code_hash_hex', 'abi_hash_hex', 'entrypoint', 'result',
]);

export const REQUIRED_TORII_ROUTES = Object.freeze([
  ['/health', 'get'],
  ['/readyz', 'get'],
  ['/openapi.json', 'get'],
  ['/v1/api/version', 'get'],
  ['/v1/explorer/blocks/{identifier}', 'get'],
  ['/v1/accounts/capabilities', 'get'],
  ['/v1/accounts/inspect', 'post'],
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
  ['/v1/contracts/call/simulate', 'post'],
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
    const error = new Error(`${new URL(target).pathname} returned ${responseError(response, body)}`);
    error.status = response.status;
    try {
      const envelope = JSON.parse(body);
      error.code = envelope.code;
      error.retrySeconds = envelope.details?.retry_after_seconds;
    } catch {
      // Keep the HTTP failure even when the response is not a Torii error envelope.
    }
    throw error;
  }
  return body;
};

// A retried authenticated view needs a fresh timestamp, nonce and signature.
// Never replay an admitted call or a transaction submission.
const retryRead = async (read, status, code, signal) => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      const seconds = error?.retrySeconds;
      if (attempt >= 3 || error?.status !== status || error?.code !== code ||
          !Number.isSafeInteger(seconds) || seconds < 1 || seconds > 5) throw error;
      await sleep(seconds * 1000, undefined, { signal });
    }
  }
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
  const { createToriiFetch } = await loadBrowserProbes();
  const client = new ToriiBrowserClient(base, {
    fetchImpl: createToriiFetch(options),
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });
  const [genesisBlock, caps] = await Promise.all([
    client.getExplorerBlock(1, { signal: options.signal }),
    client.getAccountCapabilities({ signal: options.signal }),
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
    networkPrefix: caps.network_prefix,
    allowedSigning: caps.allowed_signing,
  };
};

// A healthy read endpoint may still be unable to admit SoraSwap's detached calls.
export const assertContractSigningPolicy = (identity, expectedPrefix) => {
  if (expectedPrefix !== undefined && identity.networkPrefix !== expectedPrefix) {
    throw new Error(`Torii network prefix ${identity.networkPrefix} does not match the expected ${expectedPrefix}`);
  }
  if (!identity.allowedSigning.includes('ed25519')) {
    throw new Error('Torii does not allow Ed25519 signing required by detached contract calls');
  }
};

export const probeToriiPublicSurface = async (baseUrl, options = {}) => {
  const base = `${requireExactString(baseUrl, 'Torii URL').replace(/\/+$/u, '')}/`;
  const [healthBody, readyBody, apiVersionBody, openApi, identity, explorerHealth] = await Promise.all([
    fetchText(new URL('/health', base), options),
    retryRead(() => fetchText(new URL('/readyz', base), options), 503, 'service_unavailable', options.signal),
    fetchText(new URL('/v1/api/version', base), options),
    fetchJson(new URL('/openapi.json', base), options),
    probeToriiNetworkIdentity(base, options),
    // Torii serves explorer health without listing it in OpenAPI. Verify the actual response.
    fetchJson(new URL('/v1/explorer/health', base), options),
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

  const { assertTairaIdentity, committedHeight } = await loadBrowserProbes();
  if (options.expectedEnvironment === 'testnet') {
    assertTairaIdentity(identity.networkIdLiteral, identity.networkPrefix);
  }
  return {
    health,
    readiness,
    blockHeight: committedHeight(explorerHealth),
    apiVersion,
    openApiRouteCount: Object.keys(openApi.paths).length,
    ...identity,
  };
};

// Probe both reads needed after approval independently of Connect registration.
// This public RFC 8032 test key has no connection to the operator's credentials.
export const probeWalletAccountReads = async (baseUrl, identity, options = {}) => {
  const accountId = AccountIdBytes.singleKey(
    'ed25519', Buffer.from('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a', 'hex')
  ).toI105(identity.networkPrefix);
  const { createToriiFetch } = await loadBrowserProbes();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = createToriiFetch(options);
  const client = new ToriiBrowserClient(baseUrl, { networkId: identity.networkId, timeoutMs, fetchImpl });
  const inspected = await client.inspectAccountIdentity(accountId, { signal: options.signal });
  const url = new URL(`/v1/accounts/${encodeURIComponent(inspected.accountId)}/signing-key`, baseUrl);
  const response = await fetchImpl(url, {
    method: 'GET', headers: { Accept: 'application/json' },
    signal: options.signal,
  });
  const body = await response.json();
  // A missing off-chain key is valid. A missing route is a release blocker.
  if (response.status === 404 && body?.code === 'account_signing_key_not_found') return;
  if (response.status !== 200) throw new Error(`Torii signing-key lookup failed with HTTP ${response.status}`);
  normalizeAccountSigningKey(body);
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

export const assertDeploymentNetworkBinding = (deployments, liveGenesisHashHex, clientChain) => {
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
  if (clientChain !== undefined && deployments.some(item => item.chain !== clientChain)) {
    throw new Error('Deployment chain does not match the signing client chain');
  }
  return expected;
};

const contractProbeAuth = (canonicalAuth, deployment) => {
  const auth = requireRecord(canonicalAuth, 'Contract probe canonical auth');
  const accountId = requireExactString(auth.accountId, 'Contract probe authority');
  const networkId = SigningNetworkId.parse(auth.networkId.toString());
  assertDeploymentNetworkBinding([deployment], Buffer.from(networkId.toBytes()).toString('hex'), auth.chain);
  const algorithm = 'ed25519';
  const publicKey = publicKeyFromPrivate(auth.privateKey, { algorithm });
  const signer = AccountIdBytes.singleKey(algorithm, publicKey).toI105(deployment.chainDiscriminant);
  if (accountId !== signer) {
    throw new Error('Contract probe authority does not match the signing key and deployment chain discriminant');
  }
  return { accountId, networkId, privateKey: auth.privateKey };
};

const postContractProbe = async (baseUrl, auth, path, body, options) => {
  const { headers, fetchImpl, timeoutMs, signal } = options;
  const { contractRequestBody } = await loadBrowserProbes();
  const request = await buildCanonicalJsonRequest({
    ...auth, method: 'POST', path, bodyText: contractRequestBody(body), headers,
  });
  return fetchJson(new URL(path, baseUrl), {
    ...request, fetchImpl, timeoutMs, signal, redirect: 'error',
  });
};

export const probeContractArtifact = async (baseUrl, canonicalAuth, deployment, options = {}) => {
  const label = `${deployment.contractKey} contract artifact`;
  const path = `/v1/contracts/artifacts/${deployment.dataspaceId}/${deployment.codeHashHex}`;
  const auth = contractProbeAuth(canonicalAuth, deployment);
  const { headers } = await buildCanonicalJsonRequest({
    ...auth, path, method: 'GET', headers: options.headers,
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
  if (record.network_id !== auth.networkId.toString() ||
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

export const probeContractView = async (baseUrl, canonicalAuth, deployment, options = {}) => {
  const { gasLimit = 1_500_000 } = options;
  const label = `${deployment.contractKey} main view`;
  const auth = contractProbeAuth(canonicalAuth, deployment);
  if (!Number.isSafeInteger(gasLimit) || gasLimit <= 0) {
    throw new Error('Contract view gas limit must be a positive safe integer');
  }
  const request = {
    authority: auth.accountId,
    contract_address: deployment.contractAddress,
    entrypoint: 'main',
    gas_limit: gasLimit,
  };
  const response = requireRecord(await retryRead(
    () => postContractProbe(baseUrl, auth, '/v1/contracts/view', request, options),
    429, 'proof_rate_limited', options.signal
  ), label);
  requireExactFields(response, CONTRACT_VIEW_FIELDS, label);
  if (response.ok !== true || response.entrypoint !== 'main' ||
      response.dataspace !== deployment.dataspaceAlias ||
      response.contract_address !== deployment.contractAddress ||
      response.code_hash_hex !== deployment.codeHashHex ||
      response.abi_hash_hex !== deployment.abiHashHex) {
    throw new Error(`${label} did not return a successful result bound to the exact deployment`);
  }
  // N3X reports the issued quantity. The other contracts return an integer, including signed bin IDs.
  const resultPattern = deployment.contractKey === 'n3x.n3x_hub'
    ? /^(?:0|[1-9][0-9]*)(?:\.[0-9]{0,27}[1-9])?$/u
    : /^(?:0|-?[1-9][0-9]*)$/u;
  if (typeof response.result !== 'string' || !resultPattern.test(response.result)) {
    throw new Error(`${label} returned a noncanonical numeric result`);
  }
  return response;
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

// These are dry runs only. Never select a lifecycle hook or a write by its manifest position.
const DRAFT_ENTRYPOINTS = new Map(Object.entries({
  'automation.job_queue': 'pause_job',
  'batch_amm.epoch_auction': 'cancel_order',
  'bridge.sccp_bridge': 'pause_route',
  'cover.policy_manager': 'expire_policy',
  'dlmm.dlmm_pool': 'collect_position_fees',
  'dlmm.dlmm_router': 'route_exact_in_base',
  'dlmm_hooks.hook_manager': 'cancel_twamm',
  'escrow.conditional_escrow': 'cancel_escrow',
  'farms.farm': 'sync_slot',
  'intents.settlement_router': 'cancel_intent',
  'launchpad.liquidity_executor': 'seed_liquidity',
  'launchpad.sale_factory': 'close_sale',
  'margin.portfolio_margin': 'withdraw_collateral',
  'n3x.n3x_hub': 'burn_and_redeem',
  'operators.registry': 'heartbeat',
  'options.factory': 'heartbeat',
  'perps.perps_engine': 'sync_funding',
  'referral.registry': 'claim',
  'rwa.market': 'cancel_redemption',
  'vaults.manager': 'claim_redeem',
}));

export const draftProbeKeys = Object.freeze([...DRAFT_ENTRYPOINTS.keys()]);

export const draftProbeTarget = (contractKey, manifest) => {
  const entrypoint = DRAFT_ENTRYPOINTS.get(contractKey);
  const descriptor = manifest.entrypoints.find((entry) => entry.name === entrypoint);
  if (!entrypoint || descriptor?.kind.kind !== 'Kotoage') {
    throw new Error(`${contractKey} has no supported callable draft probe in its deployed manifest`);
  }
  if (descriptor.params.length === 0) return { entrypoint };
  const payload = Object.fromEntries(descriptor.params.map(({ name, type_name }) => {
    if (type_name === 'Name') return [name, 'deploy-probe'];
    if (['quantity', 'int', 'decimal'].includes(type_name)) return [name, '0'];
    throw new Error(`Unsupported draft argument ${contractKey}.${entrypoint}.${name} (${type_name})`);
  }));
  return { entrypoint, payload };
};

export const probeContractDraft = async (baseUrl, canonicalAuth, deployment, options = {}) => {
  const { gasLimit = 2_000_000, manifest } = options;
  const auth = contractProbeAuth(canonicalAuth, deployment);
  if (!Number.isSafeInteger(gasLimit) || gasLimit <= 0) {
    throw new Error('Contract draft gas limit must be a positive safe integer');
  }
  const { validateContractCallDraft, CONTRACT_CALL_TTL_MS, assertDraftLive } = await loadBrowserProbes();
  const request = {
    authority: auth.accountId,
    contract_address: deployment.contractAddress,
    creation_time_ms: Date.now(),
    transaction_ttl_ms: CONTRACT_CALL_TTL_MS,
    ...draftProbeTarget(deployment.contractKey, manifest),
    fee_payment: {
      payer: 'authority',
      value: {
        charge_limits: [],
        gas_limit: gasLimit,
      },
    },
  };
  const response = await postContractProbe(baseUrl, auth, '/v1/contracts/call', request, options);
  const draft = validateContractCallDraft(response, request, deployment);
  assertDraftLive(draft);
  return draft;
};

const runDeploymentProbes = async (deployments, probe, concurrency = 4) => {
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

// Full bootstrap seeds both an LP position (Name key) and a perpetual
// market (int key). A route in OpenAPI alone cannot prove key decoding.
const productMaps = new Map([
  ['dlmm.dlmm_pool', 'Positions'],
  ['perps.perps_engine', 'PerpsMarketAsset'],
]);

export const checkProductMaps = (results, blockers) => {
  let ready = 0;
  for (const [contractKey, prefix] of productMaps) {
    const result = results.find(item => item.deployment.contractKey === contractKey);
    if (result?.ok) ready += 1;
    else blockers.push(`Unable to verify ${contractKey}.${prefix} keys: ${result?.error || 'missing verified deployment'}`);
  }
  return `${ready}/${productMaps.size}`;
};

export const probeContractMap = async (baseUrl, deployment, options = {}) => {
  const prefix = productMaps.get(deployment.contractKey);
  if (!prefix) throw new Error('Missing product map selector');
  const { validateContractStateResponse, decodeMapEntry, requireCompleteRoutedRead } = await loadBrowserProbes();
  const read = async (selector) => {
    const query = { contract_address: deployment.contractAddress, ...selector, include_value: false, decode: 'json' };
    const target = new URL('/v1/contracts/state', baseUrl);
    for (const [name, value] of Object.entries(query)) target.searchParams.set(name, String(value));
    const response = await fetchJson(target, {
      signal: options.signal, timeoutMs: options.timeoutMs, redirect: 'error',
      fetchImpl: async (url, init) => {
        const result = await (options.fetchImpl ?? fetch)(url, init);
        requireCompleteRoutedRead(result);
        return result;
      }
    });
    return validateContractStateResponse(response, query, deployment).entries[0];
  };
  const first = await read({ prefix, offset: 0, limit: 1 });
  if (!first) throw new Error(`Cannot verify decoded map keys without a bootstrapped ${prefix} row`);
  const position = prefix === 'Positions';
  const { key, value } = decodeMapEntry(first, prefix, position ? 'Name' : 'int');
  if (key.trim() !== key || (!position && !/^[1-9][0-9]*$/u.test(key))) {
    throw new Error(`Invalid ${prefix} record key`);
  }
  const suffix = position ? `json-${JSON.stringify(key)}` : key;
  const exact = await read({ paths: [`${prefix}/${suffix}`] });
  // Shares and accrued fees can move between reads. Ownership is immutable.
  const identity = (row) => requireExactString(position ? row?.owner : row, `${prefix} identity`);
  if (!exact.found || identity(value) !== identity(exact.value_json)) {
    throw new Error(`Decoded ${prefix} key does not resolve to the same contract record`);
  }
};

export const probeDeploymentReadiness = async (baseUrl, auth, deployments, options = {}) => {
  const manifests = new Map();
  const artifactResults = await runDeploymentProbes(deployments, async (deployment) => {
    const artifact = await probeContractArtifact(baseUrl, auth, deployment, options);
    manifests.set(deployment, artifact.manifest);
  });
  const verified = deployments.filter((deployment) => manifests.has(deployment));
  const mapResults = await runDeploymentProbes(
    verified.filter(deployment => productMaps.has(deployment.contractKey)),
    deployment => probeContractMap(baseUrl, deployment, options), 1
  );
  // Views share Torii's proof execution budget. Queue them like the browser does.
  const viewResults = await runDeploymentProbes(verified, (deployment) =>
    probeContractView(baseUrl, auth, deployment, options), 1);
  const draftResults = await runDeploymentProbes(verified, (deployment) =>
    probeContractDraft(baseUrl, auth, deployment, { ...options, manifest: manifests.get(deployment) }));
  return { artifactResults, mapResults, viewResults, draftResults };
};
