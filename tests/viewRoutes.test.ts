import { describe, expect, test } from 'vitest';
import { buildPath, getRoutePathFromLocation, isHashRouting, parseRoute, resolveHashRoutingEntryPath } from '@/viewRoutes';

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

  test('keeps SoraFS CID routes under the gateway base path', () => {
    const globals = globalThis as { window?: Window };
    const previous = globals.window;
    globals.window = {
      location: {
        hostname: 'taira.sora.org',
        pathname: '/sorafs/cid/bafyr6ibvmidtxi6gwbvqunahysw2srvwldiqhghauchwstntakt6yijrqu/'
      }
    } as unknown as Window;
    try {
      expect(isHashRouting()).toBe(true);
      expect(
        resolveHashRoutingEntryPath('/sorafs/cid/bafyr6ibvmidtxi6gwbvqunahysw2srvwldiqhghauchwstntakt6yijrqu/launchpad')
      ).toBe('/sorafs/cid/bafyr6ibvmidtxi6gwbvqunahysw2srvwldiqhghauchwstntakt6yijrqu/');
      expect(
        getRoutePathFromLocation({
          pathname: '/sorafs/cid/bafyr6ibvmidtxi6gwbvqunahysw2srvwldiqhghauchwstntakt6yijrqu/launchpad',
          hash: ''
        } as Location)
      ).toBe('/launchpad');
      expect(buildPath({ view: 'swap', swapFrom: 'XOR', swapTo: 'USDT' })).toBe('#/swap/xor/usdt');
    } finally {
      globals.window = previous;
    }
  });

  test('uses hash routing on the published SoraFS CID host', () => {
    const globals = globalThis as { window?: Window };
    const previous = globals.window;
    globals.window = {
      location: {
        hostname: 'bafyr6ibvmidtxi6gwbvqunahysw2srvwldiqhghauchwstntakt6yijrqu.sorafs.taira.sora.org',
        pathname: '/'
      }
    } as unknown as Window;
    try {
      expect(isHashRouting()).toBe(true);
      expect(buildPath({ view: 'launchpad', launchpadMode: 'list' })).toBe('#/launchpad');
    } finally {
      globals.window = previous;
    }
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
