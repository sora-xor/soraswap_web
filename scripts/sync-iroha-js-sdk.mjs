// Rebuild the pinned SDK bundles for the browser and the release tools.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import { irohaRoot } from './iroha-workspace.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const vendor = path.join(root, 'vendor/iroha-js');
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'soraswap-iroha-sdk-'));
const out = path.join(stage, 'bundles');
const current = '13ec0d22533068e3ee42e95cd396f4e5549c1199';

function checkout(commit) {
  const dir = path.join(stage, commit);
  fs.mkdirSync(dir);
  const archive = path.join(dir, 'sdk.tar');
  execFileSync('git', ['-C', irohaRoot, 'archive', '-o', archive, commit, 'javascript/iroha_js']);
  execFileSync('tar', ['-xf', archive, '-C', dir]);
  for (const patch of ['approval-permissions.patch', 'browser-sccp.patch']) {
    execFileSync('git', ['apply', path.join(vendor, patch)], { cwd: dir });
  }
  const sdk = path.join(dir, 'javascript/iroha_js');
  execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: sdk,
    stdio: 'inherit'
  });
  fs.cpSync(path.join(sdk, 'src'), path.join(sdk, 'dist'), { recursive: true });
  return sdk;
}

function browser(sdk, modules, outdir) {
  return build({
    absWorkingDir: sdk,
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
    'export {deriveContractAddress} from "./dist/smartContractDeployment.js";',
    'export {AccountAddress} from "./dist/address.js";',
    'export {publicKeyFromPrivate,signEd25519} from "./dist/crypto.js";'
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
  fs.rmSync(path.join(vendor, 'chunks'), { recursive: true, force: true });
  fs.cpSync(out, vendor, { recursive: true });
  fs.writeFileSync(path.join(vendor, 'asset-identifiers.d.ts'), 'export { assetDefinitionIdFromSeed } from "./index.js";\n');
  for (const name of ['browser', 'contract-payload', 'index', 'connect.browser']) {
    fs.copyFileSync(path.join(sdk, name + '.d.ts'), path.join(vendor, name + '.d.ts'));
  }
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
