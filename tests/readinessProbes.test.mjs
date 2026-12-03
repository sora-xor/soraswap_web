import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { blake2b } from '@noble/hashes/blake2.js';
import { blake3 } from '@noble/hashes/blake3.js';
import { AccountAddress, publicKeyFromPrivate } from '../scripts/iroha-node.mjs';
import { NetworkId } from '@iroha/iroha-js/connect-browser';
import { describe, expect, test } from 'vitest';
import {
  REQUIRED_TORII_ROUTES,
  assertDeploymentNetworkBinding,
  probeConnectSession,
  probeContractArtifact,
  probeContractDraft,
  probeToriiPublicSurface,
  readCanonicalClientConfig,
  readDeploymentRecords,
} from '../scripts/readiness-probes.mjs';
import {
  canonicalHashLiteral,
  currentContractManifest,
  currentDeploymentRecord,
  FIXTURE_GENESIS_HASH,
} from './currentDeploymentFixture.mjs';

const BASE_URL = 'https://torii.example';
const GENESIS_HASH = FIXTURE_GENESIS_HASH;
const NETWORK_ID = NetworkId.fromBytes(Buffer.from(GENESIS_HASH, 'hex')).toString();
const AUTHORITY = 'testuﾛ1Pｽp8zXFQﾗｷPsFﾒｶﾑ3ｵmﾉbｼｽUｱｶヱﾚBXヱﾊCﾋﾘﾈvuKFKM346';

const deploymentRecord = () => currentDeploymentRecord({ toriiUrl: `${BASE_URL}/` });

const jsonResponse = (value, status = 200) => new Response(JSON.stringify(value), {
  status,
  headers: { 'Content-Type': 'application/json' },
});

const openApiDocument = () => ({
  paths: Object.fromEntries(
    REQUIRED_TORII_ROUTES.map(([route, method]) => [route, { [method]: {} }])
  ),
});

describe('readiness probes', () => {
  test('derives the canonical Taira discriminant from the exact account profile', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'soraswap-readiness-config-'));
    const filePath = path.join(directory, 'client.toml');

    try {
      const privateKey = Buffer.alloc(32, 7);
      const publicKey = publicKeyFromPrivate(privateKey);
      const privateKeyHex = privateKey.toString('hex').toUpperCase();
      const publicKeyHex = publicKey.toString('hex').toUpperCase();
      const networkId = NetworkId.fromBytes(Buffer.from(GENESIS_HASH, 'hex'));
      const config = [
        `network_id = "${networkId.toString()}"`,
        `torii_url = "${BASE_URL}/"`,
        '',
        '[account]',
        'profile = "taira"',
        `public_key = "ed0120${publicKeyHex}"`,
        `private_key = "802620${privateKeyHex}"`,
        '',
      ].join('\n');
      await writeFile(filePath, config, 'utf8');
      await expect(readCanonicalClientConfig(filePath)).resolves.toMatchObject({
        authority: AccountAddress.fromAccount({ publicKey }).toI105(369),
        toriiUrl: BASE_URL,
        profile: 'taira',
        chainDiscriminant: 369,
      });

      await writeFile(
        filePath,
        config.replace('profile = "taira"', 'profile = "taira"\nchain_discriminant = 370'),
        'utf8'
      );
      await expect(readCanonicalClientConfig(filePath)).rejects.toThrow(
        /chain_discriminant must be 369 for profile taira/u
      );

      await writeFile(
        filePath,
        config.replace('profile = "taira"', 'chain_discriminant = 370'),
        'utf8'
      );
      await expect(
        readCanonicalClientConfig(filePath, { expectedEnvironment: 'testnet' })
      ).rejects.toThrow(/chain_discriminant must be 369 for Taira/u);

      await writeFile(filePath, config.replace('profile = "taira"\n', ''), 'utf8');
      await expect(
        readCanonicalClientConfig(filePath, { expectedEnvironment: 'testnet' })
      ).resolves.toMatchObject({ chainDiscriminant: 369 });

      const identityPath = path.join(directory, 'genesis.expected_hash');
      const fileBackedConfig = config
        .replace(
          `network_id = "${networkId.toString()}"`,
          'network_id_file = "genesis.expected_hash"'
        )
        .replace('profile = "taira"\n', '');
      await writeFile(identityPath, `${networkId.toString()}\n`, 'utf8');
      await writeFile(filePath, fileBackedConfig, 'utf8');
      await expect(
        readCanonicalClientConfig(filePath, { expectedEnvironment: 'local' })
      ).resolves.toMatchObject({
        networkId,
        chainDiscriminant: 753,
      });

      await writeFile(
        filePath,
        fileBackedConfig.replace(
          'network_id_file = "genesis.expected_hash"',
          `network_id = "${networkId.toString()}"\nnetwork_id_file = "genesis.expected_hash"`
        ),
        'utf8'
      );
      await expect(readCanonicalClientConfig(filePath)).rejects.toThrow(
        /exactly one of network_id or network_id_file/u
      );

      await writeFile(identityPath, networkId.toString(), 'utf8');
      await writeFile(filePath, fileBackedConfig, 'utf8');
      await expect(readCanonicalClientConfig(filePath)).rejects.toThrow(
        /exactly one LF-terminated canonical NetworkId/u
      );
      await writeFile(identityPath, `${networkId.toString()}\n`, 'utf8');

      const noncanonicalKeyConfigs = [
        config.replace(`ed0120${publicKeyHex}`, publicKeyHex),
        config.replace(`ed0120${publicKeyHex}`, `0x${publicKeyHex}`),
        config.replace(`802620${privateKeyHex}`, privateKeyHex),
        config.replace(`802620${privateKeyHex}`, `802620${privateKeyHex}${publicKeyHex}`),
      ];
      for (const invalidConfig of noncanonicalKeyConfigs) {
        await writeFile(filePath, invalidConfig, 'utf8');
        await expect(readCanonicalClientConfig(filePath)).rejects.toThrow(/exact canonical/u);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('requires complete deployment evidence and exact response bindings', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'soraswap-readiness-deploy-'));
    const filePath = path.join(directory, 'n3x.n3x_hub.deploy.json');

    try {
      await writeFile(filePath, JSON.stringify(deploymentRecord()), 'utf8');
      await expect(readDeploymentRecords(directory, { expectedEnvironment: 'testnet' }))
        .resolves.toMatchObject([{
          contractKey: 'n3x.n3x_hub',
          dataspaceAlias: 'universal',
          dataspaceId: '0',
          genesisHashHex: GENESIS_HASH,
        }]);

      const missingSource = deploymentRecord();
      delete missingSource.contract_source;
      await writeFile(filePath, JSON.stringify(missingSource), 'utf8');
      await expect(readDeploymentRecords(directory)).rejects.toThrow(/missing: contract_source/u);

      const incompleteFingerprint = deploymentRecord();
      delete incompleteFingerprint.chain_fingerprint.torii_url;
      await writeFile(filePath, JSON.stringify(incompleteFingerprint), 'utf8');
      await expect(readDeploymentRecords(directory)).rejects.toThrow(/missing: torii_url/u);

      const mismatchedResponse = deploymentRecord();
      mismatchedResponse.response.receipt.dataspace_id = 1;
      await writeFile(filePath, JSON.stringify(mismatchedResponse), 'utf8');
      await expect(readDeploymentRecords(directory)).rejects.toThrow(
        /does not match the exact deployment record/u
      );

      const incompleteReceipt = deploymentRecord();
      delete incompleteReceipt.response.receipt.stored_artifact_matches;
      await writeFile(filePath, JSON.stringify(incompleteReceipt), 'utf8');
      await expect(readDeploymentRecords(directory)).rejects.toThrow(
        /missing: stored_artifact_matches/u
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('uses only the current public discovery routes and derives the exact live NetworkId', async () => {
    const calls = [];
    const fetchImpl = async (input) => {
      const url = new URL(input);
      calls.push(url.pathname);
      if (url.pathname === '/health') return new Response('Healthy');
      if (url.pathname === '/readyz') return new Response('Ready');
      if (url.pathname === '/v1/api/version') return new Response('1');
      if (url.pathname === '/v1/accounts/capabilities') return jsonResponse({ network_id: NETWORK_ID });
      if (url.pathname === '/openapi.json') return jsonResponse(openApiDocument());
      if (url.pathname === '/v1/explorer/blocks/1') {
        return jsonResponse({ height: 1, hash: NETWORK_ID, prev_block_hash: null });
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
    expect(REQUIRED_TORII_ROUTES).toContainEqual(['/v1/assets/aliases/resolve', 'post']);
    expect(REQUIRED_TORII_ROUTES).toContainEqual(['/v1/assets/definitions/{asset}', 'get']);
    expect(REQUIRED_TORII_ROUTES).toContainEqual([
      '/v1/contracts/artifacts/{dataspace_id}/{code_hash}',
      'get',
    ]);
    expect(REQUIRED_TORII_ROUTES).toContainEqual(['/v1/sorafs/pin/register', 'post']);
    expect(REQUIRED_TORII_ROUTES).toContainEqual(['/v1/sorafs/pin/{digest_hex}', 'get']);

    const uppercaseGenesisFetch = async (input) => {
      const url = new URL(input);
      if (url.pathname === '/health') return new Response('Healthy');
      if (url.pathname === '/readyz') return new Response('Ready');
      if (url.pathname === '/v1/api/version') return new Response('1');
      if (url.pathname === '/v1/accounts/capabilities') return jsonResponse({ network_id: NETWORK_ID });
      if (url.pathname === '/openapi.json') return jsonResponse(openApiDocument());
      return jsonResponse({ height: 1, hash: GENESIS_HASH.toUpperCase() });
    };
    await expect(
      probeToriiPublicSurface(BASE_URL, { fetchImpl: uppercaseGenesisFetch })
    ).rejects.toThrow(/network|hash/i);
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
    expect(() => assertDeploymentNetworkBinding([], GENESIS_HASH.toUpperCase())).toThrow(
      /exactly 32 lowercase hexadecimal bytes/u
    );
  });

  test('proves Connect registration, app socket transport, and cleanup', async () => {
    const networkId = (await probeToriiPublicSurface(BASE_URL, {
      fetchImpl: async (input) => {
        const pathname = new URL(input).pathname;
        if (pathname === '/health') return new Response('Healthy');
        if (pathname === '/readyz') return new Response('Ready');
        if (pathname === '/v1/api/version') return new Response('1');
        if (pathname === '/v1/accounts/capabilities') return jsonResponse({ network_id: NETWORK_ID });
        if (pathname === '/openapi.json') return jsonResponse(openApiDocument());
        return jsonResponse({ height: 1, hash: NETWORK_ID, prev_block_hash: null });
      },
    })).networkId;
    let deleted = false;
    const sockets = [];
    class ProbeWebSocket {
      constructor(url, protocols) {
        this.url = url;
        this.protocols = protocols;
        this.listeners = new Map();
        this.readyState = 0;
        sockets.push(this);
        queueMicrotask(() => {
          this.readyState = 1;
          this.dispatch('open', {});
        });
      }

      addEventListener(type, listener) {
        const listeners = this.listeners.get(type) ?? new Set();
        listeners.add(listener);
        this.listeners.set(type, listeners);
      }

      removeEventListener(type, listener) {
        this.listeners.get(type)?.delete(listener);
      }

      dispatch(type, event) {
        for (const listener of this.listeners.get(type) ?? []) listener(event);
      }

      close() {
        this.readyState = 3;
      }
    }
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

    await expect(probeConnectSession(BASE_URL, networkId, {
      fetchImpl,
      webSocketImpl: ProbeWebSocket,
    })).resolves.toEqual({
      networkId: networkId.toString(),
      socketOpened: true,
      cleanedUp: true,
    });
    expect(sockets).toHaveLength(1);
    expect(new URL(sockets[0].url).pathname).toBe('/v1/connect/ws');
    expect(new URL(sockets[0].url).searchParams.get('role')).toBe('app');
    expect(deleted).toBe(true);
  });

  test('rejects a non-canonical Connect URI binding and still deletes the probe session', async () => {
    const networkId = (await probeToriiPublicSurface(BASE_URL, {
      fetchImpl: async (input) => {
        const pathname = new URL(input).pathname;
        if (pathname === '/health') return new Response('Healthy');
        if (pathname === '/readyz') return new Response('Ready');
        if (pathname === '/v1/api/version') return new Response('1');
        if (pathname === '/v1/accounts/capabilities') return jsonResponse({ network_id: NETWORK_ID });
        if (pathname === '/openapi.json') return jsonResponse(openApiDocument());
        return jsonResponse({ height: 1, hash: NETWORK_ID, prev_block_hash: null });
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
      .rejects.toThrow(/substituted Connect parameter network_id/u);
    expect(deleted).toBe(true);
  });

  test('binds authenticated artifact reads and unsigned contract-call drafts to the exact deployment', async () => {
    const deployment = {
      contractKey: 'n3x.n3x_hub',
      contractAddress: 'sorac1contract',
      contractAlias: 'n3x_hub::n3x.universal',
      dataspaceAlias: 'universal',
      dataspaceId: '0',
      codeHashHex: '1'.repeat(64),
      abiHashHex: '23'.repeat(32),
    };
    const transactionPayload = Buffer.from([1, 2, 3, 4]);
    const signingMessage = blake2b(transactionPayload, { dkLen: 32 });
    signingMessage[31] |= 1;
    let draftRequest;
    const canonicalAuth = {
      accountId: AUTHORITY,
      networkId: NetworkId.fromBytes(Buffer.from(GENESIS_HASH, 'hex')),
      privateKey: Buffer.alloc(32, 7),
    };
    const artifact = {
      network_id: NETWORK_ID,
      artifact_id: { dataspace_id: 0, code_hash: canonicalHashLiteral(deployment.codeHashHex) },
      manifest: currentContractManifest({
        code_hash_hex: deployment.codeHashHex,
        abi_hash_hex: deployment.abiHashHex,
      }),
    };
    let artifactRecord = artifact;
    const fetchImpl = async (input, init = {}) => {
      const url = new URL(input);
      if (url.pathname === `/v1/contracts/artifacts/0/${deployment.codeHashHex}`) {
        expect(init.method).toBe('GET');
        expect(init.body).toBeUndefined();
        expect(init.redirect).toBe('error');
        expect(init.headers['X-Iroha-Signature']).toBeTruthy();
        return jsonResponse(artifactRecord);
      }
      draftRequest = JSON.parse(init.body);
      return jsonResponse({
        ok: true,
        submitted: false,
        dataspace: deployment.dataspaceAlias,
        contract_address: deployment.contractAddress,
        code_hash_hex: deployment.codeHashHex,
        abi_hash_hex: deployment.abiHashHex,
        creation_time_ms: 42,
        transaction_ttl_ms: null,
        pipeline_status: null,
        tx_hash_hex: null,
        entrypoint_hash_hex: null,
        transaction_payload_b64: transactionPayload.toString('base64'),
        signing_message_b64: Buffer.from(signingMessage).toString('base64'),
        entrypoint: 'main',
        operation_receipt: {
          operation_kind: 'contract_call',
          status: 'pending_signature',
          contract_alias: null,
          tx_hash_hex: null,
          entrypoint_hash_hex: null,
          gas_used: null,
          transport: 'torii',
          dataspace: deployment.dataspaceAlias,
          contract_address: deployment.contractAddress,
          code_hash_hex: deployment.codeHashHex,
          abi_hash_hex: deployment.abiHashHex,
          entrypoint: 'main',
          gas_limit: 5000,
          fee_payment: {
            payer: 'authority',
            value: {
              charge_limits: [],
              gas_limit: 5000,
            },
          },
          payload_digest_hex: Buffer.from(blake3(new Uint8Array())).toString('hex'),
        },
      });
    };

    const readArtifact = () => probeContractArtifact(BASE_URL, canonicalAuth, deployment, { fetchImpl });
    await expect(readArtifact()).resolves.toEqual(artifact);
    artifactRecord = { ...artifact, abi_hash: deployment.abiHashHex, code_hash: deployment.codeHashHex };
    await expect(readArtifact()).resolves.toEqual(artifactRecord);
    for (const mismatch of [
      { network_id: canonicalHashLiteral('ab'.repeat(32)) },
      { artifact_id: { ...artifact.artifact_id, dataspace_id: 1 } },
      { artifact_id: { ...artifact.artifact_id, code_hash: canonicalHashLiteral('ab'.repeat(32)) } },
      { abi_hash: 'ab'.repeat(32) },
    ]) {
      artifactRecord = { ...artifact, ...mismatch };
      await expect(readArtifact()).rejects.toThrow(/authenticated network, dataspace, and deployment hashes/u);
    }
    artifactRecord = { ...artifact, code_bytes: 'AA==' };
    await expect(readArtifact()).rejects.toThrow(/IVM artifact/u);
    artifactRecord = { ...artifact, manifest: { contract_name: 'LegacyN3xHub' } };
    await expect(readArtifact()).rejects.toThrow(/unsupported: contract_name/u);

    const missingManifestSlot = currentContractManifest({
      code_hash_hex: deployment.codeHashHex,
      abi_hash_hex: deployment.abiHashHex,
    });
    delete missingManifestSlot.provenance;
    artifactRecord = { ...artifact, manifest: missingManifestSlot };
    await expect(probeContractArtifact(BASE_URL, canonicalAuth, deployment, { fetchImpl })).rejects.toThrow(
      /missing: provenance/u
    );

    await expect(probeContractDraft(BASE_URL, canonicalAuth, deployment, { fetchImpl }))
      .resolves.toMatchObject({ ok: true, submitted: false });
    expect(draftRequest).toEqual({
      authority: AUTHORITY,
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
