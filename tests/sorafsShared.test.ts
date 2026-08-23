import { describe, expect, it } from 'vitest';

import {
  createCidGatewayPath,
  createCidGatewayUrl,
  createCidHostUrl,
  deriveCidHostSuffixFromToriiUrl,
  encodeBase32Lower,
  resolveContentCidFromManifestValue,
} from '../scripts/sorafs/shared.mjs';

describe('sorafs shared helpers', () => {
  it('encodes bytes with lowercase base32', () => {
    expect(encodeBase32Lower([1, 2, 3, 4, 5])).toBe('aebagbaf');
  });

  it('resolves the content cid from manifest root_cid bytes', () => {
    expect(
      resolveContentCidFromManifestValue({
        root_cid: [1, 2, 3, 4, 5],
      })
    ).toBe('baebagbaf');
  });

  it('builds CID gateway and CID-host URLs', () => {
    const cid = 'bafyreigdyrzt5xk4n3h7qgblt2hoyk5c3r3qv4q5gjq2n7y7j7j7j7j7jq';
    expect(createCidGatewayPath(cid)).toBe(`/sorafs/cid/${cid}/`);
    expect(createCidGatewayUrl('https://taira.sora.org', cid)).toBe(`https://taira.sora.org/sorafs/cid/${cid}/`);
    expect(createCidHostUrl(cid, 'sorafs.taira.sora.org')).toBe(`https://${cid}.sorafs.taira.sora.org/`);
  });

  it('derives known CID-host suffixes from Torii origins', () => {
    expect(deriveCidHostSuffixFromToriiUrl('https://taira.sora.org')).toBe('sorafs.taira.sora.org');
    expect(deriveCidHostSuffixFromToriiUrl('https://sora.org')).toBe('sorafs.sora.org');
    expect(deriveCidHostSuffixFromToriiUrl('https://example.com')).toBeNull();
  });
});
