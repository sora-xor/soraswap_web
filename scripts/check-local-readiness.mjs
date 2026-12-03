import { access } from 'node:fs/promises';
import path from 'node:path';
import {
  assertDeploymentNetworkBinding,
  probeConnectSession,
  probeContractArtifact,
  probeContractDraft,
  probeToriiPublicSurface,
  readDeploymentRecords,
  readCanonicalClientConfig,
  runDeploymentProbes,
} from './readiness-probes.mjs';

const repoRoot = process.cwd();
const dataspaceAlias = 'universal';
const dataspaceId = '0';
const defaultClientConfigPath = path.resolve(repoRoot, '../soraswap/tmp/iroha-localnet/client.toml');
const clientConfigPath = process.env.SORASWAP_CLIENT_CONFIG || defaultClientConfigPath;
const localDeploymentDir = path.resolve(repoRoot, '../soraswap/deployments/local');

const exists = async (targetPath) => {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
};

const appendProbeFailures = (blockers, label, results) => {
  for (const result of results.filter((entry) => !entry.ok)) {
    blockers.push(`${label} ${result.deployment.contractKey}: ${result.error}`);
  }
};

const main = async () => {
  const blockers = [];
  const clientConfigExists = await exists(clientConfigPath);
  let clientConfig;
  if (clientConfigExists) {
    try {
      clientConfig = await readCanonicalClientConfig(clientConfigPath, {
        expectedEnvironment: 'local',
      });
    } catch (error) {
      blockers.push(`local client config is invalid: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else {
    blockers.push(`local client config is missing at ${clientConfigPath}`);
  }

  const toriiUrl = (
    process.env.SORASWAP_TORII_URL ||
    clientConfig?.toriiUrl ||
    'http://127.0.0.1:8080'
  ).replace(/\/+$/u, '');
  if (clientConfig && clientConfig.toriiUrl !== toriiUrl) {
    blockers.push(`local client config targets ${clientConfig.toriiUrl} instead of ${toriiUrl}`);
  }
  const authority = clientConfig?.authority || '';

  let deployments = [];
  try {
    deployments = await readDeploymentRecords(localDeploymentDir, {
      expectedEnvironment: 'local',
      expectedChainDiscriminant: clientConfig?.chainDiscriminant,
    });
    if (deployments.length === 0) {
      blockers.push(`no contract deployment records were found in ${localDeploymentDir}`);
    }
  } catch (error) {
    blockers.push(`local deployment records are invalid: ${error instanceof Error ? error.message : String(error)}`);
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
      blockers.push('local client NetworkId does not match the live Torii genesis block');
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
  process.stdout.write('SoraSwap local readiness\n');
  process.stdout.write(`Client config: ${clientConfigExists ? clientConfigPath : 'missing'}\n`);
  process.stdout.write(`Torii URL: ${toriiUrl}\n`);
  process.stdout.write(`Dataspace alias: ${dataspaceAlias}\n`);
  process.stdout.write(`Dataspace ID: ${dataspaceId}\n`);
  process.stdout.write(`Authority: ${authority || 'unavailable'}\n`);
  process.stdout.write(`Torii health: ${surface?.health || 'unavailable'}\n`);
  process.stdout.write(`Torii readiness: ${surface?.readiness || 'unavailable'}\n`);
  process.stdout.write(`Torii API version: ${surface?.apiVersion || 'unavailable'}\n`);
  process.stdout.write(`Live NetworkId: ${surface?.networkIdLiteral || 'unavailable'}\n`);
  process.stdout.write(`Deployment binding: ${deploymentBinding}\n`);
  process.stdout.write(`Connect public handshake: ${connect}\n`);
  process.stdout.write(`Expected local deployments: ${deployments.length}\n`);
  process.stdout.write(`Published contract artifacts: ${artifactReady}/${deployments.length}\n`);
  process.stdout.write(`Active draft-ready contracts: ${draftReady}/${deployments.length}\n`);
  process.stdout.write('\n');

  if (blockers.length === 0) {
    process.stdout.write('Ready: every current public route and deployment-bound draft probe passed.\n');
    return;
  }
  for (const blocker of blockers) {
    process.stdout.write(`Blocker: ${blocker}.\n`);
  }
  process.exitCode = 1;
};

await main();
