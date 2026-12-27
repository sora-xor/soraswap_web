import type { SoraswapContractRegistry } from '@/types';

export const generatedSoraswapRegistry: SoraswapContractRegistry = {
  "status": "ready",
  "sourceEnv": "testnet",
  "networkId": "hash:2536F59628AD89451C8B54A43AD37D59C7A002381D38041A682624624FFAEE5B#21F5",
  "generatedAt": "2026-12-27T04:14:59.688Z",
  "sourceRoot": "../soraswap/deployments/testnet/spot",
  "contracts": [
    {
      "moduleId": "dlmm",
      "contractKey": "dlmm.dlmm_pool",
      "contractAlias": "dlmm_pool::dlmm.universal",
      "contractAddress": "irohac1qyqqqqqqqqqqqqyuqkh2twafjy9xrl5fnz2azfqxt8p48gcjkt039",
      "chainDiscriminant": 369,
      "codeHashHex": "b1becdd37bede9e71e9c27aa259388b32961b791524047fb59b07432d28f0c61",
      "abiHashHex": "53704f53d8ca5eef21077f3f678b89dcd3d248a7ad25eb5e33514743dcd72ca5",
      "dataspaceAlias": "universal",
      "dataspaceId": "0",
      "entrypoints": {
        "views": [
          "execution_account",
          "main",
          "quote_exact_in",
          "mirror_state",
          "pool_config",
          "configured_base_asset",
          "configured_quote_asset",
          "configured_vault_account",
          "launchpad_binding",
          "custody_account",
          "risk_config",
          "mirror_bin",
          "mirror_bin_index",
          "mirror_position",
          "quote_position_fees",
          "range_governor_state",
          "admin_state"
        ],
        "calls": [
          "add_position_liquidity",
          "seed_bin",
          "seed_launchpad_liquidity",
          "remove_position_liquidity",
          "collect_position_fees",
          "swap_exact_in",
          "swap_exact_in_base",
          "swap_exact_in_quote",
          "renounce_admin",
          "configure_range_governor",
          "native_range_governor_tick"
        ]
      },
      "sourcePath": "../soraswap/deployments/testnet/spot/dlmm.dlmm_pool.manifest.json"
    },
    {
      "moduleId": "dlmm",
      "contractKey": "dlmm.dlmm_router",
      "contractAlias": "dlmm_router::dlmm.universal",
      "contractAddress": "irohac1qyqqqqqqqqqqqqxu0nse59fvvxc5vl0tr0srdfu6h2celfsxfs2ge",
      "chainDiscriminant": 369,
      "codeHashHex": "e69199cdaa53c9c965efe0fa785fab76e39ef57ca4e078d996b657d6f2cb3a67",
      "abiHashHex": "53704f53d8ca5eef21077f3f678b89dcd3d248a7ad25eb5e33514743dcd72ca5",
      "dataspaceAlias": "universal",
      "dataspaceId": "0",
      "entrypoints": {
        "views": [
          "execution_account",
          "main",
          "assert_router_config",
          "router_config",
          "router_assets",
          "mirror_state",
          "execution_binding",
          "contract_binding",
          "swap_history_head",
          "mirror_swap_history",
          "quote_direct",
          "quote_bin",
          "select_best_quote"
        ],
        "calls": [
          "set_nested_transfer_permission",
          "set_paused",
          "route_swap",
          "route_exact_in_base",
          "route_exact_in_quote"
        ]
      },
      "sourcePath": "../soraswap/deployments/testnet/spot/dlmm.dlmm_router.manifest.json"
    }
  ]
};
