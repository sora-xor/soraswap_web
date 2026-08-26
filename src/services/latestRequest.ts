export interface LatestRequestTicket {
  readonly signal: AbortSignal;
  isCurrent: () => boolean;
}

export interface LatestRequestGate {
  begin: () => LatestRequestTicket;
  invalidate: () => void;
}

export const createLatestRequestGate = (): LatestRequestGate => {
  let generation = 0;
  let activeController: AbortController | null = null;

  const invalidate = () => {
    generation += 1;
    activeController?.abort();
    activeController = null;
  };

  const begin = (): LatestRequestTicket => {
    invalidate();
    const requestGeneration = generation;
    const controller = new AbortController();
    activeController = controller;

    return {
      signal: controller.signal,
      isCurrent: () => generation === requestGeneration && !controller.signal.aborted
    };
  };

  return {
    begin,
    invalidate
  };
};

export const throwIfRequestObsolete = (
  ticket: LatestRequestTicket,
  message = 'The request became obsolete before it completed.'
) => {
  if (!ticket.isCurrent()) {
    throw new DOMException(message, 'AbortError');
  }
};
