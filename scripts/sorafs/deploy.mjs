import { spawnSync } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { irohaRoot } from '../iroha-workspace.mjs';
import { NetworkId } from '@iroha/iroha-js';

import {
  DEFAULT_TORII_URL,
  createCidGatewayPath,
  createCidGatewayUrl,
  createCidHostUrl,
  createPendingProviderIngest,
  deriveCidHostSuffixFromToriiUrl,
  deriveHostnameFromToriiUrl,
  resolveCanonicalManifestDigest,
  resolveContentCidFromManifestValue,
  sanitizeArtifactSegment,
  stripTrailingSlashes,
  validateApprovedPinManifestFinalizedRecord,
  validateCidLookupRecord,
  validatePinManifestFinalizedRecord,
} from './shared.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const rootDir = resolve(__dirname, '../..');
const distDir = join(rootDir, 'dist');

const DEFAULT_SUBMIT_APPROVAL_TIMEOUT_MS = 60_000;
const DEFAULT_SUBMIT_APPROVAL_POLL_INTERVAL_MS = 1_000;
const DEFAULT_HTTP_TIMEOUT_MS = 30_000;
const DEFAULT_HTTP_RETRIES = 2;
const DEFAULT_HTTP_RETRY_DELAY_MS = 500;

const usage = `Usage: node scripts/sorafs/deploy.mjs <package|proposal|publish|probe> [--flag value]

Flags:
  --torii-url <url>
  --artifact-dir <path>
  --cid-host-suffix <host suffix>
  --iroha-dir <path>
  --authority <account id>
  --private-key-file <path>
  --cid <content cid>          probe only
`;

const fail = (message) => {
  throw new Error(message);
};

const writeJson = (path, value) => {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
};

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

const SENSITIVE_FLAG_PATTERN = /^--[^=]*(?:key|token|secret|password)(?:=|$)/iu;

const formatCommand = (command, args) => {
  let redactNext = false;
  const safeArgs = args.map((arg) => {
    if (redactNext) {
      redactNext = false;
      return '<redacted>';
    }
    if (!SENSITIVE_FLAG_PATTERN.test(arg)) return arg;
    const separator = arg.indexOf('=');
    if (separator === -1) {
      redactNext = true;
      return arg;
    }
    return `${arg.slice(0, separator)}=<redacted>`;
  });
  return [command, ...safeArgs].join(' ').trim();
};

const runCommand = (command, args, { cwd = rootDir, capture = false, env = process.env } = {}) => {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: capture ? ['inherit', 'pipe', 'pipe'] : 'inherit',
  });

  if (result.error) {
    fail(`Failed to run \`${formatCommand(command, args)}\`: ${result.error.message}`);
  }

  if (result.status !== 0) {
    const detail = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim();
    fail(`Command failed: ${formatCommand(command, args)}${detail ? `\n${detail}` : ''}`);
  }

  return {
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
};

const sleep = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));

const parseCliArgs = (argv) => {
  const [command, ...rest] = argv;
  if (!command || !['package', 'proposal', 'publish', 'probe'].includes(command)) {
    fail(usage);
  }

  const allowedOptions = new Set([
    'torii-url',
    'artifact-dir',
    'cid-host-suffix',
    'iroha-dir',
    'authority',
    'private-key-file',
    'cid',
  ]);
  const options = {};
  for (let index = 0; index < rest.length; index += 1) {
    const entry = rest[index];
    if (!entry?.startsWith('--')) {
      fail(`Unexpected argument \`${entry}\`.\n\n${usage}`);
    }

    const [flag, inlineValue] = entry.split('=', 2);
    const key = flag.slice(2);
    if (!allowedOptions.has(key)) {
      fail(`Unsupported flag \`${flag}\`.\n\n${usage}`);
    }
    if (inlineValue !== undefined) {
      options[key] = inlineValue;
      continue;
    }

    const next = rest[index + 1];
    if (!next || next.startsWith('--')) {
      options[key] = true;
      continue;
    }

    options[key] = next;
    index += 1;
  }

  return { command, options };
};

const resolveCompiledBinaryPath = (irohaDir, binaryName) => {
  const candidates = [];
  const cargoTargetDir = process.env.CARGO_TARGET_DIR?.trim();
  const resolvedIrohaDir = resolve(irohaDir);

  if (cargoTargetDir) {
    const resolvedTargetDir = resolve(cargoTargetDir);
    candidates.push(join(resolvedTargetDir, 'debug', binaryName), join(resolvedTargetDir, 'release', binaryName));
  }

  candidates.push(
    join(resolvedIrohaDir, 'target', 'debug', binaryName),
    join(resolvedIrohaDir, 'target', 'release', binaryName)
  );

  return candidates.find((candidate) => existsSync(candidate));
};

const resolveSorafsCli = (irohaDir) => {
  const resolvedIrohaDir = resolve(irohaDir);
  const binaryPath = resolveCompiledBinaryPath(resolvedIrohaDir, 'sorafs_cli');
  if (binaryPath) {
    return { command: binaryPath, args: [], cwd: resolvedIrohaDir };
  }

  return {
    command: 'cargo',
    args: ['run', '-p', 'sorafs_orchestrator', '--bin', 'sorafs_cli', '--'],
    cwd: resolvedIrohaDir,
  };
};

const createArtifactPaths = (artifactDir) => ({
  artifactDir,
  carPath: join(artifactDir, 'site.car'),
  planPath: join(artifactDir, 'site.plan.json'),
  carSummaryPath: join(artifactDir, 'site.car.json'),
  manifestPath: join(artifactDir, 'site.manifest.to'),
  manifestJsonPath: join(artifactDir, 'site.manifest.json'),
  proofSummaryPath: join(artifactDir, 'site.proof.json'),
  proposalPath: join(artifactDir, 'site.pin-proposal.json'),
  submitSummaryPath: join(artifactDir, 'site.submit.summary.json'),
  submitResponsePath: join(artifactDir, 'site.submit.response.json'),
  storageFilesPath: join(artifactDir, 'site.files.json'),
  storagePayloadPath: join(artifactDir, 'site.payload.bin'),
  storagePrepareSummaryPath: join(artifactDir, 'site.storage-prepare.summary.json'),
  providerIngestPath: join(artifactDir, 'site.provider-ingest.json'),
  pinStatusPath: join(artifactDir, 'site.pin-status.json'),
  contentCidPath: join(artifactDir, 'site.content-cid.txt'),
  urlsPath: join(artifactDir, 'site.urls.json'),
  packageSummaryPath: join(artifactDir, 'site.package.summary.json'),
  probeSummaryPath: join(artifactDir, 'site.probe.summary.json'),
});

const fetchText = async (url, { method = 'GET', headers, body, timeoutMs = DEFAULT_HTTP_TIMEOUT_MS } = {}) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      method,
      headers,
      body,
      signal: controller.signal,
    });
    const text = await response.text();
    return { response, text };
  } finally {
    clearTimeout(timer);
  }
};

const fetchJsonWithRetry = async (
  url,
  { method = 'GET', headers = {}, body, retries = DEFAULT_HTTP_RETRIES, timeoutMs = DEFAULT_HTTP_TIMEOUT_MS } = {}
) => {
  let lastError = null;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const { response, text } = await fetchText(url, {
        method,
        headers: {
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        timeoutMs,
      });

      let parsedBody = null;
      if (text) {
        try {
          parsedBody = JSON.parse(text);
        } catch {
          parsedBody = text;
        }
      }

      return {
        ok: response.ok,
        status: response.status,
        body: parsedBody,
        headers: response.headers,
        url,
      };
    } catch (error) {
      lastError = error;
      if (attempt === retries) break;
      await sleep(DEFAULT_HTTP_RETRY_DELAY_MS * (attempt + 1));
    }
  }

  const message =
    lastError instanceof Error && lastError.name === 'AbortError'
      ? `Request timed out after ${timeoutMs}ms`
      : lastError instanceof Error
        ? lastError.message
        : String(lastError);
  fail(`Request failed for ${url}: ${message}`);
};

const resolveNetworkId = async (toriiUrl) => {
  const genesisUrl = new URL('/v1/explorer/blocks/1', `${stripTrailingSlashes(toriiUrl)}/`).toString();
  const { response, text } = await fetchText(genesisUrl, {
    headers: { accept: 'application/json' },
  });

  if (!response.ok) {
    fail(`Torii genesis block endpoint \`${genesisUrl}\` returned HTTP ${response.status}: ${text}`);
  }

  let genesisValue;
  try {
    genesisValue = JSON.parse(text);
  } catch (error) {
    fail(
      `Torii genesis block endpoint \`${genesisUrl}\` did not return JSON: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }

  if (
    genesisValue === null ||
    typeof genesisValue !== 'object' ||
    Array.isArray(genesisValue) ||
    genesisValue.height !== 1 ||
    typeof genesisValue.hash !== 'string' ||
    genesisValue.prev_block_hash !== null
  ) {
    fail(`Torii genesis block endpoint \`${genesisUrl}\` returned an invalid current block projection.`);
  }

  const networkId = NetworkId.parse(genesisValue.hash).toString();
  if (networkId !== genesisValue.hash) fail('Genesis block returned a noncanonical NetworkId.');
  return networkId;
};

const waitForManifestApproval = async (toriiUrl, manifestDigest, pinStatusPath) => {
  const pinUrl = new URL(`/v1/sorafs/pin/${manifestDigest}`, `${stripTrailingSlashes(toriiUrl)}/`).toString();
  const deadline = Date.now() + DEFAULT_SUBMIT_APPROVAL_TIMEOUT_MS;
  let lastState = 'unknown';

  while (Date.now() < deadline) {
    const pinResponse = await fetchJsonWithRetry(pinUrl);
    if (!pinResponse.ok) {
      if (pinResponse.status === 404 || pinResponse.status === 429 || pinResponse.status >= 500) {
        await sleep(DEFAULT_SUBMIT_APPROVAL_POLL_INTERVAL_MS);
        continue;
      }

      fail(
        `Failed to query submitted manifest approval state: status=${pinResponse.status} body=${JSON.stringify(
          pinResponse.body
        )}`
      );
    }

    const finalized = validatePinManifestFinalizedRecord(pinResponse.body, manifestDigest);
    lastState = finalized.status;
    if (pinStatusPath) {
      writeJson(pinStatusPath, pinResponse.body);
    }

    if (finalized.status === 'Approved') {
      return pinResponse.body;
    }
    if (finalized.status === 'Retired') {
      fail(`Submitted manifest ${manifestDigest} is retired at epoch ${finalized.epoch}.`);
    }

    await sleep(DEFAULT_SUBMIT_APPROVAL_POLL_INTERVAL_MS);
  }

  fail(`Timed out waiting for submitted manifest ${manifestDigest} to reach approved state. Last state=${lastState}.`);
};

const resolvePublishCredentials = (config) => {
  const authority = String(config.authority ?? process.env.SORAFS_AUTHORITY ?? '').trim();
  const privateKeyFileInput = String(
    config.privateKeyFile ?? process.env.SORAFS_PRIVATE_KEY_FILE ?? ''
  ).trim();

  if (!authority) {
    fail('Missing publish authority. Set `SORAFS_AUTHORITY` or pass `--authority`.');
  }
  if (!privateKeyFileInput) {
    fail('Missing private key file. Set `SORAFS_PRIVATE_KEY_FILE` or pass `--private-key-file`.');
  }
  const privateKeyFile = resolve(rootDir, privateKeyFileInput);
  if (!existsSync(privateKeyFile)) fail('The configured SoraFS private key file does not exist.');

  return { authority, privateKeyFile };
};

const resolveContentCid = (paths) => resolveContentCidFromManifestValue(readJson(paths.manifestJsonPath));

const writePackageOutputs = (config, paths, command) => {
  const contentCid = resolveContentCid(paths);
  const urls = {
    content_cid: contentCid,
    cid_gateway_path: createCidGatewayPath(contentCid),
    cid_gateway_url: createCidGatewayUrl(config.toriiUrl, contentCid),
    cid_host_url: createCidHostUrl(contentCid, config.cidHostSuffix),
  };

  writeFileSync(paths.contentCidPath, `${contentCid}\n`, 'utf8');
  writeJson(paths.urlsPath, urls);

  const summary = {
    command,
    torii_url: config.toriiUrl,
    torii_hostname: config.hostname,
    cid_host_suffix: config.cidHostSuffix,
    artifact_dir: paths.artifactDir,
    outputs: {
      car: paths.carPath,
      chunk_plan: paths.planPath,
      car_summary: paths.carSummaryPath,
      manifest: paths.manifestPath,
      manifest_json: paths.manifestJsonPath,
      proof_summary: paths.proofSummaryPath,
      urls: paths.urlsPath,
      content_cid: paths.contentCidPath,
    },
    gateway: urls,
  };

  writeJson(paths.packageSummaryPath, summary);
  return { contentCid, summary, urls };
};

const resolveArtifactDir = (toriiUrl, override) => {
  if (override) return resolve(rootDir, override);
  const hostname = deriveHostnameFromToriiUrl(toriiUrl);
  return resolve(rootDir, 'artifacts', `sorafs-${sanitizeArtifactSegment(hostname)}`);
};

const resolveConfig = (parsed) => {
  const toriiUrl = stripTrailingSlashes(String(parsed.options['torii-url'] ?? process.env.SORAFS_TORII_URL ?? DEFAULT_TORII_URL));
  const hostname = deriveHostnameFromToriiUrl(toriiUrl);
  return {
    command: parsed.command,
    toriiUrl,
    hostname,
    irohaDir: String(parsed.options['iroha-dir'] ?? process.env.SORAFS_IROHA_DIR ?? irohaRoot),
    artifactDir: resolveArtifactDir(toriiUrl, typeof parsed.options['artifact-dir'] === 'string' ? parsed.options['artifact-dir'] : undefined),
    cidHostSuffix:
      typeof parsed.options['cid-host-suffix'] === 'string'
        ? String(parsed.options['cid-host-suffix']).trim()
        : (process.env.SORAFS_CID_HOST_SUFFIX?.trim() || deriveCidHostSuffixFromToriiUrl(toriiUrl)),
    authority: typeof parsed.options.authority === 'string' ? parsed.options.authority : undefined,
    privateKeyFile:
      typeof parsed.options['private-key-file'] === 'string' ? parsed.options['private-key-file'] : undefined,
    explicitCid: typeof parsed.options.cid === 'string' ? parsed.options.cid.trim() : '',
  };
};

const performPackaging = (config) => {
  const paths = createArtifactPaths(config.artifactDir);
  mkdirSync(paths.artifactDir, { recursive: true });

  runCommand('npm', ['run', 'build:ipfs']);
  if (!existsSync(distDir)) {
    fail(`Missing \`${distDir}\` after build.`);
  }

  const sorafsCli = resolveSorafsCli(config.irohaDir);
  const commandSpecs = [
    [
      ...sorafsCli.args,
      'car',
      'pack',
      `--input=${distDir}`,
      `--car-out=${paths.carPath}`,
      `--plan-out=${paths.planPath}`,
      `--summary-out=${paths.carSummaryPath}`,
    ],
    [
      ...sorafsCli.args,
      'manifest',
      'build',
      `--summary=${paths.carSummaryPath}`,
      `--manifest-out=${paths.manifestPath}`,
      `--manifest-json-out=${paths.manifestJsonPath}`,
    ],
    [
      ...sorafsCli.args,
      'proof',
      'verify',
      `--manifest=${paths.manifestPath}`,
      `--car=${paths.carPath}`,
      `--chunk-plan=${paths.planPath}`,
      `--summary-out=${paths.proofSummaryPath}`,
    ],
  ];

  for (const args of commandSpecs) {
    runCommand(sorafsCli.command, args, { cwd: sorafsCli.cwd });
  }

  return { paths, sorafsCli, ...writePackageOutputs(config, paths, config.command) };
};

const createProposal = (paths, sorafsCli) => {
  runCommand(
    sorafsCli.command,
    [
      ...sorafsCli.args,
      'manifest',
      'proposal',
      `--manifest=${paths.manifestPath}`,
      `--chunk-plan=${paths.planPath}`,
      `--proposal-out=${paths.proposalPath}`,
    ],
    { cwd: sorafsCli.cwd }
  );

  const summary = readJson(paths.packageSummaryPath);
  summary.proposal = {
    proposal: paths.proposalPath,
  };
  writeJson(paths.packageSummaryPath, summary);
};

const isAlreadyRegisteredSubmitError = (errorMessage) => /already registered/i.test(errorMessage);

const submitManifest = async (config, paths, sorafsCli, credentials, networkId) => {
  const submitArgs = [
    ...sorafsCli.args,
    'manifest',
    'submit',
    `--manifest=${paths.manifestPath}`,
    `--torii-url=${config.toriiUrl}`,
    `--network-id=${networkId}`,
    `--chunk-plan=${paths.planPath}`,
    `--authority=${credentials.authority}`,
    `--summary-out=${paths.submitSummaryPath}`,
    `--response-out=${paths.submitResponsePath}`,
  ];

  submitArgs.push(`--private-key-file=${credentials.privateKeyFile}`);

  try {
    runCommand(sorafsCli.command, submitArgs, { cwd: sorafsCli.cwd });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!isAlreadyRegisteredSubmitError(message)) {
      throw error;
    }
  }
};

const prepareProviderIngest = (paths, sorafsCli, manifestDigestHex) => {
  runCommand(
    sorafsCli.command,
    [
      ...sorafsCli.args,
      'storage',
      'prepare',
      `--manifest=${paths.manifestPath}`,
      `--payload=${distDir}`,
      `--payload-out=${paths.storagePayloadPath}`,
      `--files-out=${paths.storageFilesPath}`,
      `--summary-out=${paths.storagePrepareSummaryPath}`,
    ],
    { cwd: sorafsCli.cwd }
  );

  const prepare = readJson(paths.storagePrepareSummaryPath);
  if (prepare?.manifest_digest_hex !== manifestDigestHex) {
    fail(
      `Prepared provider payload manifest digest ${JSON.stringify(
        prepare?.manifest_digest_hex
      )} does not match approved manifest ${manifestDigestHex}.`
    );
  }

  const providerIngest = createPendingProviderIngest(prepare);
  writeJson(paths.providerIngestPath, providerIngest);
  return providerIngest;
};

const resolvePinnedManifestDigest = (paths) => {
  const proofSummary = readJson(paths.proofSummaryPath);
  if (existsSync(paths.submitSummaryPath)) {
    return resolveCanonicalManifestDigest(readJson(paths.submitSummaryPath), proofSummary);
  }

  return resolveCanonicalManifestDigest(undefined, proofSummary);
};

const resolveContentCidForProbe = (config, paths) => {
  if (config.explicitCid) return config.explicitCid;
  if (existsSync(paths.contentCidPath)) {
    return readFileSync(paths.contentCidPath, 'utf8').trim();
  }
  if (existsSync(paths.packageSummaryPath)) {
    const summary = readJson(paths.packageSummaryPath);
    const contentCid = summary?.gateway?.content_cid;
    if (typeof contentCid === 'string' && contentCid.trim()) {
      return contentCid.trim();
    }
  }
  fail(`Missing content CID in ${paths.artifactDir}. Pass \`--cid\` or run package/publish first.`);
};

const probeUrl = async (url, kind) => {
  const { response, text } = await fetchText(url, {
    headers: kind === 'json' ? { accept: 'application/json' } : undefined,
  });

  const contentType = response.headers.get('content-type') ?? '';
  if (!response.ok) {
    fail(`Probe failed for ${url}: HTTP ${response.status}.`);
  }

  if (kind === 'html') {
    const looksLikeHtml = /html/i.test(contentType) || /<!doctype html|<html/i.test(text);
    if (!looksLikeHtml) {
      fail(`Probe failed for ${url}: expected HTML content.`);
    }
  }

  let json;
  if (kind === 'json') {
    try {
      json = JSON.parse(text);
    } catch (error) {
      fail(`Probe failed for ${url}: expected JSON content (${error instanceof Error ? error.message : error}).`);
    }
  }

  return {
    summary: {
      url,
      status: response.status,
      content_type: contentType,
    },
    json,
  };
};

const probeDeployment = async (config) => {
  const paths = createArtifactPaths(config.artifactDir);
  const contentCid = resolveContentCidForProbe(config, paths);
  const cidGatewayPath = createCidGatewayPath(contentCid);
  const manifestDigest = resolvePinnedManifestDigest(paths);
  const checks = [
    { name: 'cid_root', url: createCidGatewayUrl(config.toriiUrl, contentCid), kind: 'html' },
    {
      name: 'cid_lookup',
      url: new URL(`/v1/sorafs/cid/${contentCid}`, `${config.toriiUrl}/`).toString(),
      kind: 'json',
      validate: (value) => validateCidLookupRecord(value, contentCid, manifestDigest),
    },
    {
      name: 'pin_status',
      url: new URL(`/v1/sorafs/pin/${manifestDigest}`, `${config.toriiUrl}/`).toString(),
      kind: 'json',
      validate: (value) =>
        validateApprovedPinManifestFinalizedRecord(value, manifestDigest, contentCid),
    },
    {
      name: 'status',
      url: new URL('/status', `${config.toriiUrl}/`).toString(),
      kind: 'json',
    },
  ];

  const canonicalHostUrl = createCidHostUrl(contentCid, config.cidHostSuffix);
  if (canonicalHostUrl) {
    checks.unshift({ name: 'cid_host_root', url: canonicalHostUrl, kind: 'html' });
  }

  const results = [];
  for (const check of checks) {
    const response = await probeUrl(check.url, check.kind);
    try {
      check.validate?.(response.json);
    } catch (error) {
      fail(
        `Probe validation failed for ${check.name} (${check.url}): ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
    results.push({ name: check.name, ...response.summary });
  }

  const summary = {
    torii_url: config.toriiUrl,
    torii_hostname: config.hostname,
    cid_host_suffix: config.cidHostSuffix,
    gateway: {
      content_cid: contentCid,
      cid_gateway_path: cidGatewayPath,
      cid_gateway_url: createCidGatewayUrl(config.toriiUrl, contentCid),
      cid_host_url: canonicalHostUrl,
    },
    checks: results,
  };
  mkdirSync(paths.artifactDir, { recursive: true });
  writeJson(paths.probeSummaryPath, summary);
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
};

const main = async () => {
  const parsed = parseCliArgs(process.argv.slice(2));
  const config = resolveConfig(parsed);

  if (config.command === 'probe') {
    await probeDeployment(config);
    return;
  }

  const { paths, sorafsCli, urls } = performPackaging(config);
  process.stdout.write(`[sorafs] Packaged ${urls.content_cid}\n`);
  process.stdout.write(`[sorafs] CID host: ${urls.cid_host_url ?? 'not configured'}\n`);
  process.stdout.write(`[sorafs] Torii diagnostic URL: ${urls.cid_gateway_url}\n`);

  if (config.command === 'package') {
    return;
  }

  createProposal(paths, sorafsCli);
  if (config.command === 'proposal') {
    process.stdout.write(`[sorafs] Proposal: ${paths.proposalPath}\n`);
    return;
  }

  const credentials = resolvePublishCredentials(config);

  const networkId = await resolveNetworkId(config.toriiUrl);
  await submitManifest(config, paths, sorafsCli, credentials, networkId);
  const manifestDigestHex = resolvePinnedManifestDigest(paths);
  const pinStatus = await waitForManifestApproval(config.toriiUrl, manifestDigestHex, paths.pinStatusPath);
  writeJson(paths.pinStatusPath, pinStatus);
  const providerIngest = prepareProviderIngest(paths, sorafsCli, manifestDigestHex);

  const summary = readJson(paths.packageSummaryPath);
  summary.publish = {
    status: 'manifest_approved_provider_ingest_pending',
    proposal: paths.proposalPath,
    network_id: networkId,
    manifest_digest_hex: manifestDigestHex,
    submit_summary: paths.submitSummaryPath,
    submit_response: paths.submitResponsePath,
    pin_status: paths.pinStatusPath,
    provider_ingest: providerIngest,
    provider_ingest_status: paths.providerIngestPath,
    provider_payload: paths.storagePayloadPath,
    provider_files: paths.storageFilesPath,
    storage_prepare_summary: paths.storagePrepareSummaryPath,
  };
  writeJson(paths.packageSummaryPath, summary);

  process.stdout.write(`[sorafs] Manifest approved for ${urls.content_cid}\n`);
  process.stdout.write(`[sorafs] Provider payload: ${paths.storagePayloadPath}\n`);
  process.stdout.write('[sorafs] Provider assignment and ingest are pending finalized-ledger processing.\n');
};

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
