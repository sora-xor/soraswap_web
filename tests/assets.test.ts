import { afterEach, describe, expect, test, vi } from 'vitest';
import { probeSwapAssets } from '../scripts/browser-probes';
import {
  clearAssetAliasCache,
  fetchAssetDefinition,
  normalizeAssetDefinitionInput,
  requireAssetScale,
  resolveAssetDefinitionMetadata,
  resolveTokenAssetDefinitionId,
  resolveTokenAssetMetadata,
  swapBalanceQuantity
} from '@/services/assets';

const originalFetch = globalThis.fetch;
const assetDefinitionFixture = (overrides: Record<string, unknown> = {}) => ({
  alias: 'xor#universal',
  alias_binding: {
    alias: 'xor#universal',
    status: 'permanent',
    bound_at_ms: 1
  },
  balance_scope_policy: 'Global',
  confidential_policy: {
    mode: 'TransparentOnly',
    pedersen_params_id: null,
    pending_transition: null,
    poseidon_params_id: null,
    vk_set_hash: null
  },
  description: null,
  id: '6TEAJqbb8oEPmLncoNiMRbLEK6tw',
  logo: null,
  metadata: {},
  mintable: 'Infinitely',
  name: 'XOR',
  owned_by: 'i105owner',
  owning_dataspace: null,
  owning_domain: null,
  spec: { scale: 9 },
  total_quantity: '1000.25',
  ...overrides
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  clearAssetAliasCache();
  vi.restoreAllMocks();
});

describe('asset id resolution helpers', () => {
  test('rejects a definition for another stable ID and permits a corrected retry', async () => {
    const id = '6qLb5RYJbzychndCXgFa9aZzjWyx';
    globalThis.fetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(assetDefinitionFixture()))
      .mockResolvedValueOnce(Response.json(assetDefinitionFixture({ id, alias: null, alias_binding: undefined })));
    await expect(fetchAssetDefinition('https://torii.example', id)).rejects.toThrow(/different asset definition ID/);
    await expect(fetchAssetDefinition('https://torii.example', id)).resolves.toMatchObject({ id });
  });

  test('shares a leased lookup in flight but checks again after it expires', async () => {
    const alias = 'usdt#soraswap.universal';
    const url = 'https://torii.example';
    const active = { alias, status: 'leased_active', bound_at_ms: 1, lease_expiry_ms: 2 };
    const expired = { ...active, status: 'expired_pending_cleanup' };
    const definition = (binding: typeof active) => Response.json(assetDefinitionFixture({ alias, alias_binding: binding }));
    const resolution = (binding: typeof active) => Response.json({
      alias, alias_binding: binding, asset_definition_id: 'usdt-fixture', asset_name: 'USDT'
    });
    globalThis.fetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(definition(active)).mockResolvedValueOnce(definition(expired))
      .mockResolvedValueOnce(resolution(active)).mockResolvedValueOnce(resolution(expired));
    const lookup = () => resolveTokenAssetMetadata(url, 'USDT');
    await Promise.all([lookup(), lookup()]);
    expect(fetch).toHaveBeenCalledTimes(1);
    await expect(lookup()).rejects.toThrow(/not currently resolvable/);
    await expect(resolveTokenAssetDefinitionId(url, 'USDT')).resolves.toBe('usdt-fixture');
    await expect(resolveTokenAssetDefinitionId(url, 'USDT')).rejects.toThrow(/not currently resolvable/);
  });

  test('a late failure after losing network proof cannot evict a new binding', async () => {
    let fail!: (error: Error) => void;
    globalThis.fetch = vi.fn<typeof fetch>()
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }))
      .mockResolvedValueOnce(Response.json(assetDefinitionFixture()));
    const lookup = () => resolveTokenAssetMetadata('https://torii.example', 'XOR');
    const obsolete = lookup();
    clearAssetAliasCache();
    const latest = await lookup();
    fail(new Error('previous network'));
    await expect(obsolete).rejects.toThrow('previous network');
    await expect(lookup()).resolves.toEqual(latest);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  test('checks each swap asset independently and requires matching IDs and an explicit scale', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const alias: string = init?.method === 'POST'
        ? JSON.parse(String(init.body)).alias
        : decodeURIComponent(new URL(String(input)).pathname.split('/').at(-1)!);
      if (alias.startsWith('usdt#')) return new Response('', { status: 404 });
      const definition = assetDefinitionFixture({
        alias,
        alias_binding: { alias, status: 'permanent', bound_at_ms: 1 },
        spec: { scale: alias.startsWith('kusd#') ? null : 9 }
      });
      if (init?.method !== 'POST') return Response.json(definition);
      return Response.json({
        alias,
        alias_binding: definition.alias_binding,
        asset_definition_id: alias.startsWith('usdc#') ? 'other-asset' : definition.id,
        asset_name: definition.name
      });
    });

    const results = await probeSwapAssets('https://torii.example');
    expect(results).toHaveLength(5);
    expect(results).toEqual(expect.arrayContaining([
      expect.objectContaining({ token: 'XOR', ok: true, id: '6TEAJqbb8oEPmLncoNiMRbLEK6tw' }),
      expect.objectContaining({ token: 'N3X', ok: true }),
      { token: 'USDT', ok: false, error: expect.stringContaining('not registered') },
      { token: 'USDC', ok: false, error: expect.stringContaining('different IDs') },
      { token: 'KUSD', ok: false, error: expect.stringContaining('scale') }
    ]));
  });

  test('requires an explicit validated asset scale for amount conversion', () => {
    expect(requireAssetScale({ scale: 6 }, 'Settlement asset')).toBe(6);
    expect(() => requireAssetScale({ scale: null }, 'Settlement asset')).toThrow(
      'Settlement asset does not expose a valid non-negative integer scale'
    );
    expect(() => requireAssetScale({ scale: '6' }, 'Settlement asset')).toThrow(
      'Settlement asset does not expose a valid non-negative integer scale'
    );
    expect(() => requireAssetScale({ scale: -1 }, 'Settlement asset')).toThrow(
      'Settlement asset does not expose a valid non-negative integer scale'
    );
  });

  test('returns canonical asset ids unchanged', async () => {
    await expect(
      normalizeAssetDefinitionInput('https://taira.sora.org', '6qLb5RYJbzychndCXgFa9aZzjWyx', 'XOR asset')
    ).resolves.toBe('6qLb5RYJbzychndCXgFa9aZzjWyx');
  });

  test('resolves configured token aliases through Torii and caches the result', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          alias: 'xor#universal',
          alias_binding: {
            alias: 'xor#universal',
            status: 'permanent',
            bound_at_ms: 1
          },
          asset_definition_id: '6TEAJqbb8oEPmLncoNiMRbLEK6tw',
          asset_name: 'xor',
          source: 'world_state'
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json'
          }
        }
      )
    );

    globalThis.fetch = fetchMock;

    await expect(resolveTokenAssetDefinitionId('https://taira.sora.org', 'XOR')).resolves.toBe(
      '6TEAJqbb8oEPmLncoNiMRbLEK6tw'
    );
    await expect(resolveTokenAssetDefinitionId('https://taira.sora.org', 'XOR')).resolves.toBe(
      '6TEAJqbb8oEPmLncoNiMRbLEK6tw'
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('accepts grace-period aliases but rejects expired aliases as selectors', async () => {
    const aliasResponse = (alias: string, status: 'leased_grace' | 'expired_pending_cleanup') => ({
      alias,
      alias_binding: {
        alias,
        status,
        bound_at_ms: 1,
        lease_expiry_ms: 2,
        grace_until_ms: 3
      },
      asset_definition_id: '6qLb5RYJbzychndCXgFa9aZzjWyx',
      asset_name: 'sale'
    });
    globalThis.fetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(
        JSON.stringify(aliasResponse('sale#universal', 'leased_grace')),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      ))
      .mockResolvedValueOnce(new Response(
        JSON.stringify(aliasResponse('expired#universal', 'expired_pending_cleanup')),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      ));

    await expect(
      normalizeAssetDefinitionInput('https://taira.sora.org', 'sale#universal')
    ).resolves.toBe('6qLb5RYJbzychndCXgFa9aZzjWyx');
    await expect(
      normalizeAssetDefinitionInput('https://taira.sora.org', 'expired#universal')
    ).rejects.toThrow('not currently resolvable');
  });

  test('accepts expired-pending-cleanup binding metadata when queried by stable id', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      JSON.stringify(assetDefinitionFixture({
        alias_binding: {
          alias: 'xor#universal',
          status: 'expired_pending_cleanup',
          bound_at_ms: 1,
          lease_expiry_ms: 2,
          grace_until_ms: 3
        }
      })),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    ));

    await expect(resolveAssetDefinitionMetadata(
      'https://taira.sora.org',
      '6TEAJqbb8oEPmLncoNiMRbLEK6tw'
    )).resolves.toMatchObject({ id: '6TEAJqbb8oEPmLncoNiMRbLEK6tw' });
  });

  test('surfaces a clear alias-not-found error', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('', {
        status: 404,
        statusText: 'Not Found'
      })
    );

    await expect(
      normalizeAssetDefinitionInput('https://taira.sora.org', 'sindex#soraswap.launchpad', 'Sale asset')
    ).rejects.toThrow('Asset alias is not registered on this Torii endpoint: sindex#soraswap.launchpad');
  });

  test('resolves token metadata through asset definitions and caches the result', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify(assetDefinitionFixture()),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json'
          }
        }
      )
    );

    globalThis.fetch = fetchMock;

    await expect(resolveTokenAssetMetadata('https://taira.sora.org', 'XOR')).resolves.toEqual({
      token: 'XOR',
      id: '6TEAJqbb8oEPmLncoNiMRbLEK6tw',
      alias: 'xor#universal',
      balanceScopePolicy: 'Global',
      scale: 9,
      name: 'XOR'
    });
    await expect(resolveTokenAssetMetadata('https://taira.sora.org', 'XOR')).resolves.toEqual({
      token: 'XOR',
      id: '6TEAJqbb8oEPmLncoNiMRbLEK6tw',
      alias: 'xor#universal',
      balanceScopePolicy: 'Global',
      scale: 9,
      name: 'XOR'
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('uses only the signer’s exact asset and contract execution scope for swap shortcuts', async () => {
    const definition = assetDefinitionFixture({
      balance_scope_policy: 'DataspaceRestricted',
      owning_dataspace: '7'
    });
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json(definition));
    const metadata = await resolveAssetDefinitionMetadata('https://taira.sora.org', definition.id);
    const row = { account_id: 'alice', asset: metadata.id, asset_alias: metadata.alias };
    const assets = [
      { ...row, scope: 'global', quantity: '1' },
      { ...row, scope: 'dataspace:0', quantity: '2.125' },
      { ...row, scope: 'dataspace:7', quantity: '3' },
      { ...row, scope: 'dataspace:0', account_id: 'bob', quantity: '4' },
      { ...row, scope: 'dataspace:0', asset: 'other', quantity: '5' }
    ];
    expect(swapBalanceQuantity(assets, 'alice', metadata)).toBe('2.125');
    expect(swapBalanceQuantity(assets, 'alice', { ...metadata, balanceScopePolicy: 'Global' })).toBe('1');
    expect(swapBalanceQuantity(assets.slice(2), 'alice', metadata)).toBe('0');
    expect(swapBalanceQuantity(assets, null, metadata)).toBe('0');
  });

  test('preserves a direct asset dataspace above the safe integer range', async () => {
    const owning_dataspace = '8648377547929788715';
    const definition = assetDefinitionFixture({ owning_dataspace });
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json(definition));
    await expect(fetchAssetDefinition('https://taira.sora.org', definition.id))
      .resolves.toMatchObject({ owning_dataspace, owning_domain: null });
  });

  test.each([
    { owning_dataspace: undefined },
    { owning_dataspace: 123 },
    { owning_dataspace: 'universal' },
    { owning_dataspace: '0' },
    { owning_dataspace: '01' },
    { owning_dataspace: '18446744073709551616' },
    { owning_dataspace: '1', owning_domain: 'soraswap.universal' }
  ])('rejects missing, malformed or conflicting asset homes %j', async (overrides) => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json(assetDefinitionFixture(overrides)));
    await expect(resolveTokenAssetMetadata('https://taira.sora.org', 'XOR')).rejects.toThrow(/dataspace|DTO/u);
  });

  test('rejects predecessor asset-definition response fields', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify(assetDefinitionFixture({ precision: 2 })),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await expect(resolveTokenAssetMetadata('https://taira.sora.org', 'XOR')).rejects.toThrow(
      'does not match the exact current DTO'
    );
  });

  test('rejects expired alias selectors and a mismatched Taira XOR triple', async () => {
    globalThis.fetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify(assetDefinitionFixture({
        alias_binding: {
          alias: 'xor#universal',
          status: 'expired_pending_cleanup',
          bound_at_ms: 1,
          lease_expiry_ms: 2,
          grace_until_ms: 3
        }
      })), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify(assetDefinitionFixture({
        spec: { scale: 8 }
      })), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    await expect(resolveTokenAssetMetadata('https://taira.sora.org', 'XOR')).rejects.toThrow(
      'not currently resolvable'
    );
    await expect(resolveTokenAssetMetadata('https://taira.sora.org', 'XOR')).rejects.toThrow(
      'exact permanent asset definition with scale 9'
    );
  });
});
