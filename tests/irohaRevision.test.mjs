import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test, vi } from 'vitest';
import { irohaRevision } from '../scripts/iroha-workspace.mjs';
import { checkInstalledSdk, checkNativeRevision, checkToolchainVersions } from '../scripts/verify-iroha-revision.mjs';

const verified = { ok: true, sourceGitRevision: irohaRevision, sourceTreeClean: true };
const other = '0'.repeat(40);

test('the vendored SDK source and installed package version match the workspace pin', () => {
  checkInstalledSdk(new URL('../node_modules/@iroha/iroha-js/', import.meta.url));
  const source = readFileSync(new URL('../vendor/iroha-js/SOURCE.txt', import.meta.url), 'utf8');
  const pkg = JSON.parse(readFileSync(new URL('../node_modules/@iroha/iroha-js/package.json', import.meta.url)));
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url)));
  expect(lock.packages['vendor/iroha-js'].version).toBe(pkg.version);
  expect(source.split('\n')[0]).toBe(`SDK source: hyperledger-iroha/iroha ${irohaRevision} (optimizations).`);
  expect(pkg.version.endsWith(`-optimizations.${irohaRevision.slice(0, 10)}`)).toBe(true);
});

function sdkCopies(onTestFinished) {
  const root = mkdtempSync(path.join(tmpdir(), 'soraswap-sdk-check-'));
  onTestFinished(() => rmSync(root, { recursive: true }));
  return ['vendor', 'installed'].map((name) => {
    const dir = pathToFileURL(path.join(root, name) + path.sep);
    mkdirSync(new URL('chunks/', dir), { recursive: true });
    writeFileSync(new URL('SOURCE.txt', dir), `SDK source: hyperledger-iroha/iroha ${irohaRevision} (optimizations).`);
    writeFileSync(new URL('package.json', dir), JSON.stringify({ version: `0.0.3-optimizations.${irohaRevision.slice(0, 10)}` }));
    writeFileSync(new URL('browser.mjs', dir), 'import "./chunks/shared.mjs";');
    writeFileSync(new URL('chunks/shared.mjs', dir), 'export default true;');
    return dir;
  });
}

test('rejects a stale shared SDK chunk even when the entry points match', ({ onTestFinished }) => {
  const [vendor, installed] = sdkCopies(onTestFinished);
  writeFileSync(new URL('chunks/shared.mjs', installed), 'export default false;');
  expect(() => checkInstalledSdk(installed, vendor)).toThrow(/shared\.mjs differs/);
});

test('reports missing installed SDK types with the recovery command', ({ onTestFinished }) => {
  const [vendor, installed] = sdkCopies(onTestFinished);
  writeFileSync(new URL('browser.d.ts', vendor), 'export {};');
  expect(() => checkInstalledSdk(installed, vendor)).toThrow(/browser\.d\.ts is missing.*npm ci/);
});

test('rejects a stale version even when npm links directly to the vendored SDK', ({ onTestFinished }) => {
  const [vendor] = sdkCopies(onTestFinished);
  writeFileSync(new URL('package.json', vendor), JSON.stringify({ version: '0.0.3' }));
  expect(() => checkInstalledSdk(vendor, vendor)).toThrow(/Vendored SDK version/);
});

test('each localnet tool must report the full pin even when the package version matches', () => {
  const versions = (revision) => ({
    iroha3d: `iroha3d 2.0.0-rc.2.0 (source ${revision})\n`,
    kagami: `kagami 2.0.0-rc.2.0 (source ${revision})\n`,
    iroha: JSON.stringify({ client_git_sha: revision, server_version: null }),
  });
  const valid = versions(irohaRevision);
  checkToolchainVersions(valid);
  for (const tool of Object.keys(valid)) {
    for (const invalid of [other, irohaRevision.slice(0, 10), 'unknown']) {
      expect(() => checkToolchainVersions({ ...valid, [tool]: versions(invalid)[tool] })).toThrow(tool);
    }
  }
  expect(() => checkToolchainVersions({ ...valid, kagami: valid.iroha3d })).toThrow('kagami');
});

test('refuses to run the version probe with a default client configuration', ({ onTestFinished }) => {
  const bin = mkdtempSync(path.join(tmpdir(), 'soraswap-tools-'));
  onTestFinished(() => rmSync(bin, { recursive: true }));
  writeFileSync(path.join(bin, 'client.toml'), '');
  const script = fileURLToPath(new URL('../scripts/verify-iroha-revision.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, '--toolchain', bin], { encoding: 'utf8' });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('without client.toml');
});

test('rejects missing, dirty and mismatched native provenance before loading code', () => {
  const load = vi.fn();
  for (const invalid of [{ ok: false }, { sourceTreeClean: false }, { sourceGitRevision: other }]) {
    expect(() => checkNativeRevision({ ...verified, ...invalid }, load)).toThrow(/native binding/i);
  }
  expect(load).not.toHaveBeenCalled();
});

test('the loaded native module must also report the pinned commit', () => {
  const load = (revision) => () => ({ embeddedSourceRevision: () => revision });
  checkNativeRevision(verified, load(irohaRevision));
  expect(() => checkNativeRevision(verified, load(other))).toThrow(/Loaded native binding/);
});
