import { afterEach, describe, expect, test, vi } from 'vitest';
import { browserTransactionPayloadHashHex } from '@iroha/iroha-js/browser';
import { contractPayloadDigestHex } from '@iroha/iroha-js/contract-payload';
import {
  authorityFeePayment,
  fetchCoverManagerConfig,
  fetchContractState,
  fetchDlmmMirrorState,
  fetchDlmmPoolConfig,
  fetchFarmConfig,
  prepareContractCallDraft,
  quoteDlmmActiveBin,
  submitContractCallDetached,
  viewContract
} from '@/services/contracts';
import type { ToriiCanonicalJsonPost } from '@/types';

const originalFetch = globalThis.fetch;
const postCanonicalJson: ToriiCanonicalJsonPost = ({ path, authority, body }) => {
  if ((body as { authority?: unknown }).authority !== authority) {
    return Promise.reject(new Error('test canonical signer authority mismatch'));
  }
  return globalThis.fetch(new URL(path, 'https://taira.sora.org').toString(), {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Iroha-Account': authority
    },
    body: JSON.stringify(body)
  });
};
const ZERO_PARAMETER_ENTRYPOINT_ERROR_HEX =
  '4e525430000060c93657c10f350760c93657c10f3507006c00000000000000cdcaf820c00d1083000300000060000000000000000100000054000000000000004c00000000000000636f6e7472616374207061796c6f6164206d75737420626520616e20656d707479204a534f4e206f626a65637420666f72207a65726f2d706172616d6574657220656e747279706f696e7473';

const preparedContractResponse = (
  contractAlias = 'main::test.universal',
  contractPayload: Record<string, string | number> = {},
  chargeLimits: ReadonlyArray<unknown> = []
) => {
  const transactionPayload = Uint8Array.from([1, 2, 3, 4]);
  const payloadHashHex = browserTransactionPayloadHashHex(transactionPayload);
  return {
    ok: true,
    submitted: false,
    dataspace: 'universal',
    contract_address: 'sorac1111111111111111111111111111111111111111111111111111111111',
    code_hash_hex: '11'.repeat(32),
    abi_hash_hex: '22'.repeat(32),
    creation_time_ms: 1,
    transaction_ttl_ms: null,
    tx_hash_hex: null,
    pipeline_status: null,
    entrypoint_hash_hex: null,
    transaction_payload_b64: Buffer.from(transactionPayload).toString('base64'),
    signing_message_b64: Buffer.from(payloadHashHex, 'hex').toString('base64'),
    entrypoint: 'main',
    operation_receipt: {
      operation_kind: 'contract_call',
      status: 'pending_signature',
      transport: 'torii',
      dataspace: 'universal',
      contract_alias: contractAlias,
      contract_address: 'sorac1111111111111111111111111111111111111111111111111111111111',
      code_hash_hex: '11'.repeat(32),
      abi_hash_hex: '22'.repeat(32),
      tx_hash_hex: null,
      entrypoint: 'main',
      entrypoint_hash_hex: null,
      gas_limit: 5000,
      gas_used: null,
      fee_payment: {
        payer: 'authority',
        value: {
          charge_limits: chargeLimits,
          gas_limit: 5000
        }
      },
      payload_digest_hex: contractPayloadDigestHex(contractPayload)
    }
  };
};

const submittedContractResponse = () => {
  const response = preparedContractResponse();
  const transactionHash = '44'.repeat(32);
  const entrypointHash = '55'.repeat(32);
  return {
    ...response,
    submitted: true,
    tx_hash_hex: transactionHash,
    pipeline_status: {
      hash: transactionHash,
      status: { kind: 'Queued' },
      scope: 'local',
      resolved_from: 'queue'
    },
    entrypoint_hash_hex: entrypointHash,
    transaction_payload_b64: null,
    signing_message_b64: null,
    operation_receipt: {
      ...response.operation_receipt,
      status: 'submitted',
      tx_hash_hex: transactionHash,
      entrypoint_hash_hex: entrypointHash
    }
  };
};

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('contract call fetch helpers', () => {
  test('prepareContractCallDraft surfaces decoded norito error bodies', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(Uint8Array.from(Buffer.from(ZERO_PARAMETER_ENTRYPOINT_ERROR_HEX, 'hex')), {
        status: 400,
        statusText: 'Bad Request',
        headers: {
          'Content-Type': 'application/x-norito'
        }
      })
    );

    await expect(
      prepareContractCallDraft(postCanonicalJson, {
        authority: 'authority',
        contract_alias: 'main::test.universal',
        entrypoint: 'main',
        payload: {},
        fee_payment: authorityFeePayment(5000)
      })
    ).rejects.toThrow(
      '400 Bad Request: contract payload must be an empty JSON object for zero-parameter entrypoints'
    );
  });

  test('prepareContractCallDraft validates the payload prehash and alias-bound receipt', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(preparedContractResponse()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );
    globalThis.fetch = fetchMock;

    const response = await prepareContractCallDraft(postCanonicalJson, {
      authority: 'authority',
      contract_alias: 'main::test.universal',
      entrypoint: 'main',
      payload: {},
      fee_payment: authorityFeePayment(5000)
    });

    expect(response.submitted).toBe(false);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      authority: 'authority',
      contract_alias: 'main::test.universal',
      entrypoint: 'main',
      payload: {},
      fee_payment: authorityFeePayment(5000)
    });
  });

  test('prepareContractCallDraft rejects a draft bound to a different alias', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(preparedContractResponse('other::test.universal')), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );

    await expect(
      prepareContractCallDraft(postCanonicalJson, {
        authority: 'authority',
        contract_alias: 'main::test.universal',
        entrypoint: 'main',
        payload: {},
        fee_payment: authorityFeePayment(5000)
      })
    ).rejects.toThrow('receipt is not bound to the requested alias and entrypoint');
  });

  test('prepareContractCallDraft rejects a numeric dataspace id where Torii must return the alias', async () => {
    const response = preparedContractResponse();
    response.dataspace = '0';
    response.operation_receipt.dataspace = '0';
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(response), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );

    await expect(
      prepareContractCallDraft(postCanonicalJson, {
        authority: 'authority',
        contract_alias: 'main::test.universal',
        entrypoint: 'main',
        payload: {},
        fee_payment: authorityFeePayment(5000)
      })
    ).rejects.toThrow('dataspace alias does not match the requested contract');
  });

  test('prepareContractCallDraft rejects a receipt digest for a different request payload', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(preparedContractResponse('main::test.universal', { amount: 2 })), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );

    await expect(
      prepareContractCallDraft(postCanonicalJson, {
        authority: 'authority',
        contract_alias: 'main::test.universal',
        entrypoint: 'main',
        payload: { amount: 1 },
        fee_payment: authorityFeePayment(5000)
      })
    ).rejects.toThrow('not bound to the exact request payload');
  });

  test('prepareContractCallDraft accepts Torii authoritative fee quote limits', async () => {
    const quoteLimits = [
      {
        kind: { kind: 'nexus', value: null },
        asset_definition_id: 'xor#universal',
        max_amount: '0.5'
      },
      {
        kind: { kind: 'pipeline_gas', value: null },
        asset_definition_id: 'xor#universal',
        max_amount: '1500000'
      }
    ] as const;
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(preparedContractResponse('main::test.universal', {}, quoteLimits)), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );

    await expect(
      prepareContractCallDraft(postCanonicalJson, {
        authority: 'authority',
        contract_alias: 'main::test.universal',
        entrypoint: 'main',
        payload: {},
        fee_payment: authorityFeePayment(5000)
      })
    ).resolves.toMatchObject({
      operation_receipt: { fee_payment: { value: { charge_limits: quoteLimits } } }
    });
  });

  test('prepareContractCallDraft rejects noncanonical fee quotes and prequoted requests', async () => {
    const reversedQuoteLimits = [
      {
        kind: { kind: 'pipeline_gas', value: null },
        asset_definition_id: 'xor#universal',
        max_amount: '1500000'
      },
      {
        kind: { kind: 'nexus', value: null },
        asset_definition_id: 'xor#universal',
        max_amount: '0.5'
      }
    ] as const;
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify(preparedContractResponse('main::test.universal', {}, reversedQuoteLimits)),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    await expect(
      prepareContractCallDraft(postCanonicalJson, {
        authority: 'authority',
        contract_alias: 'main::test.universal',
        entrypoint: 'main',
        payload: {},
        fee_payment: authorityFeePayment(5000)
      })
    ).rejects.toThrow('unique canonical nexus/pipeline_gas order');

    await expect(
      prepareContractCallDraft(postCanonicalJson, {
        authority: 'authority',
        contract_alias: 'main::test.universal',
        entrypoint: 'main',
        payload: {},
        fee_payment: {
          payer: 'authority',
          value: {
            charge_limits: [reversedQuoteLimits[1]],
            gas_limit: 5000
          }
        }
      })
    ).rejects.toThrow('request charge_limits must be empty');
  });

  test('accepts only the current top-level pipeline status on detached submit', async () => {
    const submitted = submittedContractResponse();
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(submitted), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );
    const request = {
      authority: 'authority',
      contract_alias: 'main::test.universal',
      entrypoint: 'main',
      payload: {},
      fee_payment: authorityFeePayment(5000),
      creation_time_ms: 1,
      public_key_hex: '66'.repeat(32),
      signature_b64: Buffer.alloc(64).toString('base64')
    };

    await expect(submitContractCallDetached(postCanonicalJson, request)).resolves.toMatchObject({
      pipeline_status: submitted.pipeline_status
    });

    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          ...submitted,
          pipeline_status: { kind: 'Transaction', content: submitted.pipeline_status }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    await expect(submitContractCallDetached(postCanonicalJson, request)).rejects.toThrow(
      'unsupported fields'
    );
  });

  test('fetchDlmmPoolConfig decodes the pool_config tuple into named fields', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          dataspace: 'universal',
          contract_address: 'pool',
          code_hash_hex: '11'.repeat(32),
          abi_hash_hex: '22'.repeat(32),
          entrypoint: 'pool_config',
          result: ['xor-id', 'usdt-id', 'vault-account', '3000', '1', '0']
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json'
          }
        }
      )
    );

    await expect(fetchDlmmPoolConfig(postCanonicalJson, 'authority', 'pool::universal')).resolves.toEqual({
      baseAssetId: 'xor-id',
      quoteAssetId: 'usdt-id',
      vaultAccountId: 'vault-account',
      feePips: 3000,
      binStep: 1,
      activeBin: 0
    });
  });

  test('fetchDlmmPoolConfig rejects predecessor JSON-number return values', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          dataspace: 'universal',
          contract_address: 'pool',
          code_hash_hex: '11'.repeat(32),
          abi_hash_hex: '22'.repeat(32),
          entrypoint: 'pool_config',
          result: ['xor-id', 'usdt-id', 'vault-account', 3000, 1, 0]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await expect(
      fetchDlmmPoolConfig(postCanonicalJson, 'authority', 'pool::universal')
    ).rejects.toThrow('canonical integer string');
  });

  test('preserves exact fractional Quantity values from DLMM views', async () => {
    globalThis.fetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: true,
        dataspace: 'universal',
        contract_address: 'pool',
        code_hash_hex: '11'.repeat(32),
        abi_hash_hex: '22'.repeat(32),
        entrypoint: 'mirror_state',
        result: ['1', '2', '3000', '10', '1.25', '2.5', '3.75', '4.5', '500', '0.1', '0.2', '8', '1000.5']
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: true,
        dataspace: 'universal',
        contract_address: 'router',
        code_hash_hex: '11'.repeat(32),
        abi_hash_hex: '22'.repeat(32),
        entrypoint: 'quote_bin',
        result: '0.125'
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    const mirror = await fetchDlmmMirrorState(
      postCanonicalJson,
      'authority',
      'pool::universal'
    );
    expect(mirror).toMatchObject({
      reserveBase: '1.25',
      reserveQuote: '2.5',
      minReserveBase: '0.1',
      binLiquidityCap: '1000.5'
    });

    await expect(quoteDlmmActiveBin(
      postCanonicalJson,
      'authority',
      'router::universal',
      {
        reserveBase: mirror.reserveBase,
        reserveQuote: mirror.reserveQuote,
        amountIn: '0.5',
        feePips: mirror.feePips,
        activeBin: mirror.activeBin,
        binStep: mirror.binStep,
        inputIsBase: true,
        minReserveBase: mirror.minReserveBase,
        minReserveQuote: mirror.minReserveQuote
      }
    )).resolves.toBe('0.125');
  });

  test('viewContract rejects predecessor response fields', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          dataspace: 'universal',
          contract_address: 'pool',
          contract_id: 'predecessor-shape',
          code_hash_hex: '11'.repeat(32),
          abi_hash_hex: '22'.repeat(32),
          entrypoint: 'pool_config',
          result: []
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await expect(
      viewContract(postCanonicalJson, {
        authority: 'authority',
        contract_alias: 'pool::universal',
        entrypoint: 'pool_config',
        gas_limit: 5000
      })
    ).rejects.toThrow('unsupported: contract_id');
  });

  test('fetchContractState accepts only the selector-bound current DTO', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          contract_address: 'pool',
          contract_alias: 'pool::universal',
          prefix: 'PositionOwner',
          entries: [
            {
              path: 'PositionOwner/abc',
              found: true,
              value_json: 'i105owner'
            }
          ],
          offset: 0,
          limit: 1000
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await expect(
      fetchContractState('https://taira.sora.org', {
        contract_alias: 'pool::universal',
        prefix: 'PositionOwner',
        include_value: false,
        decode: 'json'
      })
    ).resolves.toMatchObject({ entries: [{ value_json: 'i105owner' }] });
  });

  test('fetchContractState rejects predecessor per-entry decode fields', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          contract_address: 'pool',
          contract_alias: 'pool::universal',
          prefix: 'PositionOwner',
          entries: [
            {
              path: 'PositionOwner/abc',
              found: true,
              value_json: null,
              decode_error: 'old compatibility field'
            }
          ],
          offset: 0,
          limit: 1000
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await expect(
      fetchContractState('https://taira.sora.org', {
        contract_alias: 'pool::universal',
        prefix: 'PositionOwner',
        include_value: false,
        decode: 'json'
      })
    ).rejects.toThrow('does not match the current entry DTO');
  });

  test('fetchFarmConfig decodes the farm tuple into named fields', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          dataspace: 'universal',
          contract_address: 'farm',
          code_hash_hex: '11'.repeat(32),
          abi_hash_hex: '22'.repeat(32),
          entrypoint: 'farm_config',
          result: ['lp-id', 'reward-id', 'i105treasury', '25']
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json'
          }
        }
      )
    );

    await expect(fetchFarmConfig(postCanonicalJson, 'authority', 'farm::universal')).resolves.toEqual({
      stakeAssetId: 'lp-id',
      rewardAssetId: 'reward-id',
      treasuryAccountId: 'i105treasury',
      rewardRate: '25'
    });
  });

  test('fetchCoverManagerConfig decodes the manager_config tuple into named fields', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          dataspace: 'universal',
          contract_address: 'cover',
          code_hash_hex: '11'.repeat(32),
          abi_hash_hex: '22'.repeat(32),
          entrypoint: 'manager_config',
          result: ['usdt-id', 'i105cover', 'i105oracle', '0', '3', '44', '10', '25', '12']
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json'
          }
        }
      )
    );

    await expect(fetchCoverManagerConfig(postCanonicalJson, 'authority', 'cover::universal')).resolves.toEqual({
      settlementAssetId: 'usdt-id',
      coverAccountId: 'i105cover',
      oracleAuthorityAccountId: 'i105oracle',
      withdrawalOnly: false,
      defaultRequiredObservations: '3',
      oracleStaleSlots: '12',
      observationJobId: '44',
      automationCadence: '10',
      automationBacklogCap: '25'
    });
  });
});
