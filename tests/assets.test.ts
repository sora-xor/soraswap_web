import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  clearAssetAliasCache,
  normalizeAssetDefinitionInput,
  requireAssetScale,
  resolveAssetDefinitionMetadata,
  resolveTokenAssetDefinitionId,
  resolveTokenAssetMetadata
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
      scale: 9,
      name: 'XOR'
    });
    await expect(resolveTokenAssetMetadata('https://taira.sora.org', 'XOR')).resolves.toEqual({
      token: 'XOR',
      id: '6TEAJqbb8oEPmLncoNiMRbLEK6tw',
      alias: 'xor#universal',
      scale: 9,
      name: 'XOR'
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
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
