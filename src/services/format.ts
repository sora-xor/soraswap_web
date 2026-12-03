export const shorten = (value: string, head = 8, tail = 6) => {
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}...${value.slice(-tail)}`;
};

export const formatCompactNumber = (value: number | null | undefined) => {
  if (value === null || value === undefined || !Number.isFinite(value)) return '--';
  return new Intl.NumberFormat('en', {
    notation: 'compact',
    maximumFractionDigits: value >= 100 ? 0 : 2
  }).format(value);
};

export const formatNumber = (value: number | string | null | undefined, digits = 2) => {
  if (value === null || value === undefined) return '--';
  const numeric = typeof value === 'string' ? Number(value) : value;
  if (!Number.isFinite(numeric)) return String(value);
  return new Intl.NumberFormat('en', {
    maximumFractionDigits: digits,
    minimumFractionDigits: numeric < 1 && numeric > 0 ? Math.min(digits, 4) : 0
  }).format(numeric);
};

export const formatPercent = (value: number | null | undefined) => {
  if (value === null || value === undefined || !Number.isFinite(value)) return '--';
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;
};

const dateMilliseconds = (value: number | bigint | null | undefined) => {
  if (value == null) return null;
  const ms = Number(value);
  return Number.isSafeInteger(ms) && Math.abs(ms) <= 8_640_000_000_000_000 ? ms : null;
};

export const formatRelativeTime = (timestampMs: number | bigint | null | undefined) => {
  const ms = dateMilliseconds(timestampMs);
  if (ms === null) return '--';
  const deltaMs = ms - Date.now();
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  const minutes = Math.round(deltaMs / 60000);
  if (Math.abs(minutes) < 60) return rtf.format(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 48) return rtf.format(hours, 'hour');
  const days = Math.round(hours / 24);
  return rtf.format(days, 'day');
};

export const formatTimestamp = (timestampMs: number | bigint | null | undefined) => {
  const ms = dateMilliseconds(timestampMs);
  return ms === null ? '--' : new Date(ms).toLocaleString();
};

