import { requireCanonicalHashLiteral } from './deployment-record.mjs';

const CONTRACT_MANIFEST_FIELDS = new Set([
  'abi_hash',
  'access_set_hints',
  'code_hash',
  'compiler_fingerprint',
  'entrypoints',
  'error_codes',
  'features_bitmap',
  'kotoba',
  'provenance',
  'seiyaku_name',
  'states',
]);
const DEPLOYMENT_STAMP_FIELDS = new Set([
  'contract_key',
  'contract_source',
  'environment',
  'generated_at',
]);
const ACCESS_SET_HINT_FIELDS = new Set([
  'dynamic_reads',
  'dynamic_writes',
  'read_keys',
  'write_keys',
]);
const DYNAMIC_ACCESS_HINT_FIELDS = new Set([
  'base_key',
  'bound_kind',
  'key_type',
  'max_keys',
]);
const ENTRYPOINT_FIELDS = new Set([
  'access_hints_complete',
  'access_hints_skipped',
  'argument_schema',
  'kind',
  'name',
  'params',
  'permission',
  'read_keys',
  'return_schema',
  'return_type',
  'triggers',
  'write_keys',
]);
const ENTRYPOINT_KIND_FIELDS = new Set(['kind', 'value']);
const ENTRYPOINT_PARAM_FIELDS = new Set(['name', 'type_name']);
const STATE_FIELDS = new Set(['name', 'type_name']);
const ERROR_CODE_FIELDS = new Set(['code', 'name', 'namespace']);
const KOTOBA_ENTRY_FIELDS = new Set(['msg_id', 'translations']);
const KOTOBA_TRANSLATION_FIELDS = new Set(['lang', 'text']);
const PROVENANCE_FIELDS = new Set(['signature', 'signer']);
const TRIGGER_FIELDS = new Set([
  'authority',
  'callback',
  'filter',
  'id',
  'metadata',
  'repeats',
]);
const TRIGGER_CALLBACK_FIELDS = new Set(['entrypoint', 'namespace']);
const CURRENT_ENTRYPOINT_KINDS = new Set(['Hajimari', 'Kaizen', 'Kotoage', 'View']);

const requireRecord = (value, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value;
};

const requireExactFields = (value, expected, label) => {
  const missing = [...expected].filter((field) => !Object.hasOwn(value, field));
  const unsupported = Object.keys(value).filter((field) => !expected.has(field));
  if (missing.length > 0 || unsupported.length > 0) {
    throw new Error(
      `${label} does not match the exact current contract-manifest fields` +
        (missing.length > 0 ? `; missing: ${missing.join(', ')}` : '') +
        (unsupported.length > 0 ? `; unsupported: ${unsupported.join(', ')}` : '') +
        '.',
    );
  }
};

const requireExactString = (value, label) => {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new Error(`${label} must be a non-empty exact string.`);
  }
  return value;
};

const requireExactArray = (value, label) => {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array.`);
  return value;
};

const requireNullableString = (value, label) => {
  if (value === null) return null;
  return requireExactString(value, label);
};

const requireNullableRecord = (value, label) => {
  if (value === null) return null;
  return requireRecord(value, label);
};

const requireSafeUnsignedInteger = (value, label, { positive = false } = {}) => {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < (positive ? 1 : 0)
  ) {
    throw new Error(`${label} must be a ${positive ? 'positive' : 'non-negative'} safe integer.`);
  }
  return value;
};

const requireStringArray = (value, label) =>
  requireExactArray(value, label).map((entry, index) =>
    requireExactString(entry, `${label}[${index}]`),
  );

const validateNamedTypeDescriptor = (value, expectedFields, label) => {
  const descriptor = requireRecord(value, label);
  requireExactFields(descriptor, expectedFields, label);
  requireExactString(descriptor.name, `${label}.name`);
  requireExactString(descriptor.type_name, `${label}.type_name`);
};

const validateDynamicAccessHint = (value, label) => {
  const hint = requireRecord(value, label);
  requireExactFields(hint, DYNAMIC_ACCESS_HINT_FIELDS, label);
  requireExactString(hint.base_key, `${label}.base_key`);
  requireExactString(hint.bound_kind, `${label}.bound_kind`);
  requireExactString(hint.key_type, `${label}.key_type`);
  requireSafeUnsignedInteger(hint.max_keys, `${label}.max_keys`, { positive: true });
};

const validateAccessSetHints = (value, label) => {
  if (value === null) return;
  const hints = requireRecord(value, label);
  requireExactFields(hints, ACCESS_SET_HINT_FIELDS, label);
  requireStringArray(hints.read_keys, `${label}.read_keys`);
  requireStringArray(hints.write_keys, `${label}.write_keys`);
  for (const field of ['dynamic_reads', 'dynamic_writes']) {
    requireExactArray(hints[field], `${label}.${field}`).forEach((hint, index) =>
      validateDynamicAccessHint(hint, `${label}.${field}[${index}]`),
    );
  }
};

const validateTrigger = (value, label) => {
  const trigger = requireRecord(value, label);
  requireExactFields(trigger, TRIGGER_FIELDS, label);
  requireExactString(trigger.id, `${label}.id`);
  requireRecord(trigger.repeats, `${label}.repeats`);
  requireExactString(trigger.filter, `${label}.filter`);
  requireNullableString(trigger.authority, `${label}.authority`);
  requireRecord(trigger.metadata, `${label}.metadata`);
  const callback = requireRecord(trigger.callback, `${label}.callback`);
  requireExactFields(callback, TRIGGER_CALLBACK_FIELDS, `${label}.callback`);
  requireNullableString(callback.namespace, `${label}.callback.namespace`);
  requireExactString(callback.entrypoint, `${label}.callback.entrypoint`);
};

const validateEntrypoints = (value, label) => {
  if (value === null) return [];
  const descriptors = requireExactArray(value, label);
  const names = descriptors.map((valueEntry, index) => {
    const entryLabel = `${label}[${index}]`;
    const entry = requireRecord(valueEntry, entryLabel);
    requireExactFields(entry, ENTRYPOINT_FIELDS, entryLabel);
    const name = requireExactString(entry.name, `${entryLabel}.name`);
    const kind = requireRecord(entry.kind, `${entryLabel}.kind`);
    requireExactFields(kind, ENTRYPOINT_KIND_FIELDS, `${entryLabel}.kind`);
    if (!CURRENT_ENTRYPOINT_KINDS.has(kind.kind) || kind.value !== null) {
      throw new Error(`${entryLabel}.kind must be an exact current entrypoint-kind tag.`);
    }
    requireExactArray(entry.params, `${entryLabel}.params`).forEach((param, paramIndex) =>
      validateNamedTypeDescriptor(
        param,
        ENTRYPOINT_PARAM_FIELDS,
        `${entryLabel}.params[${paramIndex}]`,
      ),
    );
    requireNullableRecord(entry.argument_schema, `${entryLabel}.argument_schema`);
    requireNullableString(entry.return_type, `${entryLabel}.return_type`);
    requireNullableRecord(entry.return_schema, `${entryLabel}.return_schema`);
    requireNullableString(entry.permission, `${entryLabel}.permission`);
    requireStringArray(entry.read_keys, `${entryLabel}.read_keys`);
    requireStringArray(entry.write_keys, `${entryLabel}.write_keys`);
    if (entry.access_hints_complete !== null && typeof entry.access_hints_complete !== 'boolean') {
      throw new Error(`${entryLabel}.access_hints_complete must be a boolean or null.`);
    }
    requireStringArray(entry.access_hints_skipped, `${entryLabel}.access_hints_skipped`);
    requireExactArray(entry.triggers, `${entryLabel}.triggers`).forEach((trigger, triggerIndex) =>
      validateTrigger(trigger, `${entryLabel}.triggers[${triggerIndex}]`),
    );
    return name;
  });
  if (new Set(names).size !== names.length) {
    throw new Error(`${label} contains duplicate entrypoint names.`);
  }
  return names;
};

const validateKotoba = (value, label) => {
  if (value === null) return;
  requireExactArray(value, label).forEach((valueEntry, index) => {
    const entryLabel = `${label}[${index}]`;
    const entry = requireRecord(valueEntry, entryLabel);
    requireExactFields(entry, KOTOBA_ENTRY_FIELDS, entryLabel);
    requireExactString(entry.msg_id, `${entryLabel}.msg_id`);
    requireExactArray(entry.translations, `${entryLabel}.translations`).forEach(
      (valueTranslation, translationIndex) => {
        const translationLabel = `${entryLabel}.translations[${translationIndex}]`;
        const translation = requireRecord(valueTranslation, translationLabel);
        requireExactFields(translation, KOTOBA_TRANSLATION_FIELDS, translationLabel);
        requireExactString(translation.lang, `${translationLabel}.lang`);
        requireExactString(translation.text, `${translationLabel}.text`);
      },
    );
  });
};

const validateProvenance = (value, label) => {
  if (value === null) return;
  const provenance = requireRecord(value, label);
  requireExactFields(provenance, PROVENANCE_FIELDS, label);
  requireExactString(provenance.signer, `${label}.signer`);
  requireExactString(provenance.signature, `${label}.signature`);
};

export const validateCurrentContractManifest = (value, options = {}) => {
  const label = options.label || 'Contract manifest';
  const manifest = requireRecord(value, label);
  const expectedFields = options.deploymentStamped
    ? new Set([...CONTRACT_MANIFEST_FIELDS, ...DEPLOYMENT_STAMP_FIELDS])
    : CONTRACT_MANIFEST_FIELDS;
  requireExactFields(manifest, expectedFields, label);

  const codeHashHex = requireCanonicalHashLiteral(manifest.code_hash, `${label}.code_hash`);
  const abiHashHex = requireCanonicalHashLiteral(manifest.abi_hash, `${label}.abi_hash`);
  requireNullableString(manifest.seiyaku_name, `${label}.seiyaku_name`);
  requireNullableString(manifest.compiler_fingerprint, `${label}.compiler_fingerprint`);
  if (manifest.features_bitmap !== null) {
    requireSafeUnsignedInteger(manifest.features_bitmap, `${label}.features_bitmap`);
  }
  validateAccessSetHints(manifest.access_set_hints, `${label}.access_set_hints`);
  const entrypoints = validateEntrypoints(manifest.entrypoints, `${label}.entrypoints`);
  if (options.requireMain && !entrypoints.includes('main')) {
    throw new Error(`${label}.entrypoints must contain the canonical main entrypoint.`);
  }
  if (manifest.states !== null) {
    requireExactArray(manifest.states, `${label}.states`).forEach((state, index) =>
      validateNamedTypeDescriptor(state, STATE_FIELDS, `${label}.states[${index}]`),
    );
  }
  if (manifest.error_codes !== null) {
    requireExactArray(manifest.error_codes, `${label}.error_codes`).forEach((valueCode, index) => {
      const errorLabel = `${label}.error_codes[${index}]`;
      const errorCode = requireRecord(valueCode, errorLabel);
      requireExactFields(errorCode, ERROR_CODE_FIELDS, errorLabel);
      requireExactString(errorCode.namespace, `${errorLabel}.namespace`);
      requireExactString(errorCode.name, `${errorLabel}.name`);
      requireSafeUnsignedInteger(errorCode.code, `${errorLabel}.code`, { positive: true });
    });
  }
  validateKotoba(manifest.kotoba, `${label}.kotoba`);
  validateProvenance(manifest.provenance, `${label}.provenance`);

  if (options.deploymentStamped) {
    requireExactString(manifest.contract_key, `${label}.contract_key`);
    requireExactString(manifest.contract_source, `${label}.contract_source`);
    requireExactString(manifest.environment, `${label}.environment`);
    requireExactString(manifest.generated_at, `${label}.generated_at`);
  }

  return { manifest, codeHashHex, abiHashHex, entrypoints };
};
