import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { botPaths, spotAssets } from '../scripts/taira-profile.mjs';
import { checkAccess, requiredGrants } from '../scripts/taira-access.mjs';
import taira from '../src/data/taira.json';

test('the dedicated profile opts into only the testnet bot and refuses credential overrides', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'mcp-profile-'));
  const profile = { SORASWAP_MCP_PROFILE: 'taira' };
  const root = path.join(home, '.iroha/soraswap-taira');
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    expect(botPaths({}, 'testnet', home)).toEqual({ client: '', budget: '' });
    expect(botPaths(profile, 'testnet', home)).toEqual({
      client: path.join(root, 'bot.client.toml'), budget: path.join(root, 'budget.json')
    });
    for (const environment of ['production', 'local']) {
      expect(() => botPaths(profile, environment, home)).toThrow(/testnet/);
    }
    for (const key of ['SORASWAP_MCP_CLIENT_CONFIG', 'SORASWAP_MCP_BUDGET']) {
      expect(() => botPaths({ ...profile, [key]: 'owner' }, 'testnet', home)).toThrow(/paths/);
    }
    chmodSync(root, 0o755);
    if (process.getuid) expect(() => botPaths(profile, 'testnet', home)).toThrow(/owner-only/);
    rmSync(root, { recursive: true });
    symlinkSync(home, root, 'dir');
    expect(() => botPaths(profile, 'testnet', home)).toThrow(/owner-only/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('shared access checks distinguish owner and trader grants on the active pair', async () => {
  const contracts = ['pool', 'router'].map(role => ({
    contractAddress: role, contractKey: 'dlmm.dlmm_' + role, contractAlias: 'dlmm_' + role + '::dlmm.universal'
  }));
  const registry = { contracts, status: 'ready', sourceEnv: 'testnet', networkId: taira.networkId };
  const state = {
    BaseAsset: spotAssets.XOR, QuoteAsset: spotAssets.USDT, PoolContract: Buffer.from('pool').toString('base64'),
    RouterContractAccount: 'subject', RouterPaused: '0'
  };
  const grants = requiredGrants('router', 'subject', 'trader');
  expect(grants).toEqual([
    { signer: 'operator', account: 'trader', permission: {
      name: 'CanUseContractPermission', payload: { contract: 'router', permission: 'AssetOps' }
    } },
    ...[spotAssets.XOR, spotAssets.USDT].map(id => ({
      signer: 'trader', account: 'subject', permission: { name: 'CanTransferAsset', payload: { asset: id + '#trader' } }
    }))
  ]);
  const permissions = { trader: [], subject: [] };
  let next = null;
  const read = async route => {
    if (route.startsWith('/v1/contracts/state?')) {
      const paths = new URLSearchParams(route.split('?')[1]).get('paths').split(',');
      return {
        contract_alias: contracts[1].contractAlias, contract_address: 'router', paths, limit: paths.length, offset: 0,
        entries: paths.map(path => ({ path, found: true, value_json: state[path] }))
      };
    }
    return { items: permissions[route.split('/')[3]], next_cursor: next };
  };
  const run = () => checkAccess(registry, 'trader', read);
  expect(await run()).toEqual(grants);
  for (const { account, permission } of grants) permissions[account].push(permission);
  expect(await run()).toEqual([]);
  permissions.subject[0] = { ...permissions.subject[0], payload: { asset: spotAssets.XOR + '#someoneelse' } };
  expect(await run()).toEqual([grants[1]]);
  next = 'more';
  await expect(run()).rejects.toThrow(/Incomplete/);
  state.RouterPaused = '1';
  await expect(run()).rejects.toThrow(/active/);
});
