import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  classifyPipelineStatus,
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
const NATIVE_AMX_EMPTY_MANIFEST_ROOT =
  'hash:45A5D35A09D284480FBA74A402D7F303B82DA0C153FC1E1083AEFC822ED07C2D#7C0F';
const FINALITY_VALIDATORS = [1, 2, 3, 4].map(
  (seed) => `ea0130${seed.toString(16).toUpperCase().padStart(2, '0').repeat(48)}`
);

const currentExecutionCommitment = () => ({
  parent_state_root: IROHA_HASH,
  post_state_root: IROHA_HASH,
  ordinary_writes_root: IROHA_HASH,
  topup_anchor_root: null,
  topup_anchor_count: 0,
  native_amx_application_manifest_version: 1,
  native_amx_application_manifest_root: NATIVE_AMX_EMPTY_MANIFEST_ROOT,
  native_amx_application_manifest_count: 0,
  lane_finality_manifest: null,
  merge_carrier: null,
  executed_block_wire_len: 1024,
  executed_block_wire_hash: IROHA_HASH
});

const currentFinalitySubject = () => ({
  parent_block_hash: IROHA_HASH,
  block_hash: IROHA_HASH,
  payload_hash: IROHA_HASH
});

const currentCommitQc = (height: number) => ({
  round: { context_id: [IROHA_HASH], height, view: 0 },
  proposal_round: { context_id: [IROHA_HASH], height, view: 0 },
  phase: { phase: 'commit', details: null },
  subject: currentFinalitySubject(),
  execution_commitment: currentExecutionCommitment(),
  signers: [0, 1, 2],
  aggregate_signature: Array(96).fill(0x53)
});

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
    npos_effects_hash: null,
    sccp_commitment_root: null,
    creation_time_ms: 42,
    view_change_index: 0,
    confidential_features: null,
    execution_context_hash: null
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
      next_epoch_snapshot: null,
      mode: { mode: 'npos', details: null },
      parent_commit_qc: currentCommitQc(7),
      snapshot_bootstrap: null,
      roster: FINALITY_VALIDATORS.map((validator) => ({ validator, power: 1 })),
      quorum: { min_signers: 3, total_power: 4 },
      nexus_amx_context_hash: IROHA_HASH,
      execution_policy_hash: IROHA_HASH,
      da_layout: {
        encoding: { encoding: 'reed_solomon16', details: null },
        chunk_size_bytes: 1024,
        data_shards: 1,
        parity_shards: 1,
        max_payload_size_bytes: 4096,
        max_chunk_count: 8
      },
      leader_seed: Array(32).fill(0x42)
    },
    subject: currentFinalitySubject(),
    block_hash: IROHA_HASH,
    commit_qc: currentCommitQc(8),
    validator_set_pops: [1, 2, 3, 4].map((seed) => Array(96).fill(seed))
  }
});

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('pipeline status helpers', () => {
  test('derives the only Connect NetworkId from the selected Torii genesis block', async () => {
    vi.spyOn(Date, 'now').mockReturnValueOnce(100).mockReturnValueOnce(117);
    globalThis.fetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Healthy', { status: 200 }))
      .mockResolvedValueOnce(new Response('Ready', { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            height: 1,
            hash: 'd78dd3be4dcd8150ca50b9fa0184a77e16c1042e2e4ce60bdd588c42a49e6c43'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    await expect(toriiClient.probeEndpoint('https://taira.sora.org')).resolves.toEqual({
      healthy: true,
      ready: true,
      latencyMs: 17,
      genesisHashHex: 'd78dd3be4dcd8150ca50b9fa0184a77e16c1042e2e4ce60bdd588c42a49e6c43',
      networkId:
        'hash:D78DD3BE4DCD8150CA50B9FA0184A77E16C1042E2E4CE60BDD588C42A49E6C43#1014'
    });
    expect(globalThis.fetch).toHaveBeenNthCalledWith(1, 'https://taira.sora.org/health', {
      headers: { Accept: 'text/plain' }
    });
    expect(globalThis.fetch).toHaveBeenNthCalledWith(2, 'https://taira.sora.org/readyz', {
      headers: { Accept: 'text/plain' }
    });
    expect(globalThis.fetch).toHaveBeenNthCalledWith(
      3,
      'https://taira.sora.org/v1/explorer/blocks/1',
      { headers: { Accept: 'application/json' } }
    );
  });

  test('rejects a non-canonical readiness response', async () => {
    globalThis.fetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Healthy', { status: 200 }))
      .mockResolvedValueOnce(new Response('ready', { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            height: 1,
            hash: 'd78dd3be4dcd8150ca50b9fa0184a77e16c1042e2e4ce60bdd588c42a49e6c43'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    await expect(toriiClient.probeEndpoint('https://taira.sora.org')).rejects.toThrow(
      '/readyz returned "ready" instead of "Ready"'
    );
  });

  test('isPipelineStatusComplete respects Applied and optional Committed', () => {
    expect(isPipelineStatusComplete('Applied')).toBe(true);
    expect(isPipelineStatusComplete('Rejected')).toBe(true);
    expect(isPipelineStatusComplete('Committed')).toBe(false);
    expect(isPipelineStatusComplete('Committed', true)).toBe(true);
    expect(classifyPipelineStatus('Queued')).toBe('pending');
    expect(classifyPipelineStatus('Applied')).toBe('succeeded');
    expect(classifyPipelineStatus('Rejected')).toBe('failed');
    expect(classifyPipelineStatus('Expired')).toBe('failed');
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
        asset: '6TEAJqbb8oEPmLncoNiMRbLEK6tw',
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

  test('requires the exact current proposal round and CommitQC bindings', () => {
    const missingProposalRound = currentFinalityProof();
    delete (missingProposalRound.finality_artifact.commit_qc as unknown as Record<string, unknown>)
      .proposal_round;
    expect(() => normalizeBridgeFinalityProof(missingProposalRound, 8)).toThrow(
      'missing fields: proposal_round'
    );

    const splitProposalRound = currentFinalityProof();
    splitProposalRound.finality_artifact.commit_qc.proposal_round.view = 1;
    expect(() => normalizeBridgeFinalityProof(splitProposalRound, 8)).toThrow(
      'proposal_round must exactly equal round'
    );

    const wrongSubject = currentFinalityProof();
    wrongSubject.finality_artifact.commit_qc.subject.payload_hash = NATIVE_AMX_EMPTY_MANIFEST_ROOT;
    expect(() => normalizeBridgeFinalityProof(wrongSubject, 8)).toThrow(
      'subject must exactly match the finality artifact subject'
    );
  });

  test('rejects non-current roster, quorum, mode, and data-availability shapes', () => {
    const predecessorRoster = currentFinalityProof();
    Object.assign(predecessorRoster.finality_artifact.height_context.roster[0], {
      id: 'validator'
    });
    expect(() => normalizeBridgeFinalityProof(predecessorRoster, 8)).toThrow(
      'unsupported fields: id'
    );

    const wrongQuorum = currentFinalityProof();
    wrongQuorum.finality_artifact.height_context.quorum.min_signers = 2;
    expect(() => normalizeBridgeFinalityProof(wrongQuorum, 8)).toThrow(
      'exact 2f+1 equal-vote quorum'
    );

    const predecessorEncoding = currentFinalityProof();
    predecessorEncoding.finality_artifact.height_context.da_layout.encoding.encoding = 'plain';
    expect(() => normalizeBridgeFinalityProof(predecessorEncoding, 8)).toThrow(
      'current reed_solomon16 adjacent tag'
    );

    const nonCanonicalMode = currentFinalityProof();
    nonCanonicalMode.finality_artifact.height_context.mode.mode = 'Npos';
    expect(() => normalizeBridgeFinalityProof(nonCanonicalMode, 8)).toThrow(
      'current adjacent-tag consensus mode'
    );
  });

  test('requires exact quorum signer and 96-byte BLS proof projections', () => {
    const tooFewSigners = currentFinalityProof();
    tooFewSigners.finality_artifact.commit_qc.signers.pop();
    expect(() => normalizeBridgeFinalityProof(tooFewSigners, 8)).toThrow(
      'signers must contain the exact current quorum'
    );

    const shortAggregate = currentFinalityProof();
    shortAggregate.finality_artifact.commit_qc.aggregate_signature.pop();
    expect(() => normalizeBridgeFinalityProof(shortAggregate, 8)).toThrow(
      'aggregate_signature must contain exactly 96 bytes'
    );

    const shortPop = currentFinalityProof();
    shortPop.finality_artifact.validator_set_pops[0].pop();
    expect(() => normalizeBridgeFinalityProof(shortPop, 8)).toThrow(
      'validator_set_pops[0] must contain exactly 96 bytes'
    );

    const missingPop = currentFinalityProof();
    missingPop.finality_artifact.validator_set_pops.pop();
    expect(() => normalizeBridgeFinalityProof(missingPop, 8)).toThrow(
      'validator proofs must align with the frozen roster'
    );
  });

  test('validates the exact current execution commitment projection', () => {
    const missingMergeCarrier = currentFinalityProof();
    delete (missingMergeCarrier.finality_artifact.commit_qc.execution_commitment as unknown as Record<string, unknown>)
      .merge_carrier;
    expect(() => normalizeBridgeFinalityProof(missingMergeCarrier, 8)).toThrow(
      'exact current DTO'
    );

    const wrongEmptyManifestRoot = currentFinalityProof();
    wrongEmptyManifestRoot.finality_artifact.commit_qc.execution_commitment
      .native_amx_application_manifest_root = IROHA_HASH;
    expect(() => normalizeBridgeFinalityProof(wrongEmptyManifestRoot, 8)).toThrow(
      'canonical empty root'
    );

    const unboundTopup = currentFinalityProof();
    Object.assign(unboundTopup.finality_artifact.commit_qc.execution_commitment, {
      topup_anchor_root: IROHA_HASH
    });
    expect(() => normalizeBridgeFinalityProof(unboundTopup, 8)).toThrow(
      'non-null exactly when its bounded count is non-zero'
    );

    const missingLaneManifest = currentFinalityProof();
    delete (missingLaneManifest.finality_artifact.commit_qc.execution_commitment as unknown as Record<string, unknown>)
      .lane_finality_manifest;
    expect(() => normalizeBridgeFinalityProof(missingLaneManifest, 8)).toThrow(
      'exact current DTO'
    );

    const oversizedWire = currentFinalityProof();
    oversizedWire.finality_artifact.commit_qc.execution_commitment.executed_block_wire_len =
      256 * 1024 * 1024 + 1;
    expect(() => normalizeBridgeFinalityProof(oversizedWire, 8)).toThrow(
      'exceeds the current 256 MiB bound'
    );
  });

  test('accepts and bounds the current non-null lane finality manifest', () => {
    const proof = currentFinalityProof();
    Object.assign(proof.finality_artifact.commit_qc.execution_commitment, {
      lane_finality_manifest: { root: IROHA_HASH, leaf_count: 1 }
    });
    expect(normalizeBridgeFinalityProof(proof, 8)).toMatchObject({
      finality_artifact: {
        commit_qc: {
          execution_commitment: {
            lane_finality_manifest: { root: IROHA_HASH, leaf_count: 1 }
          }
        }
      }
    });

    const emptyManifest = currentFinalityProof();
    Object.assign(emptyManifest.finality_artifact.commit_qc.execution_commitment, {
      lane_finality_manifest: { root: IROHA_HASH, leaf_count: 0 }
    });
    expect(() => normalizeBridgeFinalityProof(emptyManifest, 8)).toThrow(
      'must be a positive safe integer'
    );

    const oversizedManifest = currentFinalityProof();
    Object.assign(oversizedManifest.finality_artifact.commit_qc.execution_commitment, {
      lane_finality_manifest: { root: IROHA_HASH, leaf_count: 1025 }
    });
    expect(() => normalizeBridgeFinalityProof(oversizedManifest, 8)).toThrow(
      'exceeds the current lane bound'
    );
  });

  test('accepts only exact genesis and snapshot-bootstrap predecessor semantics', () => {
    const genesis = currentFinalityProof();
    Object.assign(genesis.block_header, { height: 1, prev_block_hash: null });
    Object.assign(genesis.finality_artifact, { height: 1 });
    Object.assign(genesis.finality_artifact.height_context, {
      height: 1,
      parent_commit_qc: null,
      snapshot_bootstrap: null
    });
    Object.assign(genesis.finality_artifact.subject, { parent_block_hash: null });
    Object.assign(genesis.finality_artifact.commit_qc.round, { height: 1 });
    Object.assign(genesis.finality_artifact.commit_qc.proposal_round, { height: 1 });
    Object.assign(genesis.finality_artifact.commit_qc.subject, { parent_block_hash: null });
    expect(normalizeBridgeFinalityProof(genesis, 1)).toMatchObject({
      block_header: { height: 1, prev_block_hash: null },
      finality_artifact: {
        height_context: { parent_commit_qc: null, snapshot_bootstrap: null },
        subject: { parent_block_hash: null }
      }
    });

    const snapshot = currentFinalityProof();
    Object.assign(snapshot.finality_artifact.height_context, {
      parent_commit_qc: null,
      snapshot_bootstrap: {
        snapshot_height: 7,
        snapshot_block_hash: IROHA_HASH,
        snapshot_block_creation_time_ms: 41,
        snapshot_state_hash: IROHA_HASH
      }
    });
    expect(normalizeBridgeFinalityProof(snapshot, 8)).toMatchObject({
      finality_artifact: {
        height_context: {
          parent_commit_qc: null,
          snapshot_bootstrap: { snapshot_height: 7, snapshot_block_hash: IROHA_HASH }
        }
      }
    });

    const mismatchedSnapshot = currentFinalityProof();
    Object.assign(mismatchedSnapshot.finality_artifact.height_context, {
      parent_commit_qc: null,
      snapshot_bootstrap: {
        snapshot_height: 7,
        snapshot_block_hash: NATIVE_AMX_EMPTY_MANIFEST_ROOT,
        snapshot_block_creation_time_ms: 41,
        snapshot_state_hash: IROHA_HASH
      }
    });
    expect(() => normalizeBridgeFinalityProof(mismatchedSnapshot, 8)).toThrow(
      'not bound to its exact authenticated predecessor'
    );
  });

  test('requires every current nullable finality slot and rejects retired fields', () => {
    const predecessorProof = currentFinalityProof();
    Object.assign(predecessorProof.block_header, { prev_roster_evidence_hash: null });
    expect(() => normalizeBridgeFinalityProof(predecessorProof, 8)).toThrow(
      'unsupported fields: prev_roster_evidence_hash'
    );

    for (const field of ['npos_effects_hash', 'execution_context_hash'] as const) {
      const headerProof = currentFinalityProof();
      delete (headerProof.block_header as unknown as Record<string, unknown>)[field];
      expect(() => normalizeBridgeFinalityProof(headerProof, 8)).toThrow(`missing fields: ${field}`);
    }

    for (const field of ['next_epoch_snapshot', 'parent_commit_qc', 'snapshot_bootstrap'] as const) {
      const contextProof = currentFinalityProof();
      delete (contextProof.finality_artifact.height_context as unknown as Record<string, unknown>)[field];
      expect(() => normalizeBridgeFinalityProof(contextProof, 8)).toThrow(`missing fields: ${field}`);
    }

    const missingParent = currentFinalityProof();
    delete (missingParent.finality_artifact.subject as unknown as Record<string, unknown>)
      .parent_block_hash;
    expect(() => normalizeBridgeFinalityProof(missingParent, 8)).toThrow(
      'missing fields: parent_block_hash'
    );

    const wrongParent = currentFinalityProof();
    wrongParent.finality_artifact.subject.parent_block_hash = NATIVE_AMX_EMPTY_MANIFEST_ROOT;
    expect(() => normalizeBridgeFinalityProof(wrongParent, 8)).toThrow(
      'not bound to its exact authenticated predecessor'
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

  test('accepts every current pipeline status scope', () => {
    expect(
      normalizePipelineTransactionStatus({
        hash: TRANSACTION_HASH,
        status: { kind: 'Applied', block_height: 42 },
        scope: 'auto',
        resolved_from: 'state'
      })
    ).toMatchObject({ scope: 'auto' });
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
      outcome: 'succeeded',
      attempts: 3
    });
  });

  test.each(['Rejected', 'Expired'] as const)(
    'reports %s as a failed terminal outcome',
    async (kind) => {
      const failed = {
        hash: TRANSACTION_HASH,
        status: { kind },
        scope: 'global',
        resolved_from: 'state'
      };
      globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify(failed), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      );

      await expect(
        waitForPipelineTransactionStatus('https://taira.sora.org', TRANSACTION_HASH, {
          maxAttempts: 1
        })
      ).resolves.toEqual({
        status: failed,
        outcome: 'failed',
        attempts: 1
      });
    }
  );

  test('rejects a status response for a different transaction hash', async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          hash: 'cd'.repeat(32),
          status: { kind: 'Queued' },
          scope: 'global',
          resolved_from: 'queue'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await expect(
      toriiClient.fetchPipelineTransactionStatus(
        'https://taira.sora.org',
        TRANSACTION_HASH
      )
    ).rejects.toThrow('does not match');
  });

  test('cancels pipeline polling before issuing another request', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchMock = vi.fn<typeof fetch>();
    globalThis.fetch = fetchMock;

    await expect(
      waitForPipelineTransactionStatus('https://taira.sora.org', TRANSACTION_HASH, {
        signal: controller.signal
      })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
