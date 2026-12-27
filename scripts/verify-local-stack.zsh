#!/bin/zsh
set -euo pipefail

if (( $# > 1 )) || [[ -n "${1:-}" && "$1" != --compile-only && "$1" != --pinned ]]; then
  echo "usage: scripts/verify-local-stack.zsh [--compile-only | --pinned]" >&2
  exit 2
fi

web_root="${0:A:h:h}"
cd "$web_root"
contracts_root="${web_root:h}/soraswap"
unset SORASWAP_ROOT SORASWAP_SCRIPT_DIR SORASWAP_CONTRACTS_MANIFEST SORASWAP_LOCALNET_DIR
export SORASWAP_IROHA_ROOT="$(node --input-type=module -e 'import { irohaRoot } from "./scripts/iroha-workspace.mjs"; process.stdout.write(irohaRoot)')"
# Treasury setup runs from the isolated project. Keep the same checkout and binding there.
export IROHA_REPO="$SORASWAP_IROHA_ROOT"
export IROHA_JS_NATIVE_DIR="${IROHA_JS_NATIVE_DIR:-$IROHA_REPO/javascript/iroha_js/native}"
export IROHA_JS_NATIVE_DIR="${IROHA_JS_NATIVE_DIR:A}"
if [[ "${1:-}" == --pinned ]]; then
  node scripts/verify-iroha-revision.mjs
  node scripts/sync-iroha-js-sdk.mjs --check
  unset SORASWAP_KOTO_BIN_READY SORASWAP_ACTIVE_KOTO_BIN SORASWAP_CONTRACT_DEPLOY_BIN
  unset SORASWAP_SKIP_IROHA_CLI_BUILD VERGEN_GIT_SHA
  # Kagami reads its source ID at compile time. Koto and the account helper
  # cannot report a commit, so resolve them in the same locked Cargo build.
  export CARGO_TARGET_DIR="$IROHA_REPO/target"
  (
    cd "$IROHA_REPO"
    IROHA_GIT_COMMIT_HASH="$(git rev-parse HEAD)" NORITO_SKIP_BINDINGS_SYNC=1 CARGO_INCREMENTAL=0 \
      cargo build --locked -p irohad -p iroha_kagami -p iroha_cli -p kotodama_toolchain \
        --features iroha_cli/dev-tools --bin iroha3d --bin kagami --bin iroha \
        --bin account_literal_reencode --bin koto
  )
  bin_dir="$CARGO_TARGET_DIR/debug"
  node scripts/verify-iroha-revision.mjs --toolchain "$bin_dir"
  export IROHA3D_BIN="$bin_dir/iroha3d" KAGAMI_BIN="$bin_dir/kagami" IROHA_BIN="$bin_dir/iroha"
  export SORASWAP_IROHA_CLI_BIN="$IROHA_BIN" SORASWAP_KOTO_BIN="$bin_dir/koto"
  export SORASWAP_ACCOUNT_LITERAL_REENCODE_BIN="$bin_dir/account_literal_reencode"
fi
# Source the sibling's port reservation, exact PID audit and generated-stop helpers.
source "$contracts_root/tests/isolated_e2e.sh"

mkdir -p "$contracts_root/tmp"
run_dir="$(isolated_resolve_localnet_dir "tmp/soraswap-web-$(date -u +%Y%m%dT%H%M%SZ)-$$")"
isolated_reserve_localnet_dir "$run_dir"
echo "Isolated SoraSwap verification in $run_dir"

# The contract tools write relative to their source tree. Copy only build inputs,
# leaving any existing artifacts, public client files and deployments untouched.
export SORASWAP_ROOT="$run_dir/project"
mkdir -p "$SORASWAP_ROOT/tests"
cp -R "$contracts_root"/{contracts,scripts,tools,iroha.contracts.toml} "$SORASWAP_ROOT/"
cp -R "$contracts_root/tests/kotodama" "$SORASWAP_ROOT/tests/"
export SORASWAP_SCRIPT_DIR="$SORASWAP_ROOT/scripts"
export SORASWAP_LOCALNET_DIR="$run_dir/network"
export DEFAULT_LOCALNET_DIR="$SORASWAP_LOCALNET_DIR"
export SORASWAP_PROFILE=local SORASWAP_DEPLOY_SCOPE=full SORASWAP_BOOTSTRAP_SCOPE=full SORASWAP_SMOKE_SCOPE=full
isolated_select_run_client
cd "$SORASWAP_ROOT"
if [[ "${1:-}" == --compile-only ]]; then
  zsh scripts/compile_contracts.sh
  cd "$web_root"
  node scripts/verify-local-stack.mjs --compile-only
  exit 0
fi

isolated_require_ps
trap isolated_exit_handler EXIT
ports="$(isolated_select_port_pair "${SORASWAP_LOCALNET_BASE_API_PORT:-49180}" \
  "${SORASWAP_LOCALNET_BASE_P2P_PORT:-49337}" "${SORASWAP_ISOLATED_PORT_SELECTION_MAX_ATTEMPTS:-162}" "$run_dir")"
export SORASWAP_LOCALNET_BASE_API_PORT="${ports%% *}" SORASWAP_LOCALNET_BASE_P2P_PORT="${ports##* }"
export SORASWAP_LOCALNET_CONSENSUS_MODE="${SORASWAP_LOCALNET_CONSENSUS_MODE:-permissioned}"
export SORASWAP_LOCALNET_BLOCK_CADENCE_MS="${SORASWAP_LOCALNET_BLOCK_CADENCE_MS:-5000}"
export SORASWAP_ASSERT_BOOTSTRAP_STATE=1
# Resolve native helpers once. Each deployment runs in a fresh child shell.
ensure_soraswap_contract_deploy_bin
export SORASWAP_CONTRACT_DEPLOY_BIN="$SORASWAP_ACTIVE_CONTRACT_DEPLOY_BIN"
ensure_account_literal_reencode_bin
export SORASWAP_ACCOUNT_LITERAL_REENCODE_BIN="$SORASWAP_ACTIVE_ACCOUNT_LITERAL_REENCODE_BIN"
isolated_select_release_node
zsh scripts/local_up.sh --isolated
export SORASWAP_IROHA_CLI_BIN="${SORASWAP_IROHA_CLI_BIN:-${SORASWAP_LOCALNET_DIR}.toolchain/debug/iroha}"

# The deployer cannot authorize transfers out of a different account's balances.
SORASWAP_TREASURY_ACCOUNT="$(node "$web_root/scripts/prepare-local-treasury.mjs")"
export SORASWAP_TREASURY_ACCOUNT
export SORASWAP_LOCAL_TREASURY_CLIENT_CONFIG="$SORASWAP_LOCALNET_DIR/treasury.client.toml"

# The current sale factory requires an independent guardian for full bootstrap.
guardian="$SORASWAP_LOCALNET_DIR/runtime/launchpad-guardian"
ensure_kagami_bin >/dev/null
"${KAGAMI_BIN:-$SORASWAP_IROHA_ROOT/target/debug/kagami}" keys --algorithm ed25519 --out-dir "$guardian" >/dev/null
prefix="$(network_prefix_for_config "$SORASWAP_CLIENT_CONFIG")"
SORASWAP_LAUNCHPAD_GUARDIAN_ACCOUNT="$(iroha_cli --config "$SORASWAP_CLIENT_CONFIG" --output-format text \
  tools address convert --network-prefix "$prefix" "$(<"$guardian/public.key")")"
export SORASWAP_LAUNCHPAD_GUARDIAN_ACCOUNT

zsh scripts/deploy_local.sh
zsh scripts/smoke_local.sh
cd "$web_root"
node scripts/verify-local-stack.mjs
node scripts/check-local-readiness.mjs
node scripts/verify-local-torii-draft-signing.mjs
node scripts/verify-local-mcp.mjs
