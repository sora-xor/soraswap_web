import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = fileURLToPath(new URL('../../', import.meta.url));

const distDir = path.join(rootDir, 'dist');
const indexPath = path.join(distDir, 'index.html');
const bootPath = path.join(distDir, 'boot.js');

if (!fs.existsSync(indexPath)) {
  throw new Error('dist/index.html does not exist. Run the IPFS build first.');
}

if (!fs.existsSync(bootPath)) {
  throw new Error('dist/boot.js does not exist. Ensure public/boot.js is included in the Vite build.');
}

const indexHtml = fs.readFileSync(indexPath, 'utf8');
const moduleScriptPattern =
  /<script\s+type="module"\s+crossorigin\s+src="([^"]+)"><\/script>/;
const match = indexHtml.match(moduleScriptPattern);

if (!match && !indexHtml.includes('data-soraswap-entry=')) {
  throw new Error('Unable to find the SoraSwap module entry in dist/index.html.');
}
const prepared = match
  ? indexHtml.replace(moduleScriptPattern, `<script src="./boot.js" data-soraswap-entry="${match[1]}"></script>`)
  : indexHtml;
fs.writeFileSync(indexPath, prepared);

const IPFS_FALLBACK_VIEWS = ['wallet', 'defi', 'swap', 'launchpad', 'crosschain', 'more'];
const IPFS_SWAP_TOKENS = ['xor', 'n3x', 'usdt', 'usdc', 'kusd'];
const ROUTE_FALLBACK_PATHS = [
  ...IPFS_FALLBACK_VIEWS,
  'launchpad/create',
  'launchpad/auction',
  ...IPFS_SWAP_TOKENS.flatMap((from) =>
    IPFS_SWAP_TOKENS.filter((to) => to !== from).map((to) => `swap/${from}/${to}`)
  ),
];

for (const route of ROUTE_FALLBACK_PATHS) {
  const directory = path.join(distDir, route);
  fs.mkdirSync(directory, { recursive: true });
  const assetPath = '../'.repeat(route.split('/').length) + 'assets/';
  fs.writeFileSync(path.join(directory, 'index.html'), prepared.replaceAll('./assets/', assetPath));
  for (const file of ['boot.js', 'favicon.svg']) {
    fs.copyFileSync(path.join(distDir, file), path.join(directory, file));
  }
}
