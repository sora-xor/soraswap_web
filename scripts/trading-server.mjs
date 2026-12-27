import { McpServer, fromJsonSchema } from '@modelcontextprotocol/server';

export function createTradingServer(tradingTools, trading) {
  const server = new McpServer({ name: 'soraswap', version: '0.1.0' }, {
    instructions: 'Start with soraswap_status and soraswap_market. Quote before trading. Never retry an uncertain trade. Use soraswap_transaction to check the hash.'
  });
  for (const [name, tool] of Object.entries(tradingTools)) {
    const spends = name === 'soraswap_swap';
    server.registerTool(name, {
      description: tool.description,
      inputSchema: fromJsonSchema(tool.inputSchema),
      annotations: { readOnlyHint: !spends, destructiveHint: spends, idempotentHint: !spends, openWorldHint: true }
    }, async (input, ctx) => {
      const data = await trading.call(name, input, ctx.mcpReq.signal);
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        structuredContent: data,
        isError: Boolean(data.error)
      };
    });
  }
  return server;
}
