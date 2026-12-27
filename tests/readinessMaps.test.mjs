import { expect, test } from 'vitest';
import { checkProductMaps, probeContractMap } from '../scripts/readiness-probes.mjs';
import stateMapKeys from './fixtures/stateMapKeys.json';

const pool = { contractKey: 'dlmm.dlmm_pool', contractAddress: 'pool' };
const engine = { contractKey: 'perps.perps_engine', contractAddress: 'engine' };
const market = { path: `PerpsMarketAsset/${stateMapKeys.int['17']}`, found: true, key_json: '17', value_json: 'asset' };

function fixture(deployment, row, exact, settings = {}) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    expect(url.pathname).toBe('/v1/contracts/state');
    expect(init.method ?? 'GET').toBe('GET');
    expect(init.body).toBeUndefined();
    const query = Object.fromEntries(url.searchParams);
    requests.push(query);
    expect(query).toMatchObject({ contract_address: deployment.contractAddress, decode: 'json', include_value: 'false' });
    const prefix = query.prefix;
    const paths = [query.paths];
    return Response.json({
      contract_address: deployment.contractAddress, offset: 0, limit: 1,
      ...(prefix ? { prefix, entries: row ? [row] : [] } : {
        paths, entries: [{ path: query.paths, found: true, value_json: exact }]
      }),
      ...settings.response
    }, { headers: settings.headers });
  };
  return { requests, run: () => probeContractMap('https://local.invalid', deployment, { fetchImpl }) };
}

test('proves Name and int key round trips using the exact deployment address and browser decoders', async () => {
  const position = fixture(pool, {
    path: `Positions/${stateMapKeys.Name['lp/abc,1']}`, found: true, key_json: 'lp/abc,1', value_json: { owner: 'alice', shares: '2' }
  }, { owner: 'alice', shares: '1' });
  await position.run();
  expect(position.requests[0]).toMatchObject({ prefix: 'Positions', limit: '1', offset: '0' });
  expect(position.requests[1].paths).toBe('Positions/json-"lp/abc,1"');
  const sample = fixture(engine, market, 'asset');
  await sample.run();
  expect(sample.requests[1].paths).toBe('PerpsMarketAsset/17');
});

test('blocks an empty, obsolete, misbound, malformed or incomplete state response', async () => {
  await expect(fixture(engine, null, null).run()).rejects.toThrow(/bootstrapped/);
  for (const key_json of [undefined, null, 17]) {
    await expect(fixture(engine, { ...market, key_json }, 'asset').run()).rejects.toThrow(/key_json/);
  }
  await expect(fixture(engine, {
    ...market, path: 'PerpsMarketAsset/record-0102', key_json: '17'
  }, 'asset').run()).rejects.toThrow(/invalid int record key/);
  await expect(fixture(engine, { ...market, key_json: '017' }, 'asset').run()).rejects.toThrow(/key_json/);
  await expect(fixture(engine, market, 'different').run()).rejects.toThrow(/same contract record/);
  await expect(fixture(engine, market, 'asset', { response: { contract_address: 'other' } }).run())
    .rejects.toThrow(/requested address/);
  await expect(fixture(engine, market, 'asset', { headers: { 'x-iroha-fanout-routes-failed': '1' } }).run())
    .rejects.toThrow(/incomplete/);
});

test('a missing verified deployment or a failed map blocks the doctor', () => {
  const blockers = [];
  expect(checkProductMaps([{ deployment: engine, ok: false, error: 'invalid record key' }], blockers)).toBe('0/2');
  expect(blockers).toEqual([expect.stringContaining('Positions'), expect.stringContaining('invalid record key')]);
  const complete = [];
  expect(checkProductMaps([engine, pool].map(deployment => ({ deployment, ok: true })), complete)).toBe('2/2');
  expect(complete).toEqual([]);
});
