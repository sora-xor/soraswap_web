export const DEFAULT_TORII_URL = 'https://taira.sora.org';
export const DEFAULT_IROHA_DIR = '../iroha';
export const DEFAULT_TAIRA_CID_HOST_SUFFIX = 'sorafs.taira.sora.org';
export const DEFAULT_LIVE_CID_HOST_SUFFIX = 'sorafs.sora.org';

const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

export const stripTrailingSlashes = (value) => value.replace(/\/+$/, '');

export const deriveHostnameFromToriiUrl = (toriiUrl) => new URL(toriiUrl).hostname;

export const deriveCidHostSuffixFromToriiUrl = (toriiUrl) => {
  const hostname = deriveHostnameFromToriiUrl(toriiUrl);
  if (hostname === 'taira.sora.org') return DEFAULT_TAIRA_CID_HOST_SUFFIX;
  if (hostname === 'sora.org') return DEFAULT_LIVE_CID_HOST_SUFFIX;
  return null;
};

export const sanitizeArtifactSegment = (value) => value.replace(/[^a-z0-9.-]+/gi, '_');

export const encodeBase32Lower = (data) => {
  if (!data.length) return '';

  let accumulator = 0;
  let bits = 0;
  let out = '';

  for (const byte of data) {
    accumulator = (accumulator << 8) | byte;
    bits += 8;

    while (bits >= 5) {
      out += BASE32_ALPHABET[(accumulator >> (bits - 5)) & 0x1f] ?? '';
      bits -= 5;
    }
  }

  if (bits > 0) {
    out += BASE32_ALPHABET[(accumulator << (5 - bits)) & 0x1f] ?? '';
  }

  return out;
};

export const resolveContentCidFromManifestValue = (manifestValue) => {
  const rootCid = manifestValue?.root_cid;
  if (!Array.isArray(rootCid) || rootCid.length === 0) {
    throw new Error('manifest JSON is missing `root_cid`.');
  }

  const bytes = rootCid.map((value) => {
    if (!Number.isInteger(value) || value < 0 || value > 255) {
      throw new Error('manifest JSON contains an invalid `root_cid` byte.');
    }

    return value;
  });

  return `b${encodeBase32Lower(bytes)}`;
};

export const createCidGatewayPath = (contentCid) => `/sorafs/cid/${contentCid.trim()}/`;

export const createCidGatewayUrl = (toriiUrl, contentCid) =>
  new URL(createCidGatewayPath(contentCid), `${stripTrailingSlashes(toriiUrl)}/`).toString();

export const createCidHostUrl = (contentCid, cidHostSuffix) => {
  const normalizedSuffix = stripTrailingSlashes(String(cidHostSuffix ?? '').trim()).replace(/^https?:\/\//i, '');
  if (!normalizedSuffix) return null;
  return `https://${contentCid.trim()}.${normalizedSuffix}/`;
};
