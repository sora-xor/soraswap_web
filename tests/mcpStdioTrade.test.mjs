import { execFile } from 'node:child_process';
import { createPublicKey, randomBytes, verify } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { blake2b } from '@noble/hashes/blake2.js';
import { browserTransactionIntentHashHex } from '@iroha/iroha-js/browser';
import { contractPayloadDigestHex } from '@iroha/iroha-js/contract-payload';
import { AccountIdBytes, NetworkId, publicKeyFromPrivate } from '../scripts/iroha-node.mjs';
import { writeRegistryModuleAtomic } from '../scripts/sync-soraswap-registry.mjs';
import { expect, test } from 'vitest';

const xor = '6TEAJqbb8oEPmLncoNiMRbLEK6tw';
const usdt = '6qLb5RYJbzychndCXgFa9aZzjWyx';
const networkId = NetworkId.fromBytes(Buffer.alloc(32, 0xab)).toString();
const prefix = 42;
const payload = Buffer.from([1, 2, 3, 4]);
const hash = browserTransactionIntentHashHex(payload, prefix);
const message = Buffer.from(blake2b(payload, { dkLen: 32 }));
message[31] |= 1;
const code = '11'.repeat(32);
const abi = '23'.repeat(32);

// This test exercises the actual Node processes, private client loading, canonical
// request signing and detached signature. Only Torii and the native proof are fixtures.
test('a stdio client buys through the real server and reconciles its private budget', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'soraswap-stdio-'));
  const project = path.join(root, 'project');
  const network = path.join(root, 'network');
  const client = path.join(network, 'client.toml');
  const budget = path.join(root, 'mcp/budget.json');
  const verifier = path.join(root, 'fixture-verifier');
  const secret = randomBytes(32);
  const pub = publicKeyFromPrivate(secret, { algorithm: 'ed25519' });
  const account = AccountIdBytes.singleKey('ed25519', pub);
  const authority = account.toI105(prefix);
  const signatureKey = createPublicKey({ key: { crv: 'Ed25519', kty: 'OKP', x: pub.toString('base64url') }, format: 'jwk' });
  const calls = [];
  let submitted = 0;
  let testError;
  const server = createServer(async (req, res) => {
    const send = (body, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      const route = decodeURIComponent(url.pathname);
      if (route === '/health') return res.end('Healthy');
      if (route === '/readyz') return res.end('Ready');
      if (route === '/v1/explorer/blocks/1') return send({ height: 1, hash: networkId, prev_block_hash: null });
      if (route === '/v1/accounts/capabilities') return send({
        schema_version: 1, network_id: networkId, network_prefix: prefix, allowed_signing: ['ed25519']
      });
      if (route === `/v1/accounts/${authority}/assets/query`) return send({
        items: [xor, usdt].map((asset, i) => ({
          account_id: authority, asset, scope: 'global', quantity: (submitted ? ['224', '7'] : ['300', '5'])[i]
        })), next_cursor: null
      });
      if (route.startsWith('/v1/assets/definitions/')) {
        const alias = route.split('/').at(-1);
        const id = { 'xor#universal': xor, 'usdt#soraswap.universal': usdt }[alias];
        if (!id) return send({}, 404);
        return send({
          alias, id, alias_binding: { alias, status: 'permanent', bound_at_ms: 1 }, balance_scope_policy: 'Global',
          confidential_policy: { mode: 'TransparentOnly', pedersen_params_id: null, pending_transition: null,
            poseidon_params_id: null, vk_set_hash: null },
          description: null, logo: null, metadata: {}, mintable: 'Infinitely', name: id === xor ? 'XOR' : 'USDT',
          owned_by: authority, owning_dataspace: null, owning_domain: null, spec: { scale: 9 }, total_quantity: '200'
        });
      }
      if (route === '/v1/pipeline/transactions/status') {
        expect(url.searchParams.get('hash')).toBe(hash);
        expect(submitted).toBe(1);
        return send({ hash, status: { kind: 'Applied', block_height: 5 }, scope: 'global', resolved_from: 'state' });
      }
      expect(route).toMatch(/^\/v1\/contracts\//u);
      expect(req.headers['x-iroha-account']).toBe(account.canonicalHex);
      expect(req.headers['x-iroha-public-key']).toBe(pub.toString('base64'));
      expect(Buffer.from(req.headers['x-iroha-signature'], 'base64')).toHaveLength(64);
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      expect(body.authority).toBe(authority);
      const fields = { dataspace: 'universal', entrypoint: body.entrypoint, contract_address: body.contract_address,
        code_hash_hex: code, abi_hash_hex: abi };
      calls.push(body.entrypoint);
      if (route === '/v1/contracts/view') return send({ ok: true, ...fields,
        result: body.entrypoint === 'pool_config' ? [xor, usdt, authority, '3000', '100', '0'] : '2' });
      expect(body.payload).toEqual({ amount_in: '1', min_out: '1.99', input_is_base: '1' });
      if (route === '/v1/contracts/call/simulate') return send({ ok: true, ...fields, gas_limit: body.gas_limit,
        normalized_payload: body.payload, gas_used: 2000000, queued_instructions: [], result: '2',
        error: null, vm_diagnostic: null, fault: null });
      expect(route).toBe('/v1/contracts/call');
      const signed = Boolean(body.signature_b64);
      const fee = { ...body.fee_payment, value: { gas_limit: 2400000, charge_limits: [
        { kind: { kind: 'nexus', value: null }, asset_definition_id: xor, max_amount: '120' }
      ] } };
      if (signed) {
        expect(body.fee_payment).toEqual(fee);
        expect(JSON.parse(await readFile(budget, 'utf8')).pendingHash).toBe(hash);
        expect(verify(null, message, signatureKey, Buffer.from(body.signature_b64, 'base64'))).toBe(true);
        expect(body.transaction_payload_b64).toBe(payload.toString('base64'));
        submitted++;
      }
      const receipt = { ...fields, tx_hash_hex: signed ? hash : null, entrypoint_hash_hex: signed ? hash : null };
      return send({
        ok: true, ...receipt, submitted: signed, creation_time_ms: body.creation_time_ms,
        transaction_ttl_ms: body.transaction_ttl_ms, pipeline_status: null,
        transaction_payload_b64: signed ? null : payload.toString('base64'),
        signing_message_b64: signed ? null : message.toString('base64'),
        operation_receipt: { ...receipt, operation_kind: 'contract_call', status: signed ? 'submitted' : 'pending_signature',
          contract_alias: null, gas_used: null, transport: 'torii', gas_limit: body.fee_payment.value.gas_limit,
          fee_payment: fee, payload_digest_hex: contractPayloadDigestHex(body.payload) }
      });
    } catch (error) {
      testError ??= error;
      send({}, 500);
    }
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    await mkdir(network);
    await mkdir(path.join(project, 'artifacts/compiled/dlmm'), { recursive: true });
    await writeFile(path.join(project, 'artifacts/compiled/dlmm/dlmm_router.to'), 'fixture');
    await writeFile(client, `chain = "isolated"
network_id = "${networkId}"
torii_url = "http://127.0.0.1:${server.address().port}/"
[account]
chain_discriminant = ${prefix}
public_key = "ed0120${pub.toString('hex').toUpperCase()}"
private_key = "802620${secret.toString('hex').toUpperCase()}"
`, { mode: 0o600 });
    await writeRegistryModuleAtomic({
      sourceEnv: 'local', status: 'ready', networkId,
      contracts: ['pool', 'router'].map(name => ({
        contractKey: 'dlmm.dlmm_' + name, contractAddress: name, chainDiscriminant: prefix,
        dataspaceAlias: 'universal', dataspaceId: '0', codeHashHex: code, abiHashHex: abi,
        entrypoints: name === 'pool' ? { views: ['pool_config'], calls: [] } : { views: ['quote_direct'], calls: ['route_swap'] }
      }))
    }, path.join(root, 'soraswapRegistry.ts'));
    await writeFile(verifier, `#!${process.execPath}
const data = require('node:fs').readFileSync(0);
const offset = 4 + data.readUInt32LE(0);
if (JSON.parse(data.subarray(4, offset)).entrypoint !== 'route_swap' ||
    data.subarray(offset).toString('hex') !== '01020304') process.exit(1);
console.log(JSON.stringify({network_id: '${networkId}', tx_hash_hex: '${hash}'}));
`, { mode: 0o700 });
    const result = await promisify(execFile)(process.execPath, ['scripts/verify-local-mcp.mjs'], {
      env: { PATH: process.env.PATH, SORASWAP_ROOT: project, SORASWAP_LOCALNET_DIR: network,
        SORASWAP_CLIENT_CONFIG: client, SORASWAP_CONTRACT_DEPLOY_BIN: verifier },
      timeout: 90000
    }).catch(error => { throw testError || error; });
    if (testError) throw testError;
    expect(JSON.parse(result.stdout)).toMatchObject({ hash, outcome: 'succeeded', netDebited: '76', netReceived: '2' });
    expect(submitted).toBe(1);
    expect(calls.filter(name => name === 'route_swap')).toHaveLength(4);
    const saved = JSON.parse(await readFile(budget, 'utf8'));
    expect(saved).toMatchObject({ lastHash: hash, remaining: { [xor]: '2380' } });
    expect(saved.pendingHash).toBeUndefined();
  } finally {
    secret.fill(0);
    server.close();
    await rm(root, { force: true, recursive: true });
  }
}, 100000);
