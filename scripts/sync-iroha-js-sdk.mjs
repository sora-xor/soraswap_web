// Rebuild the pinned SDK bundles for the browser and the release tools.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import { irohaRevision as current, irohaRoot } from './iroha-workspace.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const vendor = path.join(root, 'vendor/iroha-js');
const check = process.argv[2] === '--check';
if (process.argv.length !== (check ? 3 : 2)) {
  throw new Error('Usage: sync-iroha-js-sdk.mjs [--check]');
}
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'soraswap-iroha-sdk-'));
const out = path.join(stage, 'bundles');

function checkout(commit) {
  const dir = path.join(stage, commit);
  fs.mkdirSync(dir);
  const archive = path.join(dir, 'sdk.tar');
  execFileSync('git', ['-C', irohaRoot, 'archive', '-o', archive, commit, 'javascript/iroha_js',
    'fixtures/connect/session_vectors.json', 'fixtures/connect/relay_frames_v1.json',
    'fixtures/norito_rpc/transaction_payloads.json']);
  execFileSync('tar', ['-xf', archive, '-C', dir]);
  for (const patch of [
    'approval-permissions.patch', 'browser-sccp.patch', 'account-commitment.patch', 'canonical-public-key.patch',
    'deployment-block-hash.patch', 'contract-state-key.patch'
  ]) {
    execFileSync('git', ['apply', path.join(vendor, patch)], { cwd: dir });
  }
  const sdk = path.join(dir, 'javascript/iroha_js');
  execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: sdk,
    stdio: 'inherit'
  });
  fs.cpSync(path.join(sdk, 'src'), path.join(sdk, 'dist'), { recursive: true });
  return sdk;
}

// Rust ivm_abi StateValueRecordV1 keys produced by Torii's canonical key encoder.
async function verifyStateMapKeys() {
  const { decodeContractStateKey, decodeContractNamePointer } = await import(pathToFileURL(path.join(out, 'browser.mjs')));
  // C10 WsvHost emission for the reserved launchpad position.
  const name = Buffer.from('0003010000003b4e5254300000b73a6bf4d29e5b67bc7360d7dc5ea5b9001300000000000000f03cee0fa8700add02126c61756e63687061645f6578656375746f725f588b6bc370a8941c9e0be619847d54a4185a4cf42fa720d00f7653fcf21be1', 'hex');
  assert.equal(decodeContractNamePointer(name), 'launchpad_executor');
  const vectors = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/stateMapKeys.json'), 'utf8'));
  for (const [type, cases] of Object.entries(vectors)) {
    for (const [key, suffix] of Object.entries(cases)) {
      assert.equal(decodeContractStateKey(suffix, type), key);
    }
  }
}

// Torii drafts carry the bare payload. Rust RPC fixtures wrap it in a Norito frame.
async function verifyTransactionIntents() {
  const { browserTransactionIntentHashHex } = await import(pathToFileURL(path.join(out, 'browser.mjs')));
  const vectors = JSON.parse(fs.readFileSync(
    path.join(stage, current, 'fixtures/norito_rpc/transaction_payloads.json'), 'utf8'
  ));
  assert.ok(vectors.length > 0);
  for (const vector of vectors) {
    const frame = Buffer.from(vector.payload_base64, 'base64');
    assert.equal(frame.toString('ascii', 0, 4), 'NRT0');
    const payload = frame.subarray(40);
    assert.equal(frame.readBigUInt64LE(23), BigInt(payload.length));
    assert.equal(browserTransactionIntentHashHex(payload, 753), vector.signed_hash, vector.name);
  }
}

// Replay the pinned Rust wallet frame against the actual staged browser bundles.
// Only the socket and Torii response are simulated. No fixture enters the app.
async function verifyConnect() {
  const fixture = name => JSON.parse(fs.readFileSync(
    path.join(stage, current, 'fixtures/connect', name + '.json'), 'utf8'
  ));
  const vectors = fixture('session_vectors');
  const { approval, tokens } = vectors;
  const { NetworkId, createConnectSessionPreview, createConnectAppSession, toHex } =
    await import(pathToFileURL(path.join(out, 'connect-browser.mjs')));
  const { ToriiBrowserClient } = await import(pathToFileURL(path.join(out, 'torii-browser.mjs')));
  const node = 'https://torii.example';
  const networkId = NetworkId.parse(vectors.network_id);
  const preview = createConnectSessionPreview({
    node, networkId, nonce: Buffer.from(vectors.nonce_hex, 'hex'),
    appKeyPair: {
      publicKey: Buffer.from(vectors.app_pk_hex, 'hex'),
      privateKey: Buffer.from(vectors.app_sk_hex, 'hex')
    }
  });
  assert.equal(preview.sidBase64Url, vectors.sid_base64url);
  const torii = new ToriiBrowserClient(node, {
    networkId,
    fetchImpl: async (_url, init) => Response.json({
      ...JSON.parse(init.body),
      account_id_hex: approval.account_canonical_hex, kind: 'single_key', curve_id: 2, algorithm: approval.signature_algorithm,
      controller: { status: 'absent' }
    })
  });
  class FixtureSocket extends EventTarget {
    readyState = 1;
    send() {}
    close() { this.dispatchEvent(new Event('close')); }
  }
  const session = createConnectAppSession({
    preview, baseUrl: node, webSocketImpl: FixtureSocket,
    session: { sid: preview.sidBase64Url, token_app: tokens.app, token_relay: tokens.relay },
    inspectAccountIdentity: (id, options) => torii.inspectAccountIdentity(id, options)
  });
  session.socket.dispatchEvent(new Event('open'));
  const data = Uint8Array.from(Buffer.from(fixture('relay_frames_v1').approve.hex, 'hex'));
  session.socket.dispatchEvent(new MessageEvent('message', { data: data.buffer }));
  const verified = await session.waitForApproval();
  assert.equal(verified.accountId, approval.account_id);
  assert.equal(verified.signingAlgorithm, approval.signature_algorithm);
  assert.equal(toHex(verified.signingPublicKey), approval.account_public_key_hex);
  assert.equal(toHex(verified.walletCiphertext), approval.wallet_ct_hex);
  assert.deepEqual(verified.permissionBytes, Uint8Array.of(0));
  session.socket.close();
}

function stageMetadata(sdk) {
  const { packages } = JSON.parse(fs.readFileSync(path.join(sdk, 'package-lock.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(vendor, 'package.json'), 'utf8'));
  manifest.version = `${packages[''].version}-optimizations.${current.slice(0, 10)}`;
  fs.writeFileSync(path.join(out, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  fs.writeFileSync(path.join(out, 'SOURCE.txt'), [
    `SDK source: hyperledger-iroha/iroha ${current} (optimizations).`,
    'The browser and Node bundles are built from this revision.',
    'approval-permissions.patch exposes the verified controller algorithm and wallet-signed permission bytes.',
    'account-commitment.patch uses SDK AccountIdBytes for I105 and strict Ed25519 decoding for manifest signer fields.',
    'canonical-public-key.patch supplies the signing public key required by Torii for committed identities.',
    'deployment-block-hash.patch checks the exact marked block hash returned by Torii deployment state.',
    'contract-state-key.patch decodes Torii StateValueRecordV1 keys and Name pointers in committed contract events.',
    'browser-sccp.patch adds registry and transfer reads with Torii account inspection and types the TON testnet route.',
    'Run npm ci and then IROHA_REPO=/path/to/iroha npm run sync:iroha-sdk to reproduce the bundles.',
    ''
  ].join('\n'));

  const licenses = [];
  for (const [relative, dependency] of Object.entries(packages)) {
    if (!relative || dependency.dev) continue;
    const dir = path.join(sdk, relative);
    const file = fs.readdirSync(dir).find((name) => /^licen[cs]e(?:_MIT)?$/i.test(name));
    if (!file) throw new Error(`Missing SDK dependency license in ${relative}`);
    const name = relative.split('node_modules/').at(-1);
    licenses.push(`${name} ${dependency.version}\n${fs.readFileSync(path.join(dir, file), 'utf8').trim()}`);
  }
  fs.writeFileSync(path.join(out, 'THIRD-PARTY-LICENSES.txt'), licenses.join('\n\n') + '\n');

  // Refresh the public entry points and all vendored transitive declarations together.
  for (const dir of ['', 'dist']) {
    fs.mkdirSync(path.join(out, dir), { recursive: true });
    for (const file of fs.readdirSync(path.join(vendor, dir))) {
      if (file.endsWith('.d.ts') && file !== 'asset-identifiers.d.ts') {
        fs.copyFileSync(path.join(sdk, dir, file), path.join(out, dir, file));
      }
    }
  }
  fs.writeFileSync(path.join(out, 'asset-identifiers.d.ts'), 'export { assetDefinitionIdFromSeed } from "./index.js";\n');
  return manifest.version;
}

function publishBundles(version) {
  const lockPath = path.join(root, 'package-lock.json');
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  const link = lock.packages['node_modules/@iroha/iroha-js'];
  const entry = lock.packages['vendor/iroha-js'];
  assert.ok(link?.link && link.resolved === 'vendor/iroha-js' && entry?.name === '@iroha/iroha-js',
    'Expected the local @iroha/iroha-js dependency in package-lock.json');

  if (check) {
    // A matching version alone does not prove the SDK was built from this commit.
    const stale = fs.readdirSync(out, { recursive: true }).filter((file) => {
      const staged = path.join(out, file);
      if (!fs.statSync(staged).isFile()) return false;
      const checkedIn = path.join(vendor, file);
      return !fs.existsSync(checkedIn) || !fs.readFileSync(staged).equals(fs.readFileSync(checkedIn));
    });
    for (const file of fs.readdirSync(path.join(vendor, 'chunks'))) {
      if (!fs.existsSync(path.join(out, 'chunks', file))) stale.push(`chunks/${file}`);
    }
    if (entry.version !== version) stale.push('package-lock.json');
    if (stale.length) {
      throw new Error(`SDK files differ from ${current}: ${stale.join(', ')}. Run npm run sync:iroha-sdk.`);
    }
    console.log(`Verified generated SDK bundles, declarations and lockfile at ${current}`);
    return;
  }

  fs.rmSync(path.join(vendor, 'chunks'), { recursive: true, force: true });
  fs.cpSync(out, vendor, { recursive: true });
  if (entry.version !== version) {
    entry.version = version;
    fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n');
  }
}

function browser(sdk, modules, outdir) {
  // sm-crypto-v2 has a dynamic Node crypto import for runtimes without Web Crypto.
  // Keep even that branch browser-only in the static SoraFS bundle.
  fs.writeFileSync(path.join(sdk, 'dist/webcrypto.js'), 'export const webcrypto = globalThis.crypto;');
  return build({
    absWorkingDir: sdk,
    alias: { crypto: './dist/webcrypto.js' },
    entryPoints: Object.fromEntries(
      Object.entries(modules).map(([name, file]) => [name, './dist/' + file + '.js'])
    ),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    splitting: true,
    chunkNames: 'chunks/[name]-[hash]',
    minify: true,
    outExtension: { '.js': '.mjs' },
    outdir
  });
}

try {
  const sdk = checkout(current);
  fs.writeFileSync(path.join(sdk, 'dist/asset-identifiers.js'),
    'export { assetDefinitionIdFromSeed } from "./settlementIdentifiers.js";');
  await browser(
    sdk,
    {
      browser: 'browser',
      'asset-identifiers': 'asset-identifiers',
      'canonical-request': 'canonicalRequest',
      'connect-browser': 'connect.browser',
      'torii-browser': 'toriiBrowserClient',
      'contract-payload': 'contractPayload',
      'smart-contract-deployment': 'smartContractDeployment'
    },
    out
  );
  const exports = [
    'export {NetworkId,buildCanonicalJsonRequest} from "./dist/canonicalRequest.js";',
    'export {buildRegisterSmartContractCodeInstruction} from "./dist/instructionBuilders.js";',
    'export {deriveContractAddress} from "./dist/smartContractDeployment.js";',
    'export {AccountIdBytes} from "./dist/accountIdCommitment.js";',
    'export {publicKeyFromPrivate} from "./dist/crypto.browser.js";export {signEd25519} from "./dist/crypto.js";'
  ].join('');
  await build({
    stdin: { contents: exports, resolveDir: sdk },
    bundle: true,
    minify: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    banner: {
      js: "import {createRequire as __makeRequire} from 'node:module';const require=__makeRequire(import.meta.url);"
    },
    outfile: path.join(out, 'node.mjs')
  });
  const version = stageMetadata(sdk);
  await verifyStateMapKeys();
  await verifyTransactionIntents();
  await verifyConnect();
  publishBundles(version);
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
