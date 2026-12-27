import { decodeContractStateKey } from '@iroha/iroha-js/browser';
import { describe, expect, test } from 'vitest';
import keys from './fixtures/stateMapKeys.json';

// Independent vectors from Iroha 15259740. Torii's contract_state_stored_map_key_suffix
// builds a StateValueRecordV1 around one Name TLV or numeric_tlv::encode_int pointer
// and hex-encodes norito::encode_canonical(&record).
describe('Torii contract-state record keys', () => {
  for (const type of ['Name', 'int'] as const) {
    test(`decodes exact Rust ${type} keys and requires the map's declared schema`, () => {
      for (const [value, suffix] of Object.entries(keys[type])) {
        expect(decodeContractStateKey(suffix, type)).toBe(value);
        expect(() => decodeContractStateKey(suffix, type === 'Name' ? 'int' : 'Name')).toThrow();
      }
    });
  }

  test('rejects noncanonical paths, high-bit magic, damaged checksums and oversized records', () => {
    const key = keys.Name['lp/abc,1'];
    for (const suffix of [
      'lp/abc,1', 'record-', key.replace('4e', '4E'), key.replace('4e', 'ce'),
      key.slice(0, -1), key.slice(0, -2), key + '00', key + '/other',
      key.replace('6c702f6162632c31', '6c702f6162632c32'), 'record-' + '00'.repeat(4097)
    ]) {
      expect(() => decodeContractStateKey(suffix, 'Name')).toThrow();
    }
  });
});
