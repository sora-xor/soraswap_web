import { access } from 'node:fs/promises';
import { localSoraswapPaths } from './iroha-workspace.mjs';
import {
  assertContractSigningPolicy,
  assertDeploymentNetworkBinding,
  checkSwapAssets,
  checkProductMaps,
  probeConnectSession,
  probeDeploymentReadiness,
  probeToriiPublicSurface,
  readDeploymentRecords,
  readCanonicalClientConfig,
} from './readiness-probes.mjs';

const dataspaceAlias = 'universal';
const dataspaceId = '0';
const { clientConfigPath, localDeploymentDir } = localSoraswapPaths();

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
  let signingAllowed = false;
  let deploymentBinding = 'unverified';
  let connect = 'unverified';
  let assetReadiness = 'unverified';
  try {
    surface = await probeToriiPublicSurface(toriiUrl);
  } catch (error) {
    blockers.push(`current public Torii surface is unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (surface) {
    try {
      assertContractSigningPolicy(surface, clientConfig?.chainDiscriminant);
      signingAllowed = true;
    } catch (error) {
      blockers.push(error instanceof Error ? error.message : String(error));
    }
    if (clientConfig && clientConfig.networkId.toString() !== surface.networkIdLiteral) {
      blockers.push('local client NetworkId does not match the live Torii genesis block');
    }
    if (deployments.length > 0) {
      try {
        assertDeploymentNetworkBinding(deployments, surface.genesisBlockHash, clientConfig?.chain);
        deploymentBinding = 'matches live Torii';
      } catch (error) {
        deploymentBinding = 'mismatch';
        blockers.push(error instanceof Error ? error.message : String(error));
      }
    }
    assetReadiness = await checkSwapAssets(toriiUrl, blockers);
    try {
      await probeConnectSession(toriiUrl, surface.networkId);
      connect = 'available (session, app socket, and cleanup verified)';
    } catch (error) {
      connect = 'unavailable';
      blockers.push(`public ML-KEM-768 Connect session handshake failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  let artifactResults = [];
  let mapResults = [];
  let viewResults = [];
  let draftResults = [];
  if (surface && signingAllowed && clientConfig?.toriiUrl === toriiUrl &&
      clientConfig.networkId.toString() === surface.networkIdLiteral &&
      deployments.length > 0 && deploymentBinding === 'matches live Torii') {
    ({ artifactResults, mapResults, viewResults, draftResults } = await probeDeploymentReadiness(
      toriiUrl, clientConfig.canonicalAuth, deployments
    ));
    appendProbeFailures(blockers, 'authenticated contract artifact probe failed for', artifactResults);
    appendProbeFailures(blockers, 'authenticated contract view failed for', viewResults);
    appendProbeFailures(blockers, 'authenticated contract-call draft failed for', draftResults);
  }

  const mapReadiness = artifactResults.length ? checkProductMaps(mapResults, blockers) : 'unverified';
  const artifactReady = artifactResults.filter((result) => result.ok).length;
  const viewReady = viewResults.filter((result) => result.ok).length;
  const draftReady = draftResults.filter((result) => result.ok).length;
  process.stdout.write('SoraSwap local readiness\n');
  process.stdout.write(`Client config: ${clientConfigExists ? clientConfigPath : 'missing'}\n`);
  process.stdout.write(`Torii URL: ${toriiUrl}\n`);
  process.stdout.write(`Dataspace alias: ${dataspaceAlias}\n`);
  process.stdout.write(`Dataspace ID: ${dataspaceId}\n`);
  process.stdout.write(`Authority: ${authority || 'unavailable'}\n`);
  process.stdout.write(`Torii health: ${surface?.health || 'unavailable'}\n`);
  process.stdout.write(`Torii readiness: ${surface?.readiness || 'unavailable'}\n`);
  process.stdout.write(`Committed block height: ${surface?.blockHeight ?? 'unavailable'}\n`);
  process.stdout.write(`Torii API version: ${surface?.apiVersion || 'unavailable'}\n`);
  process.stdout.write(`Live NetworkId: ${surface?.networkIdLiteral || 'unavailable'}\n`);
  process.stdout.write(`Account network prefix: ${surface?.networkPrefix ?? 'unavailable'}\n`);
  process.stdout.write(`Allowed signing algorithms: ${surface?.allowedSigning.join(', ') || 'unavailable'}\n`);
  process.stdout.write(`Deployment binding: ${deploymentBinding}\n`);
  process.stdout.write(`Verified swap asset aliases and definitions: ${assetReadiness}\n`);
  process.stdout.write(`Connect public handshake: ${connect}\n`);
  process.stdout.write(`Expected local deployments: ${deployments.length}\n`);
  process.stdout.write(`Published contract artifacts: ${artifactReady}/${deployments.length}\n`);
  process.stdout.write(`Verified LP and market keys: ${mapReadiness}\n`);
  process.stdout.write(`Verified main views: ${viewReady}/${deployments.length}\n`);
  process.stdout.write(`Active draft-ready contracts: ${draftReady}/${deployments.length}\n`);
  process.stdout.write('\n');

  if (blockers.length === 0) {
    process.stdout.write('Ready: every current public route and deployment-bound artifact, view and draft probe passed.\n');
    return;
  }
  for (const blocker of blockers) {
    process.stdout.write(`Blocker: ${blocker}.\n`);
  }
  process.exitCode = 1;
};

await main();
