import { access, readFile } from 'node:fs/promises';
import path from 'node:path';

const repoRoot = process.cwd();
const defaultToriiUrl = process.env.VITE_TORII_URL || 'https://taira.sora.org';
const toriiUrl = defaultToriiUrl.replace(/\/+$/u, '');
const dataspace = (
  process.env.VITE_SORASWAP_DATASPACE ||
  process.env.VITE_SORASWAP_NAMESPACE ||
  'universal'
).trim();
const siblingConfigPath = path.resolve(repoRoot, '../soraswap/config/testnet/taira.client.toml');
const siblingExamplePath = path.resolve(repoRoot, '../soraswap/config/testnet/taira.client.toml.example');
const siblingContractsPath = path.resolve(repoRoot, '../soraswap/deployments/testnet/contracts.latest.json');
const irohaCliCandidates = [
  process.env.CARGO_TARGET_DIR ? path.resolve(process.env.CARGO_TARGET_DIR, 'debug/iroha') : '',
  path.resolve(repoRoot, '../iroha/target/debug/iroha'),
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

const fetchJson = async (target, init) => {
  const response = await fetch(target, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.headers || {})
    }
  });
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}`);
  }
  return response.json();
};

const loadExpectedContracts = async () => {
  const raw = await readFile(siblingContractsPath, 'utf8').catch(() => '');
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed.contracts)
    ? parsed.contracts.filter((contract) => contract?.dataspace === dataspace && contract?.contract_alias)
    : [];
};

const resolveContractAlias = async (contractAlias) =>
  fetchJson(new URL('/v1/contracts/aliases/resolve', `${toriiUrl}/`), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ contract_alias: contractAlias })
  });

const fetchGovernanceBinding = async (contractAddress) =>
  fetchJson(new URL(`/v1/gov/contracts/${encodeURIComponent(contractAddress)}`, `${toriiUrl}/`));

const main = async () => {
  const [configExists, exampleExists, irohaCliPath, connectStatus, expectedContracts] = await Promise.all([
    exists(siblingConfigPath),
    exists(siblingExamplePath),
    firstExistingPath(irohaCliCandidates),
    fetchJson(new URL('/v1/connect/status', `${toriiUrl}/`)),
    loadExpectedContracts()
  ]);
  const liveContracts = [];
  for (const contract of expectedContracts) {
    const resolved = await resolveContractAlias(contract.contract_alias).catch(() => null);
    if (!resolved?.contract_address) continue;
    const binding = await fetchGovernanceBinding(resolved.contract_address).catch(() => null);
    if (!binding?.found) continue;
    liveContracts.push({
      contract_alias: contract.contract_alias,
      contract_address: resolved.contract_address,
      code_hash_hex: binding.code_hash_hex
    });
  }
  const irohaCliExists = Boolean(irohaCliPath);

  const activeClientConfig = process.env.SORASWAP_CLIENT_CONFIG || (configExists ? siblingConfigPath : '');
  const findings = [
    ['Torii URL', toriiUrl],
    ['Dataspace', dataspace],
    ['Connect enabled', connectStatus.enabled ? 'yes' : 'no'],
    ['Connect sessions active', String(connectStatus.sessions_active ?? 0)],
    ['Expected contract aliases', String(expectedContracts.length)],
    ['Live contract aliases', String(liveContracts.length)],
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
  if (expectedContracts.length === 0) {
    process.stdout.write(`Blocker: no expected "${dataspace}" contract aliases were found in ${siblingContractsPath}.\n`);
  }
  if (expectedContracts.length > 0 && liveContracts.length === 0) {
    process.stdout.write(`Blocker: ${toriiUrl} did not resolve any expected live "${dataspace}" contract aliases.\n`);
  }
};

await main();
