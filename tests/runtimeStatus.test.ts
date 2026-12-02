import { afterEach, expect, test, vi } from 'vitest';
import { effectScope, ref } from 'vue';
import { useToriiRuntime } from '@/composables/useToriiRuntime';
import { toriiClient } from '@/services/torii';

const networkId = 'hash:4978D0BD15FC32B834672B27BBD8A03653B1DF060A1EEE7E9374D29AF3886D91#6774';
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
test.each([true, false])(
  'binds the checksummed genesis to account capabilities (match=%s)',
  async (match) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const path = new URL(input.toString()).pathname;
        if (path === '/health') return new Response('Healthy');
        if (path === '/readyz') return new Response('Ready');
        if (path === '/v1/explorer/blocks/1')
          return Response.json({ height: 1, hash: networkId, prev_block_hash: null });
        if (path === '/v1/accounts/capabilities')
          return Response.json({ network_id: match ? networkId : 'other' });
        throw new Error(path);
      })
    );
    const result = toriiClient.probeEndpoint('https://taira.sora.org');
    if (match) expect(await result).toMatchObject({ networkId, healthy: true, ready: true });
    else await expect(result).rejects.toThrow('do not match');
  }
);
test('discards an old network result and clears a failed identity probe', async () => {
  type Endpoint = Awaited<ReturnType<typeof toriiClient.probeEndpoint>>;
  let finish!: (e: Endpoint) => void;
  vi.spyOn(toriiClient, 'probeEndpoint')
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    )
    .mockRejectedValue(new Error('unavailable'));
  const scope = effectScope(),
    endpoint = ref('https://old.example');
  try {
    const runtime = scope.run(() => useToriiRuntime(endpoint, 15000))!;
    endpoint.value = 'https://new.example';
    await vi.waitFor(() => expect(runtime.error.value).toBe('unavailable'));
    finish({
      networkId,
      genesisHashHex: '00'.repeat(32),
      healthy: true,
      ready: true,
      latencyMs: 1
    });
    await Promise.resolve();
    expect(runtime.snapshot.value.endpoint).toBeNull();
  } finally {
    scope.stop();
  }
});
