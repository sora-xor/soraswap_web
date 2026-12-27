import { TOKEN_ASSET_ALIASES } from '@/data/soraswap';
import { canonicalizeQuantity, quantityToScaledInteger, scaledIntegerToQuantity } from './amounts';
import { requireAssetScale, resolveAssetDefinitionMetadata, resolveTokenAssetMetadata, swapBalanceQuantity } from './assets';
import { createAuthorityDraftRequest, fetchDlmmPoolConfig, prepareContractCallDraft, quoteDlmmDirect } from './contracts';
import { expiresAt } from './draftLifetime';
import { buildSwapIntent } from './intents';
import { getContractRoleRegistryStatus, getSoraswapRegistry } from './registry';
import { toriiClient, waitForPipelineTransactionStatus } from './torii';
import type {
  ContractCallDraftRequest, ContractCallResponse, ContractCallSubmitResult, PipelineStatusOutcome, ToriiCanonicalJsonPost
} from '@/types';

export interface AgentSwapReview {
  authority: string;
  networkId: string;
  router: string;
  pay: string;
  receive: string;
  payAssetId: string;
  receiveAssetId: string;
  amountIn: string;
  quotedOut?: string;
  expectedOut: string;
  minimumOut: string;
  slippageBps: number;
  gasLimit: number;
  feePayment: ContractCallResponse['operation_receipt']['fee_payment'];
  expiresAtMs: number;
}

export interface TradingSession {
  toriiUrl: string;
  networkId: string | null;
  authority: string | null;
  post: ToriiCanonicalJsonPost;
  mode: 'connect' | 'local';
  networkIssue?: string;
  setupIssue?: string;
  executionIssue?: string;
  remaining?: Record<string, string>;
  maxFeesPerSwap?: Record<string, string>;
  pendingHash?: string;
  lastHash?: string;
  maxSlippageBps: number;
  confirm: (review: AgentSwapReview, signal: AbortSignal) => Promise<boolean>;
  submit: (input: {
    request: ContractCallDraftRequest;
    draft: ContractCallResponse;
    signal: AbortSignal;
    onDispatch: (hash: string) => void;
    review: AgentSwapReview;
  }) => Promise<ContractCallSubmitResult>;
  onOutcome?: (hash: string, outcome: PipelineStatusOutcome) => void;
}

const tokens = Object.keys(TOKEN_ASSET_ALIASES);
const token = { type: 'string', enum: tokens };
const decimal = /^[0-9]+(?:\.[0-9]+)?$/u;
const txHash = /^[a-f0-9]{64}$/u;
const object = (properties: Record<string, object> = {}, required = Object.keys(properties)) =>
  ({ type: 'object', properties, required, additionalProperties: false });

export const tradingTools = {
  soraswap_status: {
    description: 'Start here. Check the network, deployment, signing mode, spending limits and any unresolved trade.',
    inputSchema: object()
  },
  soraswap_market: {
    description: 'Discover the deployed spot pair, exact asset IDs, precision, pool fee and signer balances. Either direction is supported.',
    inputSchema: object()
  },
  soraswap_quote: {
    description: 'Get an exact-input, full-fill spot quote and a short-lived quote ID. Does not submit a trade.',
    inputSchema: object({
      pay: { ...token, description: 'Token to sell from soraswap_market.' },
      receive: { ...token, description: 'Token to buy from soraswap_market.' },
      amountIn: { type: 'string', pattern: decimal.source, maxLength: 155, description: 'Positive decimal in whole token units, e.g. 1.25.' },
      slippageBps: { type: 'integer', minimum: 0, maximum: 9999, description: 'Maximum price deterioration in basis points. Defaults to 50 (0.5%) or the configured limit if lower.' },
      estimateFees: { type: 'boolean', description: 'Preview fee ceilings, balances, budget and minimumNetReceived. A negative value means output-asset fees could exceed proceeds. No transaction signature or reservation.' }
    }, ['pay', 'receive', 'amountIn'])
  },
  soraswap_swap: {
    description: 'Spend funds by executing a quote once. Requires wallet approval or a configured bot budget. For an uncertain outcome check status before retrying.',
    inputSchema: object({ quoteId: { type: 'string', format: 'uuid', description: 'Unexpired ID from soraswap_quote in this session.' } })
  },
  soraswap_transaction: {
    description: 'Check global ledger confirmation by transaction hash. Pending or unknown is not success. Never resubmit to check status.',
    inputSchema: object({ hash: { type: 'string', pattern: txHash.source, description: 'Lowercase transaction hash from swap or status.' } })
  }
};

export type TradingTool = keyof typeof tradingTools;
export type TradingResult = Record<string, unknown>;
const problem = (code: string, error: string) => ({ code, error });
const invalidQuote = () => problem('invalid_quote', 'Quote expired, used or unknown. If execution was attempted, check pendingHash and lastHash in soraswap_status before placing another order.');
const quoteLifetimeMs = 120_000;

// Torii supplies a validated, bare TransactionPayload. Nexus adds its Norito
// frame header and the bare witness (account_id_commitment.md §5.8, V1).
// The local bot uses one Ed25519 key. A Connect wallet chooses its own witness.
const transactionFrameHeaderBytes = 40;
const singleEd25519WitnessBytes = 50;

function draftMetering(mode: TradingSession['mode'], draft: ContractCallResponse) {
  const gasLimit = draft.operation_receipt.gas_limit!;
  if (mode !== 'local') return { gasLimit };
  if (!draft.transaction_payload_b64) throw new Error('Missing transaction payload for fee metering.');
  const payloadBytes = atob(draft.transaction_payload_b64).length;
  return { gasLimit, meteredBytes: transactionFrameHeaderBytes + payloadBytes + singleEd25519WitnessBytes };
}

function validateInput(name: TradingTool, value: unknown): Record<string, unknown> {
  const { properties, required } = tradingTools[name].inputSchema;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !Object.hasOwn(properties, key)) ||
      required.some(key => !Object.hasOwn(value, key))) throw new Error('Use only the fields in the tool schema.');
  const args = value as Record<string, unknown>;
  if (name === 'soraswap_quote') {
    if (typeof args.pay !== 'string' || typeof args.receive !== 'string' || !tokens.includes(args.pay) ||
        !tokens.includes(args.receive) || args.pay === args.receive) throw new Error('Choose distinct tokens from soraswap_market.');
    if (typeof args.amountIn !== 'string' || args.amountIn.length > 155 || !decimal.test(args.amountIn)) {
      throw new Error('amountIn must be a positive decimal string in token units.');
    }
    canonicalizeQuantity(args.amountIn, 28, 'amountIn');
    if (Object.hasOwn(args, 'slippageBps') && (typeof args.slippageBps !== 'number' ||
        !Number.isInteger(args.slippageBps) || args.slippageBps < 0 || args.slippageBps >= 10000)) {
      throw new Error('slippageBps must be an integer from 0 to 9999.');
    }
    if (Object.hasOwn(args, 'estimateFees') && typeof args.estimateFees !== 'boolean') {
      throw new Error('estimateFees must be a boolean.');
    }
  }
  if (name === 'soraswap_swap' && (typeof args.quoteId !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(args.quoteId))) {
    throw new Error('Pass the quoteId from soraswap_quote.');
  }
  if (name === 'soraswap_transaction' && (typeof args.hash !== 'string' || !txHash.test(args.hash))) {
    throw new Error('Pass a lowercase 64-character transaction hash.');
  }
  return { ...args };
}

type MarketSession = TradingSession & { authority: string; networkId: string; pool: string; router: string };

async function loadMarket(session: MarketSession, signal: AbortSignal) {
  const { post, authority, pool, toriiUrl } = session;
  const config = await fetchDlmmPoolConfig(post, authority, pool, undefined, signal);
  const [balances, definitions] = await Promise.all([
    toriiClient.fetchAccountAssets(toriiUrl, authority, 24, signal),
    Promise.allSettled(tokens.map(symbol => resolveTokenAssetMetadata(toriiUrl, symbol)))
  ]);
  signal.throwIfAborted();
  const asset = (id: string) => {
    const matches = definitions.flatMap(item => item.status === 'fulfilled' && item.value.id === id ? [item.value] : []);
    if (matches.length !== 1) throw new Error('Cannot uniquely match the deployed pair to verified token definitions.');
    const [meta] = matches;
    return {
      token: meta.token, id, scale: requireAssetScale(meta, meta.token), scope: meta.balanceScopePolicy,
      balance: swapBalanceQuantity(balances.items, authority, meta)
    };
  };
  if (config.baseAssetId === config.quoteAssetId) throw new Error('Invalid pool pair.');
  return { base: asset(config.baseAssetId), quote: asset(config.quoteAssetId), feePips: config.feePips };
}

async function readPrice(session: MarketSession, pay: string, receive: string, amount: string, signal: AbortSignal) {
  const { base, quote } = await loadMarket(session, signal);
  const inputIsBase = base.token === pay;
  const [input, output] = inputIsBase ? [base, quote] : [quote, base];
  if (input.token !== pay || output.token !== receive) throw new Error('Use the deployed pair from soraswap_market.');
  const amountIn = canonicalizeQuantity(amount, input.scale, pay);
  const expectedOut = await quoteDlmmDirect(session.post, session.authority, session.router, { amountIn, inputIsBase }, signal);
  const units = quantityToScaledInteger(expectedOut, output.scale, 'Full-fill output');
  const funded = quantityToScaledInteger(input.balance, input.scale, 'Balance', { allowZero: true }) >=
    quantityToScaledInteger(amountIn, input.scale, pay);
  return { input, output, inputIsBase, amountIn, expectedOut, units, funded };
}

type Price = Awaited<ReturnType<typeof readPrice>>;
interface Quote {
  price: Price;
  minimumOut: string;
  slippageBps: number;
  expiresAtMs: number;
  binding: string;
}

const bind = ({ toriiUrl, networkId, authority, pool, router }: MarketSession) =>
  JSON.stringify([toriiUrl, networkId, authority, pool, router]);

async function recheck(session: MarketSession, quote: Quote, signal: AbortSignal) {
  const { input, output, amountIn, inputIsBase } = quote.price;
  const current = await readPrice(session, input.token, output.token, amountIn, signal);
  signal.throwIfAborted();
  const changed = (a: Price['input'], b: Price['input']) => a.id !== b.id || a.scale !== b.scale || a.scope !== b.scope;
  if (current.inputIsBase !== inputIsBase || changed(input, current.input) || changed(output, current.output)) {
    throw new Error('Pool assets changed. Request a new quote.');
  }
  if (!current.funded) throw new Error('Insufficient signer balance.');
  if (current.units < quantityToScaledInteger(quote.minimumOut, output.scale, 'Minimum output')) {
    throw new Error('Current output fell below the quoted minimum. Request a new quote.');
  }
  return current;
}

function resultFor(session: TradingSession, hash: string, outcome: PipelineStatusOutcome, blockHeight?: number | null) {
  const result = { hash, outcome, blockHeight: blockHeight ?? null };
  if (outcome === 'pending') return { ...result, next: 'Check soraswap_transaction with this hash. Do not resubmit.' };
  try {
    session.onOutcome?.(hash, outcome);
  } catch {
    return { ...result, warning: 'Ledger outcome verified. Local receipt update failed. Check this hash again to reconcile.' };
  }
  return result;
}

export function createAgentTrading(getSession: (signal: AbortSignal) => Promise<TradingSession>) {
  const quotes = new Map<string, Quote>();
  const dispatchedQuotes = new Map<string, string>();
  let lifetime = new AbortController();
  let busy = false;

  async function prepareSwap(session: MarketSession, quote: Quote, price: Price, signal: AbortSignal) {
    const { authority, networkId, router, post } = session;
    const { input, output, inputIsBase, amountIn, expectedOut } = price;
    const intent = buildSwapIntent({
      mode: 'Spot', payAssetId: input.id, receiveAssetId: output.id, amountIn, minimumOut: quote.minimumOut,
      spotBaseAssetId: inputIsBase ? input.id : output.id, spotQuoteAssetId: inputIsBase ? output.id : input.id
    });
    if (intent.contractAddress !== router || intent.entrypoint !== 'route_swap') throw new Error('The router changed.');
    const request = await createAuthorityDraftRequest(post, {
      authority, contract_address: router, entrypoint: intent.entrypoint, payload: intent.payload
    }, signal);
    const draft = await prepareContractCallDraft(post, request, signal);
    const review: AgentSwapReview = {
      authority, networkId, router, pay: input.token, receive: output.token, payAssetId: input.id, receiveAssetId: output.id,
      amountIn, expectedOut, minimumOut: quote.minimumOut, slippageBps: quote.slippageBps,
      quotedOut: quote.price.expectedOut,
      gasLimit: draft.operation_receipt.gas_limit!, feePayment: draft.operation_receipt.fee_payment,
      expiresAtMs: Math.min(quote.expiresAtMs, expiresAt(draft))
    };
    signal.throwIfAborted();
    if (review.feePayment?.payer !== 'authority') throw new Error('Expected authority-paid swap fees.');
    const fees = { ...draftMetering(session.mode, draft), feeLimits: review.feePayment.value.charge_limits };
    return { request, draft, review, fees };
  }

  // A fee may be reserved before the swap credits the output. Aggregate all
  // components for each asset and compare against its pre-trade balance.
  function checkBalance(review: AgentSwapReview, assetId: string, balance: string) {
    const principal = assetId === review.payAssetId ? review.amountIn : '0';
    const fees = review.feePayment!.value.charge_limits.reduce((sum, fee) => fee.asset_definition_id === assetId
      ? sum + quantityToScaledInteger(fee.max_amount, 28, 'Fee limit') : sum, 0n);
    const required = quantityToScaledInteger(principal, 28, 'Amount in', { allowZero: true }) + fees;
    return {
      assetId, principal, maxFees: scaledIntegerToQuantity(fees, 28), required: scaledIntegerToQuantity(required, 28),
      balance, sufficient: required <= quantityToScaledInteger(balance, 28, 'Balance', { allowZero: true })
    };
  }

  async function previewFees(session: MarketSession, quote: Quote, signal: AbortSignal) {
    const { review, fees } = await prepareSwap(session, quote, quote.price, signal);
    const { input, output } = quote.price;
    const ids = new Set([input.id, ...fees.feeLimits.map(fee => fee.asset_definition_id)]);
    const balanceChecks = await Promise.all([...ids].map(async id => {
      const asset = [input, output].find(side => side.id === id);
      if (asset) return checkBalance(review, id, asset.balance);
      const definition = await resolveAssetDefinitionMetadata(session.toriiUrl, id, 'Fee asset');
      signal.throwIfAborted();
      const assets = await toriiClient.fetchAccountAssets(session.toriiUrl, session.authority, 24, signal);
      return checkBalance(review, id, swapBalanceQuantity(assets.items, session.authority, definition));
    }));
    signal.throwIfAborted();
    const { remaining, maxFeesPerSwap } = session;
    const outputFees = balanceChecks.find(check => check.assetId === output.id)?.maxFees ?? '0';
    const net = quantityToScaledInteger(review.minimumOut, 28, 'Minimum output') -
      quantityToScaledInteger(outputFees, 28, 'Output fee ceiling', { allowZero: true });
    const minimumNetReceived = net < 0n ? '-' + scaledIntegerToQuantity(-net, 28) : scaledIntegerToQuantity(net, 28);
    const feeCapSufficient = !maxFeesPerSwap ? null : balanceChecks.every(({ assetId, maxFees }) =>
      maxFees === '0' || (Object.hasOwn(maxFeesPerSwap, assetId) &&
        quantityToScaledInteger(maxFeesPerSwap[assetId], 28, 'Fee cap', { allowZero: true }) >=
          quantityToScaledInteger(maxFees, 28, 'Fee ceiling')));
    const budgetSufficient = session.mode === 'connect' ? null : !!remaining && balanceChecks.every(({ assetId, required }) =>
      Object.hasOwn(remaining, assetId) && quantityToScaledInteger(remaining[assetId], 28, 'Budget', { allowZero: true }) >=
        quantityToScaledInteger(required, 28, 'Total debit'));
    return {
      ...fees, minimumNetReceived, balanceChecks, fundedWithFees: balanceChecks.every(check => check.sufficient),
      budgetSufficient, feeCapSufficient, maxFeesPerSwap, expiresAtMs: review.expiresAtMs
    };
  }

  async function execute(session: MarketSession, id: string, signal: AbortSignal): Promise<TradingResult> {
    const prior = dispatchedQuotes.get(id);
    if (prior) return { ...problem('invalid_quote', 'Already dispatched. Check this hash with soraswap_transaction.'), hash: prior };
    const quote = quotes.get(id);
    quotes.delete(id);
    if (!quote || quote.binding !== bind(session) || Date.now() >= quote.expiresAtMs) return invalidQuote();
    if (quote.slippageBps > session.maxSlippageBps) return problem('slippage_limit', 'Request a quote within the current slippage limit.');
    const price = await recheck(session, quote, signal);
    const { request, draft, review, fees } = await prepareSwap(session, quote, price, signal);
    signal.throwIfAborted();
    if (Date.now() >= review.expiresAtMs) return invalidQuote();
    if (!await session.confirm(review, signal)) return problem('cancelled', 'Trade cancelled before signing.');
    signal.throwIfAborted();
    const fresh = await recheck(session, quote, signal);
    if (Date.now() >= review.expiresAtMs) return invalidQuote();
    let dispatched: string | undefined;
    for (const asset of [fresh.input, fresh.output]) {
      if (!checkBalance(review, asset.id, asset.balance).sufficient) {
        throw new Error(`Insufficient ${asset.token} balance for the swap and quoted fee limits.`);
      }
    }
    try {
      const result = await session.submit({ request, draft, review, signal, onDispatch: hash => {
        dispatched = hash;
        if (dispatchedQuotes.size >= 32) dispatchedQuotes.delete(dispatchedQuotes.keys().next().value!);
        dispatchedQuotes.set(id, hash);
      } });
      const hash = result.response.tx_hash_hex;
      return { ...resultFor(session, hash, result.pipelineOutcome, result.pipelineStatus?.status.block_height), ...fees };
    } catch (error) {
      if (!dispatched) throw error;
      return { ...resultFor(session, dispatched, 'pending'), admission: 'unconfirmed', ...fees };
    }
  }

  async function call(name: TradingTool, value: unknown, caller: AbortSignal): Promise<TradingResult> {
    let args;
    try {
      args = validateInput(name, value);
    } catch (error) {
      return problem('invalid_input', (error as Error).message);
    }
    const needsSigner = name !== 'soraswap_status' && name !== 'soraswap_transaction';
    if (needsSigner && busy) return problem('busy', 'Wait for the current wallet operation to finish.');
    if (needsSigner) busy = true;
    const signal = AbortSignal.any([caller, lifetime.signal]);
    try {
      signal.throwIfAborted();
      const session = await getSession(signal);
      signal.throwIfAborted();
      const { networkId, authority, toriiUrl, pendingHash, maxSlippageBps, mode } = session;
      if (name === 'soraswap_transaction') {
        if (!networkId) return problem('network_unverified', 'Verify the endpoint before checking a hash.');
        const hash = args.hash as string;
        const { status, outcome } = await waitForPipelineTransactionStatus(toriiUrl, hash, { maxAttempts: 1, signal });
        return resultFor(session, hash, outcome, status?.status.block_height);
      }
      const registry = getSoraswapRegistry();
      const pool = getContractRoleRegistryStatus('spotPool', networkId);
      const router = getContractRoleRegistryStatus('spotRouter', networkId);
      const blockers = [pool.reason || router.reason, session.networkIssue, session.setupIssue, session.executionIssue,
        pendingHash && 'Check the pending hash with soraswap_transaction before trading.'].filter(Boolean);
      if (name === 'soraswap_status') {
        return {
          networkId, environment: registry.sourceEnv, deployment: pool.ready ? router.status : pool.status,
          mode, authority, maxSlippageBps, maxFeesPerSwap: session.maxFeesPerSwap, remaining: session.remaining, pendingHash: pendingHash ?? null, lastHash: session.lastHash,
          canQuote: pool.ready && router.ready && !!authority && !session.setupIssue,
          canSwap: !!authority && blockers.length === 0, blockers
        };
      }
      if (!pool.ready || !router.ready || !pool.contractAddress || !router.contractAddress || !networkId) {
        return problem('deployment_unavailable', pool.reason || router.reason || 'Verify the deployment registry.');
      }
      if (!authority || session.setupIssue) return problem('signer_unavailable', session.setupIssue || 'Connect a signing wallet.');
      const market = { ...session, networkId, authority, pool: pool.contractAddress, router: router.contractAddress };
      if (name === 'soraswap_market') return { networkId, authority, ...await loadMarket(market, signal) };
      if (name === 'soraswap_swap') {
        if (pendingHash) return { ...problem('pending_trade', 'Check this hash before trading again.'), hash: pendingHash };
        if (session.executionIssue) return problem('execution_disabled', session.executionIssue);
        return await execute(market, args.quoteId as string, signal);
      }
      const slippageBps = (args.slippageBps ?? Math.min(50, maxSlippageBps)) as number;
      if (slippageBps > maxSlippageBps) return problem('slippage_limit', `Use at most ${maxSlippageBps} basis points.`);
      const price = await readPrice(market, args.pay as string, args.receive as string, args.amountIn as string, signal);
      signal.throwIfAborted();
      const { input, output, units, expectedOut, amountIn, funded } = price;
      // Round the permitted loss down so even indivisible tokens respect the advertised cap.
      const minimumOut = scaledIntegerToQuantity(units - units * BigInt(slippageBps) / 10000n, output.scale);
      const quoteId = crypto.randomUUID();
      const quote = { price, minimumOut, slippageBps, expiresAtMs: Date.now() + quoteLifetimeMs, binding: bind(market) };
      const preview = args.estimateFees ? await previewFees(market, quote, signal) : undefined;
      signal.throwIfAborted();
      if (preview) {
        if (Date.now() >= preview.expiresAtMs) return invalidQuote();
        quote.expiresAtMs = preview.expiresAtMs;
        if (!preview.fundedWithFees) blockers.push('Insufficient balance for principal and fee ceilings.');
        if (preview.feeCapSufficient === false) blockers.push('Network fees exceed the per-swap fee cap.');
        if (preview.budgetSufficient === false) blockers.push('The bot budget does not cover principal and fee ceilings.');
      }
      if (quotes.size >= 32) quotes.delete(quotes.keys().next().value!);
      quotes.set(quoteId, quote);
      return {
        quoteId, expiresAtMs: quote.expiresAtMs, networkId, authority, pay: input.token, receive: output.token, payAssetId: input.id,
        receiveAssetId: output.id, amountIn, expectedOut, minimumOut, slippageBps, funded,
        ...(preview && { ...preview, blockers }),
        next: !preview ? 'Use soraswap_swap with only quoteId to execute. Network fees are additional.'
          : blockers.length ? 'Resolve the blockers before trading and request a new quote.'
          : 'Review the fee ceilings. A separate soraswap_swap request rechecks pricing and fees.'
      };
    } catch (error) {
      caller.throwIfAborted();
      if (signal.aborted) return problem('session_changed', 'Wallet or network changed. Start again with soraswap_status.');
      return problem('trade_blocked', error instanceof Error ? error.message : 'Unable to verify this request.');
    } finally {
      if (needsSigner) busy = false;
    }
  }

  return {
    call,
    invalidate() {
      lifetime.abort();
      lifetime = new AbortController();
      quotes.clear();
      dispatchedQuotes.clear();
    }
  };
}
