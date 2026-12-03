import { access } from 'node:fs/promises';
import path from 'node:path';
import { irohaRoot } from './iroha-workspace.mjs';
import {
  assertDeploymentNetworkBinding,
  probeConnectSession,
  probeContractArtifact,
  probeContractDraft,
  probeToriiPublicSurface,
  readCanonicalClientConfig,
  readDeploymentRecords,
  runDeploymentProbes,
} from './readiness-probes.mjs';

const repoRoot = process.cwd();
const toriiUrl = (process.env.VITE_TORII_URL || 'https://taira.sora.org').replace(/\/+$/u, '');
const dataspaceAlias = 'universal';
const dataspaceId = '0';
const siblingConfigPath = path.resolve(repoRoot, '../soraswap/config/testnet/taira.client.toml');
const siblingExamplePath = path.resolve(repoRoot, '../soraswap/config/testnet/taira.client.toml.example');
const testnetDeploymentDir = path.resolve(repoRoot, '../soraswap/deployments/testnet');
const irohaCliCandidates = [
  process.env.CARGO_TARGET_DIR ? path.resolve(process.env.CARGO_TARGET_DIR, 'debug/iroha') : '',
  path.resolve(irohaRoot, 'target/debug/iroha'),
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
    if (await exists(candidate)) return candidate;
  }
  return '';
};

const appendProbeFailures = (blockers, label, results) => {
  for (const result of results.filter((entry) => !entry.ok)) {
    blockers.push(`${label} ${result.deployment.contractKey}: ${result.error}`);
  }
};

const main = async () => {
  const blockers = [];
  const configuredClientPath = process.env.SORASWAP_CLIENT_CONFIG
    ? path.resolve(repoRoot, process.env.SORASWAP_CLIENT_CONFIG)
    : siblingConfigPath;
  const [configExists, exampleExists, irohaCliPath] = await Promise.all([
    exists(configuredClientPath),
    exists(siblingExamplePath),
    firstExistingPath(irohaCliCandidates),
  ]);
  const activeClientConfig = configExists ? configuredClientPath : '';
  if (!activeClientConfig) {
    blockers.push(`real testnet client config is missing at ${configuredClientPath}`);
  }
  let clientConfig;
  if (activeClientConfig) {
    try {
      clientConfig = await readCanonicalClientConfig(activeClientConfig, {
        expectedEnvironment: 'testnet',
      });
      if (clientConfig.toriiUrl !== toriiUrl) {
        blockers.push(`testnet client config targets ${clientConfig.toriiUrl} instead of ${toriiUrl}`);
      }
    } catch (error) {
      blockers.push(`testnet client config is invalid: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (!irohaCliPath) {
    blockers.push('no built iroha CLI binary was found in the known cargo target directories');
  }
  const authority = clientConfig?.authority || '';

  let deployments = [];
  try {
    deployments = await readDeploymentRecords(testnetDeploymentDir, {
      expectedEnvironment: 'testnet',
      expectedChainDiscriminant: 369,
    });
    if (deployments.length === 0) {
      blockers.push(`no contract deployment records were found in ${testnetDeploymentDir}`);
    }
  } catch (error) {
    blockers.push(`testnet deployment records are invalid: ${error instanceof Error ? error.message : String(error)}`);
  }
  const wrongDataspace = deployments.filter(
    (deployment) =>
      deployment.dataspaceAlias !== dataspaceAlias || deployment.dataspaceId !== dataspaceId
  );
  if (wrongDataspace.length > 0) {
    blockers.push(
      `deployment records target a different dataspace: ${wrongDataspace.map((item) => item.contractKey).join(', ')}`
    );
  }

  let surface;
  let deploymentBinding = 'unverified';
  let connect = 'unverified';
  try {
    surface = await probeToriiPublicSurface(toriiUrl);
  } catch (error) {
    blockers.push(`current public Torii surface is unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (surface) {
    if (clientConfig && clientConfig.networkId.toString() !== surface.networkIdLiteral) {
      blockers.push('testnet client NetworkId does not match the live Torii genesis block');
    }
    try {
      assertDeploymentNetworkBinding(deployments, surface.genesisBlockHash);
      deploymentBinding = 'matches live Torii';
    } catch (error) {
      deploymentBinding = 'mismatch';
      blockers.push(error instanceof Error ? error.message : String(error));
    }
    try {
      await probeConnectSession(toriiUrl, surface.networkId);
      connect = 'available (session, app socket, and cleanup verified)';
    } catch (error) {
      connect = 'unavailable';
      blockers.push(`public Connect session handshake failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  let artifactResults = [];
  let draftResults = [];
  if (surface && clientConfig?.toriiUrl === toriiUrl &&
      clientConfig.networkId.toString() === surface.networkIdLiteral &&
      deployments.length > 0 && deploymentBinding === 'matches live Torii') {
    artifactResults = await runDeploymentProbes(
      deployments,
      (deployment) => probeContractArtifact(toriiUrl, clientConfig.canonicalAuth, deployment)
    );
    appendProbeFailures(blockers, 'authenticated contract artifact probe failed for', artifactResults);
    draftResults = await runDeploymentProbes(
      deployments,
      (deployment) => probeContractDraft(toriiUrl, clientConfig.canonicalAuth, deployment)
    );
    appendProbeFailures(blockers, 'authenticated contract-call draft failed for', draftResults);
  }

  const artifactReady = artifactResults.filter((result) => result.ok).length;
  const draftReady = draftResults.filter((result) => result.ok).length;
  const findings = [
    ['Torii URL', toriiUrl],
    ['Dataspace alias', dataspaceAlias],
    ['Dataspace ID', dataspaceId],
    ['Torii health', surface?.health || 'unavailable'],
    ['Torii readiness', surface?.readiness || 'unavailable'],
    ['Torii API version', surface?.apiVersion || 'unavailable'],
    ['Live NetworkId', surface?.networkIdLiteral || 'unavailable'],
    ['Deployment binding', deploymentBinding],
    ['Connect public handshake', connect],
    ['Expected testnet deployments', String(deployments.length)],
    ['Published contract artifacts', `${artifactReady}/${deployments.length}`],
    ['Active draft-ready contracts', `${draftReady}/${deployments.length}`],
    ['Client config', activeClientConfig || 'missing'],
    ['Example config', exampleExists ? siblingExamplePath : 'missing'],
    ['iroha CLI binary', irohaCliPath || 'missing'],
    ['Signer authority', authority || 'missing'],
  ];

  process.stdout.write('SoraSwap testnet readiness\n');
  for (const [label, value] of findings) {
    process.stdout.write(`${label}: ${value}\n`);
  }
  process.stdout.write('\n');

  if (blockers.length === 0) {
    process.stdout.write('Ready: every current public route and deployment-bound draft probe passed.\n');
    return;
  }
  for (const blocker of blockers) {
    process.stdout.write(`Blocker: ${blocker}.\n`);
  }
  if (toriiUrl === 'https://taira.sora.org' && artifactReady === 0 && deployments.length > 0) {
    process.stdout.write('Hint: publish the recorded contract code hashes and activate their exact addresses on the current Taira chain before enabling contract-backed trading.\n');
  }
  process.exitCode = 1;
};

await main();
