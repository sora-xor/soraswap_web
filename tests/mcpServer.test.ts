import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { expect, test, vi } from 'vitest';
import { createAgentTrading, tradingTools } from '@/services/agentTrading';
import { registerWebMcp } from '@/services/webMcp';

test('a stdio host can discover the trading tools and reject unsafe input from any directory', async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../scripts/soraswap-mcp.mjs', import.meta.url))], {
    cwd: tmpdir(), env: { PATH: process.env.PATH }
  });
  const responses = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const send = async (method: string, params: object, id?: number) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    if (id) {
      const reply = JSON.parse((await responses.next()).value);
      expect(reply.id).toBe(id);
      return reply.result;
    }
  };
  try {
    expect(await send('initialize', {
      protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'soraswap-test', version: '1' }
    }, 1)).toMatchObject({ serverInfo: { name: 'soraswap' } });
    await send('notifications/initialized', {});
    const { tools } = await send('tools/list', {}, 2);
    expect(tools.map((tool: { name: string }) => tool.name)).toEqual(Object.keys(tradingTools));
    expect(tools.filter((tool: { annotations: { destructiveHint: boolean } }) => tool.annotations.destructiveHint))
      .toMatchObject([{ name: 'soraswap_swap' }]);
    const response = await send('tools/call', {
      name: 'soraswap_quote', arguments: { pay: 'XOR', receive: 'USDT', amountIn: '0' }
    }, 3);
    expect(response).toMatchObject({ isError: true, structuredContent: { code: 'invalid_input' } });
    expect(JSON.parse(response.content[0].text)).toEqual(response.structuredContent);
    expect(await send('tools/call', {
      name: 'soraswap_swap', arguments: { quoteId: crypto.randomUUID(), recipient: 'eve' }
    }, 4)).toMatchObject({ isError: true });
  } finally {
    child.stdin.end();
    child.kill();
  }
}, 60_000);

test('WebMCP registers the same five tools, flags spending, and cancels in-flight work when unmounted', async () => {
  type Registration = Parameters<NonNullable<Parameters<typeof registerWebMcp>[1]['modelContext']>['registerTool']>;
  const registerTool = vi.fn<(...args: Registration) => void>();
  const trading = createAgentTrading(vi.fn());
  const call = vi.spyOn(trading, 'call').mockResolvedValue({ ok: true });
  const remove = registerWebMcp(trading, { modelContext: { registerTool } } as unknown as Document);
  expect(registerTool.mock.calls.map(([tool]) => tool.name)).toEqual(Object.keys(tradingTools));
  const [swap, registration] = registerTool.mock.calls.find(([tool]) => tool.name === 'soraswap_swap')!;
  expect(swap.annotations).toEqual({ readOnlyHint: false, consequentialHint: true });
  const input = { quoteId: crypto.randomUUID() };
  await expect(swap.execute(input, { signal: new AbortController().signal })).resolves.toEqual({ ok: true });
  expect(call).toHaveBeenCalledWith('soraswap_swap', input, expect.any(AbortSignal));
  remove!();
  expect(registration.signal.aborted).toBe(true);
  expect(call.mock.calls[0][2].aborted).toBe(true);
  expect(registerWebMcp(trading, {} as Document)).toBeUndefined();
});
