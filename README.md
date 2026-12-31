# iWallet

Monorepo for **iWallet** ([`iwallet.finance`](https://www.iwallet.finance)) — a non-custodial, multi-chain smart-wallet platform built around client-side **BN254 Groth16 ZK authorization**, **WebAuthn Passkeys**, sponsored execution on **Sui Mainnet** and **Stellar Soroban Mainnet**, vaultless **EVM** & **Cardano** rails, **NEAR Intents 1Click** cross-chain routing, **Linq NGN** fiat rails, **Gemini Live Voice** + federated **MCP** agent orchestration, and a **Cloudflare D1 + Vectorize** persistence layer.

---

## System Architecture

```mermaid
flowchart TB
  subgraph Client["Client & Local Custody"]
    Web["frontend/ (Next.js 15 PWA · :3000) — WebAuthn Passkey · snarkjs Groth16 Prover · Chat/Voice Studio · /pay · /transactions · /settings"]
    Signer["Local Machine Signer (:4789) — ~/.iwallet/zk-keys/ · Local Chat DAG"]
  end

  subgraph Core["API & Agent Runtime"]
    API["backend/ (NestJS 12 · :3001) — Multi-Agent Orchestrator · Gemini Live Voice WS · Scheduled Bills/Payroll · Gas Station & Relayers"]
    MCP["5-Domain Federated MCP Bus (stdio) — spot-perps · yield-lp · prediction · wallet-kiosk-launch · stellar-soroban"]
  end

  subgraph Storage["Data & Memory Plane"]
    Worker["memory-worker/ (Cloudflare Worker · :8787 local) — D1 APP_DB · D1 DB (hot AI memory + FTS5) · Vectorize (512-d cosine)"]
    MemWal["MemWal Cloud Storage (Settings -> Memory) — @mysten-incubation/memwal · Mysten Seal · Walrus Encrypted AI Memory & Chat DAG"]
  end

  subgraph Rails["On-Chain, Cross-Chain & Fiat Rails"]
    Sui["Sui Mainnet (Move 2024) — ZK Vault · Autopilot · Prediction · NFT Kiosk · Memcoin · Seal · SuiNS"]
    Stellar["Stellar Mainnet (Soroban V2) — BN254 Groth16 Vault & Factory · CAP-0051 Passkey Account · Fee-Bump"]
    Multi["Cross-Chain & Vaultless Rails — NEAR Intents 1Click (39+ chains) · EVM (Polygon/Base/BNB/Arb) · Cardano"]
    Ext["Fiat & Market Data — Linq B2B NGN On/Offramp (NUBAN + KYC Ledger) · CoinGecko API & Official MCP"]
  end

  Web <-->|"JWT / WebAuthn / WS"| API
  Web <-->|"Loopback HTTP"| Signer
  API <--> MCP
  API <-->|"HTTPS + Bearer Token"| Worker
  API <-->|"Encrypted Envelopes (AES-GCM / Seal)"| MemWal
  API <--> Sui
  API <--> Stellar
  API <--> Multi
  API <--> Ext
```

### Cryptographic & Execution Model

- **Client-Side Groth16 Proofs ([`backend/circuits/iwallet.circom`](./backend/circuits/iwallet.circom)):** Proves knowledge of a device-local private witness `w` matching public `identity_hash = Poseidon(w)` while cryptographically binding `intent_hash` (`intent_hash^2`) into the proof footprint.
- **Chain-Isolated Witness Derivation:** The master secret never leaves the user's device (browser vault or optional local machine signer at `~/.iwallet/zk-keys/`). Per-chain witnesses are domain-separated (e.g., Sui `domain = 1`, Stellar `domain = 3`) and intent hashes use domain-tagged Keccak256 payloads masked into the BN254 scalar field (`< BN254_R`).
- **Passkey Guardrails & Zero-Gas Relayers:**
  - **WebAuthn Domain Pinning:** Production pins Passkey `rpId` to `iwallet.finance` with W3C Related Origin Requests (`/.well-known/webauthn`).
  - **Sui:** Gas Station sponsors PTBs (`vault.move` ZK withdrawals, owner recovery, SuiNS subnames, swaps, NFT Kiosk, and autopilot sessions).
  - **Stellar:** Soroban V2 contracts verify BN254 Groth16 proofs natively on-chain (`IWALLET_STELLAR_V2`), optional CAP-0051 `IWalletPasskeyAccount` enforces hardware `secp256r1_verify` for policy/pause/recovery calls, and a Fee-Bump relayer sponsors network fees.
- **Zero-Contract Vaultless Rails:** EVM (Polygon, Base, BNB Chain, Arbitrum) and Cardano (Koios / Blockfrost) run with zero custom on-chain deployments; cross-chain swaps and shortfalls route through NEAR Intents 1Click (`FLEX_INPUT`).

### AI Memory, Chat DAG Sync & MemWal Architecture

iWallet uses a **dual-tier persistence model** for assistant memory and conversation state, managed by users under **Settings → Memory**:

1. **Hot Recall & Indexing Tier (`memory-worker/` + [`backend/src/memory/`](./backend/src/memory/)):**
   - Stores live structured user facts (`agent_user_facts` — contacts, preferences, goals, trading rules) and semantic memories (`agent_semantic_memories` + 512-d cosine `MEMORY_VECTORS` in Cloudflare Vectorize) alongside FTS5 trigram + vector chat search (`CHAT_VECTORS`).
   - Automatically strips secrets/key material and transient on-chain balances before indexing; users can inspect, search, or edit stored items in **Settings → Memory (`What Your Assistant Remembers`)**.
2. **Encrypted Decentralized Storage & Backup via MemWal (`@mysten-incubation/memwal` + Mysten Seal + Walrus):**
   - Configured in **Settings → Memory → MemWal Cloud Backup** ([`frontend/app/components/MemWalBackupPanel.tsx`](./frontend/app/components/MemWalBackupPanel.tsx)) and served by [`MemWalChatSyncService`](./backend/src/chat-dag/memwal-chat-sync.service.ts) and [`MemWalBackupService`](./backend/src/chat-dag/memwal-backup.service.ts).
   - **Cross-Device Chat DAG Sync (`/api/chat/memwal/push`, `/api/chat/memwal/pull`):** Provisions a per-user MemWal account (`namespace: iwallet-chat-dag-v1`) backed by Mysten Seal key servers on Sui, syncing AES-GCM encrypted `ChatDagSegment` envelopes (`IWALLET_CHAT_DAG_SEGMENT_V1`) across devices with durable staging fallback.
   - **AI Memory & Chat Cloud Backups (`/api/chat/memwal/backup/*`):** Supports manual **Back Up Now** or scheduled **Daily / Weekly / Monthly** backups (30-minute background sweep). When **`Include Assistant Memory`** is enabled in Settings, persistent structured facts and semantic memories (excluding ephemeral 72-hour watcher alerts) are bundled with conversation metadata into a gzip-compressed `IWALLET_MEMWAL_BACKUP_CHECKPOINT_V1` manifest, AES-GCM encrypted per room, and committed to Walrus via `@mysten-incubation/memwal`.
   - **Pay-With-Any-Asset WAL Reserve:** Quotes WAL storage cost from compressed byte size and lets users fund 1-, 7-, or 30-backup WAL reserves using any Sui vault holding (SUI, USDC, WAL, etc.) via zero-gas sponsored Passkey `owner_withdraw`, enabling hands-free scheduled backups.

---

## Repository Layout

> **Important:** Do **not** add a root `package.json`. Railway (`backend/`) and Vercel (`frontend/`) rely on independent service roots for monorepo auto-detection.

| Path | Stack | Purpose |
| :--- | :--- | :--- |
| [`frontend/`](./frontend/) | Next.js 15, React 19, Zustand, ECharts, Three.js | Installable PWA: Chat & Live Voice Studio (`/chat`, `/voice`), unified Fiat & Crypto invoices (`/pay`), activity ledger (`/transactions`), vault/passkey/watcher settings (`/settings`). |
| [`backend/`](./backend/) | NestJS 12, TypeScript, Node 22+, `snarkjs` | REST/WS API, Circom circuit artifacts, multi-agent orchestrator, Gemini Live Voice bridge, scheduled bills/promises/payroll engine (`src/bills/`), Linq NGN onramp/offramp (`src/naira/`), NEAR Intents (`src/near-intents/`), Sui Guard & Stellar watchers, local machine signer (`src/local-signer/`), and federated MCP servers (`src/mcp/`). |
| [`memory-worker/`](./memory-worker/) | Cloudflare Workers, D1, Vectorize, Wrangler | Standalone HTTP worker backing all 21+ relational tables (`APP_DB`), chunked NFT artwork storage, agent semantic memory (`DB` + `MEMORY_VECTORS`), and FTS5 trigram + semantic chat search (`CHAT_VECTORS`). See [`memory-worker/README.md`](./memory-worker/README.md). |
| [`iwallet-protocol/`](./iwallet-protocol/) | Sui Move 2024 | Core BN254 Groth16 ZK spend-policy vault (`sources/vault.move`). |
| [`stellar-protocol/`](./stellar-protocol/) | Rust, Soroban SDK 28 | Soroban workspace: `contracts/vault`, `contracts/factory`, and CAP-0051 `contracts/passkey-account`. See [`stellar-protocol/README.md`](./stellar-protocol/README.md). |
| [`autopilot-protocol/`](./autopilot-protocol/) | Sui Move 2024 | Delegated on-chain autonomous trading session contracts (`sources/trading_session.move`). |
| [`prediction-protocol/`](./prediction-protocol/) | Sui Move 2024 | On-chain prediction markets (`sources/market.move`). |
| [`nft-protocol/`](./nft-protocol/) | Sui Move 2024 | Dynamic NFT collections, Kiosk royalty rules, and composable accessories. |
| [`memcoin-protocol/`](./memcoin-protocol/) | Sui Move 2024 | Agent launchpad policy, tunnel, and Cetus graduation contracts. |
| [`seal_policy/`](./seal_policy/) | Sui Move 2024 | Mysten Seal access-control policy for encrypted vault state (`sources/zk_vault.move`). |
| [`scripts/`](./scripts/) | Bash | Local multi-service orchestrator ([`scripts/dev-local.sh`](./scripts/dev-local.sh)). |
| [`docs/`](./docs/) | Markdown | Architecture specs, delegation/autopilot designs, and Passkey/Mainnet recovery guides. |

---

## Live Mainnet Deployments

Canonical package IDs, UpgradeCaps, TransferPolicies, and deployment digests are tracked in [`backend/mainnet-deployment-manifest.json`](./backend/mainnet-deployment-manifest.json).

### Sui Mainnet

| Component | Object / Package ID |
| :--- | :--- |
| **`iwallet-protocol` (ZK Vault)** | [`0x6b85b2199bc3f72570092d10d5bbca10840674c90d4964d974eae740f077d1fd`](https://suiscan.xyz/mainnet/object/0x6b85b2199bc3f72570092d10d5bbca10840674c90d4964d974eae740f077d1fd) |
| **`autopilot-protocol`** | [`0xb8c0be94ac4c33d98844c894adfa98a1482f065ada6df3af569a67847f4a7ae6`](https://suiscan.xyz/mainnet/object/0xb8c0be94ac4c33d98844c894adfa98a1482f065ada6df3af569a67847f4a7ae6) |
| **`prediction-protocol`** | [`0x1574270abd71cfe515ffd883b1fbb91292460c382cbb15437f99bea724fb8d60`](https://suiscan.xyz/mainnet/object/0x1574270abd71cfe515ffd883b1fbb91292460c382cbb15437f99bea724fb8d60) |
| **`nft-protocol`** | [`0x7bcaf7667b7a2b6651e3940634326afff55a6774131e15cb4e8c8d1123dd2520`](https://suiscan.xyz/mainnet/object/0x7bcaf7667b7a2b6651e3940634326afff55a6774131e15cb4e8c8d1123dd2520) |
| **`memcoin-protocol`** | [`0x158b24b45892d14270e9ae7ff33fa5d0882cf13f1b931d44e0fb736de6c80eae`](https://suiscan.xyz/mainnet/object/0x158b24b45892d14270e9ae7ff33fa5d0882cf13f1b931d44e0fb736de6c80eae) |
| **`seal_policy`** | [`0x0346b0a8d01c967d569b1b213e70f78ef17b4622eb20332c1aa5bdbde4d70261`](https://suiscan.xyz/mainnet/object/0x0346b0a8d01c967d569b1b213e70f78ef17b4622eb20332c1aa5bdbde4d70261) (Policy: `0x1702f48d04b0460a5f5201b905970acb295a995500973d3e2c66835be3384c6f`) |
| **SuiNS Parent (`iwallet.sui`)** | [`0x618132a718a65ee5f52a90f21533177bdf6cf4f53998e49d42cb167e9339756d`](https://suiscan.xyz/mainnet/object/0x618132a718a65ee5f52a90f21533177bdf6cf4f53998e49d42cb167e9339756d) |

### Stellar Mainnet (Soroban V2 · `IWALLET_STELLAR_V2`)

| Component | Contract ID / Hash |
| :--- | :--- |
| **`IWalletStellarFactory`** | [`CAGLU6HPLJCRIZN2NGBSDXZUJO4PCV24G52M7BSSY7PF7LCY6DGLHBQE`](https://stellar.expert/explorer/public/contract/CAGLU6HPLJCRIZN2NGBSDXZUJO4PCV24G52M7BSSY7PF7LCY6DGLHBQE) |
| **`IWalletStellarVault` WASM Hash** | `0b8e01155fcd3ed670a92e77d025c8f164d011b6e9455549e91787cde0195db8` |
| **`IWalletPasskeyAccount` (CAP-0051) WASM Hash** | `eeae2a8fcdedd17079d6ca524d50806588afb2cc42dcb3838ffa1a545bcac816` |
| **Native XLM SAC / USDC SAC** | `CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA` / `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75` |

---

## Local Setup & Development

### Prerequisites

- **Node.js `>= 22`** and **`pnpm` `10+`**
- **Optional (Smart Contracts):**
  - [Sui CLI](https://docs.sui.io/guides/developer/getting-started/sui-install) for building/testing Move packages and compiling dynamic NFT Move templates
  - Rust toolchain + [Stellar CLI](https://developers.stellar.org/docs/tools/cli) for `stellar-protocol/`

### 1. Install Dependencies

```bash
pnpm --dir backend install
pnpm --dir frontend install
pnpm --dir memory-worker install
```

### 2. Configure Environment Files

Never commit `.env`, `.env.local`, `.dev.vars`, or private keys. Copy the templates and populate required values:

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env.local
```

Minimum local settings:
- **`frontend/.env.local`**: Set `NEXT_PUBLIC_BACKEND_URL=http://localhost:3001`, plus target `NEXT_PUBLIC_SUI_NETWORK` / `NEXT_PUBLIC_STELLAR_NETWORK` and package/SAC IDs from [`frontend/.env.example`](./frontend/.env.example).
- **`backend/.env`**: Configure key groups from [`backend/.env.example`](./backend/.env.example):
  - **Core & Auth:** `SESSION_SECRET` (32+ chars), `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`, `RESEND_API_KEY` (or `EMAIL_DEV_RETURN_CODE=true` for local-only email OTP testing).
  - **AI & Voice:** `OPENROUTER_API_KEY`, `OPENAI_API_KEY` (embeddings), `GEMINI_API_KEY` (Gemini Live Voice).
  - **Data & Memory (`memory-worker` + MemWal):** Set `CF_MEMORY_WORKER_URL=http://127.0.0.1:8787`, `CF_MEMORY_API_TOKEN`, and `EMBEDDING_DIMENSIONS=512` (defaults both `DB_BACKEND` and `MEMORY_STORE_BACKEND` to `cloudflare`). Put the matching `MEMORY_API_TOKEN=...` in `memory-worker/.dev.vars`. Optionally configure `MEMWAL_SERVER_URL` (`_DEVNET` / `_TESTNET` / `_MAINNET`), `MEMWAL_ACCOUNT_ID`, `MEMWAL_PRIVATE_KEY`, and `MEMWAL_VAULT_SECRET` for encrypted Walrus/MemWal AI memory & chat DAG backups.
  - **Chains (Strictly Per-Environment):** Populate `*_DEVNET`, `*_TESTNET`, or `*_MAINNET` variables for Sui (`SUI_NETWORK`, `IWALLET_PACKAGE_ID_*`, `SUI_PRIVATE_KEY_*`) and Stellar (`STELLAR_NETWORK`, `STELLAR_VAULT_FACTORY_ID_*`, `STELLAR_RELAYER_SECRET_KEY_*`). Unscoped variables apply only to the active network so Testnet/Devnet IDs never leak onto Mainnet.
  - **Optional Rails & Data:** `LINQ_API_KEY` / `LINQ_WEBHOOK_SECRET` (Nigeria NGN rails), `NEAR_INTENTS_API_KEY` (waives 1Click fee), `COINGECKO_PRO_API_KEY` / `COINGECKO_MCP_*`, `CARDANO_BLOCKFROST_PROJECT_ID`, and `EVM_RPC_URL_*` (public RPC fallbacks are built-in).

If running against local-disk Cloudflare D1 (`CF_MEMORY_WORKER_URL=http://127.0.0.1:8787`), apply schemas once:

```bash
pnpm --dir memory-worker run schema:local
```

### 3. Boot the Full Local Stack

Use [`scripts/dev-local.sh`](./scripts/dev-local.sh) to manage all local services together (reusing any healthy externally started servers):

```bash
./scripts/dev-local.sh              # Foreground (Ctrl+C stops all managed processes)
./scripts/dev-local.sh --background # Background daemon mode
./scripts/dev-local.sh --status     # Check HTTP health, stale backend builds, signer & platform users
./scripts/dev-local.sh --stop       # Stop managed processes (add --force to free ports)
```

| Service | Local URL | Log File |
| :--- | :--- | :--- |
| Frontend (Next.js) | `http://localhost:3000` | `/tmp/iwallet-local/frontend.log` |
| Backend (NestJS) | `http://localhost:3001` (`/health`) | `/tmp/iwallet-local/backend.log` |
| Local Machine ZK Signer | `http://127.0.0.1:4789` (`/health`) | `/tmp/iwallet-local/local-signer.log` |
| Local Cloudflare D1 Worker *(when `CF_MEMORY_WORKER_URL` is localhost)* | `http://127.0.0.1:8787` (`/v1/health`) | `/tmp/iwallet-local/local-d1.log` |

---

## Verification, Tests & Builds

Run local verification before pushing upstream (see [`AGENTS.md`](./AGENTS.md)):

```bash
# 1. Backend tests, typecheck & production build
cd backend
npx tsx --test src/suins_match.spec.ts
# Or run specific rail/module suites (65+ *.spec.ts files under backend/src/):
# npx tsx --test src/bills/bills.spec.ts src/near-intents/near-intents.spec.ts src/stellar/stellar-vault.spec.ts
pnpm run typecheck && pnpm run build
cd ..

# 2. Frontend production build
cd frontend && pnpm run build && cd ..

# 3. Cloudflare memory-worker typecheck, D1/FTS5/contract tests & SQLite query plans
cd memory-worker && pnpm run typecheck && pnpm test && pnpm run explain && cd ..

# 4. Smart contract test suites (optional)
cd stellar-protocol && cargo test && stellar contract build && cd ..
cd iwallet-protocol && sui move test && cd ..

# 5. Verify running local stack
./scripts/dev-local.sh --status
```

---

## Federated MCP Servers & Local Signer CLI

### Standalone Stdio MCP Servers

`backend/` exposes five domain-isolated MCP servers via [`backend/src/mcp/servers/stdio-runner.ts`](./backend/src/mcp/servers/stdio-runner.ts) (plus the legacy unified entrypoint `pnpm --dir backend run mcp`):

| Script | Domain | Scope |
| :--- | :--- | :--- |
| `pnpm --dir backend run mcp:spot-perps` | `spot-perps` | Spot routing, DeepBook/Cetus/Bluefin7k quotes, perpetuals & market intelligence |
| `pnpm --dir backend run mcp:yield-lp` | `yield-lp` | Yield, LP positions, and liquidity tooling |
| `pnpm --dir backend run mcp:prediction` | `prediction` | On-chain prediction markets |
| `pnpm --dir backend run mcp:wallet-kiosk-launch` | `wallet-kiosk-launch` | ZK vault transfers, SuiNS, NFT Kiosk, token launches, Sui Guard & CoinGecko MCP bridge |
| `pnpm --dir backend run mcp:stellar` | `stellar-soroban` | Stellar Soroban ZK vault, CAP-0051 Passkey account, swaps & Always Watching alerts |

Set `IWALLET_BOUND_USER` (JSON auth principal) in the subprocess environment when binding a stdio MCP server to a specific user identity.

### Local Machine ZK Signer

For desktop local-first custody outside browser storage (`~/.iwallet/zk-keys/`):

```bash
pnpm --dir backend run signer        # Start loopback signer daemon on http://127.0.0.1:4789
pnpm --dir backend run signer:list   # List keys in ~/.iwallet/zk-keys/
pnpm --dir backend run signer:import # Import an exported .iwallet-key.json
```

---

## Production Deployment Topology

| Service | Host | Root Directory | Build / Deploy Config |
| :--- | :--- | :--- | :--- |
| **Frontend** | Vercel | `frontend/` | [`frontend/vercel.json`](./frontend/vercel.json) (`pnpm install --frozen-lockfile && pnpm run build`) |
| **Backend** | Railway | `backend/` | [`backend/railway.json`](./backend/railway.json) + [`backend/Dockerfile`](./backend/Dockerfile) (Node 22 + pinned Linux Sui CLI & pre-warmed Move 2024 cache, healthcheck `/health`) |
| **Memory & App DB** | Cloudflare Workers | `memory-worker/` | [`memory-worker/wrangler.jsonc`](./memory-worker/wrangler.jsonc) — `pnpm --dir memory-worker run deploy:prod` (isolated `iwallet-memory-prod` / `iwallet-app-db-prod` D1 + `512`-d Vectorize indexes) |

---

## Further Documentation

- [`AGENTS.md`](./AGENTS.md) — Local-first UX verification & push workflow rules
- [`memory-worker/README.md`](./memory-worker/README.md) — Cloudflare D1 + Vectorize architecture, tenancy, scoring, provisioning & migration
- [`stellar-protocol/README.md`](./stellar-protocol/README.md) — Soroban BN254 Groth16 Vault, Factory & Testnet/Mainnet contract tooling
- [`docs/PASSKEY_AND_MAINNET_FAQ.md`](./docs/PASSKEY_AND_MAINNET_FAQ.md) — `iwallet.finance` WebAuthn `rpId`, zero-gas balance sweep, domain recovery & Stellar CAP-0051 Passkey guardrails
- [`docs/SYSTEM_ARCHITECTURE.md`](./docs/SYSTEM_ARCHITECTURE.md) — Detailed backend & protocol architecture notes
- [`docs/AUTOPILOT_ARCHITECTURE.md`](./docs/AUTOPILOT_ARCHITECTURE.md) & [`docs/DELEGATION_MODEL.md`](./docs/DELEGATION_MODEL.md) — Delegated trading session & spend-policy design

---

*Market data includes live feeds powered by [CoinGecko API](https://www.coingecko.com/en/api).*
