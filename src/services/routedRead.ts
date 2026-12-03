const ROUTED_READ_FAILURE_HEADERS = [
  'x-iroha-fanout-routes-failed',
  'x-iroha-fanout-routes-denied',
  'x-iroha-fanout-routes-unavailable',
  'x-iroha-fanout-routes-not-found'
] as const;

export type RoutedReadFailureHeader = (typeof ROUTED_READ_FAILURE_HEADERS)[number];

export class IncompleteRoutedReadError extends Error {
  readonly diagnostics: Readonly<Partial<Record<RoutedReadFailureHeader, string>>>;

  constructor(diagnostics: Partial<Record<RoutedReadFailureHeader, string>>) {
    const summary = Object.entries(diagnostics)
      .map(([header, count]) => `${header}=${count}`)
      .join(', ');
    super(`Torii routed read is incomplete (${summary}).`);
    this.name = 'IncompleteRoutedReadError';
    this.diagnostics = Object.freeze({ ...diagnostics });
  }
}

/**
 * Reject a successful routed read unless every advertised failure count is
 * exactly zero. Missing diagnostics mean the response was not a fanout read.
 */
export const requireCompleteRoutedRead = (response: Response): void => {
  if (!response.ok) return;

  const failures: Partial<Record<RoutedReadFailureHeader, string>> = {};
  for (const header of ROUTED_READ_FAILURE_HEADERS) {
    const raw = response.headers.get(header);
    if (raw === null) continue;
    if (!/^(?:0|[1-9][0-9]*)$/u.test(raw) || BigInt(raw) !== 0n) {
      failures[header] = raw;
    }
  }

  if (Object.keys(failures).length > 0) {
    throw new IncompleteRoutedReadError(failures);
  }
};
