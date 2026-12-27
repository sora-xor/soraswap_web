import { lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const spotAssets = Object.freeze({
  XOR: '6TEAJqbb8oEPmLncoNiMRbLEK6tw',
  USDT: '7Dsw1EgqCsPmv9HpEztf26xEL2qo'
});

// Only the named profile may discover a local signer. Operator credentials
// never enter the MCP server's configuration or the stdio child environment.
export function botPaths(env, environment, home = homedir()) {
  const { SORASWAP_MCP_PROFILE: profile, SORASWAP_MCP_CLIENT_CONFIG: client, SORASWAP_MCP_BUDGET: budget } = env;
  if (!profile) return { client: client ? path.resolve(client) : '', budget: budget ? path.resolve(budget) : '' };
  if (profile !== 'taira' || environment !== 'testnet' || client || budget) {
    throw new Error('The taira profile requires the testnet registry and its own bot and budget paths.');
  }
  const root = path.join(home, '.iroha', 'soraswap-taira');
  const dir = lstatSync(root, { throwIfNoEntry: false });
  if (!dir?.isDirectory() || (process.getuid && (dir.uid !== process.getuid() || (dir.mode & 0o077)))) {
    throw new Error('Set up ~/.iroha/soraswap-taira with owner-only access (0700) first.');
  }
  return { client: path.join(root, 'bot.client.toml'), budget: path.join(root, 'budget.json') };
}

export async function readBotSigner(filePath, environment, profile) {
  const file = lstatSync(filePath);
  if (!file.isFile() || file.nlink !== 1 || (process.getuid && (file.uid !== process.getuid() || (file.mode & 0o077)))) {
    throw new Error('The bot client must be a private file.');
  }
  const { readCanonicalClientConfig } = await import('./canonical-client-config.mjs');
  const signer = await readCanonicalClientConfig(filePath, { expectedEnvironment: environment });
  if (profile === 'taira' && signer.toriiUrl !== 'https://taira.sora.org') {
    signer.privateKey.fill(0);
    throw new Error('The taira profile requires the canonical public endpoint.');
  }
  return signer;
}
