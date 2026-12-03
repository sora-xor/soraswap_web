import { expect, test, vi } from 'vitest';
import { ToriiBrowserClient } from '@iroha/iroha-js/torii-browser';
import { fetchBridgeSnapshot } from '@/services/bridge';

test('requests current public SCCP routes and filters recent transfers by direction', async () => {
  const urls: URL[] = [];
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target) => {
    const url = new URL(String(target));
    urls.push(url);
    const value = url.pathname.endsWith('/registry') ? [] : { messages: [], next_before: null };
    return Response.json(value);
  });
  const capabilities = vi.spyOn(ToriiBrowserClient.prototype, 'getSccpCapabilitiesV1')
    .mockResolvedValue({ committed_height: 10 } as Awaited<ReturnType<ToriiBrowserClient['getSccpCapabilitiesV1']>>);
  try {
    const signal = new AbortController().signal;
    const result = await fetchBridgeSnapshot('https://taira.sora.org', 'inbound', signal);
    expect(capabilities).toHaveBeenCalledWith({ signal });
    expect(urls.map((url) => url.pathname).sort()).toEqual(['/v1/sccp/messages/recent', '/v1/sccp/registry']);
    expect(urls.find((url) => url.pathname.endsWith('/recent'))?.searchParams.get('direction')).toBe('inbound');
    expect(result).toEqual({ capabilities: { committed_height: 10 }, routes: [], messages: [] });
  } finally {
    capabilities.mockRestore();
    fetchMock.mockRestore();
  }
});
