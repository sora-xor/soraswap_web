import { afterEach, expect, test, vi } from 'vitest';
import { effectScope, ref } from 'vue';
import { useToriiRuntime } from '@/composables/useToriiRuntime';
import { toriiClient } from '@/services/torii';

const networkId = 'hash:2536F59628AD89451C8B54A43AD37D59C7A002381D38041A682624624FFAEE5B#21F5';
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const genesis = { height: 1, prev_block_hash: null, hash: networkId };
const capabilities = {
  schema_version: 1, network_id: networkId, network_prefix: 369,
  allowed_signing: ['ml-dsa', 'ml-dsa-87', 'aigis-sig2-sm3']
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
    genesisHashHex: '2536f59628ad89451c8b54a43ad37d59c7a002381d38041a682624624ffaee5b'
  });
});
test('pins both the Taira host and the account prefix for Taira mirrors', async () => {
  const other = 'hash:4978D0BD15FC32B834672B27BBD8A03653B1DF060A1EEE7E9374D29AF3886D91#6774';
  stubEndpoint({ ...genesis, hash: other }, { ...capabilities, network_id: other });
  await expect(toriiClient.probeEndpoint('https://TAIRA.sora.org./')).rejects.toThrow(/current Taira genesis/);
  await expect(toriiClient.probeEndpoint('http://127.0.0.1:8080')).resolves.toMatchObject({ networkId: other });
  stubEndpoint(genesis, { ...capabilities, network_prefix: 753 });
  await expect(toriiClient.probeEndpoint('https://taira.sora.org')).rejects.toThrow(/account prefix 369/);
  await expect(toriiClient.probeEndpoint('https://mirror.example')).rejects.toThrow(/account prefix 369/);
});

test('overlapping refreshes share one probe and a failed check revokes the previous proof', async () => {
  stubEndpoint();
  const probe = vi.spyOn(toriiClient, 'probeEndpoint');
  const scope = effectScope();
  try {
    const runtime = scope.run(() => useToriiRuntime('https://taira.sora.org', 1000))!;
    await runtime.refresh();
    expect(runtime.snapshot.value.endpoint?.networkId).toBe(networkId);
    let fail!: (error: Error) => void;
    probe.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    const first = runtime.refresh();
    expect(runtime.refresh()).toBe(first);
    expect(probe).toHaveBeenCalledTimes(2);
    fail(new DOMException('deadline', 'TimeoutError'));
    await first;
    expect(runtime.error.value).toMatch(/timed out/);
    expect(runtime.snapshot.value.endpoint).toBeNull();
    const retry = runtime.refresh();
    expect(runtime.error.value).toMatch(/timed out/);
    await retry;
    expect(runtime.error.value).toBeNull();
    expect(runtime.snapshot.value.endpoint?.networkId).toBe(networkId);
  } finally {
    scope.stop();
  }
});

test('cancels all four proof reads on endpoint change and disposal', async () => {
  const requests: AbortSignal[] = [];
  vi.stubGlobal('fetch', vi.fn((_input, init) => new Promise((_, reject) => {
    requests.push(init.signal);
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
  })));
  const scope = effectScope();
  const endpoint = ref('https://old.example');
  try {
    scope.run(() => useToriiRuntime(endpoint, 15000));
    await vi.waitFor(() => expect(requests).toHaveLength(4));
    endpoint.value = 'https://new.example';
    await vi.waitFor(() => expect(requests).toHaveLength(8));
    expect(requests.slice(0, 4).every(signal => signal.aborted)).toBe(true);
    expect(requests.slice(4).some(signal => signal.aborted)).toBe(false);
  } finally {
    scope.stop();
  }
  expect(requests.every(signal => signal.aborted)).toBe(true);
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
