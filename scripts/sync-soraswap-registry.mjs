import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { NetworkId } from '@iroha/iroha-js/canonical-request';

const repoRoot = process.cwd();
const soraswapRoot = path.resolve(repoRoot, '../soraswap');
const outputPath = path.join(repoRoot, 'src/generated/soraswapRegistry.ts');
const requestedEnv = (process.env.SORASWAP_REGISTRY_ENV || 'testnet').trim();

const sourceCandidates = [
  {
    env: 'testnet',
    dir: path.join(soraswapRoot, 'deployments/testnet')
  },
  {
    env: 'local',
    dir: path.join(soraswapRoot, 'deployments/local')
  }
];

const normalizeHashHex = (value) => value.replace(/^hash:/i, '').replace(/#.*$/, '').toLowerCase();

const requireExactString = (value, label) => {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new Error(`${label} must be a non-empty exact string.`);
  }
  return value;
};

const requireHashHex = (value, label) => {
  const normalized = normalizeHashHex(requireExactString(value, label));
  if (!/^[0-9a-f]{64}$/u.test(normalized)) {
    throw new Error(`${label} must be an exact 32-byte hash.`);
  }
  return normalized;
};

const collectManifestFiles = async (rootDir) => {
  const entries = await readdir(rootDir, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.manifest.json'))
    .map((entry) => path.join(rootDir, entry.name))
    .sort();
};

const contractKeyFromPath = (rootDir, filePath) =>
  path
    .relative(rootDir, filePath)
    .replace(/\.manifest\.json$/u, '')
    .split(path.sep)
    .join('.');

const moduleIdFromContractKey = (contractKey) => contractKey.split('.')[0];

const requireEntrypoints = (value, label) => {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${label} must contain at least one entrypoint.`);
  }
  const names = value.map((entry, index) =>
    requireExactString(entry?.name, `${label}[${index}].name`)
  );
  if (new Set(names).size !== names.length) {
    throw new Error(`${label} contains duplicate entrypoint names.`);
  }
  if (!names.includes('main')) {
    throw new Error(`${label} must contain the canonical main entrypoint.`);
  }
  return names;
};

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

const readDeployMetadata = async (manifestPath) => {
  const deployPath = manifestPath.replace(/\.manifest\.json$/u, '.deploy.json');
  const raw = await readFile(deployPath, 'utf8').catch(() => '');
  if (!raw) return null;
  return JSON.parse(raw);
};

const collectSourceFiles = async (candidate) => {
  const manifestFiles = await collectManifestFiles(candidate.dir);
  const deployBackedFiles = [];
  for (const filePath of manifestFiles) {
    const deploy = await readDeployMetadata(filePath);
    if (deploy?.contract_address) {
      deployBackedFiles.push(filePath);
    }
  }
  return deployBackedFiles;
};

const pickSource = async () => {
  const requestedCandidate = sourceCandidates.find((candidate) => candidate.env === requestedEnv);
  if (!requestedCandidate) {
    throw new Error(`Unsupported SORASWAP_REGISTRY_ENV "${requestedEnv}".`);
  }
  const files = await collectSourceFiles(requestedCandidate);
  if (files.length === 0) {
    throw new Error(`No deployment-backed SoraSwap manifests found for requested env "${requestedEnv}".`);
  }
  return {
    ...requestedCandidate,
    files
  };
};

const main = async () => {
  const source = await pickSource();
  const contracts = [];
  const deploymentTimestamps = [];
  let genesisHashHex = null;

  for (const filePath of source.files) {
    const raw = await readFile(filePath, 'utf8');
    const manifest = JSON.parse(raw);
    const deploy = await readDeployMetadata(filePath);
    if (!deploy) throw new Error(`Deployment metadata for ${filePath} is missing.`);
    if (deploy.environment !== source.env) {
      throw new Error(`Deployment metadata for ${filePath} is not bound to ${source.env}.`);
    }
    const deploymentGenesisHashHex = requireHashHex(
      deploy.chain_fingerprint?.block_1_hash,
      `Deployment metadata for ${filePath} chain_fingerprint.block_1_hash`
    );
    if (genesisHashHex && deploymentGenesisHashHex !== genesisHashHex) {
      throw new Error(`Deployment metadata for ${filePath} targets a different chain fingerprint.`);
    }
    genesisHashHex = deploymentGenesisHashHex;
    deploymentTimestamps.push(
      requireExactString(
        deploy.generated_at,
        `Deployment metadata for ${filePath} generated_at`
      )
    );
    const expectedContractKey = contractKeyFromPath(source.dir, filePath);
    const contractKey = requireExactString(
      deploy.contract_key,
      `Deployment metadata for ${filePath} contract_key`
    );
    if (contractKey !== expectedContractKey) {
      throw new Error(
        `Deployment metadata for ${filePath} contract_key does not match its manifest path.`
      );
    }
    const contractAlias = requireExactString(
      deploy.contract_alias,
      `Deployment metadata for ${filePath} contract_alias`
    );
    const contractAddress = requireExactString(
      deploy.contract_address,
      `Deployment metadata for ${filePath} contract_address`
    );
    const codeHashHex = requireHashHex(
      deploy.code_hash_hex,
      `Deployment metadata for ${filePath} code hash`
    );
    const abiHashHex = requireHashHex(
      deploy.abi_hash_hex,
      `Deployment metadata for ${filePath} ABI hash`
    );
    if (
      requireHashHex(manifest.code_hash, `Manifest ${filePath} code hash`) !== codeHashHex ||
      requireHashHex(manifest.abi_hash, `Manifest ${filePath} ABI hash`) !== abiHashHex
    ) {
      throw new Error(`Deployment metadata for ${filePath} does not match its manifest hashes.`);
    }
    const dataspace = requireExactString(
      deploy.dataspace,
      `Deployment metadata for ${filePath} dataspace`
    );
    if (dataspace !== 'universal') {
      throw new Error(`Deployment metadata for ${filePath} is not bound to the universal dataspace.`);
    }
    contracts.push({
      moduleId: moduleIdFromContractKey(contractKey),
      contractKey,
      contractAlias,
      contractAddress,
      codeHashHex,
      abiHashHex,
      dataspace,
      entrypoints: requireEntrypoints(manifest.entrypoints, `Manifest ${filePath} entrypoints`),
      sourcePath: path.relative(repoRoot, filePath)
    });
  }

  if (!genesisHashHex) {
    throw new Error(`No chain fingerprint was found for requested env "${source.env}".`);
  }
  rejectDuplicateField(contracts, 'contractKey');
  rejectDuplicateField(contracts, 'contractAlias');
  rejectDuplicateField(contracts, 'contractAddress');
  const networkId = NetworkId.fromBytes(Buffer.from(genesisHashHex, 'hex')).toString();

  const payload = {
    sourceEnv: source.env,
    networkId,
    generatedAt: deploymentTimestamps.sort().at(-1),
    sourceRoot: path.relative(repoRoot, source.dir),
    contracts: contracts.sort((left, right) => left.contractKey.localeCompare(right.contractKey))
  };

  const contents = `import type { SoraswapContractRegistry } from '@/types';\n\nexport const generatedSoraswapRegistry: SoraswapContractRegistry = ${JSON.stringify(payload, null, 2)};\n`;

  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, contents, 'utf8');
  process.stdout.write(`Wrote ${contracts.length} registry contracts from ${source.env} manifests to ${path.relative(repoRoot, outputPath)}\n`);
};

await main();
