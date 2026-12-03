import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  isPipelineStatusComplete,
  toriiClient,
  waitForAccountTransactionCommit,
  waitForPipelineTransactionStatus
} from '@/services/torii';

const originalFetch = globalThis.fetch;
const MISSING_VAULT_ERROR_HEX =
  '4e525430000060c93657c10f350760c93657c10f35070074000000000000001a23f9aa1cd7a2f400030000006800000000000000010000005c0000000000000054000000000000006d697373696e6720636f6e7472616374207061796c6f6164206669656c6420607661756c746020666f7220656e747279706f696e7420606465706f7369745f616e645f6d696e745f776974685f61737365747360';

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('pipeline status helpers', () => {
  test('fetchApiVersions falls back to Iroha version headers when the endpoint returns norito', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('NRT0...', {
        status: 200,
        headers: {
          'Content-Type': 'application/x-norito',
          'x-iroha-api-version': '1.1',
          'x-iroha-api-supported': '1.0, 1.1'
        }
      })
    );

    await expect(toriiClient.fetchApiVersions('https://taira.sora.org')).resolves.toEqual({
      current_version: '1.1',
      default_version: '1.1',
      supported_versions: ['1.0', '1.1']
    });
  });

  test('fetchContractInstances surfaces decoded norito error bodies', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(Uint8Array.from(Buffer.from(MISSING_VAULT_ERROR_HEX, 'hex')), {
        status: 400,
        statusText: 'Bad Request',
        headers: {
          'Content-Type': 'application/x-norito'
        }
      })
    );

    await expect(
      toriiClient.fetchContractInstances('https://taira.sora.org', 'universal')
    ).rejects.toThrow(
      '400 Bad Request: missing contract payload field `vault` for entrypoint `deposit_and_mint_with_assets`'
    );
  });

  test('fetchGovernanceContractBinding reads one deployed contract binding by address', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          found: true,
          contract_address: 'tairac1sale',
          dataspace: 'universal',
          code_hash_hex: 'abc123'
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        }
      )
    );
    globalThis.fetch = fetchMock;

    await expect(
      toriiClient.fetchGovernanceContractBinding('https://taira.sora.org', 'tairac1sale')
    ).resolves.toEqual({
      found: true,
      contract_address: 'tairac1sale',
      dataspace: 'universal',
      code_hash_hex: 'abc123'
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://taira.sora.org/v1/gov/contracts/tairac1sale',
      expect.objectContaining({
        headers: { Accept: 'application/json' }
      })
    );
  });

  test('fetchGovernanceContractBinding treats a missing binding as not found', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));

    await expect(
      toriiClient.fetchGovernanceContractBinding('https://taira.sora.org', 'tairac1missing')
    ).resolves.toEqual({
      found: false,
      contract_address: 'tairac1missing'
    });
  });

  test('resolveContractAlias posts the on-chain contract alias target', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          contract_alias: 'sale_factory::launchpad.universal',
          contract_address: 'tairac1sale',
          dataspace: 'universal'
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        }
      )
    );
    globalThis.fetch = fetchMock;

    await expect(
      toriiClient.resolveContractAlias('https://taira.sora.org', 'sale_factory::launchpad.universal')
    ).resolves.toEqual({
      contract_alias: 'sale_factory::launchpad.universal',
      contract_address: 'tairac1sale',
      dataspace: 'universal'
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://taira.sora.org/v1/contracts/aliases/resolve',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ contract_alias: 'sale_factory::launchpad.universal' })
      })
    );
  });

  test('fetchAccountAssets normalizes live Taira asset rows', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          items: [
            {
              account_id: 'alice#wonderland',
              asset: '7Dsw1EgqCsPmv9HpEztf26xEL2qo',
              asset_alias: 'usdt#soraswap.universal',
              asset_name: 'usdt',
              quantity: '996300',
              scope: 'global'
            },
            {
              account_id: 'alice#wonderland',
              asset_definition_id: '5N3DQmQr8sx9bKRU87WVkqQR6D2j',
              quantity: '1000000'
            },
            {
              account_id: 'alice#wonderland',
              asset_name: 'broken'
            }
          ],
          total: 3
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        }
      )
    );
    globalThis.fetch = fetchMock;

    await expect(toriiClient.fetchAccountAssets('https://taira.sora.org', 'alice#wonderland')).resolves.toEqual({
      items: [
        {
          account_id: 'alice#wonderland',
          asset_id: '7Dsw1EgqCsPmv9HpEztf26xEL2qo',
          asset_alias: 'usdt#soraswap.universal',
          asset_name: 'usdt',
          quantity: '996300',
          scope: 'global'
        },
        {
          account_id: 'alice#wonderland',
          asset_id: '5N3DQmQr8sx9bKRU87WVkqQR6D2j',
          quantity: '1000000'
        }
      ],
      total: 3
    });
  });

  test('isPipelineStatusComplete respects Applied and optional Committed', () => {
    expect(isPipelineStatusComplete('Applied')).toBe(true);
    expect(isPipelineStatusComplete('Rejected')).toBe(true);
    expect(isPipelineStatusComplete('Committed')).toBe(false);
    expect(isPipelineStatusComplete('Committed', true)).toBe(true);
  });

  test('waitForPipelineTransactionStatus polls until a terminal status is returned', async () => {
    const queued = {
      kind: 'Transaction',
      content: {
        hash: 'abcd',
        status: {
          kind: 'Queued',
          content: null
        },
        scope: 'auto',
        resolved_from: 'queue'
      }
    };
    const applied = {
      kind: 'Transaction',
      content: {
        hash: 'abcd',
        status: {
          kind: 'Applied',
          block_height: 42,
          content: null
        },
        scope: 'auto',
        resolved_from: 'state'
      }
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify(queued), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(applied), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      );

    globalThis.fetch = fetchMock;

    const result = await waitForPipelineTransactionStatus('https://taira.sora.org', 'abcd', {
      maxAttempts: 3,
      baseDelayMs: 0,
      maxDelayMs: 0
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result).toEqual({
      status: applied,
      completed: true,
      attempts: 3
    });
  });

  test('waitForAccountTransactionCommit polls account history until a new committed transaction is returned', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: [],
            total: 0
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: [
              {
                authority: 'alice#wonderland',
                entrypoint_hash: 'a'.repeat(64),
                result_ok: true,
                timestamp_ms: 950
              },
              {
                authority: 'alice#wonderland',
                entrypoint_hash: 'b'.repeat(64),
                result_ok: true,
                timestamp_ms: 1100
              }
            ],
            total: 2
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          }
        )
      );

    globalThis.fetch = fetchMock;

    const result = await waitForAccountTransactionCommit('https://taira.sora.org', 'alice#wonderland', {
      afterTimestampMs: 1000,
      timestampToleranceMs: 0,
      maxAttempts: 3,
      baseDelayMs: 0,
      maxDelayMs: 0
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://taira.sora.org/v1/accounts/alice%23wonderland/transactions?limit=50',
      expect.objectContaining({
        headers: expect.objectContaining({ Accept: 'application/json' })
      })
    );
    expect(result).toEqual({
      status: {
        kind: 'Transaction',
        content: {
          hash: 'b'.repeat(64),
          status: {
            kind: 'Committed',
            content: null
          },
          scope: 'global',
          resolved_from: 'accounts/transactions'
        }
      },
      completed: true,
      attempts: 2
    });
  });

  test('waitForAccountTransactionCommit reports rejected committed account transactions', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          items: [
            {
              authority: 'alice#wonderland',
              entrypoint_hash: 'c'.repeat(64),
              result_ok: false,
              timestamp_ms: 1100
            }
          ],
          total: 1
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        }
      )
    );

    globalThis.fetch = fetchMock;

    const result = await waitForAccountTransactionCommit('https://taira.sora.org', 'alice#wonderland', {
      afterTimestampMs: 1000,
      timestampToleranceMs: 0,
      maxAttempts: 3,
      baseDelayMs: 0,
      maxDelayMs: 0
    });

    expect(result).toEqual({
      status: {
        kind: 'Transaction',
        content: {
          hash: 'c'.repeat(64),
          status: {
            kind: 'Rejected',
            content: 'Committed account transaction result is not ok'
          },
          scope: 'global',
          resolved_from: 'accounts/transactions'
        }
      },
      completed: true,
      attempts: 1
    });
  });
});
