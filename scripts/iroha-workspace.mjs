import { accessSync, constants, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Shared by the SDK generator and the optional pinned localnet verification.
export const irohaRevision = '808e759c1895dc1ebd0cde6716cc04468ed8ff21';

const candidates = ['../../../iroha/', '../../iroha/'].map(
  (relative) => fileURLToPath(new URL(relative, import.meta.url))
);
export const irohaRoot = path.resolve(process.env.IROHA_REPO ||
  candidates.find((dir) => existsSync(path.join(dir, 'javascript/iroha_js/package.json'))) ||
  candidates[0]
);

// Cargo resolves a relative CARGO_TARGET_DIR from the Iroha build directory.
export const irohaCliPath = process.env.SORASWAP_IROHA_CLI_BIN
  ? path.resolve(process.env.SORASWAP_IROHA_CLI_BIN)
  : path.resolve(irohaRoot, process.env.CARGO_TARGET_DIR || 'target', 'debug/iroha');

export const hasIrohaCli = () => {
  try {
    accessSync(irohaCliPath, constants.X_OK);
    return statSync(irohaCliPath).isFile();
  } catch {
    return false;
  }
};

// The sibling network runner resolves relative localnet directories under its contract root.
export const localSoraswapPaths = (env = process.env) => {
  const root = path.resolve(env.SORASWAP_ROOT || path.join(import.meta.dirname, '../../soraswap'));
  const network = path.resolve(root, env.SORASWAP_LOCALNET_DIR || 'tmp/iroha-localnet');
  return {
    clientConfigPath: env.SORASWAP_CLIENT_CONFIG || path.join(network, 'client.toml'),
    localDeploymentDir: path.join(root, 'deployments/local'),
  };
};
