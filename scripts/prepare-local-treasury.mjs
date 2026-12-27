import { randomBytes } from 'node:crypto';
import { open, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { readCanonicalClientConfig } from './canonical-client-config.mjs';
import { publicKeyFromPrivate } from './iroha-node.mjs';
import { localSoraswapPaths } from './iroha-workspace.mjs';

const { SORASWAP_ROOT, SORASWAP_LOCALNET_DIR } = process.env;
if (!SORASWAP_LOCALNET_DIR) throw new Error('SORASWAP_LOCALNET_DIR is required');
const { clientConfigPath } = localSoraswapPaths({ SORASWAP_ROOT, SORASWAP_LOCALNET_DIR });
const target = path.join(path.dirname(clientConfigPath), 'treasury.client.toml');
const local = { expectedEnvironment: 'local' };
const operator = await readCanonicalClientConfig(clientConfigPath, local);
const endpoint = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):([1-9][0-9]{0,4})$/u.exec(operator.toriiUrl);
if (!endpoint || Number(endpoint[1]) > 65535) {
  throw new Error('A loopback Kagami Torii endpoint is required');
}

// Keep only the generated public settings. Never copy the operator account or any extra sections.
const source = await readFile(clientConfigPath, 'utf8');
const chain = /^chain = "([A-Za-z0-9][A-Za-z0-9_.:-]*)"\nnetwork_id_file = "genesis\.expected_hash"\n/u.exec(source)?.[1];
const transport = /^http_transport_policy = "(ordinary|direct_loopback)"$/mu.exec(source)?.[1];
if (!chain || !transport) throw new Error('Expected a generated Kagami localnet client');

const key = randomBytes(32);
const publicKey = publicKeyFromPrivate(key, { algorithm: 'ed25519' });
const file = await open(target, 'wx', 0o600);
try {
  await file.writeFile(`chain = "${chain}"
network_id_file = "genesis.expected_hash"
torii_url = "${operator.toriiUrl}/"
http_transport_policy = "${transport}"

[transaction]
time_to_live_ms = 600000
status_timeout_ms = 300000
nonce = false

[account]
chain_discriminant = ${operator.chainDiscriminant}
private_key = "802620${key.toString('hex').toUpperCase()}"
public_key = "ed0120${publicKey.toString('hex').toUpperCase()}"
`);
  const treasury = await readCanonicalClientConfig(target, local);
  if (treasury.networkId.toString() !== operator.networkId.toString() ||
      treasury.toriiUrl !== operator.toriiUrl || treasury.chainDiscriminant !== operator.chainDiscriminant ||
      treasury.authority === operator.authority || !treasury.publicKey.equals(publicKey)) {
    throw new Error('Treasury client does not match the generated local network and key');
  }
  process.stdout.write(`${treasury.authority}\n`);
} catch (error) {
  await unlink(target);
  throw error;
} finally {
  key.fill(0);
  await file.close();
}
