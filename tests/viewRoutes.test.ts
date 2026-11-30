import { describe, expect, test } from 'vitest';
import { buildPath, getRoutePathFromLocation, parseRoute, resolveHashRoutingEntryPath } from '@/viewRoutes';

describe('viewRoutes', () => {
  test('parses swap route with token pair', () => {
    expect(parseRoute('/swap/xor/usdt')).toEqual({
      view: 'swap',
      swapFrom: 'XOR',
      swapTo: 'USDT'
    });
  });

  test('parses launchpad detail route', () => {
    expect(parseRoute('/launchpad/red-ledger')).toEqual({
      view: 'launchpad',
      launchpadMode: 'detail',
      launchpadId: 'red-ledger'
    });
  });

  test('builds swap path from route state', () => {
    expect(
      buildPath({
        view: 'swap',
        swapFrom: 'XOR',
        swapTo: 'USDT'
      })
    ).toContain('/swap/xor/usdt');
  });

  test('reads direct app paths even when a hash build is served from IPFS', () => {
    expect(
      getRoutePathFromLocation({
        hash: '',
        pathname: '/launchpad/'
      } as Location)
    ).toBe('/launchpad');
    expect(
      getRoutePathFromLocation({
        hash: '',
        pathname: '/ipfs/QmTest/launchpad/red-ledger'
      } as Location)
    ).toBe('/launchpad/red-ledger');
  });

  test('keeps hash routes on the application entry path', () => {
    expect(resolveHashRoutingEntryPath('/launchpad')).toBe('/');
    expect(resolveHashRoutingEntryPath('/ipfs/QmTest/launchpad/red-ledger')).toBe('/ipfs/QmTest/');
  });
});
