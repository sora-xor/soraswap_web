import { browserTransactionPayloadHashHex } from '@iroha/iroha-js/browser';
import type { DetachedSignablePayload } from '@/types';

export const base64ToBytes = (value: string) => {
  if (
    value.length === 0 ||
    value.trim() !== value ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(value)
  ) {
    throw new Error('Torii returned a non-canonical base64 value.');
  }
  const binary = globalThis.atob(value);
  if (globalThis.btoa(binary) !== value) {
    throw new Error('Torii returned a non-canonical base64 value.');
  }
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
};

export const bytesToBase64 = (value: Uint8Array) => {
  let binary = '';
  for (const byte of value) binary += String.fromCharCode(byte);
  return globalThis.btoa(binary);
};

const bytesToHex = (value: Uint8Array) =>
  Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('');

export const validatedPreparedTransactionSigningMaterial = (draft: DetachedSignablePayload, networkPrefix: number) => {
  const transactionPayload = draft.transaction_payload_b64;
  const signingMessage = draft.signing_message_b64;
  if (!transactionPayload || !signingMessage) {
    throw new Error('Torii preparation did not include its transaction payload and signing prehash.');
  }
  const transactionBytes = base64ToBytes(transactionPayload);
  const signingBytes = base64ToBytes(signingMessage);
  if (signingBytes.length !== 32) {
    throw new Error('Torii preparation signing prehash must be exactly 32 bytes.');
  }
  const expectedHashHex = browserTransactionPayloadHashHex(transactionBytes, networkPrefix).toLowerCase();
  if (bytesToHex(signingBytes) !== expectedHashHex) {
    throw new Error('Torii preparation signing prehash does not match its transaction payload.');
  }
  return {
    transactionBytes,
    signingMessageBytes: signingBytes
  };
};

export const validatedTransactionPayloadBytes = (draft: DetachedSignablePayload, networkPrefix: number) =>
  validatedPreparedTransactionSigningMaterial(draft, networkPrefix).transactionBytes;

export const verifyPreparedTransactionSignature = async (
  draft: DetachedSignablePayload,
  signature: Uint8Array,
  signingPublicKey: Uint8Array,
  networkPrefix: number
) => {
  if (signature.length !== 64) {
    throw new Error('Connect returned a signature that is not exactly 64 bytes.');
  }
  if (signingPublicKey.length !== 32) {
    throw new Error('Connect approved signing key is not exactly 32 bytes.');
  }
  const { signingMessageBytes } = validatedPreparedTransactionSigningMaterial(draft, networkPrefix);
  if (!globalThis.crypto?.subtle) {
    throw new Error('WebCrypto is required to verify Connect transaction signatures.');
  }
  const verificationKey = await globalThis.crypto.subtle.importKey(
    'raw',
    Uint8Array.from(signingPublicKey),
    { name: 'Ed25519' },
    false,
    ['verify']
  );
  const verified = await globalThis.crypto.subtle.verify(
    { name: 'Ed25519' },
    verificationKey,
    Uint8Array.from(signature),
    Uint8Array.from(signingMessageBytes)
  );
  if (!verified) {
    throw new Error('Connect signature does not verify with the cryptographically approved signing key.');
  }
  return signature;
};
