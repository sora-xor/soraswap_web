import { accessSync, constants } from 'node:fs';
import { execFile } from 'node:child_process';
import { browserTransactionIntentHashHex } from '@iroha/iroha-js/browser';
import type { CanonicalJsonRequest } from '@iroha/iroha-js/canonical-request';
import { createAgentTrading, type TradingSession } from '@/services/agentTrading';
import { contractRequestBody } from '@/services/contractRequest';
import { submitReviewedContractCall } from '@/services/contracts';
import { TAIRA_TORII_URL } from '@/services/env';
import taira from '@/data/taira.json';
import { getSoraswapRegistry } from '@/services/registry';
import { toriiClient, waitForPipelineTransactionStatus } from '@/services/torii';
import { charge, OneShotBudget, readBudget, reserve, resolvePending } from './mcp-budget';

export { OneShotBudget };
export { tradingTools } from '@/services/agentTrading';
export const environment = getSoraswapRegistry().sourceEnv;

interface Signer {
  networkId: string;
  prefix: number;
  authority: string;
  toriiUrl: string;
  authorize: (path: string, bodyText: string) => Promise<CanonicalJsonRequest>;
  sign: (message: Buffer) => { publicKeyHex: string; signatureBase64: string };
}

type Paths = {
  verifier: string; artifact: string;
  verifyTairaCall?: (submission: Pick<Submission, 'request' | 'draft' | 'review'>, payload: Buffer, message: Buffer) => void;
} & (
  { client: string; budget: string } |
  { client: { publicKeyHex: string }; budget: OneShotBudget }
);
type Submission = Parameters<TradingSession['submit']>[0];

async function verifyIntent(paths: Paths, prefix: number, { request, draft, review, signal }: Submission) {
  // The SoraSwap helper rebuilds the executable, argument bytes and metadata
  // from the local router artifact and compares the whole unsigned transaction.
  const payload = Buffer.from(draft.transaction_payload_b64!, 'base64');
  const message = Buffer.from(draft.signing_message_b64!, 'base64');
  const expectedHash = browserTransactionIntentHashHex(payload, prefix);
  if (paths.verifyTairaCall) {
    try {
      paths.verifyTairaCall({ request, draft, review }, payload, message);
    } catch {
      throw new Error('Native SDK verification of the shared Taira router call failed.');
    }
    return { message, expectedHash };
  }
  const intent = Buffer.from(JSON.stringify({
    ...request,
    fee_payment: draft.operation_receipt.fee_payment,
    code_hash_hex: draft.code_hash_hex,
    payload_digest_hex: draft.operation_receipt.payload_digest_hex,
    signing_message_hex: message.toString('hex')
  }));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(intent.length);
  const publicIdentity = typeof paths.client === 'string' ? null : Buffer.from(JSON.stringify({
    network_id: review.networkId, chain_discriminant: prefix, signer_public_key_hex: paths.client.publicKeyHex
  }));
  const args = typeof paths.client === 'string'
    ? ['verify-call', '--config', paths.client, '--artifact', paths.artifact]
    : ['verify-public-call', '--artifact', paths.artifact];
  const frames = [size, intent, payload];
  if (publicIdentity) {
    const length = Buffer.alloc(4);
    length.writeUInt32LE(publicIdentity.length);
    frames.unshift(length, publicIdentity);
  }
  try {
    // Let the MCP transport process cancellation while the native check runs.
    const reply = await new Promise<string>((resolve, reject) => {
      const child = execFile(paths.verifier, args,
        { env: {}, timeout: 30_000, maxBuffer: 8192, signal, encoding: 'utf8' },
        (error, stdout) => error ? reject(error) : resolve(stdout));
      child.stdin!.on('error', reject).end(Buffer.concat(frames));
    });
    const proof = JSON.parse(reply);
    if (Object.keys(proof).length !== 2 || proof.network_id !== review.networkId || proof.tx_hash_hex !== expectedHash) {
      throw new Error();
    }
  } catch {
    signal.throwIfAborted();
    // The verifier opened the client config. Never relay its diagnostics.
    throw new Error('Native verification of the exact router call failed. Check the verifier and compiled router.');
  }
  return { message, expectedHash };
}

function checkOrigin(url: string) {
  const target = URL.parse(url);
  if (!target) throw new Error('Invalid Torii origin in the signer configuration.');
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(target.hostname);
  if (target.origin !== url || !(target.protocol === 'https:' || (target.protocol === 'http:' && local))) {
    throw new Error('The signer requires a Torii HTTPS origin or a loopback development origin.');
  }
}

export function createBot(paths: Paths, signer: Signer | undefined, allowTestnet: boolean) {
  const toriiUrl = signer?.toriiUrl ?? TAIRA_TORII_URL;
  checkOrigin(toriiUrl);
  return createAgentTrading(async signal => {
    const session: TradingSession = {
      mode: 'local', toriiUrl, networkId: null, authority: signer?.authority ?? null, maxSlippageBps: 9999,
      setupIssue: signer ? undefined : 'Set SORASWAP_MCP_CLIENT_CONFIG to a dedicated bot client TOML to enable signed views.',
      post: async ({ path, authority, body, signal, beforeDispatch }) => {
        if (!signer || authority !== signer.authority || !['/v1/contracts/view', '/v1/contracts/call/simulate', '/v1/contracts/call'].includes(path)) {
          throw new Error('Invalid bot authorization request.');
        }
        signal?.throwIfAborted();
        const request = await signer.authorize(path, contractRequestBody(body));
        signal?.throwIfAborted();
        const timeout = AbortSignal.timeout(15000);
        beforeDispatch?.();
        const response = await fetch(new URL(path, toriiUrl), {
          ...request, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout
        });
        if (!response.ok) {
          // Only expose known diagnostics to agents. Error envelopes can contain
          // arbitrary upstream text, account details or request data.
          const failure = await response.json().catch(() => null);
          if (failure?.code === 'canonical_account_not_registered') {
            throw new Error('The bot account is not registered on this network. Check the signer after a testnet reset.');
          }
          if (failure?.code === 'route_unavailable') {
            throw new Error('Torii cannot reach the authoritative route. Check Taira readiness and any pending hash.');
          }
          if (response.status === 422 && path === '/v1/contracts/view' &&
              (body as { entrypoint?: string }).entrypoint === 'quote_direct') {
            throw new Error('Torii rejected the router quote (HTTP 422). Check liquidity and verify the router was compiled against the deployed pool code hash.');
          }
          if (response.status === 401 || response.status === 403) {
            throw new Error('Torii denied bot authorization. Check the account signing key, router AssetOps and input transfer grant.');
          }
          throw new Error(`Torii rejected ${path} (HTTP ${response.status}).`);
        }
        return response;
      },
      confirm: async review => {
        charge(readBudget(paths.budget, review), review);
        return true;
      },
      submit: async input => {
        if (!signer || !session.networkId || session.executionIssue || session.setupIssue || !paths.budget) throw new Error('Bot signing disabled.');
        const { request, draft, signal, review, onDispatch } = input;
        let verifiedHash: string;
        const response = await submitReviewedContractCall(session.post, request, draft, async () => {
          const { message, expectedHash } = await verifyIntent(paths, signer.prefix, input);
          verifiedHash = expectedHash;
          signal.throwIfAborted();
          if (Date.now() >= review.expiresAtMs) throw new Error('Quote expired before signing.');
          charge(readBudget(paths.budget, signer), review);
          const signature = signer.sign(message);
          if (typeof paths.client !== 'string' && paths.client.publicKeyHex !== signature.publicKeyHex) {
            throw new Error('The signer differs from the verified public key.');
          }
          return signature;
        }, hash => {
          if (hash !== verifiedHash) throw new Error('Detached hash differs from the verified trade.');
          reserve(paths.budget, review, hash);
          session.pendingHash = hash;
          onDispatch(hash);
          // The reservation already records every dispatch as pending.
          return () => {};
        }, signal);
        const result = await waitForPipelineTransactionStatus(toriiUrl, response.tx_hash_hex, { signal, maxAttempts: 3 });
        return { response, pipelineStatus: result.status, pipelineOutcome: result.outcome };
      }
    };
    try {
      session.networkId = (await toriiClient.probeEndpoint(toriiUrl, signal, signer)).networkId;
    } catch (error) {
      signal.throwIfAborted();
      session.networkIssue = error instanceof Error && error.message.startsWith('The endpoint does not match')
        ? error.message : 'Verify Torii health, readiness, genesis and account signing policy.';
    }
    if (!signer) return session;
    if (!paths.budget) {
      session.executionIssue = 'Quote only. Set SORASWAP_MCP_BUDGET to a private budget file to enable execution.';
      return session;
    }
    try {
      const budget = readBudget(paths.budget, signer);
      session.pendingHash = budget.pendingHash;
      session.lastHash = budget.lastHash;
      session.remaining = budget.remaining;
      session.maxFeesPerSwap = budget.maxFeesPerSwap;
      session.maxSlippageBps = budget.maxSlippageBps;
      if (paths.budget instanceof OneShotBudget && budget.lastHash) {
        session.executionIssue = 'This one-shot budget is spent.';
      } else if (!Object.values(budget.remaining).some(value => /[1-9]/u.test(value))) {
        session.executionIssue = 'The bot budget has no remaining funds.';
      }
      session.onOutcome = (hash, outcome) => {
        if (session.pendingHash === hash && outcome !== 'pending') resolvePending(paths.budget, signer, hash);
      };
    } catch {
      session.executionIssue = 'Check SORASWAP_MCP_BUDGET permissions, account, network and limits.';
      return session;
    }
    if ((environment === 'testnet' || signer.networkId === taira.networkId) && !allowTestnet) {
      session.executionIssue = 'Testnet swaps require SORASWAP_ALLOW_TESTNET_MUTATIONS=1.';
    } else {
      try {
        if (!paths.verifyTairaCall) accessSync(paths.verifier, constants.X_OK);
        accessSync(paths.artifact, constants.R_OK);
      } catch {
        session.executionIssue = 'Build the SoraSwap verify-call helper and compile the DLMM router first.';
      }
    }
    return session;
  });
}
