import { describe, expect, test } from 'vitest';
import {
  buildContractCallConnectSignatureRequest,
  buildDetachedConnectSignatureRequest
} from '@/services/connectSignature';
import type { ContractCallResponse } from '@/types';

const makeDraft = (overrides: Partial<ContractCallResponse> = {}): ContractCallResponse => ({
  ok: true,
  submitted: false,
  dataspace: 'universal',
  contract_address: 'sorac1example',
  code_hash_hex: 'aa',
  abi_hash_hex: 'bb',
  creation_time_ms: 1,
  operation_receipt: {
    operation_kind: 'contract_call',
    status: 'pending_signature',
    transport: 'torii',
    dataspace: 'universal',
    payload_digest_hex: 'cc'
  },
  ...overrides,
});

describe('connect signature request selection', () => {
  test('supports generic detached signing payloads outside contract calls', () => {
    expect(
      buildDetachedConnectSignatureRequest(
        {
          signing_message_b64: 'bridge-proof-message-b64'
        },
        'IROHA_TORII_BRIDGE_PROOF'
      )
    ).toEqual({
      domainTag: 'IROHA_TORII_BRIDGE_PROOF',
      bytesBase64: 'bridge-proof-message-b64'
    });
  });

  test('prefers detached signing messages for detached submit', () => {
    expect(
      buildContractCallConnectSignatureRequest(
        makeDraft({
          signing_message_b64: 'detached-message-b64'
        }),
        'IROHA_TORII_CONTRACT_CALL'
      )
    ).toEqual({
      domainTag: 'IROHA_TORII_CONTRACT_CALL',
      bytesBase64: 'detached-message-b64'
    });
  });

  test('rejects drafts without the canonical detached signing message', () => {
    expect(() =>
      buildContractCallConnectSignatureRequest(
        makeDraft({
          signing_message_b64: null,
        }),
        'IROHA_TORII_CONTRACT_CALL'
      )
    ).toThrow(/did not include signing_message_b64/i);
  });
});
