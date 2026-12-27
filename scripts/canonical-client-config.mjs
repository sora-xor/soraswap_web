import { AccountIdBytes, publicKeyFromPrivate, NetworkId } from './iroha-node.mjs';
import { constants } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'smol-toml';
import taira from '../src/data/taira.json' with { type: 'json' };

const PUBLIC_PROFILES = new Map([['taira', taira.accountPrefix], ['minamoto', 753]]);
const CURRENT_ENVIRONMENTS = new Set(['testnet', 'local', 'production']);
const MAX_PUBLIC_IDENTITY_FILE_BYTES = 512;
// SoraSwap uses Ed25519 for detached submission. Six prefix characters, 64 hex digits, optional LF.
const MAX_ED25519_FILE_BYTES = 71;

const requireExactString = (value, label) => {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new Error(`${label} must be an exact non-empty string`);
  }
  return value;
};

const parseClient = (bytes, filePath) => {
  try {
    // Keep TOML integers distinguishable from floating-point literals such as 369.0.
    return parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes), { integersAsBigInt: true });
  } catch {
    // TOML diagnostics can quote the surrounding private key.
    throw new Error(`${filePath} must contain valid UTF-8 TOML`);
  }
};

const readClientFile = async (configPath, relative, label, privateFile = false) => {
  const filePath = path.resolve(path.dirname(configPath), requireExactString(relative, label));
  const limit = privateFile ? MAX_ED25519_FILE_BYTES : MAX_PUBLIC_IDENTITY_FILE_BYTES;
  const handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile()) throw new Error(`${label} must reference a regular file`);
    if (privateFile && process.getuid && (
      before.uid !== BigInt(process.getuid()) || (before.mode & 0o077n) !== 0n || before.nlink !== 1n
    )) {
      throw new Error(`${label} must be a private, single-link file owned by the current user`);
    }
    if (before.size > limit) throw new Error(`${label} exceeds ${limit} bytes`);
    const buffer = Buffer.alloc(limit + 1);
    try {
      const { bytesRead } = await handle.read(buffer);
      const after = await handle.stat({ bigint: true });
      if (BigInt(bytesRead) !== before.size || after.size !== before.size ||
          after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) {
        throw new Error(`${label} changed during the read`);
      }
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, bytesRead));
    } finally {
      buffer.fill(0);
    }
  } finally {
    await handle.close();
  }
};

const readSigningKey = async (account, filePath) => {
  const { private_key: inline, private_key_file: file } = account;
  if ((inline === undefined) === (file === undefined)) {
    throw new Error(`${filePath} must configure exactly one of account.private_key or account.private_key_file`);
  }
  if (file === undefined) return decodeEd25519PrivateKey(inline);
  const text = await readClientFile(filePath, file, 'account.private_key_file', true);
  return decodeEd25519PrivateKey(text.endsWith('\n') ? text.slice(0, -1) : text);
};

const decodeEd25519PublicKey = (literal) => {
  const exact = requireExactString(literal, 'account.public_key');
  if (!/^ed0120[0-9A-F]{64}$/u.test(exact)) {
    throw new Error(
      'account.public_key must be the exact canonical ed0120-prefixed Ed25519 client literal'
    );
  }
  return Buffer.from(exact.slice(6), 'hex');
};

const decodeEd25519PrivateKey = (literal) => {
  const exact = requireExactString(literal, 'account.private_key');
  if (!/^802620[0-9A-F]{64}$/u.test(exact)) {
    throw new Error(
      'account.private_key must be the exact canonical 802620-prefixed Ed25519 client literal'
    );
  }
  return Buffer.from(exact.slice(6), 'hex');
};

const parseCanonicalNetworkId = (literal, label) => {
  const exact = requireExactString(literal, label);
  let networkId;
  try {
    networkId = NetworkId.parse(exact);
  } catch (error) {
    throw new Error(`${label} is not a valid NetworkId`, { cause: error });
  }
  if (networkId.toString() !== exact) {
    throw new Error(`${label} must use the canonical NetworkId spelling`);
  }
  return networkId;
};

const readCanonicalNetworkId = async (config, filePath) => {
  const { network_id: inline, network_id_file: file } = config;
  if ((inline === undefined) === (file === undefined)) {
    throw new Error(`${filePath} must configure exactly one of network_id or network_id_file`);
  }
  if (file === undefined) return parseCanonicalNetworkId(inline, `${filePath} network_id`);
  const text = await readClientFile(filePath, file, 'network_id_file');
  if (!/^[^\r\n]+\n$/u.test(text)) {
    throw new Error(`${filePath} network_id_file must contain exactly one LF-terminated canonical NetworkId`);
  }
  return parseCanonicalNetworkId(text.slice(0, -1), `${filePath} network_id_file`);
};

// Match iroha::config::resolve_account_chain_discriminant. The selected
// environment constrains the configured identity, it never supplies one.
const resolveChainDiscriminant = (filePath, profile, explicit, environment) => {
  if (explicit !== undefined && (typeof explicit !== 'bigint' || explicit < 1n || explicit > 65_535n)) {
    throw new Error(`${filePath} account.chain_discriminant must be a nonzero TOML u16 integer`);
  }
  if (profile !== null && !PUBLIC_PROFILES.has(profile)) {
    throw new Error(`${filePath} account.profile must be taira or minamoto`);
  }
  if (profile === null && explicit === undefined) {
    throw new Error(`${filePath} requires account.profile or an explicit account.chain_discriminant`);
  }
  const profiled = PUBLIC_PROFILES.get(profile);
  if (profiled !== undefined && explicit !== undefined && Number(explicit) !== profiled) {
    throw new Error(`${filePath} account.chain_discriminant must be ${profiled} for profile ${profile}`);
  }
  const value = profiled ?? Number(explicit);
  if (environment === 'testnet' && value !== PUBLIC_PROFILES.get('taira')) {
    throw new Error(`${filePath} account.chain_discriminant must be 369 for Taira`);
  }
  if ((environment === 'local' || environment === 'production') && profile === 'taira') {
    throw new Error(`${filePath} account.profile cannot be taira for a ${environment} target`);
  }
  if (environment === 'production' && explicit === undefined) {
    throw new Error(`${filePath} account.chain_discriminant is required for production`);
  }
  return value;
};

export const readCanonicalClientConfig = async (filePath, options = {}) => {
  const expectedEnvironment = options.expectedEnvironment ?? null;
  if (expectedEnvironment !== null && !CURRENT_ENVIRONMENTS.has(expectedEnvironment)) {
    throw new Error(`Unsupported expected client environment ${JSON.stringify(expectedEnvironment)}`);
  }

  const config = parseClient(await readFile(filePath), filePath);
  const chain = requireExactString(config.chain, `${filePath} chain`);
  if (expectedEnvironment === 'testnet' && chain !== taira.chain) {
    throw new Error(`${filePath} chain does not match Taira (${taira.chain})`);
  }
  const toriiUrl = requireExactString(config.torii_url, `${filePath} torii_url`).replace(/\/+$/u, '');
  const networkId = await readCanonicalNetworkId(config, filePath);
  if (expectedEnvironment === 'testnet' && networkId.toString() !== taira.networkId) {
    throw new Error(`${filePath} NetworkId does not match the current Taira genesis block`);
  }
  const { account } = config;
  if (!account || typeof account !== 'object' || Array.isArray(account)) {
    throw new Error(`${filePath} account must be a TOML table`);
  }
  const profile = account.profile === undefined ? null
    : requireExactString(account.profile, 'account.profile').toLowerCase();
  const chainDiscriminant = resolveChainDiscriminant(
    filePath, profile, account.chain_discriminant, expectedEnvironment
  );
  const publicKey = decodeEd25519PublicKey(account.public_key);
  const privateKey = await readSigningKey(account, filePath);

  // Both client literals above are explicitly Ed25519. The SDK defaults to ML-DSA.
  const algorithm = 'ed25519';
  if (!publicKeyFromPrivate(privateKey, { algorithm }).equals(publicKey)) {
    throw new Error(`${filePath} account.private_key does not match account.public_key`);
  }
  const authority = AccountIdBytes.singleKey(algorithm, publicKey).toI105(chainDiscriminant);
  return {
    authority,
    publicKey,
    privateKey,
    chain,
    networkId,
    toriiUrl,
    profile,
    chainDiscriminant,
    canonicalAuth: Object.freeze({ accountId: authority, chain, networkId, privateKey }),
  };
};
