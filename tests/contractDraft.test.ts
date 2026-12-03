import { blake2b } from '@noble/hashes/blake2.js';
import { describe, expect, test, vi } from 'vitest';

const fixtureContract = vi.hoisted(() => ({
  moduleId: 'n3x',
  contractKey: 'n3x.n3x_hub',
  contractAlias: 'n3x_hub::n3x.universal',
  contractAddress: 'n3x-address',
  dataspaceAlias: 'universal',
  dataspaceId: '0',
  codeHashHex: '11'.repeat(32),
  abiHashHex: '22'.repeat(32),
  entrypoints: ['main'],
  sourcePath: 'fixture'
}));

vi.mock('@/services/registry', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/services/registry')>();
  return {
    ...original,
    getRegistryEntry: (addressOrKey: string) =>
      addressOrKey === fixtureContract.contractKey ||
      addressOrKey === fixtureContract.contractAddress
        ? fixtureContract
        : original.getRegistryEntry(addressOrKey)
  };
});

import {
  assertUnsignedContractCallRequest,
  assertSignedContractCallRequest,
  validateContractCallDraft,
  validateContractCallSubmission
} from '@/services/contractDraft';
import { createAuthorityFeePayment } from '@/services/contracts';
import { getRegistryEntry } from '@/services/registry';
import type { ContractCallDraftRequest, ContractCallSubmitRequest } from '@/types';

const EMPTY_OBJECT_PAYLOAD_DIGEST =
  '6e46dd10defc9b56c29a6ec56b508c21f54c08192194e4df25bf36f0c9c3c279';

const contract = getRegistryEntry('n3x.n3x_hub');
if (!contract) {
  throw new Error('The test registry must include n3x.n3x_hub.');
}

const request: ContractCallDraftRequest = {
  authority: 'approved-account',
  contract_address: contract.contractAddress,
  entrypoint: 'main',
  payload: {},
  fee_payment: createAuthorityFeePayment(5000)
};

const createDraft = () => {
  const transactionPayload = Uint8Array.of(1, 2, 3, 4);
  const signingMessage = blake2b(transactionPayload, { dkLen: 32 });
  signingMessage[31] |= 1;
  return {
    ok: true,
    submitted: false,
    dataspace: contract.dataspaceAlias,
    contract_address: contract.contractAddress,
    code_hash_hex: contract.codeHashHex,
    abi_hash_hex: contract.abiHashHex,
    creation_time_ms: 42,
    transaction_ttl_ms: null,
    pipeline_status: null,
    tx_hash_hex: null,
    entrypoint_hash_hex: null,
    transaction_payload_b64: Buffer.from(transactionPayload).toString('base64'),
    signing_message_b64: Buffer.from(signingMessage).toString('base64'),
    entrypoint: 'main',
    operation_receipt: {
      operation_kind: 'contract_call',
      status: 'pending_signature',
      contract_alias: null,
      gas_used: null,
      entrypoint_hash_hex: null,
      tx_hash_hex: null,
      transport: 'torii',
      dataspace: contract.dataspaceAlias,
      contract_address: contract.contractAddress,
      code_hash_hex: contract.codeHashHex,
      abi_hash_hex: contract.abiHashHex,
      entrypoint: 'main',
      gas_limit: 5000,
      fee_payment: createAuthorityFeePayment(5000),
      payload_digest_hex: EMPTY_OBJECT_PAYLOAD_DIGEST
    }
  };
};

const signedRequest: ContractCallSubmitRequest = {
  transaction_payload_b64: createDraft().transaction_payload_b64,
  ...request,
  creation_time_ms: 42,
  public_key_hex: 'a'.repeat(64),
  signature_b64: Buffer.alloc(64, 7).toString('base64')
};

const createSubmission = () => ({
  ...createDraft(),
  submitted: true,
  tx_hash_hex: '1'.repeat(64),
  pipeline_status: {
    hash: '1'.repeat(64),
    status: { kind: 'Queued' },
    scope: 'local',
    resolved_from: 'queue'
  },
  entrypoint_hash_hex: '2'.repeat(64),
  transaction_payload_b64: null,
  signing_message_b64: null,
  operation_receipt: {
    ...createDraft().operation_receipt,
    status: 'submitted',
    tx_hash_hex: '1'.repeat(64),
    entrypoint_hash_hex: '2'.repeat(64)
  }
});

describe('contract draft validation', () => {
  test('accepts an exact deployment-bound canonical unsigned draft', () => {
    expect(validateContractCallDraft(createDraft(), request)).toMatchObject({
      ok: true,
      submitted: false,
      contract_address: contract.contractAddress,
      entrypoint: 'main'
    });
  });

  test('accepts Torii quote-bound charge limits while preserving payer and gas', () => {
    const draft = createDraft();
    const feePayment = draft.operation_receipt.fee_payment;
    if (feePayment.payer !== 'authority') throw new Error('Expected authority fee payment.');
    draft.operation_receipt.fee_payment = {
      payer: 'authority',
      value: {
        ...feePayment.value,
        charge_limits: [
          ...feePayment.value.charge_limits,
          {
            kind: { kind: 'nexus', value: null },
            asset_definition_id: 'xor#sora',
            max_amount: '1.25'
          }
        ]
      }
    };

    const validated = validateContractCallDraft(draft, request);
    expect(validated.operation_receipt.fee_payment).toEqual(
      draft.operation_receipt.fee_payment
    );
  });

  test('rejects a signing message that is not the transaction-payload prehash', () => {
    const draft = createDraft();
    draft.signing_message_b64 = Buffer.alloc(32, 9).toString('base64');
    expect(() => validateContractCallDraft(draft, request)).toThrow(/canonical transaction-payload prehash/i);
  });

  test('rejects address, entrypoint, deployment hash, and fee substitutions', () => {
    const mutations: Array<(draft: ReturnType<typeof createDraft>) => void> = [
      (draft) => { draft.contract_address = 'wrong-address'; },
      (draft) => {
        (draft.operation_receipt as { contract_alias: string | null }).contract_alias =
          contract.contractAlias;
      },
      (draft) => { draft.operation_receipt.entrypoint = 'quote_mint'; },
      (draft) => { draft.code_hash_hex = '0'.repeat(64); },
      (draft) => { draft.operation_receipt.fee_payment.value.gas_limit = 9000; }
    ];

    for (const mutate of mutations) {
      const draft = createDraft();
      mutate(draft);
      expect(() => validateContractCallDraft(draft, request)).toThrow();
    }
  });

  test('rejects malformed fee quotes and payer substitutions', () => {
    const duplicateLimits = createDraft();
    const feePayment = duplicateLimits.operation_receipt.fee_payment;
    if (feePayment.payer !== 'authority') throw new Error('Expected authority fee payment.');
    duplicateLimits.operation_receipt.fee_payment = {
      payer: 'authority',
      value: {
        ...feePayment.value,
        charge_limits: [
          {
            kind: { kind: 'nexus', value: null },
            asset_definition_id: 'xor#sora',
            max_amount: '1'
          },
          {
            kind: { kind: 'nexus', value: null },
            asset_definition_id: 'xor#sora',
            max_amount: '2'
          }
        ]
      }
    };
    expect(() => validateContractCallDraft(duplicateLimits, request)).toThrow(/unique and ordered/i);

    const substitutedPayer = createDraft();
    substitutedPayer.operation_receipt.fee_payment = {
      payer: 'sponsor',
      value: {
        program_id: { sponsor: 'sponsor-account', name: 'fees' },
        program_revision: 1,
        charge_limits: [],
        gas_limit: 5000
      }
    };
    expect(() => validateContractCallDraft(substitutedPayer, request)).toThrow(/payer or gas limit/i);
  });

  test('requires the draft payload digest to match Torii canonical JSON', () => {
    const substitutedDigest = createDraft();
    substitutedDigest.operation_receipt.payload_digest_hex = '5'.repeat(64);
    expect(() => validateContractCallDraft(substitutedDigest, request)).toThrow(/canonical payload/i);

    const floatRequest: ContractCallDraftRequest = {
      ...request,
      payload: { amount: 1e-6 }
    };
    expect(() => validateContractCallDraft(createDraft(), floatRequest)).toThrow(/cannot be proven/i);
  });

  test('rejects unexpected response fields', () => {
    const draft = { ...createDraft(), ignored: true };
    expect(() => validateContractCallDraft(draft, request)).toThrow(/unsupported fields/i);
  });

  test('requires exact nullable draft and receipt fields', () => {
    expect(() => validateContractCallDraft(
      { ...createDraft(), transaction_ttl_ms: 5_000 },
      request
    )).toThrow(/TTL must be exactly null/i);

    for (const field of ['contract_alias', 'tx_hash_hex', 'entrypoint_hash_hex', 'gas_used']) {
      const draft = createDraft();
      delete (draft.operation_receipt as Record<string, unknown>)[field];
      expect(() => validateContractCallDraft(draft, request)).toThrow(/must be exactly null/i);
    }
  });

  test('preserves explicitly requested draft time and TTL', () => {
    const fixedRequest = {
      ...request,
      creation_time_ms: 42,
      transaction_ttl_ms: 5_000
    };
    expect(validateContractCallDraft(
      { ...createDraft(), transaction_ttl_ms: 5_000 },
      fixedRequest
    )).toMatchObject({ creation_time_ms: 42, transaction_ttl_ms: 5_000 });

    expect(() => validateContractCallDraft(
      { ...createDraft(), transaction_ttl_ms: 5_001 },
      fixedRequest
    )).toThrow(/changed the requested transaction TTL/i);
  });

  test('accepts only canonical signed requests and bound submission receipts', () => {
    expect(assertSignedContractCallRequest(signedRequest, EMPTY_OBJECT_PAYLOAD_DIGEST)).toBe(contract);
    expect(
      validateContractCallSubmission(
        createSubmission(),
        signedRequest,
        EMPTY_OBJECT_PAYLOAD_DIGEST
      )
    ).toMatchObject({
      ok: true,
      submitted: true,
      tx_hash_hex: '1'.repeat(64)
    });
  });

  test('rejects missing or mismatched submission state', () => {
    for (const override of [
      { public_key_hex: undefined },
      { transaction_payload_b64: undefined },
      { transaction_payload_b64: '%%%' },
      { signature_b64: 'AQ==' },
      { creation_time_ms: undefined }
    ]) {
      const malformed = { ...signedRequest, ...override } as ContractCallSubmitRequest;
      expect(() => assertSignedContractCallRequest(malformed, EMPTY_OBJECT_PAYLOAD_DIGEST)).toThrow();
    }
    const withDetachedPayload = { ...request, transaction_payload_b64: signedRequest.transaction_payload_b64 };
    expect(() => assertUnsignedContractCallRequest(withDetachedPayload)).toThrow('signature fields');

    const missingHash = { ...createSubmission(), tx_hash_hex: null };
    expect(() => validateContractCallSubmission(
      missingHash,
      signedRequest,
      EMPTY_OBJECT_PAYLOAD_DIGEST
    )).toThrow(/transaction hash/i);

    const mismatchedReceipt = createSubmission();
    mismatchedReceipt.operation_receipt.contract_address = 'wrong-address';
    expect(() => validateContractCallSubmission(
      mismatchedReceipt,
      signedRequest,
      EMPTY_OBJECT_PAYLOAD_DIGEST
    )).toThrow(/receipt/i);

    const mismatchedPipeline = createSubmission();
    mismatchedPipeline.pipeline_status.hash = '3'.repeat(64);
    expect(() => validateContractCallSubmission(
      mismatchedPipeline,
      signedRequest,
      EMPTY_OBJECT_PAYLOAD_DIGEST
    )).toThrow(/does not match/i);
  });

  test('requires submission payload evidence to equal the validated draft digest', () => {
    expect(() => validateContractCallSubmission(
      createSubmission(),
      signedRequest,
      '5'.repeat(64)
    )).toThrow(/signed contract request payload/i);

    const substitutedDigest = createSubmission();
    substitutedDigest.operation_receipt.payload_digest_hex = '5'.repeat(64);
    expect(() => validateContractCallSubmission(
      substitutedDigest,
      signedRequest,
      EMPTY_OBJECT_PAYLOAD_DIGEST
    )).toThrow(/validated draft/i);
  });
});
