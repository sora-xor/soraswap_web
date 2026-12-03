import { afterEach, describe, expect, test, vi } from 'vitest';
import { fetchBridgeCapabilities, parseBridgeCapabilities } from '@/services/bridge';

const capabilities = () => ({
  chain_id: 'sora-testnet',
  committed_height: 42,
  current_generation: { generation: 1, start_height: 1, deadline_ms: 2_000_000_000_000 },
  parameters: {},
  parliament_binding_ballot_available: false,
  reconciliation_available: false
});

afterEach(() => vi.unstubAllGlobals());

describe('crosschain capability discovery', () => {
  test('reads the native capability endpoint directly without sending a transaction', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(capabilities())));
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();

    await expect(fetchBridgeCapabilities('https://taira.sora.org', controller.signal)).resolves.toEqual({
      chainId: 'sora-testnet',
      committedHeight: 42,
      currentGeneration: 1,
      initialized: true,
      parliamentBindingBallotAvailable: false,
      reconciliationAvailable: false
    });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('https://taira.sora.org/v1/sccp/capabilities', {
      headers: { Accept: 'application/json' },
      signal: controller.signal
    });
  });

  test('distinguishes an uninitialized network from a missing capability response', () => {
    expect(parseBridgeCapabilities({
      ...capabilities(), parameters: null, current_generation: null, committed_height: 0
    })).toMatchObject({ initialized: false, currentGeneration: null, committedHeight: 0 });
  });

  test('reports positive prerequisites without treating them as transfer authorization', () => {
    const result = parseBridgeCapabilities({
      ...capabilities(), parliament_binding_ballot_available: true, reconciliation_available: true
    });
    expect(result.parliamentBindingBallotAvailable).toBe(true);
    expect(result.reconciliationAvailable).toBe(true);
    expect(result).not.toHaveProperty('canTransfer');
  });

  test.each([
    null,
    [],
    {},
    { ...capabilities(), chain_id: '' },
    { ...capabilities(), committed_height: -1 },
    { ...capabilities(), committed_height: Number.MAX_SAFE_INTEGER + 1 },
    { ...capabilities(), parliament_binding_ballot_available: 'true' },
    { ...capabilities(), reconciliation_available: 1 },
    { ...capabilities(), reconciliation_available: undefined },
    { ...capabilities(), parameters: undefined },
    { ...capabilities(), current_generation: undefined },
    { ...capabilities(), current_generation: { generation: 0 } },
    { ...capabilities(), current_generation: { generation: '1' } }
  ])('rejects malformed or incomplete capabilities %#', (payload) => {
    expect(() => parseBridgeCapabilities(payload)).toThrow('invalid crosschain capabilities response');
  });

  test.each([404, 503])('surfaces HTTP %i without assuming bridge availability', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('Capability route unavailable', { status })));
    await expect(fetchBridgeCapabilities('https://node.example')).rejects.toThrow(`${status}`);
  });

  test('validates successful HTTP payloads before displaying capability status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ enabled: true }))));
    await expect(fetchBridgeCapabilities('https://node.example')).rejects.toThrow('invalid crosschain capabilities response');
  });
});
