import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { blake2b } from '@noble/hashes/blake2.js';
import { contractPayloadDigestHex } from '@iroha/iroha-js/contract-payload';
import { localSoraswapPaths } from '../scripts/iroha-workspace.mjs';
import { AccountIdBytes, publicKeyFromPrivate } from '../scripts/iroha-node.mjs';
import { NetworkId } from '@iroha/iroha-js/connect-browser';
import { describe, expect, test } from 'vitest';
import {
  REQUIRED_TORII_ROUTES,
  assertContractSigningPolicy,
  assertDeploymentNetworkBinding,
  draftProbeTarget,
  probeConnectSession,
  probeContractArtifact,
  probeContractDraft,
  probeDeploymentReadiness,
  probeToriiNetworkIdentity,
  probeToriiPublicSurface,
  probeWalletAccountReads,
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
const OTHER_NETWORK = 'hash:D78DD3BE4DCD8150CA50B9FA0184A77E16C1042E2E4CE60BDD588C42A49E6C43#1014';
const EXPLORER_HEALTH = { head_height: 42, head_created_at: null, sampled_at: '2026-12-12T00:00:00Z' };
const CAPABILITIES = {
  schema_version: 1,
  network_id: NETWORK_ID,
  network_prefix: 369,
  allowed_signing: ['ml-dsa', 'ed25519'],
};
const SIGNING_KEY = Buffer.alloc(32, 7);
const AUTHORITY = AccountIdBytes.singleKey(
  'ed25519', publicKeyFromPrivate(SIGNING_KEY, { algorithm: 'ed25519' })
).toI105(CAPABILITIES.network_prefix);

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

test('uses the sibling project as the base for relative localnet paths', () => {
  const local = { SORASWAP_ROOT: '/contracts', SORASWAP_LOCALNET_DIR: 'tmp/local' };
  expect(localSoraswapPaths(local)).toEqual({
    clientConfigPath: '/contracts/tmp/local/client.toml',
    localDeploymentDir: '/contracts/deployments/local',
  });
  expect(localSoraswapPaths({ ...local, SORASWAP_LOCALNET_DIR: '/run/network' }).clientConfigPath)
    .toBe('/run/network/client.toml');
  expect(localSoraswapPaths({ ...local, SORASWAP_CLIENT_CONFIG: '/run/signer.toml' }).clientConfigPath)
    .toBe('/run/signer.toml');
});

describe('readiness probes', () => {
  test('derives the canonical Taira discriminant from the exact account profile', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'soraswap-readiness-config-'));
    const filePath = path.join(directory, 'client.toml');

    try {
      const privateKey = Buffer.alloc(32, 7);
      const publicKey = publicKeyFromPrivate(privateKey, { algorithm: 'ed25519' });
      const privateKeyHex = privateKey.toString('hex').toUpperCase();
      const publicKeyHex = publicKey.toString('hex').toUpperCase();
      const networkId = NetworkId.fromBytes(Buffer.from(GENESIS_HASH, 'hex'));
      const config = [
        'chain = "fc56984b-2be7-431d-840e-21514d1883f0"',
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
        authority: AccountIdBytes.singleKey('ed25519', publicKey).toI105(369),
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
      for (const expectedEnvironment of ['local', 'testnet']) {
        await expect(readCanonicalClientConfig(filePath, { expectedEnvironment }))
          .rejects.toThrow(/account.profile or an explicit account.chain_discriminant/);
      }
      await writeFile(filePath, config.replace('profile = "taira"', 'chain_discriminant = 369'), 'utf8');
      await expect(
        readCanonicalClientConfig(filePath, { expectedEnvironment: 'testnet' })
      ).resolves.toMatchObject({ chainDiscriminant: 369 });

      for (const invalid of ['profile = "sora"', 'profile = "local"', 'profile = "default"',
        'chain_discriminant = 0', 'chain_discriminant = 369.0', 'chain_discriminant = "369"']) {
        await writeFile(filePath, config.replace('profile = "taira"', invalid));
        await expect(readCanonicalClientConfig(filePath)).rejects.toThrow(/account\.(profile|chain_discriminant)/);
      }
      await writeFile(filePath, config.replace(/^chain = .*$/mu, 'chain = "old"'));
      await expect(readCanonicalClientConfig(filePath, { expectedEnvironment: 'testnet' }))
        .rejects.toThrow(/chain does not match Taira/);
      await writeFile(filePath, config.replace(NETWORK_ID, OTHER_NETWORK));
      await expect(readCanonicalClientConfig(filePath, { expectedEnvironment: 'testnet' }))
        .rejects.toThrow(/NetworkId does not match the current Taira genesis/);

      const identityPath = path.join(directory, 'genesis.expected_hash');
      const fileBackedConfig = config
        .replace(
          `network_id = "${networkId.toString()}"`,
          'network_id_file = "genesis.expected_hash"'
        )
        .replace('profile = "taira"', 'profile = "minamoto"');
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

      const signingKey = path.join(directory, 'signer.key');
      const fileClient = config.replace(/^private_key = .*$/mu, "private_key_file = 'signer.key'");
      await writeFile(filePath, fileClient);
      await writeFile(signingKey, `802620${privateKeyHex}\n`, { mode: 0o600 });
      await expect(readCanonicalClientConfig(filePath, { expectedEnvironment: 'testnet' }))
        .resolves.toMatchObject({ privateKey, chainDiscriminant: 369 });
      await writeFile(signingKey, `802620${privateKeyHex}\r\n`);
      await expect(readCanonicalClientConfig(filePath)).rejects.toThrow(/private_key_file/);
      await writeFile(filePath, config + 'private_key_file = "signer.key"\n');
      await expect(readCanonicalClientConfig(filePath)).rejects.toThrow(/exactly one of account.private_key/);
      await writeFile(filePath, config + 'private_key = "duplicate"\n');
      await expect(readCanonicalClientConfig(filePath)).rejects.toThrow(/must contain valid UTF-8 TOML$/);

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
      if (url.pathname === '/v1/accounts/capabilities') return jsonResponse(CAPABILITIES);
      if (url.pathname === '/openapi.json') return jsonResponse(openApiDocument());
      if (url.pathname === '/v1/explorer/health') return jsonResponse(EXPLORER_HEALTH);
      if (url.pathname === '/v1/explorer/blocks/1') {
        return jsonResponse({ height: 1, hash: NETWORK_ID, prev_block_hash: null });
      }
      return new Response('missing', { status: 404 });
    };

    const result = await probeToriiPublicSurface(BASE_URL, { fetchImpl });
    expect(result).toMatchObject({
      health: 'Healthy',
      readiness: 'Ready',
      blockHeight: 42,
      apiVersion: '1',
      genesisBlockHash: GENESIS_HASH,
      networkPrefix: 369,
      allowedSigning: ['ml-dsa', 'ed25519'],
      networkIdLiteral: 'hash:2536F59628AD89451C8B54A43AD37D59C7A002381D38041A682624624FFAEE5B#21F5',
    });
    await expect(probeToriiPublicSurface(BASE_URL, { fetchImpl, expectedEnvironment: 'testnet' }))
      .resolves.toMatchObject({ networkIdLiteral: NETWORK_ID });
    const stale = async input => {
      const path = new URL(input).pathname;
      if (path === '/v1/accounts/capabilities') return jsonResponse({ ...CAPABILITIES, network_id: OTHER_NETWORK });
      if (path === '/v1/explorer/blocks/1') return jsonResponse({ height: 1, hash: OTHER_NETWORK, prev_block_hash: null });
      return fetchImpl(input);
    };
    await expect(probeToriiPublicSurface(BASE_URL, { fetchImpl: stale, expectedEnvironment: 'testnet' }))
      .rejects.toThrow(/current Taira genesis/);
    await expect(probeToriiPublicSurface(BASE_URL, { fetchImpl: stale, expectedEnvironment: 'local' }))
      .resolves.toMatchObject({ networkIdLiteral: OTHER_NETWORK });
    expect(calls).toContain('/v1/explorer/health');
    expect(calls).not.toContain('/v1/explorer/metrics');
    expect(calls).not.toContain('/v1/api/versions');
    expect(calls).not.toContain('/v1/connect/status');
    expect(calls).not.toContain('/v1/node/capabilities');
    expect(calls.some((route) => route.startsWith('/v1/contracts/instances'))).toBe(false);
    expect(REQUIRED_TORII_ROUTES).toContainEqual(['/v1/accounts/inspect', 'post']);
    expect(REQUIRED_TORII_ROUTES).toContainEqual(['/v1/contracts/call/simulate', 'post']);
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
      if (url.pathname === '/v1/accounts/capabilities') return jsonResponse(CAPABILITIES);
      if (url.pathname === '/openapi.json') return jsonResponse(openApiDocument());
      if (url.pathname === '/v1/explorer/health') return jsonResponse(EXPLORER_HEALTH);
      return jsonResponse({ height: 1, hash: GENESIS_HASH.toUpperCase() });
    };
    await expect(
      probeToriiPublicSurface(BASE_URL, { fetchImpl: uppercaseGenesisFetch })
    ).rejects.toThrow(/network|hash/i);
  });

  test.each(['/v1/accounts/capabilities', '/v1/explorer/blocks/1'])(
    'rejects a partial network proof on %s even when the response bodies agree',
    async (partial) => {
      await expect(probeToriiNetworkIdentity(BASE_URL, {
        fetchImpl: async (url) => {
          const route = new URL(url).pathname;
          return Response.json(route === '/v1/accounts/capabilities'
            ? CAPABILITIES : { height: 1, hash: NETWORK_ID, prev_block_hash: null }, {
            headers: { 'x-iroha-fanout-routes-failed': route === partial ? '1' : '0' }
          });
        }
      })).rejects.toThrow(/routed read is incomplete/);
    }
  );

  test('checks the current capabilities schema and detached signing policy before using a signer', async () => {
    const discover = (caps) => probeToriiNetworkIdentity(BASE_URL, {
      fetchImpl: async (url) => new URL(url).pathname === '/v1/accounts/capabilities'
        ? jsonResponse(caps)
        : jsonResponse({ height: 1, hash: NETWORK_ID, prev_block_hash: null }),
    });
    await expect(discover({ network_id: NETWORK_ID })).rejects.toThrow(/required V1 fields/u);
    await expect(discover({ ...CAPABILITIES, allowed_signing: ['ed25519', 'ed25519'] }))
      .rejects.toThrow(/unique canonical/u);
    const identity = await discover(CAPABILITIES);
    expect(() => assertContractSigningPolicy(identity, 369)).not.toThrow();
    expect(() => assertContractSigningPolicy(identity, 753)).toThrow(/prefix 369.*753/u);
    const pqOnly = await discover({ ...CAPABILITIES, allowed_signing: ['ml-dsa'] });
    expect(() => assertContractSigningPolicy(pqOnly, 369)).toThrow(/Ed25519/u);
  });

  test('distinguishes an absent signing key from a missing Torii route after native inspection', async () => {
    const identity = { networkId: NetworkId.parse(NETWORK_ID), networkPrefix: 369 };
    const publicKey = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a';
    let account;
    const probe = (body, status, headers) => probeWalletAccountReads(BASE_URL, identity, {
      fetchImpl: async (url, init) => {
        expect(init).toMatchObject({
          redirect: 'error', cache: 'no-store', credentials: 'omit', signal: expect.any(AbortSignal)
        });
        if (new URL(url).pathname === '/v1/accounts/inspect') {
          const request = JSON.parse(init.body);
          expect(request.network_id).toBe(NETWORK_ID);
          account = request.account_id;
          return jsonResponse({
            ...request, account_id_hex: AccountIdBytes.singleKey('ed25519', Buffer.from(publicKey, 'hex')).canonicalHex,
            kind: 'single_key', algorithm: 'ed25519', curve_id: 1, controller: { status: 'absent' },
          });
        }
        expect(new URL(url).pathname).toBe(`/v1/accounts/${encodeURIComponent(account)}/signing-key`);
        return Response.json(body, { status, headers });
      },
    });
    await expect(probe({ code: 'account_signing_key_not_found' }, 404)).resolves.toBeUndefined();
    await expect(probe({ code: 'route_not_found' }, 404)).rejects.toThrow(/lookup failed with HTTP 404/u);
    await expect(probe({ public_key: 'ed0120' + publicKey.toUpperCase(), generation: 1 }, 200))
      .resolves.toBeUndefined();
    await expect(probe({ public_key: 'ed0120' + publicKey.toUpperCase(), generation: 1 }, 200,
      { 'x-iroha-fanout-routes-unavailable': '1' })).rejects.toThrow(/routed read is incomplete/);
    await expect(probe({ public_key: 'malformed', generation: 1 }, 200)).rejects.toThrow(/signing key/u);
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
    expect(() => assertDeploymentNetworkBinding(
      [{ chain: 'other', genesisHashHex: GENESIS_HASH }], GENESIS_HASH, 'expected'
    )).toThrow(/signing client chain/);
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
        if (pathname === '/v1/accounts/capabilities') return jsonResponse(CAPABILITIES);
        if (pathname === '/openapi.json') return jsonResponse(openApiDocument());
        if (pathname === '/v1/explorer/health') return jsonResponse(EXPLORER_HEALTH);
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
        if (pathname === '/v1/accounts/capabilities') return jsonResponse(CAPABILITIES);
        if (pathname === '/openapi.json') return jsonResponse(openApiDocument());
        if (pathname === '/v1/explorer/health') return jsonResponse(EXPLORER_HEALTH);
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

  test('omits zero-argument payloads and refuses to draft views or lifecycle hooks', () => {
    const descriptor = { name: 'sync_slot', kind: { kind: 'Kotoage', value: null }, params: [] };
    expect(draftProbeTarget('farms.farm', { entrypoints: [descriptor] })).toEqual({ entrypoint: 'sync_slot' });
    for (const kind of ['View', 'Hajimari']) {
      expect(() => draftProbeTarget('farms.farm', {
        entrypoints: [{ ...descriptor, kind: { kind, value: null } }],
      })).toThrow(/no supported callable/u);
    }
  });

  test('binds authenticated artifact reads and unsigned contract-call drafts to the exact deployment', async () => {
    const deployment = {
      contractKey: 'n3x.n3x_hub',
      chainDiscriminant: CAPABILITIES.network_prefix,
      genesisHashHex: GENESIS_HASH,
      contractAddress: deploymentRecord().contract_address,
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
      privateKey: SIGNING_KEY,
    };
    const artifact = {
      network_id: NETWORK_ID,
      artifact_id: { dataspace_id: 0, code_hash: canonicalHashLiteral(deployment.codeHashHex) },
      manifest: currentContractManifest({
        code_hash_hex: deployment.codeHashHex,
        abi_hash_hex: deployment.abiHashHex,
      }),
    };
    // A published manifest has signer provenance even when the compiler output does not.
    artifact.manifest.provenance = {
      signer: 'ed0120' + publicKeyFromPrivate(SIGNING_KEY, { algorithm: 'ed25519' }).toString('hex').toUpperCase(),
      signature: 'AB'.repeat(64),
    };
    artifact.manifest.entrypoints.push({
      ...artifact.manifest.entrypoints[0],
      kind: { kind: 'Kotoage', value: null },
      name: 'burn_and_redeem',
      params: [{ name: 'n3x_amount', type_name: 'quantity' }],
      argument_schema: { fields: [{
        name: 'n3x_amount',
        ty: { nodes: [{ kind: 'Leaf', value: { kind: 'Quantity', value: null } }] },
      }] },
    });
    let artifactRecord = artifact;
    let payloadDigest = contractPayloadDigestHex({ n3x_amount: '0' });
    const fetchImpl = async (input, init = {}) => {
      const url = new URL(input);
      if (url.pathname === `/v1/contracts/artifacts/0/${deployment.codeHashHex}`) {
        expect(init.method).toBe('GET');
        expect(init.body).toBeUndefined();
        expect(init.redirect).toBe('error');
        expect(init.headers['X-Iroha-Signature']).toBeTruthy();
        return jsonResponse(artifactRecord);
      }
      if (url.pathname === '/v1/contracts/view') {
        expect(JSON.parse(init.body).entrypoint).toBe('main');
        return jsonResponse({
          ok: true, dataspace: deployment.dataspaceAlias,
          contract_address: deployment.contractAddress, code_hash_hex: deployment.codeHashHex,
          abi_hash_hex: deployment.abiHashHex, entrypoint: 'main', result: '0',
        });
      }
      expect(url.pathname).toBe('/v1/contracts/call');
      draftRequest = JSON.parse(init.body);
      return jsonResponse({
        ok: true,
        submitted: false,
        dataspace: deployment.dataspaceAlias,
        contract_address: deployment.contractAddress,
        code_hash_hex: deployment.codeHashHex,
        abi_hash_hex: deployment.abiHashHex,
        creation_time_ms: draftRequest.creation_time_ms,
        transaction_ttl_ms: 900_000,
        pipeline_status: null,
        tx_hash_hex: null,
        entrypoint_hash_hex: null,
        transaction_payload_b64: transactionPayload.toString('base64'),
        signing_message_b64: Buffer.from(signingMessage).toString('base64'),
        entrypoint: 'burn_and_redeem',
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
          entrypoint: 'burn_and_redeem',
          gas_limit: 2_000_000,
          fee_payment: {
            payer: 'authority',
            value: {
              charge_limits: [],
              gas_limit: 2_000_000,
            },
          },
          payload_digest_hex: payloadDigest,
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

    const check = () => probeDeploymentReadiness(BASE_URL, canonicalAuth, [deployment], { fetchImpl });
    await expect(check()).resolves.toMatchObject({
      artifactResults: [{ ok: false }], viewResults: [], draftResults: [],
    });
    expect(draftRequest).toBeUndefined();
    artifactRecord = artifact;
    await expect(check()).resolves.toMatchObject({
      artifactResults: [{ ok: true }], viewResults: [{ ok: true }], draftResults: [{ ok: true }],
    });
    expect(draftRequest).toEqual({
      authority: AUTHORITY,
      contract_address: deployment.contractAddress,
      creation_time_ms: expect.any(Number),
      transaction_ttl_ms: 900_000,
      entrypoint: 'burn_and_redeem',
      payload: { n3x_amount: '0' },
      fee_payment: {
        payer: 'authority',
        value: { charge_limits: [], gas_limit: 2_000_000 },
      },
    });
    expect(draftRequest).not.toHaveProperty('public_key_hex');
    expect(draftRequest).not.toHaveProperty('signature_b64');
    payloadDigest = contractPayloadDigestHex(undefined);
    await expect(probeContractDraft(BASE_URL, canonicalAuth, deployment, { fetchImpl, manifest: artifact.manifest }))
      .rejects.toThrow(/payload digest is not bound to the requested canonical payload/u);
  });
});
