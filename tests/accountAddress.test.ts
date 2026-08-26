import { describe, expect, test } from 'vitest';
import {
  accountEd25519PublicKeyHex,
  assertSigningPublicKeyControlsAccount,
  decodeSingleKeyEd25519AccountPublicKey,
} from '@/services/accountAddress';

const CANONICAL_I105_ACCOUNT =
  'testuﾛ1Pｽp8zXFQﾗｷPsFﾒｶﾑ3ｵmﾉbｼｽUｱｶヱﾚBXヱﾊCﾋﾘﾈvuKFKM346';
const PUBLIC_KEY = 'ea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c';

describe('account address helpers', () => {
  test('extracts an Ed25519 key from a canonical SDK-backed I105 address', () => {
    expect(decodeSingleKeyEd25519AccountPublicKey(CANONICAL_I105_ACCOUNT)).toHaveLength(32);
    expect(accountEd25519PublicKeyHex(CANONICAL_I105_ACCOUNT)).toBe(PUBLIC_KEY);
    expect(() =>
      assertSigningPublicKeyControlsAccount(
        CANONICAL_I105_ACCOUNT,
        Uint8Array.from(Buffer.from(PUBLIC_KEY, 'hex'))
      )
    ).not.toThrow();
  });

  test('does not accept retired legacy address encodings', () => {
    expect(() =>
      decodeSingleKeyEd25519AccountPublicKey('6cmzPVPX4mgve9qwkDNJetJcz16ZUMJekmp8B1RYS7jX8iBPMCK9shi')
    ).toThrow();
  });

  test('rejects a signing key that does not control the approved account', () => {
    expect(() =>
      assertSigningPublicKeyControlsAccount(CANONICAL_I105_ACCOUNT, new Uint8Array(32).fill(0xaa))
    ).toThrow('does not control');
  });
});
