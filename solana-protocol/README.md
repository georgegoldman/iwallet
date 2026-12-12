# iWallet Solana Rail: Non-Custodial Groth16 ZK Vault + CoinGecko Grounded AI Agent

Isolated Solana execution rail for iWallet built for the **Long Tail: AI Agents with Coingecko Data** hackathon (Superteam Earn x CoinGecko API, built from Dec 11, 2026 onward).

## Architecture Overview

iWallet treats each blockchain as an independent non-custodial vault ("bank account") under one user identity while keeping chain code completely untangled:

1. **On-Chain Solana Program (`solana-protocol/`)**: A 94 KB Rust Solana program (`iwallet_sol_vault`) using `groth16-solana 0.3.1` and Solana's native `alt_bn128` syscalls to verify BN254 Groth16 proofs on-chain (~82k CU) and enforce deterministic per-transaction caps, rolling 24-hour daily caps, emergency pause kill-switch, PDA nonce replay protection, and owner-sovereign recovery.
2. **Isolated Backend Rail (`backend/src/solana/`)**: Dedicated CoinGecko Analyst API client, deterministic Risk & Price-Sanity Guard, grounded LLM/fallback Solana AI Agent, Solana Actions/Blinks endpoint, and standalone MCP server (`iwallet-solana-coingecko-mcp`).
3. **Unified iWallet Frontend Integration (`frontend/app/components/SolanaRailPanel.tsx` & `frontend/app/lib/solanaZkClient.ts`)**: Embedded directly inside the existing iWallet Studio (Main Chat + Market Drawer `Solana · CG` tab + Settings `Balances & Limits` right alongside your Sui Vault). Generates domain-separated Solana witnesses (`w_solana = Poseidon(w_master, 2)`) and BN254 Groth16 proofs via `snarkjs` WASM locally in the browser so private keys never touch the server.

## What Was Built From 1 Dec Onward

Everything in the isolated Solana + CoinGecko rail was built fresh starting Dec 11, 2026:
- `solana-protocol/`: Native Rust Solana BN254 Groth16 ZK Vault PDA program, verifying key codegen, real `snarkjs` proof integration tests, and Devnet deploy script.
- `backend/src/solana/coingecko-analyst.service.ts`: CoinGecko Analyst (Pro) API client with full provenance citations and automatic caching.
- `backend/src/solana/solana-guard.service.ts`: Deterministic Rug Shield, Jupiter-vs-CoinGecko Price-Sanity Guard, "Why Did It Move?" explainer, Megafilter Pool Scout, and Solana RPC Treasury Auditor.
- `backend/src/solana/solana-vault.service.ts`: Isolated Solana rail adapter (Borsh codecs, PDA derivation, domain-separated `IWALLET_SOLANA_V1` intent hash, gas-sponsored Groth16 relay).
- `backend/src/solana/solana-agent.service.ts` and `solana.controller.ts`: Grounded Solana AI Agent with tool traces, citations, and Solana Actions/Blinks funding endpoints.
- `backend/src/solana/solana-coingecko.mcp-server.ts`: Standalone MCP server exposing 6 Solana + CoinGecko tools (`pnpm --dir backend run mcp:solana`).
- `frontend/app/components/SolanaRailPanel.tsx` and `frontend/app/lib/solanaZkClient.ts`: Native Solana ZK Vault & CoinGecko Guard panel integrated into the existing `TransactStudio` (Balances & Limits + Market Drawer + main AI chat MCP routing) with Phantom/Solflare integration and in-browser `snarkjs` proving.

## How Coingecko API Is Used

All market intelligence, trade guardrails, and treasury valuations are powered by the **CoinGecko API** (`https://pro-api.coingecko.com/api/v3` via Analyst Pro key, with automatic public fallback). Every returned metric includes an explicit CoinGecko endpoint citation and attribution link (`https://www.coingecko.com/en/api`):

- **Token Due-Diligence & Rug Shield**: `/onchain/networks/solana/tokens/{address}`, `/onchain/networks/solana/tokens/{address}/info`, `/top_holders`, `/pools`, and `/pools/{pool}/ohlcv/hour` evaluate mint authority, freeze authority, GT security score, DEX liquidity depth, top-10 holder concentration, and 24h realized volatility.
- **Deterministic Price-Sanity Guard**: `/onchain/simple/networks/solana/token_price/{addresses}` and `/simple/price` benchmark live Jupiter swap quotes and block execution deterministically when negative price deviation exceeds policy thresholds (default 200 bps).
- **"Why Did It Move?" Explainer**: Combines `/coins/{id}`, `/coins/top_gainers_losers`, `/onchain/networks/solana/trending_pools`, pool buy/sell counts, volume-to-liquidity turnover, and OHLCV swings.
- **New-Pool Scout**: Uses CoinGecko Analyst `/onchain/pools/megafilter?networks=solana` (and `/new_pools`) to screen Solana pools and filter out thin liquidity, low tx counts, and zero-sell honeypots.
- **Treasury Watchdog & Blinks Valuation**: Prices live Solana RPC SOL and SPL holdings in USD via CoinGecko Onchain and Simple Price APIs.

## How Solana Is Used

- **Live Deployed Solana Program (`iwallet_sol_vault`) on Devnet**: Program ID `DQjPrzkoJbRr1PWsyRNVHkiGZ7VJYfUnaRNpCt2HLmSP` ([Solana Explorer](https://explorer.solana.com/address/DQjPrzkoJbRr1PWsyRNVHkiGZ7VJYfUnaRNpCt2HLmSP?cluster=devnet)), with PDA Vault state (`[b"iwallet_vault", owner]`), dedicated SOL Treasury PDA (`[b"iwallet_treasury", vault]`), and atomic single-use Nonce PDAs (`[b"iwallet_nonce", vault, nonce]`).
- **Verified Live Devnet Groth16 Transactions**:
  - `InitVault` + Treasury Funding: [`2ufCNjyx...`](https://explorer.solana.com/tx/2ufCNjyxAWHobxos9fheVgpfcwvT86Q55a4JxW7HpWSt9FRiabLzyaFcu5nfAMWQ2Kdvudocaz3svwcJA3dfq7X2?cluster=devnet)
  - Gas-Sponsored BN254 Groth16 `WithdrawWithProof` (zero owner signature): [`5RNRW1yH...`](https://explorer.solana.com/tx/5RNRW1yHe3ecEhThwxEnWFHRoBjPZ4xLXoEWgsCsgJexR27WfU2nvzeq187kZV1mj5LaSKVCGzR2uA61rKdLD2dh?cluster=devnet)
  - Owner-Sovereign Recovery (`OwnerWithdraw`): [`3h86ZPnQ...`](https://explorer.solana.com/tx/3h86ZPnQ4yt31zHKBHKq4VHGVhaaj3KiCnCBqzyBoQXwvpTZ7DpGagorX6N6xtoAV9zeVdbPE9CJyhEwQjmLh6wb?cluster=devnet)
- **On-Chain BN254 Groth16 Verification**: Verifies browser-generated `snarkjs` proofs directly via Solana `alt_bn128` syscalls (`groth16-solana 0.3.1`) with domain-separated `keccak256("IWALLET_SOLANA_V1" || vault_pda || nonce || amount_le || recipient)` intent binding.
- **Wallet Integration & Gas Sponsorship**: Connects Phantom or Solflare to initialize vaults, update caps, pause/resume via kill-switch, and recover funds directly; autonomous ZK withdrawals are fee-sponsored by a Solana relayer without holding user keys.
- **Solana RPC Treasury Audit & Solana Actions/Blinks**: Reads live SOL/SPL accounts via `@solana/web3.js` and exposes spec-compliant Solana Actions endpoints at `GET/POST /api/solana/actions/fund-vault`.

## Setup & Verification Steps

1. Copy `backend/.env.example` to `backend/.env` and set `COINGECKO_PRO_API_KEY` (and `SOLANA_VAULT_PROGRAM_ID` after deploying to Devnet).
2. Run Rust cryptographic verification tests (verifies a real `snarkjs` proof against `groth16-solana`):
   ```bash
   cd solana-protocol && cargo test
   ```
3. Build and deploy the Solana SBF program to Devnet:
   ```bash
   cd solana-protocol && cargo build-sbf && ./deploy-devnet.sh
   ```
4. Run backend tests, typecheck, and build:
   ```bash
   cd backend
   npx tsx --test src/solana/solana-rail.spec.ts src/suins_match.spec.ts
   pnpm run typecheck && pnpm run build
   ```
5. Start the standalone Solana + CoinGecko MCP server (optional for Claude/Cursor):
   ```bash
   pnpm --dir backend run mcp:solana
   ```
6. Boot full stack locally and open `http://localhost:3000` (use the main iWallet chat for Solana/CoinGecko prompts, open the Market Drawer -> `Solana · CG`, or go to Settings -> `Balances & Limits` for your Solana ZK Vault PDA):
   ```bash
   ./scripts/dev-local.sh
   ```

*Market and Solana onchain data powered by [CoinGecko API](https://www.coingecko.com/en/api).*
