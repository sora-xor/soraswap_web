// Local stdio only. Private signing material stays in this process and the
// operator's verifier. No HTTP listener, callback URL or model-provided config.
import { botPaths, readBotSigner } from './taira-profile.mjs';
import path from 'node:path';
import { tsImport } from 'tsx/esm/api';
import { createTradingServer } from './trading-server.mjs';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { irohaRoot } from './iroha-workspace.mjs';

const { createBot, environment, tradingTools } = await tsImport('./mcp-bot.ts', {
  parentURL: import.meta.url, tsconfig: path.resolve(import.meta.dirname, '../tsconfig.json')
});

const tairaVerifier = process.env.SORASWAP_MCP_PROFILE === 'taira'
  ? await import('./taira-call-verifier.mjs') : null;
const paths = {
  ...botPaths(process.env, environment),
  verifier: path.resolve(process.env.SORASWAP_CONTRACT_DEPLOY_BIN || path.join(irohaRoot, 'target/debug/soraswap-contract-deploy')),
  artifact: tairaVerifier
    ? tairaVerifier.tairaRouterArtifact(process.env.SORASWAP_ROOT)
    : path.resolve(process.env.SORASWAP_ROOT || path.join(import.meta.dirname, '../../soraswap'), 'artifacts/compiled/dlmm/dlmm_router.to')
};

if (process.env.SORASWAP_MCP_VERIFIER) {
  if (process.env.SORASWAP_MCP_VERIFIER !== 'iroha-js' || process.env.SORASWAP_MCP_PROFILE !== 'taira' ||
      process.env.SORASWAP_CONTRACT_DEPLOY_BIN || !process.env.IROHA_REPO) {
    throw new Error('The iroha-js verifier requires the taira profile, an explicit IROHA_REPO and no verifier binary override.');
  }
  paths.verifyTairaCall = await tairaVerifier.loadTairaCallVerifier(irohaRoot, paths.artifact);
}

async function loadSigner() {
  if (!paths.client) return;
  const { buildCanonicalJsonRequest, signEd25519 } = await import('./iroha-node.mjs');
  const { networkId, toriiUrl, authority, publicKey, privateKey, chainDiscriminant } =
    await readBotSigner(paths.client, environment, process.env.SORASWAP_MCP_PROFILE);
  return {
    authority, networkId: networkId.toString(), prefix: chainDiscriminant, toriiUrl,
    async authorize(route, bodyText) {
      try {
        return await buildCanonicalJsonRequest({
          accountId: authority, networkId, method: 'POST', path: route, bodyText, privateKey
        });
      } catch {
        throw new Error('Could not authorize the Torii request with the configured signer.');
      }
    },
    sign(message) {
      try {
        return { publicKeyHex: publicKey.toString('hex'), signatureBase64: signEd25519(message, privateKey).toString('base64') };
      } catch {
        throw new Error('The configured signer could not sign the verified transaction.');
      }
    }
  };
}

const signer = await loadSigner().catch(() => {
  console.error('SoraSwap MCP could not load the dedicated signer. Check client permissions, Ed25519 keys, chain, NetworkId and account prefix.');
  process.exit(1);
});
const trading = createBot(paths, signer, process.env.SORASWAP_ALLOW_TESTNET_MUTATIONS === '1');
if (process.argv[2] === '--check') {
  const hash = process.argv[3];
  if (process.argv.length > 4) throw new Error('Usage: npm run mcp:check -- [HASH]');
  const result = hash === undefined
    ? await trading.call('soraswap_status', {}, AbortSignal.timeout(20000))
    : await trading.call('soraswap_transaction', { hash }, AbortSignal.timeout(20000));
  console.log(JSON.stringify(result, null, 2));
  const success = hash === undefined ? result.canSwap : result.hash === hash && result.outcome === 'succeeded';
  process.exitCode = success ? 0 : 1;
} else {
  serveStdio(() => createTradingServer(tradingTools, trading));
}
