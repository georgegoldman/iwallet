# iWallet

**One intelligent, non-custodial multi-chain smart wallet for autonomous finance, real-time market intelligence, and voice execution.**

### Solana × CoinGecko AI Agent Rail *(Built Dec 11–15, 2026 — Long Tail: AI Agents with CoinGecko Data)*

- **Live App (Voice & Chat Studio):** [https://iwalletfi.vercel.app](https://iwalletfi.vercel.app)
- **Demo Video (≤ 3 min):** _[Add YouTube / Loom URL here before submitting]_
- **Live Solana Devnet Program #1 (BN254 Groth16 ZK Vault):** [`DQjPrzkoJbRr1PWsyRNVHkiGZ7VJYfUnaRNpCt2HLmSP`](https://explorer.solana.com/address/DQjPrzkoJbRr1PWsyRNVHkiGZ7VJYfUnaRNpCt2HLmSP?cluster=devnet)
- **Live Solana Devnet Program #2 (Pinocchio 0.12 Atomic PTB Router):** [`BzgQXKS5DELZu7V4M9dgjyYRb3XftGgoBY5rQ6QUcD5u`](https://explorer.solana.com/address/BzgQXKS5DELZu7V4M9dgjyYRb3XftGgoBY5rQ6QUcD5u?cluster=devnet)

> **Data Attribution:** All live token prices, DEX pool reserves, OHLCV charts, holder concentration, Megafilter screens, and treasury valuations are **Data by [CoinGecko API](https://www.coingecko.com/en/api)** (Analyst Pro + CoinGecko Official MCP Server).

---

## Solana × CoinGecko Highlights

Most crypto AI agents simply print CoinGecko prices in a chat bubble. **iWallet's Solana rail turns live CoinGecko data into a deterministic pre-execution circuit breaker enforced directly on-chain:**

1. **Pre-Execution Price Guard & Guarded Jupiter Swaps:** Benchmarks every live Jupiter swap quote against live CoinGecko spot/onchain pricing and **deterministically BLOCKS execution before signing** whenever negative price deviation exceeds user policy (default `1.5%` / `150 bps`) or the output token triggers rug flags.
2. **Grounded Token-2022 Due-Diligence & "Why Did It Move?":** Combines CoinGecko price history (`24h/7d/30d/ATH`), DEX liquidity, top-10 holder concentration, GT security scores, and same-category comparables with **Solana Mainnet RPC Token-2022 extension inspection** (`permanentDelegate`, `transferHook`, `transferFee`, `defaultFrozen`, live mint/freeze authority) and clickable endpoint provenance links.
3. **Long-Tail Megafilter Trap Filter & Autonomous Watchers:** Screens long-tail Solana pools via CoinGecko Analyst `/onchain/pools/megafilter` + `/trades` to reject active mint/freeze authority, one-sided sell-locks, and low-unique-trader wash trading—pushing real-time briefs into Live Wire, Telegram, and Discord.
4. **Squads V4 Multisig Treasury Agent:** Audits live Solana treasury holdings via RPC + CoinGecko pricing, detects runway/concentration breaches, sizes rebalance tranches against CoinGecko's deepest Solana DEX pools (`SINGLE_SWAP` vs `SPLIT_TWAP`, keeping AMM impact `<50 bps`), and drafts real unsigned **`@sqds/multisig` V4** transactions (`vaultTransactionCreate` + `proposalCreate`).
5. **Two Live Custom Rust Solana Programs on Devnet:**
   - **`iwallet_sol_vault` (`groth16-solana 0.3.1`):** Verifies browser-generated `snarkjs` BN254 Groth16 proofs directly via Solana's native `alt_bn128` syscalls (~82k CU) with on-chain per-tx & rolling 24h spend caps, single-use Nonce PDAs, emergency pause kill-switch, and 0-gas relayer settlement.
   - **`iwallet_sol_ptb_router` (`Pinocchio 0.12`, ~29 KB SBF):** Brings Sui-style atomic Programmable Transaction Blocks to Solana—up to 16 sequential CPIs with dynamic `BalanceDelta` / `ReturnData` output piping, on-chain `PolicyConfig` program whitelist + spend cap, `ceil(CU × 1.1)` optimization, and SIMD-0385 V1 (4KB) / V0+ALT serialization.

---

## Architecture Flow

```mermaid
flowchart LR
  User["iWallet Studio (Voice, Chat, Market Drawer & Settings)"]
  Agent["Grounded Solana AI Agent + 5-Domain Federated MCP Bus"]
  CG["CoinGecko Analyst Pro API + CoinGecko Official MCP (mcp.api.coingecko.com/mcp)"]
  Guard["Deterministic Risk, Rug Shield & Price-Sanity Circuit Breaker"]
  ZK["Solana Program #1: BN254 Groth16 ZK Vault (DQjPrzko...)"]
  PTB["Solana Program #2: Pinocchio 0.12 PTB Router (BzgQXKS5...)"]
  Eco["Jupiter V6 · Squads V4 Multisig · Token-2022 RPC · Solana Blinks"]

  User <-->|"WebAuthn Passkey / JWT / WS"| Agent
  Agent <-->|"Prices, Pools, Megafilter, Trades, OHLCV, Official MCP"| CG
  CG -->|"Traceable Citations + Metrics"| Guard
  Guard -->|"BLOCK Bad Quotes / Rugs Before Signing"| User
  Guard -->|"ALLOW Verified Intents"| ZK
  Guard -->|"ALLOW Guarded Atomic CPIs"| PTB
  Guard -->|"ALLOW Liquidity-Sized Proposals & Swaps"| Eco
```

---

## What Was Built From December 1, 2026 Onward

iWallet originally began as a non-custodial ZK agentic wallet on Sui. **The entire isolated Solana × CoinGecko AI Agent stack was built fresh from December 11–15, 2026 specifically for this hackathon**, with zero entanglement with the legacy Sui rail:

| Date | Component | Key Files |
| :--- | :--- | :--- |
| **Dec 11–12** | **BN254 Groth16 ZK Vault Rust Program** (`alt_bn128` verifier, PDA treasury, per-tx/daily caps, single-use nonce PDAs, `snarkjs` real-proof Rust test & Devnet deploy) | [`solana-protocol/`](./solana-protocol/README.md), [`frontend/app/lib/solanaZkClient.ts`](./frontend/app/lib/solanaZkClient.ts) |
| **Dec 11–13** | **CoinGecko Analyst Pro Client + Deterministic Rug Shield, Price-Sanity Guard, Why-Did-It-Move & Megafilter Pool Scout** | [`backend/src/solana/coingecko-analyst.service.ts`](./backend/src/solana/coingecko-analyst.service.ts), [`backend/src/solana/solana-guard.service.ts`](./backend/src/solana/solana-guard.service.ts), [`backend/src/solana/solana-agent.service.ts`](./backend/src/solana/solana-agent.service.ts) |
| **Dec 12–13** | **CoinGecko Official MCP Client + Standalone Solana MCP Server + Solana Agent Kit Plugin + Solana Actions/Blinks** | [`backend/src/coingecko-mcp/coingecko-mcp.client.ts`](./backend/src/coingecko-mcp/coingecko-mcp.client.ts), [`backend/src/mcp/tools/coingecko-mcp.tool.ts`](./backend/src/mcp/tools/coingecko-mcp.tool.ts), [`backend/src/solana/solana-coingecko.mcp-server.ts`](./backend/src/solana/solana-coingecko.mcp-server.ts), [`backend/src/solana/solana-agent-kit-plugin.ts`](./backend/src/solana/solana-agent-kit-plugin.ts) |
| **Dec 13–14** | **Squads V4 Multisig Treasury Agent + Autonomous Watchers + Live Wire Alerts** (CoinGecko pool-liquidity TWAP sizing + real `@sqds/multisig` V4 unsigned proposals) | [`backend/src/solana/squads-treasury.service.ts`](./backend/src/solana/squads-treasury.service.ts), [`backend/src/solana/solana-alert-brief.service.ts`](./backend/src/solana/solana-alert-brief.service.ts), [`frontend/app/components/SquadsTreasuryTab.tsx`](./frontend/app/components/SquadsTreasuryTab.tsx), [`frontend/app/components/WatchersSettingsTab.tsx`](./frontend/app/components/WatchersSettingsTab.tsx) |
| **Dec 14–15** | **Pinocchio 0.12 Atomic PTB Router Rust Program + LiteSVM E2E Suite + Cost Optimizer & Orchestrator Routing** | [`solana-ptb-protocol/`](./solana-ptb-protocol/README.md), [`backend/src/solana/solana-ptb.service.ts`](./backend/src/solana/solana-ptb.service.ts), [`backend/src/solana/solana-ptb-builder.ts`](./backend/src/solana/solana-ptb-builder.ts) |

---

## How CoinGecko API Is Used

Every market figure, risk score, spread calculation, and liquidity check is grounded directly in live **Data by [CoinGecko API](https://www.coingecko.com/en/api)** (`https://pro-api.coingecko.com/api/v3` Analyst Pro + automatic public fallback) and **CoinGecko Official MCP Server** (`https://mcp.api.coingecko.com/mcp`), returning explicit endpoint citations with every response:

| Feature | CoinGecko Endpoints & Surfaces Used | How It Drives Deterministic Agent Decisions |
| :--- | :--- | :--- |
| **Pre-Execution Price Guard** | `/onchain/simple/networks/solana/token_price/{addresses}`, `/simple/price` | Benchmarks live Jupiter V6 swap quotes; deterministically **BLOCKS** execution before signing when negative deviation exceeds user policy (default `150 bps` / `1.5%`). |
| **Token Due-Diligence & Rug Shield** | `/onchain/networks/solana/tokens/{address}`, `/info`, `/top_holders`, `/pools`, `/pools/{pool}/ohlcv/hour`, `/coins/{id}`, `/coins/markets` | Scores DEX liquidity depth, top-10 holder concentration, GT security score, 24h/7d/30d/ATH history, and same-category comparables alongside Solana RPC Token-2022 checks (`ALLOW / CAUTION / BLOCK`). |
| **Long-Tail Megafilter Pool Scout** | `/onchain/pools/megafilter?networks=solana`, `/onchain/networks/solana/new_pools`, `/onchain/networks/solana/pools/{pool}/trades` | Screens newly launched & active Solana pools; inspects recent pool trades to drop wash-trading traps, one-sided sell-locks, thin reserves, and live mint/freeze authority. |
| **"Why Did It Move?" Explainer** | `/coins/{id}`, `/coins/top_gainers_losers`, `/onchain/networks/solana/trending_pools`, pool buy/sell counts & OHLCV swings | Explains sudden 24h token moves with sourced order-flow turnover and category shifts—never hallucinated narratives. |
| **Squads V4 Treasury Sizing** | `/onchain/networks/solana/tokens/{address}/pools`, `/onchain/simple/networks/solana/token_price/{addresses}` | Prices live Solana RPC holdings in USD and sizes rebalance tranches against the deepest Solana DEX pools (`SINGLE_SWAP` vs `SPLIT_TWAP`, keeping AMM impact `<50 bps`). |
| **CoinGecko Official MCP + Standalone MCP** | `https://mcp.api.coingecko.com/mcp` (`coingecko_mcp_execute`, `coingecko_mcp_search_docs`) & `pnpm --dir backend run mcp:solana` | Enables cross-chain global dominance, trending, OHLC, and multi-token comparisons via Official CoinGecko MCP, plus exposes 6 grounded Solana+CoinGecko tools for Claude/Cursor. |

---

## How Solana Is Used

1. **Live Devnet Program #1 — BN254 Groth16 ZK Spend-Policy Vault (`solana-protocol/`):**
   - Program ID: [`DQjPrzkoJbRr1PWsyRNVHkiGZ7VJYfUnaRNpCt2HLmSP`](https://explorer.solana.com/address/DQjPrzkoJbRr1PWsyRNVHkiGZ7VJYfUnaRNpCt2HLmSP?cluster=devnet)
   - Verifies browser-generated `snarkjs` Groth16 proofs via Solana native `alt_bn128` syscalls (`groth16-solana 0.3.1`, ~82k CU) with PDA Vault state (`[b"iwallet_vault", owner]`), Treasury PDA (`[b"iwallet_treasury", vault]`), and single-use Nonce PDAs (`[b"iwallet_nonce", vault, nonce]`).
   - **Verified Live Devnet Transactions:**
     - `InitVault` + Treasury Funding: [`2ufCNjyx...`](https://explorer.solana.com/tx/2ufCNjyxAWHobxos9fheVgpfcwvT86Q55a4JxW7HpWSt9FRiabLzyaFcu5nfAMWQ2Kdvudocaz3svwcJA3dfq7X2?cluster=devnet)
     - Gas-Sponsored BN254 Groth16 `WithdrawWithProof` (zero owner signature): [`5RNRW1yH...`](https://explorer.solana.com/tx/5RNRW1yHe3ecEhThwxEnWFHRoBjPZ4xLXoEWgsCsgJexR27WfU2nvzeq187kZV1mj5LaSKVCGzR2uA61rKdLD2dh?cluster=devnet)
     - Owner-Sovereign Recovery (`OwnerWithdraw`): [`3h86ZPnQ...`](https://explorer.solana.com/tx/3h86ZPnQ4yt31zHKBHKq4VHGVhaaj3KiCnCBqzyBoQXwvpTZ7DpGagorX6N6xtoAV9zeVdbPE9CJyhEwQjmLh6wb?cluster=devnet)
2. **Live Devnet Program #2 — Pinocchio 0.12 Atomic PTB Router (`solana-ptb-protocol/`):**
   - Program ID: [`BzgQXKS5DELZu7V4M9dgjyYRb3XftGgoBY5rQ6QUcD5u`](https://explorer.solana.com/address/BzgQXKS5DELZu7V4M9dgjyYRb3XftGgoBY5rQ6QUcD5u?cluster=devnet) ([Deploy Tx](https://explorer.solana.com/tx/522eCKHhgCfDCFDVErKGhHRqYnmGniq4KgKMzi2x5iqicr4a7fBfy4XkC1zaQgN97pntyPQgBYBH5GXgGtaHq5r2?cluster=devnet))
   - Executes up to 16 sequential CPIs atomically with dynamic `PipeConfig::BalanceDelta` & `PipeConfig::ReturnData` patching, anti-reentrancy protection, on-chain `PolicyConfig` program whitelist & cumulative spend cap, `ceil(unitsConsumed * 1.1)` CU limit, and V1 (4KB) / V0+ALT serialization.
3. **Squads V4 Multisig (`@sqds/multisig`):** Reads live Squads V4 vault PDAs and drafts real unsigned `vaultTransactionCreate` + `proposalCreate` rebalance transactions.
4. **Jupiter V6 Guarded Swaps & Solana Mainnet RPC Token-2022 Inspection:** Parses live SPL & Token-2022 mint extensions (`permanentDelegate`, `transferHook`, `transferFee`, `mintAuthority`, `freezeAuthority`) and builds guarded Jupiter swap instructions.
5. **Solana Actions / Blinks:** Spec-compliant `GET/POST /api/solana/actions/fund-vault` (`X-Action-Version: 2.1.3`) with live CoinGecko SOL USD pricing.

---

## Screenshots

> Add 3–4 screenshots captured from iWallet Studio into `docs/screenshots/` before final push:
> 1. `docs/screenshots/01-price-guard-block.png` — Pre-Execution CoinGecko Price Guard blocking `-6.8%` bad quote vs allowing live Jupiter swap
> 2. `docs/screenshots/02-token-audit-citations.png` — Grounded Token-2022 Rug Shield memo with live tool traces & clickable CoinGecko citations
> 3. `docs/screenshots/03-megafilter-squads.png` — CoinGecko Megafilter trap rejections & Squads V4 liquidity-sized rebalance proposal
> 4. `docs/screenshots/04-devnet-programs.png` — Pinocchio PTB Simulator + Live Solana Explorer Groth16 & Pinocchio Devnet proofs

---

## Local Setup & Verification

Zero secrets are committed to this repository. Template environment files are provided at [`backend/.env.example`](./backend/.env.example) and [`frontend/.env.example`](./frontend/.env.example).

```bash
# 1. Configure environment variables (never commit real keys)
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env.local
# Add COINGECKO_PRO_API_KEY (optional: falls back to public CoinGecko API) and OPENROUTER_API_KEY (optional: deterministic grounded fallback works without an LLM key)

# 2. Install dependencies
pnpm --dir backend install
pnpm --dir frontend install

# 3. Verify Rust Solana programs (Groth16 real snarkjs proof + Pinocchio LiteSVM E2E)
cd solana-protocol && cargo test && cd ..
cargo test --manifest-path solana-ptb-protocol/e2e-tests/Cargo.toml

# 4. Run backend tests, typecheck, and build
cd backend
npx tsx --test src/solana/solana-rail.spec.ts src/solana/solana-ptb.spec.ts src/coingecko-mcp/coingecko-mcp.spec.ts
pnpm run typecheck && pnpm run build
cd ..

# 5. Build frontend and boot the full stack locally
cd frontend && pnpm run build && cd ..
./scripts/dev-local.sh
# Open http://localhost:3000 (Chat/Voice Studio, Market Drawer -> Solana · CG, Settings -> Balances & Limits / Treasury / Watchers)

# 6. Optional: Run the standalone Solana + CoinGecko MCP server for Claude/Cursor
pnpm --dir backend run mcp:solana
```

See also:
- [`solana-protocol/README.md`](./solana-protocol/README.md) — Detailed BN254 Groth16 ZK Vault & CoinGecko Rail guide
- [`solana-ptb-protocol/README.md`](./solana-ptb-protocol/README.md) — Pinocchio 0.12 Atomic PTB Router & LiteSVM guide

---

<details>
<summary><strong>Background: Original iWallet Multi-Chain Core Architecture (Pre-Dec 1 Sui Foundation)</strong></summary>

iWallet's original core established client-side Groth16 genesis (`IdentityHash = Poseidon(w)`), device-local witness custody with WebAuthn Passkey authorization, BN254 scalar field bitmasking (`0x1F` MSB truncation + Little-Endian reversal for Keccak256 intent binding), and sponsored PTB composability on Sui. The Solana rail built Dec 11–15, 2026 brings this same non-custodial ZK authorization philosophy natively to Solana with domain-separated witnesses (`w_solana = Poseidon(w_master, 2)`), Solana `alt_bn128` verification, Pinocchio atomic PTBs, and CoinGecko deterministic market guardrails.

</details>

*Data by [CoinGecko API](https://www.coingecko.com/en/api).*
