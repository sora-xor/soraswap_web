import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { NetworkId } from './iroha-node.mjs';
import { validateCurrentContractManifest } from './contract-manifest.mjs';
import { validateCurrentDeploymentRecord } from './deployment-record.mjs';

const repoRoot = process.cwd();
const soraswapRoot = path.resolve(repoRoot, '../soraswap');
const outputPath = path.join(repoRoot, 'src/generated/soraswapRegistry.ts');
const requestedEnv = (process.env.SORASWAP_REGISTRY_ENV || 'testnet').trim();

const sourceCandidates = [
  {
    env: 'testnet',
    dir: path.join(soraswapRoot, 'deployments/testnet'),
  },
  {
    env: 'local',
    dir: path.join(soraswapRoot, 'deployments/local'),
  },
];

const requireExactString = (value, label) => {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new Error(`${label} must be a non-empty exact string.`);
  }
  return value;
};

const collectDeploymentPairs = async (rootDir) => {
  const entries = await readdir(rootDir, { withFileTypes: true }).catch(() => []);
  const manifestKeys = new Set(
    entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.manifest.json'))
      .map((entry) => entry.name.replace(/\.manifest\.json$/u, '')),
  );
  const deployKeys = new Set(
    entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.deploy.json'))
      .map((entry) => entry.name.replace(/\.deploy\.json$/u, '')),
  );
  const orphanManifests = [...manifestKeys].filter((key) => !deployKeys.has(key)).sort();
  const orphanDeployments = [...deployKeys].filter((key) => !manifestKeys.has(key)).sort();
  if (orphanManifests.length > 0 || orphanDeployments.length > 0) {
    throw new Error(
      'Deployment evidence is incomplete' +
        (orphanManifests.length > 0
          ? `; manifests without deploy records: ${orphanManifests.join(', ')}`
          : '') +
        (orphanDeployments.length > 0
          ? `; deploy records without manifests: ${orphanDeployments.join(', ')}`
          : '') +
        '.',
    );
  }
  return [...manifestKeys]
    .sort()
    .map((contractKey) => ({
      contractKey,
      manifestPath: path.join(rootDir, `${contractKey}.manifest.json`),
      deployPath: path.join(rootDir, `${contractKey}.deploy.json`),
    }));
};

const moduleIdFromContractKey = (contractKey) => contractKey.split('.')[0];

const rejectDuplicateField = (contracts, field) => {
  const seen = new Set();
  for (const contract of contracts) {
    const value = contract[field];
    if (seen.has(value)) {
      throw new Error(`Deployment registry contains duplicate ${field} ${value}.`);
    }
    seen.add(value);
  }
};

// A shared spot deployment has its own evidence directory. Never complete a
// partial pair with a contract from the full release or from a local network.
const spotKeys = ['dlmm.dlmm_pool', 'dlmm.dlmm_router'];
const swapParams = [
  { name: 'amount_in', type_name: 'quantity' },
  { name: 'input_is_base', type_name: 'int' },
  { name: 'min_out', type_name: 'quantity' },
];

const validateSpotContract = (deployment, manifest) => {
  const name = deployment.contractKey.split('.')[1];
  const alias = `${name}::dlmm.universal`;
  if (deployment.contractAlias !== alias || deployment.contractSource !== `contracts/dlmm/${name}.ko`) {
    throw new Error(`Taira spot evidence must bind ${deployment.contractKey} to ${alias} and its exact source.`);
  }
  const requireBinding = (selector, kind, params, result) => {
    const entry = manifest.entrypoints.find((item) => item.name === selector);
    const authorization = kind === 'View'
      ? { kind: 'Anyone', value: null }
      : { kind: 'Permission', value: 'AssetOps' };
    if (entry?.kind.kind !== kind || !isDeepStrictEqual(entry.params, params) ||
        entry.return_type !== result || !isDeepStrictEqual(entry.authorization, authorization)) {
      throw new Error(`Taira spot ${alias} must declare the current ${kind} binding for ${selector}.`);
    }
  };
  if (name === 'dlmm_pool') {
    requireBinding('pool_config', 'View', [], '(AssetDefinitionId, AssetDefinitionId, AccountId, int, int, int)');
  } else {
    requireBinding('quote_direct', 'View', swapParams, 'quantity');
    requireBinding('route_swap', 'Kotoage', swapParams, 'quantity');
    if (!manifest.permissions.some((item) => item.name === 'AssetOps' && item.scope.kind === 'Instance')) {
      throw new Error('The Taira spot router must declare instance-scoped AssetOps.');
    }
  }
};

const buildRegistryPayload = async (source) => {
  const contracts = [];
  const deploymentTimestamps = [];
  let chainFingerprint = null;

  for (const pair of source.pairs) {
    const { manifest, codeHashHex, abiHashHex, entrypoints } = validateCurrentContractManifest(
      JSON.parse(await readFile(pair.manifestPath, 'utf8')),
      {
        deploymentStamped: true,
        requireMain: true,
        label: `Manifest ${pair.manifestPath}`,
      },
    );
    const deploy = JSON.parse(await readFile(pair.deployPath, 'utf8'));
    const normalized = validateCurrentDeploymentRecord(deploy, {
      expectedEnvironment: source.env,
      expectedContractKey: pair.contractKey,
      label: `Deployment metadata for ${pair.deployPath}`,
    });
    if (
      manifest.environment !== source.env ||
      manifest.contract_key !== pair.contractKey ||
      manifest.contract_source !== normalized.contractSource
    ) {
      throw new Error(
        `Manifest ${pair.manifestPath} is not stamped for the selected environment, contract, and source.`,
      );
    }
    if (manifest.generated_at !== normalized.generatedAt) {
      throw new Error(
        `Manifest ${pair.manifestPath} and deployment metadata have different timestamps.`,
      );
    }
    if (
      codeHashHex !== normalized.codeHashHex ||
      abiHashHex !== normalized.abiHashHex
    ) {
      throw new Error(
        `Deployment metadata for ${pair.deployPath} does not match its manifest hashes.`,
      );
    }
    if (source.spot) validateSpotContract(normalized, manifest);

    const exactFingerprint = {
      block1HashHex: normalized.genesisHashHex,
      chain: normalized.chain,
      chainDiscriminant: normalized.chainDiscriminant,
      toriiUrl: normalized.fingerprintToriiUrl,
    };
    if (
      chainFingerprint &&
      (exactFingerprint.block1HashHex !== chainFingerprint.block1HashHex ||
        exactFingerprint.chain !== chainFingerprint.chain ||
        exactFingerprint.chainDiscriminant !== chainFingerprint.chainDiscriminant ||
        exactFingerprint.toriiUrl !== chainFingerprint.toriiUrl)
    ) {
      throw new Error(`Deployment metadata for ${pair.deployPath} targets a different chain.`);
    }
    chainFingerprint = exactFingerprint;
    deploymentTimestamps.push(normalized.generatedAt);
    contracts.push({
      moduleId: moduleIdFromContractKey(pair.contractKey),
      contractKey: pair.contractKey,
      contractAlias: normalized.contractAlias,
      contractAddress: normalized.contractAddress,
      chainDiscriminant: normalized.chainDiscriminant,
      codeHashHex: normalized.codeHashHex,
      abiHashHex: normalized.abiHashHex,
      dataspaceAlias: normalized.dataspaceAlias,
      dataspaceId: normalized.dataspaceId,
      entrypoints,
      sourcePath: path.relative(repoRoot, pair.manifestPath),
    });
  }

  if (!chainFingerprint) {
    throw new Error(`No chain fingerprint was found for requested env "${source.env}".`);
  }
  rejectDuplicateField(contracts, 'contractKey');
  rejectDuplicateField(contracts, 'contractAlias');
  rejectDuplicateField(contracts, 'contractAddress');
  const networkId = NetworkId.fromBytes(
    Buffer.from(chainFingerprint.block1HashHex, 'hex'),
  ).toString();

  return {
    status: 'ready',
    sourceEnv: source.env,
    networkId,
    generatedAt: deploymentTimestamps.sort().at(-1),
    sourceRoot: path.relative(repoRoot, source.dir),
    contracts: contracts.sort((left, right) =>
      left.contractKey.localeCompare(right.contractKey),
    ),
  };
};

export const buildRegistryPayloadFromDirectory = async (directory, environment, { spot = false } = {}) => {
  const exactEnvironment = requireExactString(environment, 'Registry environment');
  if (spot && exactEnvironment !== 'testnet') throw new Error('--spot requires the testnet environment.');
  if (spot && !(await lstat(directory).catch(() => null))?.isDirectory()) {
    throw new Error(`Missing or invalid Taira spot evidence directory: ${directory}.`);
  }
  const pairs = await collectDeploymentPairs(directory);
  if (spot && !isDeepStrictEqual(pairs.map(({ contractKey }) => contractKey), spotKeys)) {
    throw new Error(`Taira spot evidence must contain exactly ${spotKeys.join(' and ')}.`);
  }
  if (pairs.length === 0) {
    throw new Error(
      `No exact deployment manifest pairs found for requested env "${exactEnvironment}".`,
    );
  }
  return buildRegistryPayload({ env: exactEnvironment, dir: directory, pairs, spot });
};

export const renderRegistryModule = (payload) =>
  `import type { SoraswapContractRegistry } from '@/types';\n\n` +
  `export const generatedSoraswapRegistry: SoraswapContractRegistry = ${JSON.stringify(payload, null, 2)};\n`;

export const verifyRegistryModule = async (payload, targetPath = outputPath) => {
  const expected = renderRegistryModule(payload);
  const actual = await readFile(targetPath, 'utf8').catch(() => null);
  if (actual !== expected) {
    throw new Error(
      `Generated registry ${path.relative(repoRoot, targetPath)} is absent or does not exactly match current deployment evidence.`,
    );
  }
};

export const writeRegistryModuleAtomic = async (payload, targetPath = outputPath) => {
  const targetDir = path.dirname(targetPath);
  const temporaryPath = path.join(
    targetDir,
    `.${path.basename(targetPath)}.${process.pid}.${randomUUID()}.tmp`,
  );
  await mkdir(targetDir, { recursive: true });
  try {
    await writeFile(temporaryPath, renderRegistryModule(payload), {
      encoding: 'utf8',
      flag: 'wx',
    });
    await rename(temporaryPath, targetPath);
  } finally {
    await rm(temporaryPath, { force: true });
  }
  await verifyRegistryModule(payload, targetPath);
};

const main = async () => {
  const args = process.argv.slice(2);
  if (args.some((arg) => !['--check', '--spot'].includes(arg)) || new Set(args).size !== args.length) {
    throw new Error('Usage: node scripts/sync-soraswap-registry.mjs [--spot] [--check]');
  }
  const candidate = sourceCandidates.find((entry) => entry.env === requestedEnv);
  if (!candidate) throw new Error(`Unsupported SORASWAP_REGISTRY_ENV "${requestedEnv}".`);
  const spot = args.includes('--spot');
  const directory = spot ? path.join(candidate.dir, 'spot') : candidate.dir;
  const payload = await buildRegistryPayloadFromDirectory(directory, requestedEnv, { spot });
  if (args.includes('--check')) {
    await verifyRegistryModule(payload);
    process.stdout.write(
      `Verified exact registry from ${payload.sourceEnv} deployment evidence at ${path.relative(repoRoot, outputPath)}\n`,
    );
    return;
  }
  await writeRegistryModuleAtomic(payload);
  process.stdout.write(
    `Atomically wrote and verified ${payload.contracts.length} exact registry contracts from ${payload.sourceEnv} manifests to ${path.relative(repoRoot, outputPath)}\n`,
  );
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
