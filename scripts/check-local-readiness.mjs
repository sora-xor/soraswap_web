import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const repoRoot = process.cwd();
const dataspaceAlias = (
  process.env.VITE_SORASWAP_DATASPACE_ALIAS ||
  'universal'
).trim();
const dataspaceId = (process.env.VITE_SORASWAP_DATASPACE_ID || '0').trim();
const defaultClientConfigPath = path.resolve(repoRoot, '../soraswap/tmp/iroha-localnet/client.toml');
const clientConfigPath = process.env.SORASWAP_CLIENT_CONFIG || defaultClientConfigPath;
const localManifestDir = path.resolve(repoRoot, '../soraswap/deployments/local');

const exists = async (targetPath) => {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
};

const readToriiUrlFromConfig = async (targetPath) => {
  const config = await readFile(targetPath, 'utf8');
  const match = config.match(/^torii_url = "([^"]+)"/mu);

  if (!match) {
    throw new Error(`torii_url is missing from ${targetPath}`);
  }

  return match[1].replace(/\/+$/u, '');
};

const listExpectedContracts = async () => {
  if (!(await exists(localManifestDir))) {
    return [];
  }

  const entries = await readdir(localManifestDir, { withFileTypes: true });
  const deployFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.deploy.json'))
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));

  return Promise.all(
    deployFiles.map(async (fileName) => {
      const raw = await readFile(path.join(localManifestDir, fileName), 'utf8');
      const deployment = JSON.parse(raw);
      const contractKey = String(
        deployment.contract_key || fileName.replace(/\.deploy\.json$/u, '')
      ).trim();
      const contractAlias = String(deployment.contract_alias || '').trim();
      const contractAddress = String(deployment.contract_address || '').trim();
      if (
        !contractAlias ||
        !contractAddress ||
        deployment.dataspace_alias !== dataspaceAlias ||
        deployment.dataspace_id !== dataspaceId ||
        Object.hasOwn(deployment, 'dataspace')
      ) {
        throw new Error(
          `${fileName} must contain the current contract target and exact dataspace alias/id`
        );
      }
      return { contractKey, contractAlias, contractAddress };
    })
  );
};

const resolveContractAlias = async (toriiUrl, expected) => {
  const url = new URL('/v1/contracts/state', `${toriiUrl}/`);
  url.searchParams.set('contract_alias', expected.contractAlias);
  url.searchParams.set('path', 'Config');
  url.searchParams.set('include_value', 'false');
  url.searchParams.set('limit', '1');
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  const state = await response.json();
  return {
    contractAlias: String(state.contract_alias || '').trim(),
    contractAddress: String(state.contract_address || '').trim()
  };
};

const main = async () => {
  const clientConfigExists = await exists(clientConfigPath);
  const toriiUrl = clientConfigExists
    ? await readToriiUrlFromConfig(clientConfigPath)
    : (process.env.SORASWAP_TORII_URL || 'http://127.0.0.1:8080').replace(/\/+$/u, '');
  const expectedContracts = await listExpectedContracts();

  let health = 'unreachable';
  let resolvedContracts = [];
  let fetchError = '';

  try {
    const healthResponse = await fetch(new URL('/health', `${toriiUrl}/`));
    health = healthResponse.ok
      ? (await healthResponse.text()).trim()
      : `${healthResponse.status} ${healthResponse.statusText}`;

    resolvedContracts = (
      await Promise.all(
        expectedContracts.map(async (expected) => {
          const resolved = await resolveContractAlias(toriiUrl, expected);
          if (!resolved) return null;
          return { ...expected, ...resolved };
        })
      )
    ).filter(Boolean);
  } catch (error) {
    fetchError = error instanceof Error ? error.message : String(error);
  }

  const resolvedByAlias = new Map(resolvedContracts.map((entry) => [entry.contractAlias, entry]));
  const missingContracts = expectedContracts.filter(
    (expected) => !resolvedByAlias.has(expected.contractAlias)
  );
  const mismatchedContracts = expectedContracts.filter((expected) => {
    const resolved = resolvedByAlias.get(expected.contractAlias);
    return resolved && resolved.contractAddress !== expected.contractAddress;
  });

  process.stdout.write('SoraSwap local readiness\n');
  process.stdout.write(`Client config: ${clientConfigExists ? clientConfigPath : 'missing'}\n`);
  process.stdout.write(`Torii URL: ${toriiUrl}\n`);
  process.stdout.write(`Dataspace alias: ${dataspaceAlias}\n`);
  process.stdout.write(`Dataspace ID: ${dataspaceId}\n`);
  process.stdout.write(`Torii health: ${health}\n`);
  process.stdout.write(`Expected local deployments: ${expectedContracts.length}\n`);
  process.stdout.write(`Resolved contract aliases: ${resolvedContracts.length}\n`);
  process.stdout.write(`Live contract aliases: ${resolvedContracts.length > 0 ? resolvedContracts.map((entry) => entry.contractAlias).join(', ') : 'none'}\n`);
  process.stdout.write('\n');

  if (!clientConfigExists) {
    process.stdout.write(`Blocker: local client config is missing at ${clientConfigPath}.\n`);
  }
  if (fetchError) {
    process.stdout.write(`Blocker: could not query local Torii: ${fetchError}.\n`);
  }
  if (expectedContracts.length === 0) {
    process.stdout.write(`Blocker: no local deployment records were found in ${localManifestDir}.\n`);
  }
  if (missingContracts.length > 0) {
    process.stdout.write(`Blocker: unresolved live contract aliases: ${missingContracts.map((entry) => entry.contractAlias).join(', ')}.\n`);
  }
  if (mismatchedContracts.length > 0) {
    process.stdout.write(`Blocker: aliases resolved to an address other than the deployment record: ${mismatchedContracts.map((entry) => entry.contractAlias).join(', ')}.\n`);
  }
};

await main();
