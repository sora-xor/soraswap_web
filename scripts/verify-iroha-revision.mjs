import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { irohaRevision, irohaRoot } from './iroha-workspace.mjs';

function requirePin(label, revision) {
  if (revision !== irohaRevision) {
    throw new Error(`${label} reports ${revision || 'no revision'}, expected ${irohaRevision}`);
  }
}

export function checkToolchainVersions({ iroha3d, kagami, iroha }) {
  for (const [name, version] of Object.entries({ iroha3d, kagami })) {
    const parsed = /^(\S+) \S+ \(source ([0-9a-f]{40})\)$/u.exec(version.trim());
    requirePin(`Localnet ${name}`, parsed?.[1] === name ? parsed[2] : undefined);
  }
  requirePin('Localnet iroha CLI', JSON.parse(iroha).client_git_sha);
}

export function checkNativeRevision(verification, load) {
  if (!verification.ok) {
    throw new Error(`Native binding verification failed (${verification.status || 'unknown'}). Run npm run build:native in the pinned javascript/iroha_js checkout.`);
  }
  if (verification.sourceTreeClean !== true) {
    throw new Error('Pinned verification requires a native binding built from a clean checkout');
  }
  requirePin('Native binding manifest', verification.sourceGitRevision);
  requirePin('Loaded native binding', load().embeddedSourceRevision());
}

export function checkInstalledSdk(installed, vendor = new URL('../vendor/iroha-js/', import.meta.url)) {
  const source = readFileSync(new URL('SOURCE.txt', vendor), 'utf8');
  requirePin('Vendored SDK', /^SDK source: hyperledger-iroha\/iroha ([0-9a-f]{40}) \(optimizations\)\./u.exec(source)?.[1]);
  const { version } = JSON.parse(readFileSync(new URL('package.json', vendor), 'utf8'));
  if (!version?.endsWith(`-optimizations.${irohaRevision.slice(0, 10)}`)) {
    throw new Error(`Vendored SDK version ${version} does not match ${irohaRevision}. Run npm run sync:iroha-sdk.`);
  }
  // Entry points import shared chunks. Compare those too for copied npm installs.
  for (const file of readdirSync(vendor, { recursive: true })) {
    if (!file.endsWith('.mjs') && !file.endsWith('.d.ts') && file !== 'package.json' && file !== 'SOURCE.txt') continue;
    const copy = new URL(file, installed);
    if (!existsSync(copy)) {
      throw new Error(`Installed @iroha/iroha-js/${file} is missing. Run npm ci.`);
    }
    if (!readFileSync(copy).equals(readFileSync(new URL(file, vendor)))) {
      throw new Error(`Installed @iroha/iroha-js/${file} differs from the vendored SDK. Run npm ci.`);
    }
  }
}

async function checkWorkspace() {
  checkInstalledSdk(new URL('.', import.meta.resolve('@iroha/iroha-js')));
  const git = (...args) => execFileSync('git', ['-C', irohaRoot, ...args], { encoding: 'utf8' }).trim();
  requirePin('Iroha checkout', git('rev-parse', 'HEAD'));
  if (git('status', '--porcelain')) throw new Error('Pinned verification requires a clean IROHA_REPO');

  // Use the pinned SDK's checksum and snapshot loader before opening any local signer.
  const sdk = path.join(irohaRoot, 'javascript/iroha_js');
  const native = process.env.IROHA_JS_NATIVE_DIR || path.join(sdk, 'native');
  const { getNativeBinding, verifyNativeBinding } = await import(pathToFileURL(path.join(sdk, 'src/native.js')));
  checkNativeRevision(verifyNativeBinding(path.resolve(native, 'iroha_js_host.node')), getNativeBinding);
  console.log(`Verified SDK, native binding and clean Iroha checkout at ${irohaRevision}`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length === 2) {
    await checkWorkspace();
  } else if (process.argv.length === 4 && process.argv[2] === '--toolchain') {
    const cwd = path.resolve(process.argv[3]);
    // With a default client config, `tools version` would also query Torii.
    if (existsSync(path.join(cwd, 'client.toml'))) {
      throw new Error('Offline toolchain verification requires a binary directory without client.toml');
    }
    const version = (name, ...args) => execFileSync(path.join(cwd, name), args, { cwd, encoding: 'utf8' });
    checkToolchainVersions({
      iroha3d: version('iroha3d', '--version'),
      kagami: version('kagami', '--version'),
      iroha: version('iroha', '--output-format', 'json', 'tools', 'version'),
    });
    console.log(`Verified localnet iroha3d, kagami and iroha CLI at ${irohaRevision}`);
  } else {
    throw new Error('Usage: verify-iroha-revision.mjs [--toolchain /path/to/bin]');
  }
}
