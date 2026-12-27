// Use the pinned SDK's commitment codec and Ed25519 keys for release tooling.
export {
  AccountIdBytes,
  NetworkId,
  buildCanonicalJsonRequest,
  buildRegisterSmartContractCodeInstruction,
  deriveContractAddress,
  publicKeyFromPrivate,
  signEd25519
} from '@iroha/iroha-js';
