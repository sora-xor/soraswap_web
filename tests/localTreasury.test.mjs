import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { readCanonicalClientConfig } from '../scripts/canonical-client-config.mjs';
import { NetworkId, publicKeyFromPrivate } from '../scripts/iroha-node.mjs';

const operatorKey = Buffer.alloc(32, 7);
const publicKey = publicKeyFromPrivate(operatorKey, { algorithm: 'ed25519' });
const networkId = NetworkId.fromBytes(Buffer.alloc(32, 3)).toString();
const run = (directory) => spawnSync(process.execPath, ['scripts/prepare-local-treasury.mjs'], {
  encoding: 'utf8',
  env: { ...process.env, SORASWAP_LOCALNET_DIR: directory, SORASWAP_CLIENT_CONFIG: 'unused.toml' },
});

const setup = async (onTestFinished, endpoint = 'http://127.0.0.1:49180/') => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'soraswap-treasury-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const client = path.join(directory, 'client.toml');
  const target = path.join(directory, 'treasury.client.toml');
  await writeFile(path.join(directory, 'genesis.expected_hash'), `${networkId}\n`);
  await writeFile(client, `chain = "local.contract-test"
network_id_file = "genesis.expected_hash"
torii_url = "${endpoint}"
http_transport_policy = "ordinary"

[transaction]
time_to_live_ms = 600000
status_timeout_ms = 300000
nonce = false

[account]
chain_discriminant = 754
private_key = "802620${operatorKey.toString('hex').toUpperCase()}"
public_key = "ed0120${publicKey.toString('hex').toUpperCase()}"
`, { mode: 0o600 });
  return { directory, client, target };
};

test('creates a private, distinct Kagami client and prints only its public I105 account', async ({ onTestFinished }) => {
  const { directory, client, target } = await setup(onTestFinished);
  const result = run(directory);
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  expect((await stat(target)).mode & 0o777).toBe(0o600);
  const treasury = await readCanonicalClientConfig(target, { expectedEnvironment: 'local' });
  expect(result.stdout).toBe(`${treasury.authority}\n`);
  expect(treasury.privateKey.equals(operatorKey)).toBe(false);
  expect(treasury.networkId.toString()).toBe(networkId);
  const settings = async (file) => (await readFile(file, 'utf8')).split('private_key =')[0];
  expect(await settings(target)).toBe(await settings(client));

  const repeat = run(directory);
  expect(repeat.status).not.toBe(0);
  expect(repeat.stderr).toMatch(/EEXIST/u);
  expect(repeat.stdout).toBe('');
  expect((await readCanonicalClientConfig(target)).authority).toBe(treasury.authority);
});

test.for(['https://taira.sora.org/', 'http://localhost:49180@example.org/', 'http://127.0.0.1:49180/path'])(
  'rejects a non-localnet endpoint %s before creating credentials',
  async (endpoint, { onTestFinished }) => {
    const { directory, target } = await setup(onTestFinished, endpoint);
    const result = run(directory);
    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(/loopback/u);
    expect(result.stderr).not.toContain(operatorKey.toString('hex'));
    await expect(stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
  }
);
