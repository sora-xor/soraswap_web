import { effectScope, ref } from 'vue';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { useToriiRuntime } from '@/composables/useToriiRuntime';
import { jsonResponse } from './fixtures/connect';

afterEach(() => vi.unstubAllGlobals());

describe('independent Torii diagnostics', () => {
  test('reports each available result while leaving unsupported endpoints unknown', async () => {
    const replies = new Map<string, Response>([
      ['/v1/api/versions', jsonResponse({}, 404)],
      ['/v1/connect/status', jsonResponse({ enabled: true })],
      ['/v1/node/capabilities', jsonResponse({ abi_version: 5 })],
      ['/v1/contracts/instances/universal', jsonResponse({}, 404)]
    ]);
    vi.stubGlobal('fetch', vi.fn(async (url: string) => replies.get(new URL(url).pathname)!.clone()));
    const scope = effectScope();
    try {
      const runtime = scope.run(() => useToriiRuntime('https://test.example', 'universal', 15000))!;
      await vi.waitFor(() => expect(runtime.loading.value).toBe(false));
      expect(runtime.snapshot.value).toMatchObject({
        versions: null, contracts: null, connectStatus: { enabled: true }, capabilities: { abi_version: 5 }
      });
      expect(runtime.error.value).toContain('contract discovery');
      expect(runtime.error.value).not.toContain('Connect status');
      replies.set('/v1/connect/status', jsonResponse({}, 406));
      replies.set('/v1/contracts/instances/universal', jsonResponse({ total: 0, instances: [] }));
      await runtime.refresh();
      expect(runtime.snapshot.value.connectStatus).toBeNull();
      expect(runtime.snapshot.value.contracts?.total).toBe(0);
    } finally { scope.stop(); }
  });

  test('discards late results after the selected endpoint changes', async () => {
    let resolveOld!: () => void;
    const hold = new Promise<void>((resolve) => { resolveOld = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (new URL(url).hostname === 'old.example') {
        await hold;
        return jsonResponse({ enabled: true, abi_version: 1 });
      }
      return jsonResponse({}, 404);
    }));
    const endpoint = ref('https://old.example');
    const scope = effectScope();
    try {
      const runtime = scope.run(() => useToriiRuntime(endpoint, 'universal', 15000))!;
      endpoint.value = 'https://new.example';
      await vi.waitFor(() => expect(runtime.loading.value).toBe(false));
      resolveOld();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(runtime.snapshot.value.connectStatus).toBeNull();
      expect(runtime.snapshot.value.capabilities).toBeNull();
    } finally { scope.stop(); }
  });
});

test('renders a working session and unknown discovery independently in the shared navigation', async () => {
  const { createSSRApp } = await import('vue');
  const { renderToString } = await import('vue/server-renderer');
  const { default: Layout } = await import('@/components/Layout.vue');
  const props = {
    activeView: 'swap' as const, runtime: null, runtimeLoading: false, runtimeError: null,
    toriiUrl: 'https://test.example', theme: 'night' as const, accountId: 'approved-account',
    socketOpen: true, accountReadOnly: true
  };
  const html = await renderToString(createSSRApp(Layout, props));
  expect(html).toContain('Read-only');
  expect(html).toMatch(/<span>Contracts<\/span>\s*<strong>Unavailable<\/strong>/);
  expect(html).toMatch(/<span>Connect<\/span>\s*<strong[^>]*>Live<\/strong>/);
  const offline = await renderToString(createSSRApp(Layout, { ...props, accountId: null, accountReadOnly: false, socketOpen: false }));
  expect(offline).toMatch(/<span>Connect<\/span>\s*<strong[^>]*>Unavailable<\/strong>/);
  expect(offline).not.toContain('Offline');
});
