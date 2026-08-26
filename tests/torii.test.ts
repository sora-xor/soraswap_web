import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  isPipelineStatusComplete,
  normalizeAccountAssetPage,
  normalizeAccountTransactionPage,
  normalizeBridgeFinalityBundle,
  normalizeBridgeFinalityProof,
  normalizeExplorerMetrics,
  normalizePipelineTransactionStatus,
  toriiClient,
  waitForPipelineTransactionStatus
} from '@/services/torii';

const TRANSACTION_HASH = 'ab'.repeat(32);
const IROHA_HASH =
  'hash:82531CE8EAE8BFF6BEECA4698BFD13A3BC8BEC5F0EE0D23D428C97FC17AB0F3B#3E94';

const currentFinalityProof = () => ({
  version: 2,
  block_header: {
    height: 8,
    prev_block_hash: IROHA_HASH,
    merkle_root: null,
    result_merkle_root: null,
    da_proof_policies_hash: null,
    da_commitments_hash: null,
    da_pin_intents_hash: null,
    sccp_commitment_root: null,
    creation_time_ms: 42,
    view_change_index: 0,
    confidential_features: null
  },
  finality_artifact: {
    format_version: 4,
    protocol_version: 4,
    height: 8,
    height_context: {
      network_id: IROHA_HASH,
      protocol_version: 4,
      height: 8,
      epoch: 0,
      epoch_end_height: 100,
      mode: { mode: 'npos', details: null },
      roster: [{ id: 'validator' }],
      quorum: {},
      nexus_amx_context_hash: IROHA_HASH,
      execution_policy_hash: IROHA_HASH,
      da_layout: {},
      leader_seed: Array(32).fill(0)
    },
    subject: {
      block_hash: IROHA_HASH,
      parent_block_hash: IROHA_HASH,
      payload_hash: IROHA_HASH
    },
    block_hash: IROHA_HASH,
    commit_qc: {
      round: { context_id: [IROHA_HASH], height: 8, view: 0 },
      phase: { phase: 'commit', details: null },
      subject: {},
      execution_commitment: {},
      signers: [0],
      aggregate_signature: [1]
    },
    validator_set_pops: [[1]]
  }
});

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('pipeline status helpers', () => {
  test('fetchApiVersion reads the singular text endpoint', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('2.0.0', {
        status: 200,
        headers: { 'Content-Type': 'text/plain' }
      })
    );

    await expect(toriiClient.fetchApiVersion('https://taira.sora.org')).resolves.toEqual({
      version: '2.0.0'
    });
    expect(globalThis.fetch).toHaveBeenCalledWith('https://taira.sora.org/v1/api/version', {
      headers: { Accept: 'text/plain' }
    });
  });

  test('discovers current registry targets through alias-scoped contract state', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(input.toString());
      const contractAlias = url.searchParams.get('contract_alias');
      return new Response(
        JSON.stringify({
          contract_alias: contractAlias,
          contract_address: `sorac-${contractAlias}`,
          path: 'Config',
          entries: [{ path: 'Config', found: true }],
          offset: 0,
          limit: 1
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    globalThis.fetch = fetchMock;

    const result = await toriiClient.fetchContractInstances(
      'https://taira.sora.org',
      'universal',
      '0'
    );

    expect(result.total).toBeGreaterThan(0);
    expect(result.dataspaceAlias).toBe('universal');
    expect(result.dataspaceId).toBe('0');
    expect(result.instances[0]?.contract_alias).toContain('::');
    expect(fetchMock.mock.calls.every(([input]) => new URL(input.toString()).pathname === '/v1/contracts/state')).toBe(true);
  });

  test('rejects a runtime dataspace id that differs from the generated registry', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    globalThis.fetch = fetchMock;

    await expect(
      toriiClient.fetchContractInstances('https://taira.sora.org', 'universal', '7')
    ).rejects.toThrow('registry targets dataspace universal (0)');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('isPipelineStatusComplete respects Applied and optional Committed', () => {
    expect(isPipelineStatusComplete('Applied')).toBe(true);
    expect(isPipelineStatusComplete('Rejected')).toBe(true);
    expect(isPipelineStatusComplete('Committed')).toBe(false);
    expect(isPipelineStatusComplete('Committed', true)).toBe(true);
  });

  test('normalizes the exact current explorer metrics payload', () => {
    expect(
      normalizeExplorerMetrics({
        peers: 4,
        domains: 2,
        accounts: 12,
        assets: 8,
        transactions_accepted: 91,
        transactions_rejected: 3,
        block: 44,
        block_created_at: '2026-08-23T12:00:00Z',
        finalized_block: 43,
        avg_commit_time: { ms: 250 },
        avg_block_time: null
      })
    ).toEqual({
      peers: 4,
      domains: 2,
      accounts: 12,
      assets: 8,
      transactionsAccepted: 91,
      transactionsRejected: 3,
      blockHeight: 44,
      blockCreatedAt: '2026-08-23T12:00:00Z',
      finalizedBlockHeight: 43,
      averageCommitTimeMs: 250,
      averageBlockTimeMs: null
    });
  });

  test('normalizes only the current bounded account page DTOs', () => {
    expect(normalizeAccountAssetPage({
      items: [{
        asset: 'xor#universal##i105owner',
        account_id: 'i105owner',
        scope: 'global',
        asset_name: 'xor',
        asset_alias: 'xor#universal',
        quantity: '74.7664',
        primary_alias: null,
        primary_alias_name: null,
        primary_alias_dataspace: null,
        primary_alias_domain: null,
        has_primary_alias: false
      }],
      has_more: false,
      count_mode: 'bounded'
    })).toMatchObject({ items: [{ quantity: '74.7664' }] });

    expect(normalizeAccountTransactionPage({
      items: [{
        authority: 'i105owner',
        entrypoint_hash: 'ab'.repeat(32),
        result_ok: true,
        timestamp_ms: 42
      }],
      has_more: false,
      count_mode: 'bounded'
    })).toMatchObject({ items: [{ result_ok: true }] });
  });

  test('rejects predecessor exact-count account pages', () => {
    expect(() => normalizeAccountAssetPage({ items: [], total: 0 })).toThrow(
      'unsupported fields'
    );
    expect(() => normalizeAccountTransactionPage({ items: [], total: 0 })).toThrow(
      'unsupported fields'
    );
  });

  test('normalizes current v2 finality proofs and typed bundle context ids', () => {
    const proof = currentFinalityProof();
    expect(normalizeBridgeFinalityProof(proof, 8)).toMatchObject({
      version: 2,
      block_header: { height: 8 },
      finality_artifact: { format_version: 4, protocol_version: 4, height: 8 }
    });
    expect(normalizeBridgeFinalityBundle({
      commitment: {
        network_id: IROHA_HASH,
        height_context_id: [IROHA_HASH],
        block_height: 8,
        block_hash: IROHA_HASH
      },
      finality_proof: proof
    }, 8)).toMatchObject({ commitment: { height_context_id: [IROHA_HASH] } });
  });

  test('rejects predecessor finality fields and scalar context ids', () => {
    const predecessorProof = currentFinalityProof();
    Object.assign(predecessorProof.block_header, { prev_roster_evidence_hash: null });
    expect(() => normalizeBridgeFinalityProof(predecessorProof, 8)).toThrow(
      'exact current DTO'
    );

    const proof = currentFinalityProof();
    expect(() => normalizeBridgeFinalityBundle({
      commitment: {
        network_id: IROHA_HASH,
        height_context_id: IROHA_HASH,
        block_height: 8,
        block_hash: IROHA_HASH
      },
      finality_proof: proof
    }, 8)).toThrow('one-element typed hash tuple');
  });

  test('rejects the retired Transaction/content pipeline envelope', () => {
    expect(() =>
      normalizePipelineTransactionStatus({
        kind: 'Transaction',
        content: {
          hash: TRANSACTION_HASH,
          status: { kind: 'Applied', content: null },
          scope: 'global',
          resolved_from: 'state'
        }
      })
    ).toThrow('unsupported fields');
  });

  test('rejects the retired auto pipeline scope', () => {
    expect(() =>
      normalizePipelineTransactionStatus({
        hash: TRANSACTION_HASH,
        status: { kind: 'Applied', block_height: 42 },
        scope: 'auto',
        resolved_from: 'state'
      })
    ).toThrow('scope is unsupported');
  });

  test('waitForPipelineTransactionStatus polls until a terminal status is returned', async () => {
    const queued = {
      hash: TRANSACTION_HASH,
      status: { kind: 'Queued' },
      scope: 'global',
      resolved_from: 'queue'
    };
    const applied = {
      hash: TRANSACTION_HASH,
      status: { kind: 'Applied', block_height: 42 },
      scope: 'global',
      resolved_from: 'state'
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

    const result = await waitForPipelineTransactionStatus('https://taira.sora.org', TRANSACTION_HASH, {
      maxAttempts: 3,
      baseDelayMs: 0,
      maxDelayMs: 0
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls.every(([input]) => new URL(input.toString()).searchParams.get('scope') === 'global')).toBe(true);
    expect(result).toEqual({
      status: applied,
      completed: true,
      attempts: 3
    });
  });
});
