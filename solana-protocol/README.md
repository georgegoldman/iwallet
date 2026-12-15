# iWallet Solana Rail: Non-Custodial Groth16 ZK Vault + Pinocchio PTB Router + CoinGecko Grounded AI Agent

Isolated Solana execution rail for iWallet built for **Long Tail: AI Agents with CoinGecko Data** (Superteam Earn × CoinGecko API, built Dec 11–15, 2026).

- **Live App (iWallet Studio):** [https://iwalletfi.vercel.app](https://iwalletfi.vercel.app)
- **Live Devnet BN254 Groth16 ZK Vault Program:** [`DQjPrzkoJbRr1PWsyRNVHkiGZ7VJYfUnaRNpCt2HLmSP`](https://explorer.solana.com/address/DQjPrzkoJbRr1PWsyRNVHkiGZ7VJYfUnaRNpCt2HLmSP?cluster=devnet)
- **Live Devnet Pinocchio 0.12 PTB Router Program:** [`BzgQXKS5DELZu7V4M9dgjyYRb3XftGgoBY5rQ6QUcD5u`](https://explorer.solana.com/address/BzgQXKS5DELZu7V4M9dgjyYRb3XftGgoBY5rQ6QUcD5u?cluster=devnet)

## Architecture Overview

iWallet treats each blockchain as an independent non-custodial vault under one user identity while keeping chain code completely untangled:

1. **On-Chain Solana Program #1 — BN254 Groth16 ZK Vault (`solana-protocol/`)**: A 94 KB Rust Solana program (`iwallet_sol_vault`) using `groth16-solana 0.3.1` and Solana's native `alt_bn128` syscalls to verify BN254 Groth16 proofs on-chain (~82k CU) and enforce deterministic per-transaction caps, rolling 24-hour daily caps, emergency pause kill-switch, PDA nonce replay protection, and owner-sovereign recovery.
2. **On-Chain Solana Program #2 — Pinocchio 0.12 Atomic PTB Router (`solana-ptb-protocol/`)**: A 29 KB SBF router (`iwallet_sol_ptb_router`) enabling up to 16 sequential atomic CPIs with dynamic `BalanceDelta` / `ReturnData` piping, `PolicyConfig` PDA program whitelist + cumulative spend caps, and SIMD-0385 V1 (4KB) / V0+ALT serialization.
3. **Isolated Backend Rail (`backend/src/solana/` & `backend/src/coingecko-mcp/`)**: CoinGecko Analyst Pro API client, CoinGecko Official MCP client (`https://mcp.api.coingecko.com/mcp`), deterministic Rug Shield & Pre-Execution Price Guard, Solana Agent Kit plugin (`iwallet-coingecko-price-guard`), Squads V4 Multisig Treasury drafter, Autonomous Watchers + Live Wire alerts, Solana Actions/Blinks endpoint, and standalone MCP server (`iwallet-solana-coingecko-mcp`).
4. **Unified iWallet Studio Frontend (`SolanaRailPanel.tsx`, `SolanaPriceGuardCard.tsx`, `SquadsTreasuryTab.tsx`, `WatchersSettingsTab.tsx`, `solanaZkClient.ts`)**: Deep native integration inside iWallet Studio (Voice/Chat + Market Drawer `Solana · CG` + Settings `Balances & Limits` + `Treasury` + `Watchers`) with in-browser `snarkjs` Groth16 proving.

## What Was Built From 1 Dec Onward (Dec 11–15, 2026)

- `solana-protocol/`: Native Rust Solana BN254 Groth16 ZK Vault PDA program, verifying key codegen, real `snarkjs` proof integration tests, and Devnet deploy script.
- `solana-ptb-protocol/`: Native Pinocchio 0.12 Atomic PTB Router (`InitPolicy`, `UpdatePolicy`, `ExecutePtb` with `BalanceDelta`/`ReturnData` piping), mock SBF target, LiteSVM E2E tests, and Devnet deployment.
- `backend/src/solana/coingecko-analyst.service.ts` & `backend/src/coingecko-mcp/`: CoinGecko Analyst Pro REST client with provenance citations + CoinGecko Official MCP Server integration (`coingecko_mcp_execute`, `coingecko_mcp_search_docs`).
- `backend/src/solana/solana-guard.service.ts` & `solana-agent-kit-plugin.ts`: Deterministic Token-2022 Rug Shield, Pre-Execution Jupiter-vs-CoinGecko Price Guard (`ALLOW / CAUTION / BLOCK`), "Why Did It Move?" explainer, Megafilter Pool Scout with wash-trading & sell-lock detection, and Solana RPC Treasury Auditor.
- `backend/src/solana/squads-treasury.service.ts` & `solana-alert-brief.service.ts`: Squads V4 (`@sqds/multisig`) rebalance proposal drafter sized against CoinGecko DEX pool liquidity (`SINGLE_SWAP` vs `SPLIT_TWAP`, `<50 bps` impact) + continuous background watchers with Live Wire, Discord, and Telegram delivery.
- `backend/src/solana/solana-vault.service.ts`, `solana-ptb.service.ts`, `solana-ptb-builder.ts`, `solana-agent.service.ts`, and `solana.controller.ts`: Isolated Solana rail adapters, gas-sponsored Groth16 relay, atomic PTB cost optimizer (`ceil(CU * 1.1)` + dynamic priority fees), grounded Solana AI Agent, and Solana Actions/Blinks (`GET/POST /api/solana/actions/fund-vault`).
- `backend/src/solana/solana-coingecko.mcp-server.ts`: Standalone MCP server (`pnpm --dir backend run mcp:solana`).
- `frontend/app/components/SolanaRailPanel.tsx`, `SolanaPriceGuardCard.tsx`, `SquadsTreasuryTab.tsx`, `WatchersSettingsTab.tsx`, and `solanaZkClient.ts`: Interactive Price Guard spread ruler, Token Audit & Megafilter panel, Squads V4 Treasury tab, Watchers panel, and browser `snarkjs` Groth16 prover.

## How CoinGecko API Is Used

All market intelligence, trade guardrails, and treasury valuations are **Data by [CoinGecko API](https://www.coingecko.com/en/api)** (`https://pro-api.coingecko.com/api/v3` Analyst Pro + public fallback, plus CoinGecko Official MCP Server at `https://mcp.api.coingecko.com/mcp`):

- **Token Due-Diligence & Rug Shield**: `/onchain/networks/solana/tokens/{address}`, `/info`, `/top_holders`, `/pools`, `/pools/{pool}/ohlcv/hour`, `/coins/{id}`, and `/coins/markets` evaluate DEX liquidity depth, top-10 holder concentration, GT security score, 24h/7d/30d/ATH price history, same-category comparables, and 24h realized volatility alongside Solana Mainnet RPC Token-2022 extension checks.
- **Deterministic Price-Sanity Guard**: `/onchain/simple/networks/solana/token_price/{addresses}` and `/simple/price` benchmark live Jupiter swap quotes and block execution deterministically when negative price deviation exceeds user policy (default `150 bps` / `1.5%`).
- **"Why Did It Move?" Explainer**: Combines `/coins/{id}`, `/coins/top_gainers_losers`, `/onchain/networks/solana/trending_pools`, pool buy/sell counts, volume-to-liquidity turnover, and OHLCV swings.
- **New-Pool Scout & Trap Filter**: Uses CoinGecko Analyst `/onchain/pools/megafilter?networks=solana`, `/new_pools`, and `/pools/{pool}/trades` to screen Solana pools and filter out active mint/freeze authority, thin liquidity, one-sided sell-locks, and wash-trading traps.
- **Squads V4 Treasury Watchdog & Blinks Valuation**: Prices live Solana RPC SOL/SPL holdings in USD and sizes rebalance tranches against CoinGecko's deepest Solana DEX pools.
- **CoinGecko Official MCP**: Executes structured cross-chain market intelligence (`global_market`, `compare_prices`, `top_coins`, `trending`, `coin_history`, `coin_ohlc`, `categories`, `exchanges`) via `https://mcp.api.coingecko.com/mcp`.

## How Solana Is Used

- **Live Deployed Groth16 ZK Vault Program (`iwallet_sol_vault`) on Devnet**: [`DQjPrzkoJbRr1PWsyRNVHkiGZ7VJYfUnaRNpCt2HLmSP`](https://explorer.solana.com/address/DQjPrzkoJbRr1PWsyRNVHkiGZ7VJYfUnaRNpCt2HLmSP?cluster=devnet), with PDA Vault state (`[b"iwallet_vault", owner]`), dedicated SOL Treasury PDA (`[b"iwallet_treasury", vault]`), and single-use Nonce PDAs (`[b"iwallet_nonce", vault, nonce]`).
  - `InitVault` + Treasury Funding: [`2ufCNjyx...`](https://explorer.solana.com/tx/2ufCNjyxAWHobxos9fheVgpfcwvT86Q55a4JxW7HpWSt9FRiabLzyaFcu5nfAMWQ2Kdvudocaz3svwcJA3dfq7X2?cluster=devnet)
  - Gas-Sponsored BN254 Groth16 `WithdrawWithProof` (zero owner signature): [`5RNRW1yH...`](https://explorer.solana.com/tx/5RNRW1yHe3ecEhThwxEnWFHRoBjPZ4xLXoEWgsCsgJexR27WfU2nvzeq187kZV1mj5LaSKVCGzR2uA61rKdLD2dh?cluster=devnet)
  - Owner-Sovereign Recovery (`OwnerWithdraw`): [`3h86ZPnQ...`](https://explorer.solana.com/tx/3h86ZPnQ4yt31zHKBHKq4VHGVhaaj3KiCnCBqzyBoQXwvpTZ7DpGagorX6N6xtoAV9zeVdbPE9CJyhEwQjmLh6wb?cluster=devnet)
- **Live Deployed Pinocchio 0.12 Atomic PTB Router (`iwallet_sol_ptb_router`) on Devnet**: [`BzgQXKS5DELZu7V4M9dgjyYRb3XftGgoBY5rQ6QUcD5u`](https://explorer.solana.com/address/BzgQXKS5DELZu7V4M9dgjyYRb3XftGgoBY5rQ6QUcD5u?cluster=devnet) ([Deploy Tx](https://explorer.solana.com/tx/522eCKHhgCfDCFDVErKGhHRqYnmGniq4KgKMzi2x5iqicr4a7fBfy4XkC1zaQgN97pntyPQgBYBH5GXgGtaHq5r2?cluster=devnet)).
- **Squads V4 Multisig Proposals**: Constructs real unsigned `@sqds/multisig` V4 `vaultTransactionCreate` + `proposalCreate` transactions.
- **Solana RPC Token-2022 Security, Jupiter Guarded Swaps & Solana Actions/Blinks**: Reads live SOL/SPL/Token-2022 accounts via `@solana/web3.js`, builds guarded Jupiter swap instructions, and serves spec-compliant Solana Actions at `GET/POST /api/solana/actions/fund-vault`.

## Setup & Verification Steps

1. Copy `backend/.env.example` to `backend/.env` and `frontend/.env.example` to `frontend/.env.local`. Set `COINGECKO_PRO_API_KEY` (optional; public fallback works automatically).
2. Run Rust cryptographic & LiteSVM verification tests:
   ```bash
   cd solana-protocol && cargo test && cd ..
   cargo test --manifest-path solana-ptb-protocol/e2e-tests/Cargo.toml
   ```
3. Run backend tests, typecheck, and build:
   ```bash
   cd backend
   npx tsx --test src/solana/solana-rail.spec.ts src/solana/solana-ptb.spec.ts src/coingecko-mcp/coingecko-mcp.spec.ts src/suins_match.spec.ts
   pnpm run typecheck && pnpm run build
   ```
4. Start the standalone Solana + CoinGecko MCP server (optional for Claude/Cursor):
   ```bash
   pnpm --dir backend run mcp:solana
   ```
5. Build frontend & boot full stack locally, then open `http://localhost:3000`:
   ```bash
   cd frontend && pnpm run build && cd ..
   ./scripts/dev-local.sh
   ```

*Data by [CoinGecko API](https://www.coingecko.com/en/api).*
