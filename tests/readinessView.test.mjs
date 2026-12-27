import { describe, expect, test, vi } from 'vitest';
import { buildCanonicalJsonRequest, NetworkId } from '../scripts/iroha-node.mjs';
import { validateCurrentDeploymentRecord } from '../scripts/deployment-record.mjs';
import { probeContractArtifact, probeContractDraft, probeContractView } from '../scripts/readiness-probes.mjs';
import { currentDeploymentRecord } from './currentDeploymentFixture.mjs';

const baseUrl = 'https://torii.example';
const record = currentDeploymentRecord();
const deployment = validateCurrentDeploymentRecord(record);
const auth = {
  accountId: record.response.receipt.authority,
  networkId: NetworkId.parse(record.response.receipt.network_id),
  privateKey: Buffer.alloc(32, 7),
};
const view = {
  ok: true,
  dataspace: deployment.dataspaceAlias,
  contract_address: deployment.contractAddress,
  code_hash_hex: deployment.codeHashHex,
  abi_hash_hex: deployment.abiHashHex,
  entrypoint: 'main',
  result: '12345678901234567890.25',
};

describe('authenticated deployment liveness', () => {
  test('signs a parameterless main view for the exact deployment and network', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(Response.json(view));
    await expect(probeContractView(baseUrl, auth, deployment, { fetchImpl })).resolves.toEqual(view);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, request] = fetchImpl.mock.calls[0];
    const path = '/v1/contracts/view';
    expect(url.href).toBe(baseUrl + path);
    const body = {
      authority: auth.accountId,
      contract_address: deployment.contractAddress,
      entrypoint: 'main',
      gas_limit: 1_500_000,
    };
    const expected = await buildCanonicalJsonRequest({
      ...auth, method: 'POST', path, body,
      timestampMs: Number(request.headers['X-Iroha-Timestamp-Ms']),
      nonce: request.headers['X-Iroha-Nonce'],
    });
    expect(request).toMatchObject({ ...expected, redirect: 'error' });
  });

  test('signs the heartbeat payload in canonical key order independent of manifest order', async () => {
    const manifest = { entrypoints: [{
      name: 'heartbeat', kind: { kind: 'Kotoage' },
      params: [
        { name: 'service', type_name: 'Name' },
        { name: 'slot', type_name: 'int' },
        { name: 'health_bps', type_name: 'decimal' },
      ],
    }] };
    const fetchImpl = vi.fn().mockRejectedValue(new Error('captured draft'));
    await expect(probeContractDraft(baseUrl, auth, { ...deployment, contractKey: 'operators.registry' },
      { manifest, fetchImpl })).rejects.toThrow('captured draft');
    const [, request] = fetchImpl.mock.calls[0];
    expect(request.body).toContain('"payload":{"health_bps":"0","service":"deploy-probe","slot":"0"}');
    const expected = await buildCanonicalJsonRequest({
      ...auth, method: 'POST', path: '/v1/contracts/call', bodyText: request.body,
      timestampMs: Number(request.headers['X-Iroha-Timestamp-Ms']),
      nonce: request.headers['X-Iroha-Nonce'],
    });
    expect(request.headers).toEqual(expected.headers);
  });

  test('re-signs a read after a Torii proof throttle and stops on an execution failure', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(Response.json({
        code: 'proof_rate_limited', details: { retry_after_seconds: 1 },
      }, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ code: 'unprocessable_entity' }, { status: 422 }));
    await expect(probeContractView(baseUrl, auth, deployment, { fetchImpl })).rejects.toThrow(/422/);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const [first, second] = fetchImpl.mock.calls.map(([, init]) => init);
    expect(first.body).toEqual(second.body);
    expect(second.headers['X-Iroha-Nonce']).not.toEqual(first.headers['X-Iroha-Nonce']);
  });

  test.each([probeContractArtifact, probeContractView, probeContractDraft])(
    '%s refuses inconsistent signing identities before any request',
    async (probe) => {
      const fetchImpl = vi.fn();
      await expect(probe(baseUrl, { ...auth, privateKey: Buffer.alloc(32, 8) }, deployment, { fetchImpl }))
        .rejects.toThrow(/authority does not match/);
      await expect(probe(baseUrl, auth, { ...deployment, chainDiscriminant: 753 }, { fetchImpl }))
        .rejects.toThrow(/chain discriminant/);
      await expect(probe(baseUrl, auth, { ...deployment, genesisHashHex: 'ab'.repeat(32) }, { fetchImpl }))
        .rejects.toThrow(/different genesis block/);
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  );

  test('rejects missing, substituted, or noncanonical view evidence', async () => {
    const { result: _, ...missingResult } = view;
    for (const response of [
      missingResult,
      { ...view, submitted: false },
      { ...view, ok: false },
      { ...view, dataspace: '0' },
      { ...view, contract_address: deployment.contractAlias },
      { ...view, entrypoint: 'mirror_state' },
      { ...view, code_hash_hex: 'ab'.repeat(32) },
      { ...view, abi_hash_hex: 'ab'.repeat(32) },
      { ...view, result: null },
      { ...view, result: 1 },
      { ...view, result: '-1' },
      { ...view, result: '1.00' },
    ]) {
      await expect(probeContractView(baseUrl, auth, deployment, {
        fetchImpl: async () => Response.json(response),
      })).rejects.toThrow(/main view/);
    }
  });

  test('accepts signed integer bin IDs and rejects fractional ones', async () => {
    const pool = { ...deployment, contractKey: 'dlmm.dlmm_pool' };
    const read = (result) => probeContractView(baseUrl, auth, pool, {
      fetchImpl: async () => Response.json({ ...view, result }),
    });
    await expect(read('-17')).resolves.toMatchObject({ result: '-17' });
    await expect(read('1.5')).rejects.toThrow(/numeric result/);
  });
});
