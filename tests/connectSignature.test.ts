import { browserTransactionPayloadHashHex } from '@iroha/iroha-js/browser';
import { describe, expect, test } from 'vitest';
import {
  bytesToBase64,
  validatedTransactionPayloadBytes,
  verifyPreparedTransactionSignature
} from '@/services/connectSignature';

const hexToBytes = (value: string) =>
  Uint8Array.from(value.match(/.{2}/g) || [], (byte) => Number.parseInt(byte, 16));

describe('Connect transaction signing payloads', () => {
  test('validates and returns the exact prepared transaction bytes', () => {
    const payload = new TextEncoder().encode('canonical transaction payload');
    const signingHash = hexToBytes(browserTransactionPayloadHashHex(payload, 369));

    expect(
      validatedTransactionPayloadBytes({
        transaction_payload_b64: bytesToBase64(payload),
        signing_message_b64: bytesToBase64(signingHash)
      }, 369)
    ).toEqual(payload);
  });

  test('rejects a signing prehash that is not bound to the payload', () => {
    expect(() =>
      validatedTransactionPayloadBytes({
        transaction_payload_b64: bytesToBase64(new Uint8Array([1, 2, 3])),
        signing_message_b64: bytesToBase64(new Uint8Array(32))
      }, 369)
    ).toThrow('does not match');
  });

  test('requires both current draft fields', () => {
    expect(() => validatedTransactionPayloadBytes({ signing_message_b64: 'AA==' }, 369)).toThrow(
      'transaction payload and signing prehash'
    );
  });

  test('verifies the detached signature with the approval-bound Ed25519 key', async () => {
    const payload = new TextEncoder().encode('canonical transaction payload');
    const signingHash = hexToBytes(browserTransactionPayloadHashHex(payload, 369));
    const draft = {
      transaction_payload_b64: bytesToBase64(payload),
      signing_message_b64: bytesToBase64(signingHash)
    };
    const keyPair = await globalThis.crypto.subtle.generateKey(
      { name: 'Ed25519' },
      true,
      ['sign', 'verify']
    );
    const signature = new Uint8Array(
      await globalThis.crypto.subtle.sign({ name: 'Ed25519' }, keyPair.privateKey, signingHash)
    );
    const publicKey = new Uint8Array(
      await globalThis.crypto.subtle.exportKey('raw', keyPair.publicKey)
    );

    await expect(verifyPreparedTransactionSignature(draft, signature, publicKey, 369)).resolves.toEqual(signature);
    await expect(
      verifyPreparedTransactionSignature(draft, signature, new Uint8Array(32).fill(0xaa), 369)
    ).rejects.toThrow('cryptographically approved signing key');
  });
});
