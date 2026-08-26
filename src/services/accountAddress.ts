import { AccountAddress } from '@iroha/iroha-js/browser';

const SINGLE_ED25519_PREFIX = [0x02, 0x00, 0x01, 0x20] as const;

const bytesToHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

export const decodeSingleKeyEd25519AccountPublicKey = (accountId: string) => {
  const normalized = accountId.trim();
  if (!normalized) throw new Error('account id must not be empty');

  const canonical = AccountAddress.fromI105(normalized).canonicalBytes();
  if (
    canonical.length !== SINGLE_ED25519_PREFIX.length + 32 ||
    !SINGLE_ED25519_PREFIX.every((byte, index) => canonical[index] === byte)
  ) {
    throw new Error('account id must use a canonical single-key Ed25519 controller');
  }
  return canonical.slice(SINGLE_ED25519_PREFIX.length);
};

export const accountEd25519PublicKeyHex = (accountId: string) =>
  bytesToHex(decodeSingleKeyEd25519AccountPublicKey(accountId));

export const assertSigningPublicKeyControlsAccount = (
  accountId: string,
  signingPublicKey: Uint8Array
) => {
  const controller = decodeSingleKeyEd25519AccountPublicKey(accountId);
  if (
    signingPublicKey.length !== controller.length ||
    controller.some((byte, index) => signingPublicKey[index] !== byte)
  ) {
    throw new Error('Connect approved signing key does not control the approved account.');
  }
};
