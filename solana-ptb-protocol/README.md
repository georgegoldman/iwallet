# iWallet Solana PTB Protocol (Pinocchio)

Ultra-low-CU Solana equivalent of Sui's Programmable Transaction Blocks (PTBs), written with **Pinocchio 0.12** (`iwallet_sol_ptb_router.so`, ~29 KB SBF binary).

- **Live Solana Devnet Program ID:** `BzgQXKS5DELZu7V4M9dgjyYRb3XftGgoBY5rQ6QUcD5u`
- **Devnet Deploy Signature:** `522eCKHhgCfDCFDVErKGhHRqYnmGniq4KgKMzi2x5iqicr4a7fBfy4XkC1zaQgN97pntyPQgBYBH5GXgGtaHq5r2`

## Architecture

- **On-Chain Router (`router/`)**:
  - `InitPolicy` (`0`): Creates PDA `[b"ptb_policy", authority]` (`564` bytes, magic `IWPTBP01`) storing `max_spend_cap` and up to `16` whitelisted target program IDs. Supports both 3-account self-funded and 4-account relayer gas-sponsored initialization (0 SOL required by user authority).
  - `UpdatePolicy` (`1`): Authority-signed policy update (`paused`, `max_spend_cap`, `whitelisted_programs`).
  - `ExecutePtb` (`2`): Executes up to `16` sequential CPIs atomically with:
    - **`PipeConfig::BalanceDelta { token_account_index, data_offset }`**: Snapshots SPL Token / Token-2022 balance before step `i-1`, computes `post_balance - pre_balance` after step `i-1`, verifies `delta <= max_spend_cap`, and patches the little-endian `u64` into step `i`'s `instruction_data` at `data_offset`.
    - **`PipeConfig::ReturnData { data_offset, length }`**: Reads `sol_get_return_data` from step `i-1` and patches `length` bytes into step `i`'s `instruction_data` at `data_offset`.
    - **Deterministic Policy Guardrails**: Anti-reentrancy self-CPI block (`0x6008`), up-front target program whitelist verification (`0x6006`), pause switch (`0x6004`), and cumulative authority lamport + SPL outflow cap (`0x6009`).
- **Mock SBF Target (`test-target/`)**: Minimal Pinocchio SBF program invoking real SPL Token `Transfer` CPIs and `sol_set_return_data` for LiteSVM end-to-end verification.
- **LiteSVM E2E Tests (`e2e-tests/`)**: Runs compiled `.so` binaries against LiteSVM's real SPL Token program.
- **Off-Chain TypeScript Builder & Agent Integration**:
  - `backend/src/solana/solana-ptb-codec.ts`
  - `backend/src/solana/solana-ptb-builder.ts` (`SolanaPtbBuilder`, SIMD-0385 V1 4KB + V0/ALT fallback, `simulateTransaction`, `ceil(unitsConsumed * 1.1)` CU limit, writable-account dynamic priority fees)
  - `backend/src/solana/solana-ptb.service.ts` (CoinGecko Price Guard on Jupiter swap legs + REST API + `solana_execute_atomic_ptb` MCP tool)

## Build & Verify

```bash
# 1. Build Pinocchio SBF binaries (.so)
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
cargo build-sbf --manifest-path solana-ptb-protocol/router/Cargo.toml
cargo build-sbf --manifest-path solana-ptb-protocol/test-target/Cargo.toml

# 2. Run LiteSVM end-to-end tests
cargo test --manifest-path solana-ptb-protocol/e2e-tests/Cargo.toml

# 3. Deploy router to Solana Devnet
./solana-ptb-protocol/deploy-devnet.sh
```
