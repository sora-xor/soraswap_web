import { access, readFile } from 'node:fs/promises';
import path from 'node:path';

const repoRoot = process.cwd();
const defaultToriiUrl = process.env.VITE_TORII_URL || 'https://taira.sora.org';
const toriiUrl = defaultToriiUrl.replace(/\/+$/u, '');
const dataspaceAlias = (
  process.env.VITE_SORASWAP_DATASPACE_ALIAS ||
  'universal'
).trim();
const dataspaceId = (process.env.VITE_SORASWAP_DATASPACE_ID || '0').trim();
const siblingConfigPath = path.resolve(repoRoot, '../soraswap/config/testnet/taira.client.toml');
const siblingExamplePath = path.resolve(repoRoot, '../soraswap/config/testnet/taira.client.toml.example');
const contractsConfigPath = path.resolve(repoRoot, '../soraswap/iroha.contracts.toml');
const irohaCliCandidates = [
  process.env.CARGO_TARGET_DIR ? path.resolve(process.env.CARGO_TARGET_DIR, 'debug/iroha') : '',
  path.resolve(repoRoot, '../../iroha/target/debug/iroha'),
  '/tmp/iroha-codex-target/debug/iroha'
].filter(Boolean);

const exists = async (targetPath) => {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
};

const firstExistingPath = async (candidates) => {
  for (const candidate of candidates) {
    if (await exists(candidate)) {
      return candidate;
    }
  }
  return '';
};

const readContractAliases = async () => {
  const source = await readFile(contractsConfigPath, 'utf8');
  return source
    .split('[[contracts]]')
    .slice(1)
    .map((block) => block.match(/^alias\s*=\s*"([^"]+)"/mu)?.[1]?.trim() || '')
    .filter(Boolean)
    .sort((left, right) => left.localeCompare(right));
};

const resolveContractAlias = async (contractAlias) => {
  const url = new URL('/v1/contracts/state', `${toriiUrl}/`);
  url.searchParams.set('contract_alias', contractAlias);
  url.searchParams.set('path', 'Config');
  url.searchParams.set('include_value', 'false');
  url.searchParams.set('limit', '1');
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  const state = await response.json();
  const resolvedAlias = String(state.contract_alias || '').trim();
  const resolvedAddress = String(state.contract_address || '').trim();
  return resolvedAlias === contractAlias && resolvedAddress
    ? { contractAlias: resolvedAlias, contractAddress: resolvedAddress }
    : null;
};

const main = async () => {
  const contractAliases = await readContractAliases();
  const [configExists, exampleExists, irohaCliPath, resolvedContracts] = await Promise.all([
    exists(siblingConfigPath),
    exists(siblingExamplePath),
    firstExistingPath(irohaCliCandidates),
    Promise.all(contractAliases.map(resolveContractAlias))
  ]);
  const irohaCliExists = Boolean(irohaCliPath);
  const liveContracts = resolvedContracts.filter(Boolean);
  const liveAliases = new Set(liveContracts.map((entry) => entry.contractAlias));
  const missingAliases = contractAliases.filter((alias) => !liveAliases.has(alias));

  const activeClientConfig = process.env.SORASWAP_CLIENT_CONFIG || (configExists ? siblingConfigPath : '');
  const findings = [
    ['Torii URL', toriiUrl],
    ['Dataspace alias', dataspaceAlias],
    ['Dataspace ID', dataspaceId],
    ['Expected contract aliases', String(contractAliases.length)],
    ['Resolved contract aliases', String(liveContracts.length)],
    ['Client config', activeClientConfig || 'missing'],
    ['Example config', exampleExists ? siblingExamplePath : 'missing'],
    ['iroha CLI binary', irohaCliExists ? irohaCliPath : 'missing'],
    ['SORASWAP_AUTHORITY env', process.env.SORASWAP_AUTHORITY || 'missing']
  ];

  process.stdout.write('SoraSwap testnet readiness\n');
  for (const [label, value] of findings) {
    process.stdout.write(`${label}: ${value}\n`);
  }

  process.stdout.write('\n');
  if (!activeClientConfig) {
    process.stdout.write('Blocker: no real testnet client config is available for deploy-testnet.\n');
  }
  if (!irohaCliExists) {
    process.stdout.write('Blocker: no built iroha CLI binary was found in the known cargo target directories.\n');
  }
  if (contractAliases.length === 0) {
    process.stdout.write(`Blocker: no canonical contract aliases were found in ${contractsConfigPath}.\n`);
  }
  if (missingAliases.length > 0) {
    process.stdout.write(`Blocker: unresolved live contract aliases: ${missingAliases.join(', ')}.\n`);
  }
};

await main();
