import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { blake2b } from '@noble/hashes/blake2.js';
import { contractPayloadDigestHex } from '@iroha/iroha-js/contract-payload';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createBot, OneShotBudget } from '../scripts/mcp-bot';
import { readBudget } from '../scripts/mcp-budget';

const fixture = vi.hoisted(() => ({
  verifier: vi.fn(), finality: vi.fn(), probes: vi.fn(),
  hash: '31dd729125a717fc12f55d403c23d164d8090910572744f076a2364a6ab454ef',
  code: '11'.repeat(32), abi: '22'.repeat(32)
}));
vi.mock('node:child_process', () => ({
  execFile: (bin: string, args: string[], options: { signal: AbortSignal }, done: (error: null, reply: string) => void) => ({
    stdin: {
      on() { return this; },
      end(input: Buffer) {
        const reply = fixture.verifier(bin, args, { ...options, input });
        if (reply) done(null, reply.stdout);
      }
    }
  })
}));
vi.mock('@/generated/soraswapRegistry', () => ({
  generatedSoraswapRegistry: {
    sourceEnv: 'local', status: 'ready', networkId: 'local',
    contracts: ['pool', 'router'].map(name => ({
      contractKey: 'dlmm.dlmm_' + name, contractAddress: name, chainDiscriminant: 42, dataspaceAlias: 'universal',
      codeHashHex: fixture.code, abiHashHex: fixture.abi,
      entrypoints: name === 'pool' ? { views: ['pool_config'], calls: [] } : { views: ['quote_direct'], calls: ['route_swap'] }
    }))
  }
}));
vi.mock('@/services/torii', () => ({
  toriiClient: {
    probeEndpoint: fixture.probes,
    fetchAccountAssets: async () => ({ items: [{ account_id: 'alice', asset: 'XOR', quantity: '10', scope: 'global' }] })
  },
  waitForPipelineTransactionStatus: fixture.finality
}));
vi.mock('@/services/assets', async importOriginal => ({
  ...await importOriginal<typeof import('@/services/assets')>(),
  resolveTokenAssetMetadata: async (_url: string, token: string) => ({ id: token, token, scale: 2, balanceScopePolicy: 'Global' })
}));

const signer = {
  networkId: 'local', prefix: 42, authority: 'alice', toriiUrl: 'http://127.0.0.1:8080',
  authorize: vi.fn(async (_path: string, body: string) => ({ method: 'POST', headers: {}, body })),
  sign: vi.fn(() => ({ publicKeyHex: 'a'.repeat(64), signatureBase64: Buffer.alloc(64, 7).toString('base64') }))
};
let dir: string;
const paths = { verifier: process.execPath, artifact: process.execPath, client: 'fixture', budget: '' };
const bytes = Buffer.from([1, 2, 3, 4]);
const message = Buffer.from(blake2b(bytes, { dkLen: 32 }));
message[31] |= 1;

let dispatched: unknown;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'mcp-bot-'));
  paths.budget = path.join(dir, 'budget.json');
  writeFileSync(paths.budget, JSON.stringify({
    authority: signer.authority, networkId: signer.networkId, maxSlippageBps: 25, remaining: { XOR: '3' }
  }), { mode: 0o600 });
  dispatched = undefined;
  fixture.probes.mockResolvedValue({ networkId: 'local' });
  fixture.verifier.mockReturnValue({ stdout: JSON.stringify({ network_id: 'local', tx_hash_hex: fixture.hash }) });
  fixture.finality.mockResolvedValue({ outcome: 'succeeded', status: { status: { block_height: 12 } } });
  vi.stubGlobal('fetch', vi.fn(async (url: URL, request: RequestInit) => {
    const body = JSON.parse(request.body as string);
    const fields = {
      dataspace: 'universal', entrypoint: body.entrypoint, contract_address: body.contract_address,
      code_hash_hex: fixture.code, abi_hash_hex: fixture.abi
    };
    if (url.pathname === '/v1/contracts/view') {
      const result = body.entrypoint === 'pool_config' ? ['XOR', 'USDT', 'vault', '3000', '100', '0'] : '10';
      return Response.json({ ok: true, ...fields, result });
    }
    if (url.pathname === '/v1/contracts/call/simulate') {
      return Response.json({ ok: true, ...fields, gas_limit: body.gas_limit, normalized_payload: body.payload,
        gas_used: 2000000, queued_instructions: [], result: '10', error: null, vm_diagnostic: null, fault: null });
    }
    if (url.pathname !== '/v1/contracts/call') throw new Error('unexpected path');
    const submitted = !!body.signature_b64;
    if (submitted) dispatched = { body, state: readBudget(paths.budget, signer) };
    const hash = submitted ? fixture.hash : null;
    const receipt = {
      ...fields, tx_hash_hex: hash, entrypoint_hash_hex: hash
    };
    return Response.json({
      ok: true, ...receipt, submitted, creation_time_ms: body.creation_time_ms, transaction_ttl_ms: body.transaction_ttl_ms,
      pipeline_status: null, transaction_payload_b64: submitted ? null : bytes.toString('base64'),
      signing_message_b64: submitted ? null : message.toString('base64'),
      operation_receipt: {
        ...receipt, operation_kind: 'contract_call', status: submitted ? 'submitted' : 'pending_signature',
        contract_alias: null, gas_used: null, transport: 'torii', gas_limit: body.fee_payment.value.gas_limit,
        fee_payment: body.fee_payment, payload_digest_hex: contractPayloadDigestHex(body.payload)
      }
    });
  }));
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

async function trade(config: Parameters<typeof createBot>[0] = paths, signal = new AbortController().signal) {
  const bot = createBot(config, signer, false);
  const quote = await bot.call('soraswap_quote', { pay: 'XOR', receive: 'USDT', amountIn: '2' }, signal);
  const run = () => bot.call('soraswap_swap', { quoteId: quote.quoteId }, signal);
  return { quote, run };
}

test('simulates, checks verifier framing, signs only the bound spot call and reserves before dispatch', async () => {
  const { quote, run } = await trade();
  expect(quote).toMatchObject({ minimumOut: '9.98', slippageBps: 25 });
  expect(await run()).toEqual({
    hash: fixture.hash, outcome: 'succeeded', blockHeight: 12, feeLimits: [], gasLimit: 2_400_000, meteredBytes: 94
  });
  const [bin, args, opts] = fixture.verifier.mock.calls[0];
  expect(bin).toBe(paths.verifier);
  expect(args).toEqual(['verify-call', '--config', paths.client, '--artifact', paths.artifact]);
  const frame = opts.input as Buffer;
  const end = 4 + frame.readUInt32LE(0);
  expect(frame.subarray(end)).toEqual(bytes);
  expect(JSON.parse(frame.toString('utf8', 4, end))).toMatchObject({
    authority: 'alice', contract_address: 'router', entrypoint: 'route_swap', signing_message_hex: message.toString('hex'),
    payload: { amount_in: '2', input_is_base: '1', min_out: '9.98' }, fee_payment: { value: { gas_limit: 2400000 } }
  });
  expect(signer.sign).toHaveBeenCalledWith(message);
  expect(dispatched).toMatchObject({
    body: { entrypoint: 'route_swap', public_key_hex: 'a'.repeat(64) },
    state: { remaining: { XOR: '1' }, pendingHash: fixture.hash }
  });
  expect(readBudget(paths.budget, signer).pendingHash).toBeUndefined();
  expect(await run()).toMatchObject({ code: 'invalid_quote', hash: fixture.hash });
  expect(signer.sign).toHaveBeenCalledOnce();
});

test('never signs or leaks diagnostics when the local proof mismatches', async () => {
  fixture.verifier.mockReturnValue({ stdout: JSON.stringify({ network_id: 'wrong', tx_hash_hex: fixture.hash }) });
  const { run } = await trade();
  expect(await run()).toMatchObject({ code: 'trade_blocked', error: expect.stringMatching(/Native verification/) });
  expect(signer.sign).not.toHaveBeenCalled();
  expect(dispatched).toBeUndefined();
  expect(readBudget(paths.budget, signer).remaining).toEqual({ XOR: '3' });
});

test('a disposable signer verifies public identity and intent and can spend only once', async () => {
  const budget = new OneShotBudget({
    networkId: signer.networkId, authority: signer.authority, maxSlippageBps: 25, remaining: { XOR: '10' }
  });
  const config = { ...paths, budget, client: { publicKeyHex: 'a'.repeat(64) } };
  expect(await (await trade(config)).run()).toMatchObject({ hash: fixture.hash, outcome: 'succeeded' });
  const [, args, { input }] = fixture.verifier.mock.calls[0];
  expect(args).toEqual(['verify-public-call', '--artifact', paths.artifact]);
  const offset = 4 + input.readUInt32LE(0);
  expect(JSON.parse(input.toString('utf8', 4, offset))).toEqual({
    network_id: 'local', chain_discriminant: 42, signer_public_key_hex: config.client.publicKeyHex
  });
  expect(input.subarray(offset + 4 + input.readUInt32LE(offset))).toEqual(bytes);
  expect(readBudget(budget, signer)).toMatchObject({ remaining: { XOR: '8' }, lastHash: fixture.hash });
  expect(await (await trade(config)).run()).toMatchObject({ code: 'execution_disabled' });
  expect(signer.sign).toHaveBeenCalledTimes(1);
});

test('reports the paired pool check on a refused direct quote without relaying upstream detail', async () => {
  const original = globalThis.fetch;
  vi.stubGlobal('fetch', (url: URL, request: RequestInit) =>
    JSON.parse(request.body as string).entrypoint === 'quote_direct'
      ? Promise.resolve(Response.json({ message: 'untrusted detail' }, { status: 422 }))
      : original(url, request));
  const { quote } = await trade();
  expect(quote.error).toMatch(/422.*pool code hash/);
  expect(quote.error).not.toContain('untrusted detail');
  expect(signer.sign).not.toHaveBeenCalled();
});

test('a client without a budget can quote but cannot execute', async () => {
  const { run } = await trade({ ...paths, budget: '' });
  expect(await run()).toMatchObject({ code: 'execution_disabled' });
  expect(signer.sign).not.toHaveBeenCalled();
  expect(dispatched).toBeUndefined();
});

test('cancellation while checking native intent stops signing and dispatch', async () => {
  const controller = new AbortController();
  fixture.verifier.mockImplementationOnce((_bin, _args, { signal }) => {
    controller.abort();
    expect(signal.aborted).toBe(true);
    return { stdout: JSON.stringify({ network_id: 'local', tx_hash_hex: fixture.hash }) };
  });
  const { run } = await trade(paths, controller.signal);
  await expect(run()).rejects.toMatchObject({ name: 'AbortError' });
  expect(signer.sign).not.toHaveBeenCalled();
  expect(dispatched).toBeUndefined();
  expect(readBudget(paths.budget, signer).remaining).toEqual({ XOR: '3' });
});
