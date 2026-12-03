import { afterEach, expect, test, vi } from 'vitest';
import { effectScope, ref } from 'vue';
import { useToriiRuntime } from '@/composables/useToriiRuntime';
import { toriiClient } from '@/services/torii';

const networkId = 'hash:4978D0BD15FC32B834672B27BBD8A03653B1DF060A1EEE7E9374D29AF3886D91#6774';
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const genesis = { height: 1, prev_block_hash: null, hash: networkId };
const capabilities = {
  schema_version: 1, network_id: networkId, network_prefix: 369,
  allowed_signing: ['ed25519'], default_signing: 'ed25519'
};

const stubEndpoint = (block: unknown = genesis, capabilityData = capabilities, readiness = 'Ready') =>
  vi.stubGlobal('fetch', vi.fn(async (input) => {
    const path = new URL(input.toString()).pathname;
    if (path === '/health') return new Response('Healthy');
    if (path === '/readyz') return new Response(readiness);
    if (path === '/v1/explorer/blocks/1') return Response.json(block);
    if (path === '/v1/accounts/capabilities') return Response.json(capabilityData);
    throw new Error(path);
  }));

test('derives the network identity from block 1 and account capabilities', async () => {
  stubEndpoint();
  await expect(toriiClient.probeEndpoint('https://taira.sora.org')).resolves.toMatchObject({
    networkId,
    healthy: true,
    ready: true,
    genesisHashHex: '4978d0bd15fc32b834672b27bbd8a03653b1df060a1eee7e9374d29af3886d91'
  });
});
test.each([
  { ...genesis, hash: 'ab'.repeat(32) },
  { ...genesis, height: 2 },
  { ...genesis, prev_block_hash: networkId }
])('rejects a response without a canonical genesis identity', async (block) => {
  stubEndpoint(block);
  await expect(toriiClient.probeEndpoint('https://taira.sora.org')).rejects.toThrow();
});
test('rejects account capabilities for a different network', async () => {
  stubEndpoint(genesis, {
    ...capabilities,
    network_id: 'hash:D78DD3BE4DCD8150CA50B9FA0184A77E16C1042E2E4CE60BDD588C42A49E6C43#1014'
  });
  await expect(toriiClient.probeEndpoint('https://taira.sora.org')).rejects.toThrow('do not match');
});
test('rejects noncanonical readiness', async () => {
  stubEndpoint(genesis, capabilities, 'ready');
  await expect(toriiClient.probeEndpoint('https://taira.sora.org')).rejects.toThrow('/readyz returned');
});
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
