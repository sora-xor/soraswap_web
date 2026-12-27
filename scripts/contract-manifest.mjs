import { isDeepStrictEqual } from 'node:util';
// Published artifacts require a canonical Ed25519 provenance signer.
import { buildRegisterSmartContractCodeInstruction } from './iroha-node.mjs';
import { requireCanonicalHashLiteral } from './deployment-record.mjs';

const manifestFields = [
  'seiyaku_name', 'code_hash', 'abi_hash', 'compiler_fingerprint', 'features_bitmap',
  'access_set_hints', 'permissions', 'events', 'enum_types', 'entrypoints', 'states',
  'error_types', 'error_messages', 'kotoba', 'provenance',
];
const stampFields = ['contract_key', 'contract_source', 'environment', 'generated_at'];

export const validateCurrentContractManifest = (manifest, options = {}) => {
  const label = options.label || 'Contract manifest';
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(`${label} must be an object.`);
  }
  const expected = options.deploymentStamped ? [...manifestFields, ...stampFields] : manifestFields;
  const missing = expected.filter((key) => !Object.hasOwn(manifest, key));
  const unknown = Object.keys(manifest).filter((key) => !expected.includes(key));
  if (missing.length || unknown.length) {
    throw new Error(
      `${label} does not match the exact current contract-manifest fields` +
      (missing.length ? `; missing: ${missing.join(', ')}` : '') +
      (unknown.length ? `; unsupported: ${unknown.join(', ')}` : '')
    );
  }
  if (options.deploymentStamped) {
    for (const field of stampFields) {
      if (typeof manifest[field] !== 'string' || !manifest[field] || manifest[field] !== manifest[field].trim()) {
        throw new Error(`${label}.${field} must be a non-empty exact string.`);
      }
    }
  }

  const codeHashHex = requireCanonicalHashLiteral(manifest.code_hash, `${label}.code_hash`);
  const abiHashHex = requireCanonicalHashLiteral(manifest.abi_hash, `${label}.abi_hash`);
  const raw = Object.fromEntries(manifestFields.map((key) => [key, manifest[key]]));
  const instruction = buildRegisterSmartContractCodeInstruction({
    artifactId: { dataspaceId: options.dataspaceId ?? '0', codeHash: codeHashHex },
    manifest: raw,
  });
  if (!isDeepStrictEqual(instruction.RegisterSmartContractCode.manifest, raw)) {
    throw new Error(`${label} does not match the canonical SDK manifest.`);
  }
  const descriptors = raw.entrypoints ?? [];
  if (new Set(descriptors.map(({ name }) => name)).size !== descriptors.length) {
    throw new Error(`${label} must have distinct entrypoint names.`);
  }
  if (options.requireMain && !descriptors.some(({ name, kind, params }) =>
    name === 'main' && kind.kind === 'View' && params.length === 0)) {
    throw new Error(`${label} must declare a parameterless main view.`);
  }
  // Lifecycle hooks cannot be offered as ordinary wallet calls.
  const namesOf = (kind) => descriptors.filter((entry) => entry.kind.kind === kind).map(({ name }) => name);
  const entrypoints = { views: namesOf('View'), calls: namesOf('Kotoage') };
  return { manifest, codeHashHex, abiHashHex, entrypoints };
};
