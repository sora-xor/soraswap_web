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

// Apply the HTTP deadline alongside the SDK's caller or session-close signal.
// Validate the routing headers before the SDK turns a response into data.
export const createToriiFetch = ({
  fetchImpl,
  timeoutMs = 15_000,
  retryGet = false,
  checkRead = requireCompleteRoutedRead
}: {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  retryGet?: boolean;
  checkRead?: (response: Response) => void;
} = {}): typeof fetch => async (input, init) => {
  const caller = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
  const send = () => (fetchImpl ?? fetch)(input, {
    ...init,
    signal,
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store'
  });
  // Retry a failed GET transport once within the original deadline. HTTP
  // errors, incomplete fanout and invalid network proofs remain terminal.
  let response: Response;
  try {
    response = await send();
  } catch (error) {
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (!retryGet || method !== 'GET' || signal.aborted ||
        !(error instanceof TypeError && error.message === 'fetch failed')) throw error;
    response = await send();
  }
  checkRead(response);
  return response;
};

// Global status fans out across dataspaces. Torii merges known statuses even when
// another route has no matching transaction. Only a complete search proves absence.
export const requireGlobalPipelineRead = (response: Response): void => {
  if (response.status !== 200 && response.status !== 404) return;
  const firstFailure = response.headers.get('x-iroha-fanout-first-failure');
  const counts = ['attempted', 'succeeded', 'failed', 'denied', 'unavailable', 'not-found']
    .map((name) => response.headers.get(`x-iroha-fanout-routes-${name}`));
  if (firstFailure === null && counts.every((value) => value === null)) return;

  const [attempted, succeeded, failed, denied, unavailable, missing] = counts.map((value) => {
    if (value === null || !/^(?:0|[1-9][0-9]*)$/u.test(value) || !Number.isSafeInteger(Number(value))) {
      throw new Error('Torii global pipeline status has invalid fanout counts.');
    }
    return Number(value);
  });
  const expectedFailure = firstFailure === null ||
    (firstFailure === 'not_found' && missing > 0) ||
    (firstFailure === 'route_unavailable' && unavailable > 0);
  if (
    !expectedFailure ||
    attempted === 0 || attempted !== succeeded + failed ||
    denied !== 0 || failed !== unavailable + missing ||
    (response.status === 200 ? succeeded === 0 : missing !== attempted)
  ) {
    throw new Error('Torii global pipeline status has inconsistent fanout counts.');
  }
};
