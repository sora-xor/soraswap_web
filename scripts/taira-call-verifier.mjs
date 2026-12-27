// Host-selected native Iroha JS verifier for the pinned shared market.
// No SDK discovery from MCP arguments, no Torii-provided ABI, no private key.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { contractPayloadDigestHex } from '@iroha/iroha-js/contract-payload';
import { requireCanonicalHashLiteral, validateAuthorityFeeIntent } from './deployment-record.mjs';
import market from '../docs/taira-shared-spot.json' with { type: 'json' };
import taira from '../src/data/taira.json' with { type: 'json' };

const { router } = market;
const fields = [['amount_in', 'Quantity'], ['input_is_base', 'Int'], ['min_out', 'Quantity']];
const argumentSchema = { fields: fields.map(([name, kind]) =>
  ({ name, ty: { nodes: [{ kind: 'Leaf', value: { kind, value: null } }] } })) };

function validateRouter(artifact, manifest) {
  const entry = manifest.entrypoints.find(item => item.name === 'route_swap');
  if (market.networkId !== taira.networkId || createHash('sha256').update(artifact).digest('hex') !== router.artifactSha256 ||
      requireCanonicalHashLiteral(manifest.code_hash, 'Router code') !== router.codeHash ||
      requireCanonicalHashLiteral(manifest.abi_hash, 'Router ABI') !== router.abiHash ||
      entry?.kind?.kind !== 'Kotoage' || !isDeepStrictEqual(entry.argument_schema, argumentSchema)) {
    throw new Error('The local router artifact or interface differs from the shared Taira deployment.');
  }
}

// Both verifiers use the deployed router even when an unrelated contract
// compilation replaces the sibling checkout's build products.
export function tairaRouterArtifact(root) {
  const dir = root ? resolve(root, 'artifacts/compiled/dlmm') : join(import.meta.dirname, 'taira-market');
  const artifact = join(dir, 'dlmm_router.to');
  validateRouter(readFileSync(artifact), JSON.parse(readFileSync(join(dir, 'dlmm_router.manifest.json'), 'utf8')));
  return artifact;
}

export function tairaCallVerifier(sdk, artifact, manifest) {
  validateRouter(artifact, manifest);
  return ({ request, draft, review }, payload, message) => {
    const receipt = draft.operation_receipt;
    const args = {
      amount_in: review.amountIn, input_is_base: review.pay === 'XOR' ? '1' : '0', min_out: review.minimumOut
    };
    if (review.networkId !== market.networkId || request.authority !== review.authority ||
        request.contract_address !== router.contractAddress || review.router !== router.contractAddress ||
        draft.code_hash_hex !== router.codeHash || request.entrypoint !== 'route_swap' ||
        !(review.pay === 'XOR' && review.receive === 'USDT' || review.pay === 'USDT' && review.receive === 'XOR') ||
        !isDeepStrictEqual(request.payload, args) || receipt.payload_digest_hex !== contractPayloadDigestHex(args, { argumentSchema }) ||
        !isDeepStrictEqual(receipt.fee_payment, review.feePayment) ||
        receipt.fee_payment.value.gas_limit !== review.gasLimit) {
      throw new Error('The draft differs from the reviewed Taira swap.');
    }
    validateAuthorityFeeIntent(review.feePayment, 'Swap fees');
    const prefix = taira.accountPrefix;
    const call = {
      contract_address: router.contractAddress, expected_code_hash: manifest.code_hash, entrypoint: 'route_swap',
      arguments: [...sdk.encodeContractArgumentRecord(argumentSchema, args, prefix)]
    };
    const expected = {
      domain: { kind: 'network', value: taira.networkId }, authority: review.authority,
      creation_time_ms: request.creation_time_ms, instructions: { ContractCall: call },
      time_to_live_ms: request.transaction_ttl_ms, nonce: null, fee_payment: review.feePayment,
      metadata: { contract_address: router.contractAddress, contract_code_hash: router.codeHash,
        contract_entrypoint: 'route_swap', contract_payload: args }, attachments: null
    };
    const bytes = sdk.encodeTransactionPayloadJson(JSON.stringify(expected), prefix);
    if (!bytes.equals(payload) || !sdk.transactionPayloadSigningHash(bytes).equals(message)) {
      throw new Error('The canonical router transaction or signing digest differs.');
    }
  };
}

export async function loadTairaCallVerifier(irohaRoot, artifactPath) {
  const source = pathToFileURL(join(irohaRoot, 'javascript/iroha_js/src/transaction.js'));
  const sdk = await import(source.href);
  const verify = tairaCallVerifier(sdk, readFileSync(artifactPath),
    JSON.parse(readFileSync(join(artifactPath, '..', 'dlmm_router.manifest.json'), 'utf8')));
  // Trigger the SDK's native binary and source provenance checks before starting
  // a short-lived signing request. A broken installation always fails closed.
  sdk.encodeContractArgumentRecord(argumentSchema, { amount_in: '1', input_is_base: '1', min_out: '1' }, taira.accountPrefix);
  return verify;
}
