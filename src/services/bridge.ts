import { readResponseMessage } from '@/services/norito';

export interface BridgeCapabilities {
  chainId: string;
  committedHeight: number;
  currentGeneration: number | null;
  initialized: boolean;
  parliamentBindingBallotAvailable: boolean;
  reconciliationAvailable: boolean;
}

const invalidCapabilities = () => new Error('Torii returned an invalid crosschain capabilities response.');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isHeight = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** Read the current native SCCP capability fields, never the retired proof format. */
export const parseBridgeCapabilities = (value: unknown): BridgeCapabilities => {
  if (
    !isRecord(value) ||
    typeof value.chain_id !== 'string' ||
    !value.chain_id.trim() ||
    !isHeight(value.committed_height) ||
    typeof value.parliament_binding_ballot_available !== 'boolean' ||
    typeof value.reconciliation_available !== 'boolean' ||
    !(value.parameters === null || isRecord(value.parameters)) ||
    !(value.current_generation === null || isRecord(value.current_generation))
  ) {
    throw invalidCapabilities();
  }

  const generation = value.current_generation === null ? null : value.current_generation.generation;
  if (generation !== null && (!isHeight(generation) || generation === 0)) {
    throw invalidCapabilities();
  }

  return {
    chainId: value.chain_id,
    committedHeight: value.committed_height,
    currentGeneration: generation,
    initialized: value.parameters !== null,
    parliamentBindingBallotAvailable: value.parliament_binding_ballot_available,
    reconciliationAvailable: value.reconciliation_available
  };
};

/** Capability reports are informational; they do not authorize a transfer or verify a proof. */
export const fetchBridgeCapabilities = async (
  baseUrl: string,
  signal?: AbortSignal
): Promise<BridgeCapabilities> => {
  const response = await fetch(new URL('/v1/sccp/capabilities', `${baseUrl}/`).toString(), {
    headers: { Accept: 'application/json' },
    signal
  });
  if (!response.ok) {
    const message = await readResponseMessage(response);
    throw new Error(`${response.status} ${response.statusText}: ${message || 'Crosschain capabilities are unavailable.'}`);
  }
  return parseBridgeCapabilities(await response.json());
};
