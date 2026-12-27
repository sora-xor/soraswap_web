import { tradingTools, type TradingTool, type createAgentTrading } from './agentTrading';

type Trading = ReturnType<typeof createAgentTrading>;
interface ModelContext {
  registerTool(tool: {
    name: string;
    description: string;
    inputSchema: object;
    annotations: { readOnlyHint: boolean; consequentialHint: boolean };
    execute: (input: unknown, options: { signal: AbortSignal }) => ReturnType<Trading['call']>;
  }, options: { signal: AbortSignal }): void;
}

export function registerWebMcp(trading: Trading, page: Document & { modelContext?: ModelContext }) {
  const context = page.modelContext;
  if (typeof context?.registerTool !== 'function') return;
  const lifetime = new AbortController();
  try {
    for (const name of Object.keys(tradingTools) as TradingTool[]) {
      const spends = name === 'soraswap_swap';
      context.registerTool({
        name, ...tradingTools[name],
        annotations: { readOnlyHint: !spends, consequentialHint: spends },
        execute(input, { signal }) {
          return trading.call(name, input, AbortSignal.any([signal, lifetime.signal]));
        }
      }, { signal: lifetime.signal });
    }
  } catch {
    lifetime.abort();
    console.warn('SoraSwap could not register browser trading tools.');
    return;
  }
  return () => {
    lifetime.abort();
    trading.invalidate();
  };
}
