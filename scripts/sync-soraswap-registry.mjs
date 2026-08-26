import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const repoRoot = process.cwd();
const soraswapRoot = path.resolve(repoRoot, '../soraswap');
const contractsConfigPath = path.join(soraswapRoot, 'iroha.contracts.toml');
const outputPath = path.join(repoRoot, 'src/generated/soraswapRegistry.ts');
const requestedEnv = (process.env.SORASWAP_REGISTRY_ENV || '').trim();
const targetDataspaceAlias = 'universal';
const targetDataspaceId = '0';
const targetTestnetChain = 'fc56984b-2be7-431d-840e-21514d1883f0';
const targetTestnetBlock1Hash = 'd78dd3be4dcd8150ca50b9fa0184a77e16c1042e2e4ce60bdd588c42a49e6c43';

const sourceCandidates = [
  {
    env: 'testnet',
    dir: path.join(soraswapRoot, 'deployments/testnet'),
    recursive: false,
    requiresDeployMetadata: true
  },
  {
    env: 'local',
    dir: path.join(soraswapRoot, 'deployments/local'),
    recursive: false,
    requiresDeployMetadata: true
  },
  {
    env: 'compiled',
    dir: path.join(soraswapRoot, 'artifacts/compiled'),
    recursive: true,
    requiresDeployMetadata: false
  }
];

const defaultSourceOrder = ['testnet', 'compiled'];

const normalizeHashHex = (value) => value.replace(/^hash:/i, '').replace(/#.*$/, '').toLowerCase();

const contractAliasDataspace = (contractAlias) => {
  const separator = contractAlias.indexOf('::');
  if (separator <= 0 || separator !== contractAlias.lastIndexOf('::')) {
    throw new Error(`Contract alias "${contractAlias}" is not canonical.`);
  }
  const scope = contractAlias.slice(separator + 2);
  const dataspaceAlias = scope.split('.').at(-1) || '';
  if (!dataspaceAlias) {
    throw new Error(`Contract alias "${contractAlias}" has no dataspace alias.`);
  }
  return dataspaceAlias;
};

const readContractAliases = async () => {
  const source = await readFile(contractsConfigPath, 'utf8');
  const aliases = new Map();
  for (const block of source.split('[[contracts]]').slice(1)) {
    const name = block.match(/^name\s*=\s*"([^"]+)"/mu)?.[1];
    const alias = block.match(/^alias\s*=\s*"([^"]+)"/mu)?.[1];
    if (name && alias) aliases.set(name, alias);
  }
  return aliases;
};

const collectManifestFiles = async (rootDir, recursive) => {
  const entries = await readdir(rootDir, { withFileTypes: true }).catch(() => []);
  const files = [];
  for (const entry of entries) {
    const absolutePath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      if (recursive) {
        files.push(...(await collectManifestFiles(absolutePath, recursive)));
      }
      continue;
    }
    if (entry.isFile() && entry.name.endsWith('.manifest.json')) {
      files.push(absolutePath);
    }
  }
  return files.sort();
};

const contractKeyFromPath = (rootDir, filePath) =>
  path
    .relative(rootDir, filePath)
    .replace(/\.manifest\.json$/u, '')
    .split(path.sep)
    .join('.');

const moduleIdFromContractKey = (contractKey) => contractKey.split('.')[0] || contractKey;

const readDeployMetadata = async (manifestPath) => {
  const deployPath = manifestPath.replace(/\.manifest\.json$/u, '.deploy.json');
  const raw = await readFile(deployPath, 'utf8').catch(() => '');
  if (!raw) return null;
  return JSON.parse(raw);
};

const collectSourceFiles = async (candidate) => {
  const manifestFiles = await collectManifestFiles(candidate.dir, candidate.recursive);
  if (!candidate.requiresDeployMetadata) {
    return manifestFiles;
  }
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
  if (requestedEnv) {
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
  }

  for (const env of defaultSourceOrder) {
    const candidate = sourceCandidates.find((entry) => entry.env === env);
    if (!candidate) {
      continue;
    }
    const files = await collectSourceFiles(candidate);
    if (files.length > 0) {
      return {
        ...candidate,
        files
      };
    }
  }
  throw new Error('No SoraSwap manifest files found in ../soraswap.');
};

const main = async () => {
  const source = await pickSource();
  const contractAliases = await readContractAliases();
  const contracts = [];

  for (const filePath of source.files) {
    const raw = await readFile(filePath, 'utf8');
    const manifest = JSON.parse(raw);
    const deploy = await readDeployMetadata(filePath);
    const contractKey = String(deploy?.contract_key || contractKeyFromPath(source.dir, filePath)).trim();
    const contractAlias = String(deploy?.contract_alias || contractAliases.get(contractKey) || '').trim();
    if (!contractAlias) {
      throw new Error(`No canonical contract alias configured for "${contractKey}".`);
    }
    const aliasDataspace = contractAliasDataspace(contractAlias);
    if (aliasDataspace !== targetDataspaceAlias) {
      throw new Error(
        `Contract "${contractKey}" targets dataspace alias "${aliasDataspace}"; expected "${targetDataspaceAlias}".`
      );
    }
    if (deploy) {
      if (
        Object.hasOwn(deploy, 'dataspace') ||
        deploy.dataspace_alias !== targetDataspaceAlias ||
        deploy.dataspace_id !== targetDataspaceId
      ) {
        throw new Error(
          `Deployment "${contractKey}" must use dataspace_alias "${targetDataspaceAlias}" and dataspace_id "${targetDataspaceId}".`
        );
      }
      if (source.env === 'testnet' && deploy.environment !== 'testnet') {
        throw new Error(`Deployment "${contractKey}" is not testnet evidence.`);
      }
      if (
        source.env === 'testnet' &&
        (deploy.chain_fingerprint?.chain !== targetTestnetChain ||
          deploy.chain_fingerprint?.block_1_hash !== targetTestnetBlock1Hash ||
          deploy.response?.chain_id !== targetTestnetChain)
      ) {
        throw new Error(`Deployment "${contractKey}" is not current Taira chain evidence.`);
      }
    }
    contracts.push({
      moduleId: moduleIdFromContractKey(contractKey),
      contractKey,
      contractAlias,
      codeHashHex: normalizeHashHex(String(deploy?.code_hash_hex || manifest.code_hash)),
      abiHashHex: normalizeHashHex(String(deploy?.abi_hash_hex || manifest.abi_hash)),
      entrypoints: Array.isArray(manifest.entrypoints)
        ? manifest.entrypoints.map((entry) => entry.name).filter(Boolean)
        : [],
      sourcePath: path.relative(repoRoot, filePath)
    });
  }

  const payload = {
    sourceEnv: source.env,
    generatedAt: new Date().toISOString(),
    sourceRoot: path.relative(repoRoot, source.dir),
    dataspaceAlias: targetDataspaceAlias,
    dataspaceId: targetDataspaceId,
    contracts: contracts.sort((left, right) =>
      left.contractAlias.localeCompare(right.contractAlias)
    )
  };

  const contents = `import type { SoraswapContractRegistry } from '@/types';\n\nexport const generatedSoraswapRegistry: SoraswapContractRegistry = ${JSON.stringify(payload, null, 2)};\n`;

  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, contents, 'utf8');
  process.stdout.write(`Wrote ${contracts.length} registry contracts from ${source.env} manifests to ${path.relative(repoRoot, outputPath)}\n`);
};

await main();
