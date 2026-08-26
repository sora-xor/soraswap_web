import { createHash } from 'node:crypto';
import { describe, expect, test, vi } from 'vitest';
import {
  BRIDGE_DOMAINS,
  buildBridgeProofSubmitRequest,
  normalizeBridgeHeight,
  normalizeBridgeMessageId,
  prepareBridgeProofSubmit
} from '@/services/bridge';

const AUTHORITY = 'testuﾛ1Pｽp8zXFQﾗｷPsFﾒｶﾑ3ｵmﾉbｼｽUｱｶヱﾚBXヱﾊCﾋﾘﾈvuKFKM346';
const DESTINATION_PROOF_TYPE = 'iroha_sccp::SccpGroth16Bn254ProofArtifactV1';

const littleEndian = (value: number | bigint, width: number) => {
  let remaining = BigInt(value);
  const result = Buffer.alloc(width);
  for (let index = 0; index < width; index += 1) {
    result[index] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  return result;
};

const crcTable = Array.from({ length: 256 }, (_, value) => {
  let crc = BigInt(value);
  for (let bit = 0; bit < 8; bit += 1) {
    crc = (crc & 1n) !== 0n ? (crc >> 1n) ^ 0xc96c5795d7870f42n : crc >> 1n;
  }
  return crc;
});

const crc64Xz = (payload: Uint8Array) => {
  let crc = 0xffffffffffffffffn;
  for (const byte of payload) crc = crcTable[Number((crc ^ BigInt(byte)) & 0xffn)] ^ (crc >> 8n);
  return BigInt.asUintN(64, crc ^ 0xffffffffffffffffn);
};

const destinationProofBase64 = () => {
  const payload = Buffer.from([1, 2, 3, 4]);
  const schemaHash = createHash('sha256')
    .update(Buffer.from('norito:v1:type-name\0'))
    .update(Buffer.from(DESTINATION_PROOF_TYPE))
    .digest()
    .subarray(0, 16);
  return Buffer.concat([
    Buffer.from('NRT0'),
    Buffer.from([0, 0]),
    schemaHash,
    Buffer.from([0]),
    littleEndian(payload.length, 8),
    littleEndian(crc64Xz(payload), 8),
    Buffer.from([0x02]),
    payload
  ]).toString('base64');
};

describe('current SCCP bridge surface', () => {
  test('exposes only the closed first-release domain inventory', () => {
    expect(BRIDGE_DOMAINS.map((domain) => domain.id)).toEqual([0, 1, 2, 3, 5]);
  });

  test('requires canonical message ids and positive heights', () => {
    const messageId = 'ab'.repeat(32);
    expect(normalizeBridgeMessageId(messageId)).toBe(messageId);
    expect(() => normalizeBridgeMessageId(`0x${messageId}`)).toThrow('canonical');
    expect(() => normalizeBridgeMessageId(messageId.toUpperCase())).toThrow('canonical');
    expect(normalizeBridgeHeight('17')).toBe(17);
    expect(() => normalizeBridgeHeight('0')).toThrow('positive');
  });

  test('builds only the destination-proof preparation DTO', () => {
    const destinationProof = destinationProofBase64();
    expect(
      buildBridgeProofSubmitRequest({
        authority: AUTHORITY,
        destinationProofBase64: destinationProof,
        gasLimit: 5000
      })
    ).toEqual({
      authority: AUTHORITY,
      fee_payment: {
        payer: 'authority',
        value: { charge_limits: [], gas_limit: 5000 }
      },
      destination_proof_b64: destinationProof
    });
  });

  test('submits the exact proof DTO through canonical account authorization', async () => {
    const request = buildBridgeProofSubmitRequest({
      authority: AUTHORITY,
      destinationProofBase64: destinationProofBase64()
    });
    const postCanonicalJson = vi.fn().mockResolvedValue(
      new Response('canonical authentication rejected', {
        status: 401,
        statusText: 'Unauthorized'
      })
    );

    await expect(prepareBridgeProofSubmit(postCanonicalJson, request)).rejects.toThrow(
      '401 Unauthorized: canonical authentication rejected'
    );
    expect(postCanonicalJson).toHaveBeenCalledWith({
      path: '/v1/bridge/proofs/submit',
      authority: AUTHORITY,
      body: request
    });
  });
});
