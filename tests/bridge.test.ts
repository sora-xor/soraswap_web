import {
  SCCP_DOMAIN_BSC,
  SCCP_DOMAIN_ETH,
  SCCP_DOMAIN_SOLANA,
  SCCP_DOMAIN_SORA,
  SCCP_DOMAIN_TRON
} from '@iroha/iroha-js/sccp';
import { createHash } from 'node:crypto';
import { describe, expect, it, test, vi } from 'vitest';
import {
  BRIDGE_DOMAINS,
  bridgeDomainLabel,
  buildBridgeProofSubmitRequest,
  normalizeBridgeHeight,
  normalizeBridgeMessageId,
  prepareBridgeProofSubmit,
  resolveBridgeDomain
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
  for (const byte of payload) {
    crc = crcTable[Number((crc ^ BigInt(byte)) & 0xffn)] ^ (crc >> 8n);
  }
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

describe('bridge capability inventory', () => {
  it('exposes only the closed SCCP V1 domain set', () => {
    expect(BRIDGE_DOMAINS.map((domain) => domain.id)).toEqual([
      SCCP_DOMAIN_SORA,
      SCCP_DOMAIN_ETH,
      SCCP_DOMAIN_BSC,
      SCCP_DOMAIN_SOLANA,
      SCCP_DOMAIN_TRON
    ]);
    expect(BRIDGE_DOMAINS.some((domain) => domain.id === 4)).toBe(false);
  });

  it('resolves known domains without inventing support for unknown ids', () => {
    expect(resolveBridgeDomain(SCCP_DOMAIN_SOLANA)?.key).toBe('solana');
    expect(bridgeDomainLabel(SCCP_DOMAIN_TRON)).toBe('TRON');
    expect(resolveBridgeDomain(99)).toBeNull();
    expect(bridgeDomainLabel(99)).toBe('Domain 99');
  });

  test('requires canonical message ids and positive decimal heights', () => {
    const messageId = 'ab'.repeat(32);
    expect(normalizeBridgeMessageId(messageId)).toBe(messageId);
    expect(() => normalizeBridgeMessageId(`0x${messageId}`)).toThrow('canonical');
    expect(() => normalizeBridgeMessageId(messageId.toUpperCase())).toThrow('canonical');
    expect(normalizeBridgeHeight('17')).toBe(17);
    expect(() => normalizeBridgeHeight('17tail')).toThrow('positive');
    expect(() => normalizeBridgeHeight('0')).toThrow('positive');
  });

  test('builds only the current destination-proof DTO', () => {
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

  test('submits proof DTOs through canonical account authorization', async () => {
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
