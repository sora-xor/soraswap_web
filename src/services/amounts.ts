const DECIMAL_PATTERN = /^(?:\d+(?:\.\d*)?|\.\d+)$/u;
const INTEGER_PATTERN = /^-?\d+$/u;
const MAX_NUMERIC_MANTISSA = (1n << 511n) - 1n;

const requireScale = (scale: number, label: string) => {
  if (!Number.isInteger(scale) || scale < 0 || scale > 28) {
    throw new Error(`${label} uses an unsupported asset scale.`);
  }
};

const trimLeadingZeros = (value: string) => value.replace(/^0+(?=\d)/, '') || '0';

export const canonicalizeInteger = (value: string, label: string) => {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${label} is required.`);
  if (!INTEGER_PATTERN.test(trimmed)) throw new Error(`${label} must be an integer.`);
  const canonical = BigInt(trimmed).toString();
  const magnitude = canonical.startsWith('-') ? -BigInt(canonical) : BigInt(canonical);
  if (magnitude > MAX_NUMERIC_MANTISSA) {
    throw new Error(`${label} exceeds the current signed 512-bit numeric domain.`);
  }
  return canonical;
};

export const canonicalizeQuantity = (
  value: string,
  scale: number,
  label: string,
  options?: { allowZero?: boolean }
) => {
  requireScale(scale, label);
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${label} is required.`);
  if (trimmed.startsWith('-')) throw new Error(`${label} cannot be negative.`);
  if (trimmed.startsWith('+')) throw new Error(`${label} must not include a sign.`);
  if (/[eE,_]/u.test(trimmed) || !DECIMAL_PATTERN.test(trimmed)) {
    throw new Error(`${label} must be a plain decimal number.`);
  }

  const [wholeRaw, fractionRaw = ''] = (trimmed.startsWith('.') ? `0${trimmed}` : trimmed).split('.');
  const whole = trimLeadingZeros(wholeRaw);
  const fraction = fractionRaw.replace(/0+$/, '');
  if (fraction.length > scale) {
    throw new Error(`${label} supports up to ${scale} decimal place${scale === 1 ? '' : 's'}.`);
  }
  const canonical = fraction ? `${whole}.${fraction}` : whole;
  const mantissa = BigInt(`${whole}${fraction}`);
  if (mantissa > MAX_NUMERIC_MANTISSA) {
    throw new Error(`${label} exceeds the current signed 512-bit numeric domain.`);
  }
  if (!options?.allowZero && canonical === '0') {
    throw new Error(`${label} must be greater than zero.`);
  }
  return canonical;
};

export const quantityToScaledInteger = (
  value: string,
  scale: number,
  label: string,
  options?: { allowZero?: boolean }
) => {
  const canonical = canonicalizeQuantity(value, scale, label, options);
  const [whole, fraction = ''] = canonical.split('.');
  return BigInt(`${whole}${fraction.padEnd(scale, '0')}`);
};

export const scaledIntegerToQuantity = (value: bigint, scale: number) => {
  requireScale(scale, 'Quantity');
  if (value < 0n) throw new Error('Quantity cannot be negative.');
  const digits = value.toString().padStart(scale + 1, '0');
  if (scale === 0) return digits;
  const whole = digits.slice(0, -scale) || '0';
  const fraction = digits.slice(-scale).replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole;
};

export const floorQuantityByRatio = (
  value: string,
  numerator: bigint,
  denominator: bigint,
  scale: number,
  label = 'Quantity'
) => {
  if (numerator < 0n || denominator <= 0n) {
    throw new Error('Quantity ratio must be non-negative with a positive denominator.');
  }
  const scaled = quantityToScaledInteger(value, scale, label, { allowZero: true });
  return scaledIntegerToQuantity((scaled * numerator) / denominator, scale);
};

export const isPositiveQuantity = (value: string) => {
  const normalized = value.trim();
  return /^(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/u.test(normalized) && normalized !== '0';
};
