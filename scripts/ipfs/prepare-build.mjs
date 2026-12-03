import fs from 'node:fs';
import path from 'node:path';
import { rootDir } from './shared.mjs';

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

if (!match) {
  if (indexHtml.includes('data-soraswap-entry=')) {
    process.exit(0);
  }

  throw new Error('Unable to find the Vite module entry script in dist/index.html.');
}

const bootScript = `<script src="./boot.js" data-soraswap-entry="${match[1]}"></script>`;
fs.writeFileSync(indexPath, indexHtml.replace(moduleScriptPattern, bootScript));
