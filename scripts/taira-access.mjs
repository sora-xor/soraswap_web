// Read-only. The market operator and the trader authorize different grants.
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { botPaths, readBotSigner, spotAssets } from './taira-profile.mjs';
import { getSoraswapRegistry } from '../src/services/registry.ts';
import { validateContractStateResponse } from '../src/services/contracts.ts';
import { createToriiFetch } from '../src/services/routedRead.ts';
import { toriiClient } from '../src/services/torii.ts';
import taira from '../src/data/taira.json' with { type: 'json' };

export function requiredGrants(router, subject, trader) {
  return [
    { signer: 'operator', account: trader, permission: {
      name: 'CanUseContractPermission', payload: { contract: router, permission: 'AssetOps' }
    } },
    ...Object.values(spotAssets).map(id => ({
      signer: 'trader', account: subject,
      permission: { name: 'CanTransferAsset', payload: { asset: `${id}#${trader}` } }
    }))
  ];
}

export async function checkAccess(registry, trader, get) {
  const router = registry.contracts.find(entry => entry.contractKey === 'dlmm.dlmm_router');
  const pool = registry.contracts.find(entry => entry.contractKey === 'dlmm.dlmm_pool');
  if (registry.sourceEnv !== 'testnet' || registry.status !== 'ready' || registry.networkId !== taira.networkId ||
      router?.contractAlias !== 'dlmm_router::dlmm.universal' || pool?.contractAlias !== 'dlmm_pool::dlmm.universal') {
    throw new Error('Prepare the shared Taira registry first.');
  }
  const paths = ['BaseAsset', 'QuoteAsset', 'PoolContract', 'RouterContractAccount', 'RouterPaused'];
  const params = new URLSearchParams({
    contract_alias: router.contractAlias, paths: paths.join(','), include_value: 'false', decode: 'json'
  });
  const { contract_alias, ...body } = await get('/v1/contracts/state?' + params);
  const { entries } = validateContractStateResponse(body, {
    contract_address: router.contractAddress, paths, include_value: false, decode: 'json'
  }, router);
  const state = Object.fromEntries(entries.filter(item => item.found).map(item => [item.path, item.value_json]));
  const subject = state.RouterContractAccount;
  if (contract_alias !== router.contractAlias || state.BaseAsset !== spotAssets.XOR || state.QuoteAsset !== spotAssets.USDT ||
      state.PoolContract !== Buffer.from(pool.contractAddress).toString('base64') ||
      typeof subject !== 'string' || !subject || subject === trader || state.RouterPaused !== '0') {
    throw new Error('The active shared router, pool or XOR/USDT binding could not be verified.');
  }
  async function permissions(id) {
    const { items, next_cursor } = await get('/v1/accounts/' + encodeURIComponent(id) + '/permissions?limit=100');
    if (!Array.isArray(items) || next_cursor !== null) throw new Error('Incomplete account permissions.');
    return items;
  }
  const [bot, routerGrants] = await Promise.all([permissions(trader), permissions(subject)]);
  const required = requiredGrants(router.contractAddress, subject, trader);
  return required.filter(({ account, permission }) =>
    !(account === trader ? bot : routerGrants).some(item => isDeepStrictEqual(item, permission)));
}

async function main() {
  const show = process.argv[2] === '--show-missing';
  if (process.argv.length !== (show ? 3 : 2)) throw new Error('Usage: npm run mcp:taira:access -- [--show-missing]');
  const { client } = botPaths({ ...process.env, SORASWAP_MCP_PROFILE: 'taira' }, 'testnet');
  const signer = await readBotSigner(client, 'testnet', 'taira').catch(() => {
    throw new Error('Check the private Taira bot configuration and key.');
  });
  signer.privateKey.fill(0);
  const { networkId } = await toriiClient.probeEndpoint(signer.toriiUrl);
  if (networkId !== taira.networkId) throw new Error('Taira NetworkId mismatch.');
  const read = createToriiFetch({ retryGet: true });
  const missing = await checkAccess(getSoraswapRegistry(), signer.authority, async route => {
    const response = await read(new URL(route, signer.toriiUrl), { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Taira access check failed (HTTP ${response.status}).`);
    return response.json();
  });
  if (missing.length) {
    if (show) console.log(JSON.stringify(missing, null, 2));
    throw new Error(`Missing ${missing.length} direct grants. Use --show-missing to inspect them locally.`);
  }
  console.log('Verified shared XOR/USDT router access and both input grants.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
