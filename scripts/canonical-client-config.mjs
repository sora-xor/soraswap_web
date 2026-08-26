import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { AccountAddress, publicKeyFromPrivate } from '@iroha/iroha-js';
import { NetworkId } from '@iroha/iroha-js/canonical-request';

const TAIRA_CHAIN_DISCRIMINANT = 369;
const LOCAL_CHAIN_DISCRIMINANT = 753;
const CURRENT_PROFILES = new Set(['taira', 'sora', 'local', 'default']);
const CURRENT_ENVIRONMENTS = new Set(['testnet', 'local', 'production']);
const MAX_PUBLIC_IDENTITY_FILE_BYTES = 512;

const requireExactString = (value, label) => {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new Error(`${label} must be an exact non-empty string`);
  }
  return value;
};

const readOptionalQuotedTomlField = (config, sectionName, field) => {
  let activeSection = '';
  for (const line of config.split(/\r?\n/u)) {
    const section = line.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/u);
    if (section) {
      activeSection = section[1];
      continue;
    }
    if (activeSection !== sectionName) continue;
    const assignment = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*"([^"]*)"\s*(?:#.*)?$/u);
    if (assignment?.[1] === field) return assignment[2];
  }
  return null;
};

const readQuotedTomlField = (config, sectionName, field, label) => {
  const value = readOptionalQuotedTomlField(config, sectionName, field);
  if (value !== null) return value;
  throw new Error(`${label} is missing`);
};

const readOptionalIntegerTomlField = (config, sectionName, field) => {
  let activeSection = '';
  for (const line of config.split(/\r?\n/u)) {
    const section = line.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/u);
    if (section) {
      activeSection = section[1];
      continue;
    }
    if (activeSection !== sectionName) continue;
    const assignment = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*([0-9]+)\s*(?:#.*)?$/u);
    if (assignment?.[1] === field) return Number(assignment[2]);
  }
  return null;
};

const requireU16 = (value, label) => {
  if (!Number.isSafeInteger(value) || value < 0 || value > 65_535) {
    throw new Error(`${label} must be a u16 integer`);
  }
  return value;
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
  const inline = readOptionalQuotedTomlField(config, '', 'network_id');
  const identityFile = readOptionalQuotedTomlField(config, '', 'network_id_file');
  if ((inline === null) === (identityFile === null)) {
    throw new Error(
      `${filePath} must configure exactly one of network_id or network_id_file`
    );
  }
  if (inline !== null) {
    return parseCanonicalNetworkId(inline, `${filePath} network_id`);
  }

  const configuredPath = requireExactString(
    identityFile,
    `${filePath} network_id_file`
  );
  const identityPath = path.resolve(path.dirname(filePath), configuredPath);
  const metadata = await stat(identityPath);
  if (!metadata.isFile()) {
    throw new Error(`${filePath} network_id_file must reference a regular file`);
  }
  if (metadata.size > MAX_PUBLIC_IDENTITY_FILE_BYTES) {
    throw new Error(
      `${filePath} network_id_file exceeds ${MAX_PUBLIC_IDENTITY_FILE_BYTES} bytes`
    );
  }
  const bytes = await readFile(identityPath);
  if (bytes.length > MAX_PUBLIC_IDENTITY_FILE_BYTES) {
    throw new Error(
      `${filePath} network_id_file exceeds ${MAX_PUBLIC_IDENTITY_FILE_BYTES} bytes`
    );
  }
  const encoded = bytes.toString('utf8');
  if (!Buffer.from(encoded, 'utf8').equals(bytes)) {
    throw new Error(`${filePath} network_id_file must contain UTF-8 text`);
  }
  if (
    !encoded.endsWith('\n') ||
    encoded.length === 1 ||
    encoded.slice(0, -1).includes('\n') ||
    encoded.includes('\r')
  ) {
    throw new Error(
      `${filePath} network_id_file must contain exactly one LF-terminated canonical NetworkId`
    );
  }
  const networkId = parseCanonicalNetworkId(
    encoded.slice(0, -1),
    `${filePath} network_id_file`
  );
  if (encoded !== `${networkId.toString()}\n`) {
    throw new Error(`${filePath} network_id_file must use the canonical record encoding`);
  }
  return networkId;
};

const resolveChainDiscriminant = (
  filePath,
  profile,
  configuredChainDiscriminant,
  expectedEnvironment
) => {
  if (profile !== null && !CURRENT_PROFILES.has(profile)) {
    throw new Error(`${filePath} account.profile is not a current canonical profile`);
  }
  if (configuredChainDiscriminant !== null) {
    requireU16(configuredChainDiscriminant, `${filePath} account.chain_discriminant`);
  }

  if (expectedEnvironment === 'testnet') {
    if (profile !== null && profile !== 'taira') {
      throw new Error(`${filePath} account.profile must be exactly taira for testnet`);
    }
    if (
      configuredChainDiscriminant !== null &&
      configuredChainDiscriminant !== TAIRA_CHAIN_DISCRIMINANT
    ) {
      throw new Error(
        `${filePath} account.chain_discriminant must be ${TAIRA_CHAIN_DISCRIMINANT} for Taira`
      );
    }
    return TAIRA_CHAIN_DISCRIMINANT;
  }

  if (expectedEnvironment === 'local') {
    if (profile === 'taira') {
      throw new Error(`${filePath} account.profile cannot be taira for a local target`);
    }
    return configuredChainDiscriminant ?? LOCAL_CHAIN_DISCRIMINANT;
  }

  if (expectedEnvironment === 'production') {
    if (profile !== null) {
      throw new Error(`${filePath} account.profile must be absent for production`);
    }
    if (configuredChainDiscriminant === null) {
      throw new Error(`${filePath} account.chain_discriminant is required for production`);
    }
    return configuredChainDiscriminant;
  }

  if (configuredChainDiscriminant !== null) {
    if (profile === 'taira' && configuredChainDiscriminant !== TAIRA_CHAIN_DISCRIMINANT) {
      throw new Error(
        `${filePath} account.chain_discriminant must be ${TAIRA_CHAIN_DISCRIMINANT} for profile taira`
      );
    }
    return configuredChainDiscriminant;
  }
  if (profile === 'taira') return TAIRA_CHAIN_DISCRIMINANT;
  if (profile === 'sora' || profile === 'local' || profile === 'default') {
    return LOCAL_CHAIN_DISCRIMINANT;
  }
  throw new Error(`${filePath} account.chain_discriminant is missing`);
};

export const readCanonicalClientConfig = async (filePath, options = {}) => {
  const expectedEnvironment = options.expectedEnvironment ?? null;
  if (expectedEnvironment !== null && !CURRENT_ENVIRONMENTS.has(expectedEnvironment)) {
    throw new Error(`Unsupported expected client environment ${JSON.stringify(expectedEnvironment)}`);
  }

  const config = await readFile(filePath, 'utf8');
  const toriiUrl = requireExactString(
    readQuotedTomlField(config, '', 'torii_url', `${filePath} torii_url`),
    `${filePath} torii_url`
  ).replace(/\/+$/u, '');
  const networkId = await readCanonicalNetworkId(config, filePath);
  const publicKey = decodeEd25519PublicKey(
    readQuotedTomlField(config, 'account', 'public_key', `${filePath} account.public_key`)
  );
  const privateKey = decodeEd25519PrivateKey(
    readQuotedTomlField(config, 'account', 'private_key', `${filePath} account.private_key`)
  );
  const profile = readOptionalQuotedTomlField(config, 'account', 'profile');
  const chainDiscriminant = resolveChainDiscriminant(
    filePath,
    profile,
    readOptionalIntegerTomlField(config, 'account', 'chain_discriminant'),
    expectedEnvironment
  );

  if (!publicKeyFromPrivate(privateKey).equals(publicKey)) {
    throw new Error(`${filePath} account.private_key does not match account.public_key`);
  }
  const authority = AccountAddress.fromAccount({ publicKey }).toI105(chainDiscriminant);
  return {
    authority,
    publicKey,
    privateKey,
    networkId,
    toriiUrl,
    profile,
    chainDiscriminant,
    canonicalAuth: Object.freeze({ accountId: authority, networkId, privateKey }),
  };
};
