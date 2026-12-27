import { createHash } from 'node:crypto';
import { test, expect, vi } from 'vitest';
import { contractPayloadDigestHex } from '@iroha/iroha-js/contract-payload';
import market from '../docs/taira-shared-spot.json';
import { canonicalHashLiteral } from './currentDeploymentFixture.mjs';
import { tairaCallVerifier } from '../scripts/taira-call-verifier.mjs';

vi.mock('../docs/taira-shared-spot.json', async importOriginal => {
  const { default: original } = await importOriginal();
  const { createHash } = await import('node:crypto');
  return { default: { ...original, router: { ...original.router,
    artifactSha256: createHash('sha256').update('compiled router').digest('hex') } } };
});

function fixture(reverse) {
  const { router } = market;
  const artifact = Buffer.from('compiled router');
  const fields = [['amount_in', 'Quantity'], ['input_is_base', 'Int'], ['min_out', 'Quantity']];
  const manifest = {
    code_hash: canonicalHashLiteral(router.codeHash), abi_hash: canonicalHashLiteral(router.abiHash),
    entrypoints: [{ name: 'route_swap', kind: { kind: 'Kotoage' }, argument_schema: { fields: fields.map(([name, kind]) =>
      ({ name, ty: { nodes: [{ kind: 'Leaf', value: { kind, value: null } }] } })) } }]
  };
  const payload = { amount_in: '1', input_is_base: reverse ? '0' : '1', min_out: '1' };
  const request = { authority: 'bot', contract_address: router.contractAddress, entrypoint: 'route_swap', payload,
    creation_time_ms: 123, transaction_ttl_ms: 120000 };
  const payment = { payer: 'authority', value: { gas_limit: 4800000, charge_limits: [
    { kind: { kind: 'nexus', value: null }, asset_definition_id: market.baseAsset, max_amount: '0.45' }
  ] } };
  const review = { networkId: market.networkId, authority: 'bot', router: router.contractAddress,
    pay: reverse ? 'USDT' : 'XOR', receive: reverse ? 'XOR' : 'USDT', gasLimit: payment.value.gas_limit,
    feePayment: payment, minimumOut: '1', amountIn: '1' };
  const draft = { code_hash_hex: router.codeHash, operation_receipt: {
    fee_payment: structuredClone(payment), payload_digest_hex: contractPayloadDigestHex(payload)
  } };
  const sdk = {
    encodeContractArgumentRecord: vi.fn(() => Buffer.from([11, 22])),
    encodeTransactionPayloadJson: vi.fn(json => Buffer.from(json)),
    transactionPayloadSigningHash: bytes => createHash('sha256').update(bytes).digest()
  };
  const bytes = Buffer.from(JSON.stringify({
    domain: { kind: 'network', value: market.networkId }, authority: 'bot', creation_time_ms: 123,
    instructions: { ContractCall: { contract_address: router.contractAddress, expected_code_hash: manifest.code_hash,
      entrypoint: 'route_swap', arguments: [11, 22] } }, time_to_live_ms: 120000, nonce: null, fee_payment: payment,
    metadata: { contract_address: router.contractAddress, contract_code_hash: router.codeHash,
      contract_entrypoint: 'route_swap', contract_payload: payload }, attachments: null
  }));
  return { artifact, manifest, sdk, intent: { request, draft, review }, bytes, digest: sdk.transactionPayloadSigningHash(bytes) };
}

test.each([false, true])('rebuilds both the contract arguments and entire native signing payload (reverse %s)', reverse => {
  const { sdk, artifact, manifest, intent, bytes, digest } = fixture(reverse);
  const verify = tairaCallVerifier(sdk, artifact, manifest);
  verify(intent, bytes, digest);
  expect(sdk.encodeContractArgumentRecord).toHaveBeenCalledWith(
    manifest.entrypoints[0].argument_schema, intent.request.payload, 369);
  expect(() => verify(intent, bytes, Buffer.alloc(32))).toThrow();
  expect(() => verify(intent, Buffer.concat([bytes, Buffer.from([1])]), digest)).toThrow();
  intent.request.payload.min_out = '0';
  expect(() => verify(intent, bytes, digest)).toThrow();
});

test('refuses mismatched artifacts, schemas, network, fees and router before signing', () => {
  const { sdk, artifact, manifest, intent, bytes, digest } = fixture(false);
  expect(() => tairaCallVerifier(sdk, Buffer.from('other'), manifest)).toThrow();
  const verify = tairaCallVerifier(sdk, artifact, manifest);
  for (const change of [
    i => { i.review.networkId = 'other'; },
    i => { i.request.contract_address = 'other'; },
    i => { i.draft.operation_receipt.fee_payment.value.charge_limits[0].max_amount = '100'; },
    i => { i.review.gasLimit += 1; },
    i => { i.draft.operation_receipt.payload_digest_hex = '00'.repeat(32); }
  ]) {
    const changed = structuredClone(intent);
    change(changed);
    expect(() => verify(changed, bytes, digest)).toThrow();
  }
  manifest.entrypoints[0].argument_schema.fields.reverse();
  expect(() => tairaCallVerifier(sdk, artifact, manifest)).toThrow();
});
