import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const candidates = ['../../../iroha/', '../../iroha/'].map(
  (relative) => fileURLToPath(new URL(relative, import.meta.url))
);
export const irohaRoot = path.resolve(process.env.IROHA_REPO ||
  candidates.find((dir) => existsSync(path.join(dir, 'javascript/iroha_js/package.json'))) ||
  candidates[0]
);
