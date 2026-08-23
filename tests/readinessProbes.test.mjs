import { blake2b } from '@noble/hashes/blake2b';
import { blake3 } from '@noble/hashes/blake3';
import { describe, expect, test } from 'vitest';
import {
  REQUIRED_PUBLIC_ROUTES,
  assertDeploymentNetworkBinding,
  probeConnectSession,
  probeContractArtifact,
  probeContractDraft,
  probeToriiPublicSurface,
} from '../scripts/readiness-probes.mjs';

const BASE_URL = 'https://torii.example';
const GENESIS_HASH = 'd78dd3be4dcd8150ca50b9fa0184a77e16c1042e2e4ce60bdd588c42a49e6c43';

const jsonResponse = (value, status = 200) => new Response(JSON.stringify(value), {
  status,
  headers: { 'Content-Type': 'application/json' },
});

const openApiDocument = () => ({
  paths: Object.fromEntries(
    REQUIRED_PUBLIC_ROUTES.map(([route, method]) => [route, { [method]: {} }])
  ),
});

describe('readiness probes', () => {
  test('uses only the current public discovery routes and derives the exact live NetworkId', async () => {
    const calls = [];
    const fetchImpl = async (input) => {
      const url = new URL(input);
      calls.push(url.pathname);
      if (url.pathname === '/health') return new Response('Healthy');
      if (url.pathname === '/readyz') return new Response('Ready');
      if (url.pathname === '/v1/api/version') return new Response('1');
      if (url.pathname === '/openapi.json') return jsonResponse(openApiDocument());
      if (url.pathname === '/v1/explorer/blocks/1') {
        return jsonResponse({ height: 1, hash: GENESIS_HASH });
      }
      return new Response('missing', { status: 404 });
    };

    const result = await probeToriiPublicSurface(BASE_URL, { fetchImpl });
    expect(result).toMatchObject({
      health: 'Healthy',
      readiness: 'Ready',
      apiVersion: '1',
      genesisBlockHash: GENESIS_HASH,
      networkIdLiteral: 'hash:D78DD3BE4DCD8150CA50B9FA0184A77E16C1042E2E4CE60BDD588C42A49E6C43#1014',
    });
    expect(calls).not.toContain('/v1/api/versions');
    expect(calls).not.toContain('/v1/connect/status');
    expect(calls).not.toContain('/v1/node/capabilities');
    expect(calls.some((route) => route.startsWith('/v1/contracts/instances'))).toBe(false);
  });

  test('rejects deployment records from a different genesis block', () => {
    expect(() => assertDeploymentNetworkBinding([
      {
        contractKey: 'dlmm.dlmm_router',
        genesisHashHex: '1'.repeat(64),
      },
    ], GENESIS_HASH)).toThrow(/different genesis block/u);
    expect(() => assertDeploymentNetworkBinding([
      {
        contractKey: 'dlmm.dlmm_router',
        genesisHashHex: GENESIS_HASH,
      },
    ], GENESIS_HASH)).not.toThrow();
  });

  test('proves Connect with a canonical create/delete handshake', async () => {
    const networkId = (await probeToriiPublicSurface(BASE_URL, {
      fetchImpl: async (input) => {
        const pathname = new URL(input).pathname;
        if (pathname === '/health') return new Response('Healthy');
        if (pathname === '/readyz') return new Response('Ready');
        if (pathname === '/v1/api/version') return new Response('1');
        if (pathname === '/openapi.json') return jsonResponse(openApiDocument());
        return jsonResponse({ height: 1, hash: GENESIS_HASH });
      },
    })).networkId;
    let deleted = false;
    const fetchImpl = async (input, init = {}) => {
      const url = new URL(input);
      if (init.method === 'POST') {
        const request = JSON.parse(init.body);
        const tokens = {
          app: 'A'.repeat(43),
          wallet: 'B'.repeat(43),
          management: 'C'.repeat(43),
          relay: 'D'.repeat(43),
        };
        const connectUri = (role, token) => `iroha://connect?${new URLSearchParams({
          sid: request.sid,
          network_id: request.network_id,
          app_pk: request.app_pk,
          nonce: request.nonce,
          node: BASE_URL,
          v: '1',
          role,
          token,
          relay: tokens.relay,
        })}`;
        return jsonResponse({
          sid: request.sid,
          network_id: request.network_id,
          app_pk: request.app_pk,
          nonce: request.nonce,
          wallet_uri: connectUri('wallet', tokens.wallet),
          app_uri: connectUri('app', tokens.app),
          token_app: tokens.app,
          token_wallet: tokens.wallet,
          token_management: tokens.management,
          token_relay: tokens.relay,
        });
      }
      expect(init.method).toBe('DELETE');
      expect(init.headers.Authorization).toBe(`Bearer ${'C'.repeat(43)}`);
      expect(url.pathname).toMatch(/^\/v1\/connect\/session\//u);
      deleted = true;
      return new Response(null, { status: 204 });
    };

    await expect(probeConnectSession(BASE_URL, networkId, { fetchImpl })).resolves.toEqual({
      networkId: networkId.toString(),
      cleanedUp: true,
    });
    expect(deleted).toBe(true);
  });

  test('rejects a non-canonical Connect URI binding and still deletes the probe session', async () => {
    const networkId = (await probeToriiPublicSurface(BASE_URL, {
      fetchImpl: async (input) => {
        const pathname = new URL(input).pathname;
        if (pathname === '/health') return new Response('Healthy');
        if (pathname === '/readyz') return new Response('Ready');
        if (pathname === '/v1/api/version') return new Response('1');
        if (pathname === '/openapi.json') return jsonResponse(openApiDocument());
        return jsonResponse({ height: 1, hash: GENESIS_HASH });
      },
    })).networkId;
    let deleted = false;
    const fetchImpl = async (_input, init = {}) => {
      if (init.method === 'DELETE') {
        deleted = true;
        return new Response(null, { status: 204 });
      }
      const request = JSON.parse(init.body);
      const token = 'E'.repeat(43);
      const badNetworkId = GENESIS_HASH;
      const connectUri = (role) => `iroha://connect?${new URLSearchParams({
        sid: request.sid,
        network_id: badNetworkId,
        app_pk: request.app_pk,
        nonce: request.nonce,
        node: BASE_URL,
        v: '1',
        role,
        token,
        relay: token,
      })}`;
      return jsonResponse({
        sid: request.sid,
        network_id: request.network_id,
        app_pk: request.app_pk,
        nonce: request.nonce,
        wallet_uri: connectUri('wallet'),
        app_uri: connectUri('app'),
        token_app: token,
        token_wallet: token,
        token_management: token,
        token_relay: token,
      });
    };

    await expect(probeConnectSession(BASE_URL, networkId, { fetchImpl }))
      .rejects.toThrow(/substituted canonical parameter network_id/u);
    expect(deleted).toBe(true);
  });

  test('binds public code and unsigned contract-call drafts to the deployment record', async () => {
    const deployment = {
      contractKey: 'n3x.n3x_hub',
      contractAddress: 'sorac1contract',
      contractAlias: 'n3x_hub::n3x.universal',
      dataspace: 'universal',
      codeHashHex: '1'.repeat(64),
      abiHashHex: '2'.repeat(64),
    };
    const transactionPayload = Buffer.from([1, 2, 3, 4]);
    const signingMessage = blake2b(transactionPayload, { dkLen: 32 });
    signingMessage[31] |= 1;
    let draftRequest;
    const fetchImpl = async (input, init = {}) => {
      const url = new URL(input);
      if (url.pathname.startsWith('/v1/contracts/code/')) {
        return jsonResponse({
          code_hash: deployment.codeHashHex,
          abi_hash: deployment.abiHashHex,
          manifest: {},
        });
      }
      draftRequest = JSON.parse(init.body);
      return jsonResponse({
        ok: true,
        submitted: false,
        dataspace: deployment.dataspace,
        contract_address: deployment.contractAddress,
        code_hash_hex: deployment.codeHashHex,
        abi_hash_hex: deployment.abiHashHex,
        creation_time_ms: 42,
        tx_hash_hex: null,
        entrypoint_hash_hex: null,
        transaction_payload_b64: transactionPayload.toString('base64'),
        signing_message_b64: Buffer.from(signingMessage).toString('base64'),
        entrypoint: 'main',
        operation_receipt: {
          operation_kind: 'contract_call',
          status: 'pending_signature',
          transport: 'torii',
          dataspace: deployment.dataspace,
          contract_address: deployment.contractAddress,
          code_hash_hex: deployment.codeHashHex,
          abi_hash_hex: deployment.abiHashHex,
          entrypoint: 'main',
          gas_limit: 5000,
          fee_payment: {
            payer: 'authority',
            value: {
              charge_limits: [{ kind: 'nexus', max_amount: '1' }],
              gas_limit: 5000,
            },
          },
          payload_digest_hex: Buffer.from(blake3(new Uint8Array())).toString('hex'),
        },
      });
    };

    await expect(probeContractArtifact(BASE_URL, deployment, { fetchImpl })).resolves.toMatchObject({
      code_hash: deployment.codeHashHex,
      abi_hash: deployment.abiHashHex,
    });
    await expect(probeContractDraft(BASE_URL, 'sorau-authority', deployment, { fetchImpl }))
      .resolves.toMatchObject({ ok: true, submitted: false });
    expect(draftRequest).toEqual({
      authority: 'sorau-authority',
      contract_address: deployment.contractAddress,
      entrypoint: 'main',
      fee_payment: {
        payer: 'authority',
        value: { charge_limits: [], gas_limit: 5000 },
      },
    });
    expect(draftRequest).not.toHaveProperty('public_key_hex');
    expect(draftRequest).not.toHaveProperty('signature_b64');
  });
});
