import { spawnSync } from 'node:child_process';
import { hasIrohaCli, irohaCliPath, irohaRoot } from './iroha-workspace.mjs';

// Let Cargo check freshness when the sibling checkout changes under an existing binary.
if (!process.env.SORASWAP_IROHA_CLI_BIN) {
  const result = spawnSync('cargo', ['build', '--locked', '-p', 'iroha_cli', '--bin', 'iroha'], {
    cwd: irohaRoot,
    env: {
      ...process.env,
      CARGO_INCREMENTAL: '0',
      NORITO_SKIP_BINDINGS_SYNC: '1',
    },
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (!hasIrohaCli()) {
  throw new Error(`iroha CLI is missing or not executable at ${irohaCliPath}`);
}
process.stdout.write(`iroha CLI available at ${irohaCliPath}\n`);
