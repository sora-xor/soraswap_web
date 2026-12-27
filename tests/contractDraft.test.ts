import { blake2b } from '@noble/hashes/blake2.js';
import { afterEach, describe, expect, test, vi } from 'vitest';

const fixtureContract = vi.hoisted(() => ({
  moduleId: 'n3x',
  contractKey: 'n3x.n3x_hub',
  contractAlias: 'n3x_hub::n3x.universal',
  contractAddress: 'n3x-address',
  dataspaceAlias: 'universal',
  dataspaceId: '0',
  codeHashHex: '11'.repeat(32),
  abiHashHex: '22'.repeat(32),
  entrypoints: { views: ['main'], calls: ['burn_and_redeem'] },
  chainDiscriminant: 369,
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
import { createAuthorityFeePayment, submitReviewedContractCall } from '@/services/contracts';
import { DraftExpiredError } from '@/services/draftLifetime';
import { UnconfirmedSubmissionError } from '@/services/submissionError';
import { getRegistryEntry } from '@/services/registry';
import type { ContractCallDraftRequest, ContractCallSubmitRequest, ToriiCanonicalJsonPost } from '@/types';

const REDEEM_PAYLOAD_DIGEST =
  'd6f358b799ca390447fdd5dbd82a1946f135825b2732cf4e582540bda13139c0';

const contract = getRegistryEntry('n3x.n3x_hub');
if (!contract) {
  throw new Error('The test registry must include n3x.n3x_hub.');
}

const request: ContractCallDraftRequest = {
  authority: 'approved-account',
  contract_address: contract.contractAddress,
  entrypoint: 'burn_and_redeem',
  payload: { n3x_amount: '1' },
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
    entrypoint: 'burn_and_redeem',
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
      entrypoint: 'burn_and_redeem',
      gas_limit: 5000,
      fee_payment: createAuthorityFeePayment(5000),
      payload_digest_hex: REDEEM_PAYLOAD_DIGEST
    }
  };
};

// Marked Blake2b-256 of the V1 external entrypoint 00000000 04 01020304.
const TRANSACTION_HASH = '31dd729125a717fc12f55d403c23d164d8090910572744f076a2364a6ab454ef';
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
  tx_hash_hex: TRANSACTION_HASH,
  entrypoint_hash_hex: TRANSACTION_HASH,
  transaction_payload_b64: null,
  signing_message_b64: null,
  operation_receipt: {
    ...createDraft().operation_receipt,
    status: 'submitted',
    tx_hash_hex: TRANSACTION_HASH,
    entrypoint_hash_hex: TRANSACTION_HASH
  }
});

describe('reviewed transaction dispatch', () => {
  afterEach(() => { vi.useRealTimers(); });

  const setup = () => {
    vi.useFakeTimers();
    const timing = { creation_time_ms: Date.now(), transaction_ttl_ms: 900_000 };
    const expire = () => vi.setSystemTime(timing.creation_time_ms + timing.transaction_ttl_ms);
    const timed = { ...request, ...timing };
    const draft = validateContractCallDraft({ ...createDraft(), ...timing }, timed);
    const signature = { publicKeyHex: signedRequest.public_key_hex, signatureBase64: signedRequest.signature_b64 };
    const sign = vi.fn().mockResolvedValue(signature);
    const markUnconfirmed = vi.fn();
    const record = vi.fn().mockReturnValue(markUnconfirmed);
    const controller = new AbortController();
    const accepted = { ...createSubmission(), ...timing };
    const post = vi.fn<ToriiCanonicalJsonPost>(async ({ beforeDispatch }) => {
      beforeDispatch!();
      return Response.json(accepted);
    });
    const submit = () => submitReviewedContractCall(post, timed, draft, sign, record, controller.signal);
    return { submit, expire, sign, signature, record, markUnconfirmed, controller, accepted, post };
  };

  test('records the SDK hash just before sending the approved body', async () => {
    const { submit, sign, record, markUnconfirmed, accepted, post } = setup();
    await expect(submit()).resolves.toMatchObject({ tx_hash_hex: TRANSACTION_HASH });
    expect(sign).toHaveBeenCalledOnce();
    expect(post.mock.calls[0][0].body).toMatchObject({
      ...signedRequest, creation_time_ms: accepted.creation_time_ms, transaction_ttl_ms: 900_000
    });
    expect(record).toHaveBeenCalledExactlyOnceWith(TRANSACTION_HASH, request.entrypoint);
    expect(markUnconfirmed).not.toHaveBeenCalled();
  });

  test.each(['before signing', 'during signing', 'during HTTP approval'])('stops at the deadline %s', async step => {
    const { submit, expire, sign, signature, post, record } = setup();
    if (step === 'before signing') expire();
    if (step === 'during signing') sign.mockImplementationOnce(async () => { expire(); return signature; });
    if (step === 'during HTTP approval') post.mockImplementationOnce(async ({ beforeDispatch }) => {
      expire();
      beforeDispatch!();
      throw new Error('Should never send an expired transaction');
    });
    await expect(submit()).rejects.toBeInstanceOf(DraftExpiredError);
    expect(sign).toHaveBeenCalledTimes(step === 'before signing' ? 0 : 1);
    expect(post).toHaveBeenCalledTimes(step === 'during HTTP approval' ? 1 : 0);
    expect(record).not.toHaveBeenCalled();
  });

  test('does not create a receipt for cancelled HTTP approval', async () => {
    const { submit, post, record } = setup();
    const error = new Error('User declined');
    post.mockRejectedValueOnce(error);
    await expect(submit()).rejects.toBe(error);
    expect(record).not.toHaveBeenCalled();
  });

  test.each(['network loss', 'substituted hash', 'altered lifetime'])('keeps the local identity after %s', async failure => {
    const { submit, post, record, markUnconfirmed, accepted } = setup();
    post.mockImplementationOnce(async ({ beforeDispatch }) => {
      beforeDispatch!();
      if (failure === 'network loss') throw new TypeError('Connection closed');
      if (failure === 'substituted hash') accepted.tx_hash_hex = 'f'.repeat(64);
      else accepted.transaction_ttl_ms++;
      return Response.json(accepted);
    });
    const error = await submit().catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(UnconfirmedSubmissionError);
    expect(error).toMatchObject({ hash: TRANSACTION_HASH });
    expect(post).toHaveBeenCalledOnce();
    expect(record).toHaveBeenCalledExactlyOnceWith(TRANSACTION_HASH, request.entrypoint);
    expect(markUnconfirmed).toHaveBeenCalledOnce();
  });

  test('preserves the abort reason after dispatch without retrying', async () => {
    const { submit, post, controller, markUnconfirmed, accepted } = setup();
    const reason = new DOMException('View changed', 'AbortError');
    post.mockImplementationOnce(async ({ beforeDispatch }) => {
      beforeDispatch!();
      controller.abort(reason);
      return Response.json(accepted);
    });
    await expect(submit()).rejects.toBe(reason);
    expect(post).toHaveBeenCalledOnce();
    expect(markUnconfirmed).toHaveBeenCalledOnce();
  });
});

describe('contract draft validation', () => {
  test('accepts an exact deployment-bound canonical unsigned draft', () => {
    expect(validateContractCallDraft(createDraft(), request)).toMatchObject({
      ok: true,
      submitted: false,
      contract_address: contract.contractAddress,
      entrypoint: 'burn_and_redeem'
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
    expect(assertSignedContractCallRequest(signedRequest, REDEEM_PAYLOAD_DIGEST)).toBe(contract);
    expect(
      validateContractCallSubmission(
        createSubmission(),
        signedRequest,
        REDEEM_PAYLOAD_DIGEST
      )
    ).toMatchObject({
      ok: true,
      submitted: true,
      pipeline_status: null,
      tx_hash_hex: TRANSACTION_HASH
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
      expect(() => assertSignedContractCallRequest(malformed, REDEEM_PAYLOAD_DIGEST)).toThrow();
    }
    const withDetachedPayload = { ...request, transaction_payload_b64: signedRequest.transaction_payload_b64 };
    expect(() => assertUnsignedContractCallRequest(withDetachedPayload)).toThrow('signature fields');

    const missingHash = { ...createSubmission(), tx_hash_hex: null };
    expect(() => validateContractCallSubmission(
      missingHash,
      signedRequest,
      REDEEM_PAYLOAD_DIGEST
    )).toThrow(/transaction hash/i);

    const mismatchedReceipt = createSubmission();
    mismatchedReceipt.operation_receipt.contract_address = 'wrong-address';
    expect(() => validateContractCallSubmission(
      mismatchedReceipt,
      signedRequest,
      REDEEM_PAYLOAD_DIGEST
    )).toThrow(/receipt/i);
  });

  test('requires explicit null pipeline status after certified admission', () => {
    const { pipeline_status: _, ...submission } = createSubmission();
    const queued = {
      hash: submission.tx_hash_hex,
      status: { kind: 'Queued' },
      scope: 'local',
      resolved_from: 'queue'
    };
    for (const response of [submission, { ...submission, pipeline_status: queued }]) {
      expect(() => validateContractCallSubmission(
        response, signedRequest, REDEEM_PAYLOAD_DIGEST
      )).toThrow(/pipeline status must be exactly null/i);
    }
  });

  test('requires the same marked transaction identity on the response and receipt', () => {
    for (const hashes of [
      { tx_hash_hex: TRANSACTION_HASH, entrypoint_hash_hex: '3'.repeat(64) },
      { tx_hash_hex: '1'.repeat(64), entrypoint_hash_hex: '1'.repeat(64) },
      { tx_hash_hex: '2'.repeat(64), entrypoint_hash_hex: '2'.repeat(64) }
    ]) {
      const response = createSubmission();
      Object.assign(response, hashes);
      Object.assign(response.operation_receipt, hashes);
      expect(() => validateContractCallSubmission(
        response, signedRequest, REDEEM_PAYLOAD_DIGEST
      )).toThrow(/canonical transaction and entrypoint hash/i);
    }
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
      REDEEM_PAYLOAD_DIGEST
    )).toThrow(/validated draft/i);
  });
});
