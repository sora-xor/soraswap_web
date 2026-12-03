// The native SDK admits account addresses and derives signing keys for release tooling.
import { irohaRoot } from './iroha-workspace.mjs';
import path from 'node:path';

process.env.IROHA_JS_NATIVE_DIR ??= path.resolve(irohaRoot, 'javascript/iroha_js/native');

export {
  AccountAddress,
  NetworkId,
  buildCanonicalJsonRequest,
  deriveContractAddress,
  publicKeyFromPrivate,
  signEd25519
} from '@iroha/iroha-js';
