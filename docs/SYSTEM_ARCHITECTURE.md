# iWallet — System Architecture

> **Non-custodial, zero-knowledge AI financial operating system built natively on Sui.**  
> Voice, chat, and declarative UI intents compile into **single-sign atomic Sui Programmable Transaction Blocks (PTBs)** — chaining up to **1,024 heterogeneous Move calls** per atomic execution while keeping user keys strictly on-device.

---

## 1. Architectural Pillars

1. **Zero-Knowledge Non-Custodial Vaults (`IIdentityV2`, V7)**: User assets (any `Coin<T>` and any Sui `key + store` NFT) are owned by an on-chain shared `IIdentityV2` object via Sui Transfer-To-Object (`Receiving<T>`). The backend **never holds private keys or ZK secrets**; every outflow requires a BN254 Groth16 proof verified on-chain via `sui::groth16` against an intent hash binding `(nonce, amount_or_object_tag, recipient)`.
2. **PTB-First Atomic Execution (1 PTB · 1 Signature)**: Multistep workflows — multi-recipient sends, **DeepBook Swap → Send Proceeds**, **Swap → Limit Order**, **NFT Mint/Transfer/List/Burn + Token Transfers**, **Prediction Bets**, and **Dedicated NFT Collection Boot** — are automatically fused into a single atomic Sui PTB and authorized once via a single ZK bundle.
3. **Federated 4-Server MCP Execution Bus (111 Tools)**: All mutations pass strictly through domain-isolated Model Context Protocol (MCP) servers with tool annotations, idempotency locks, and isolated per-turn execution workers.
4. **On-Chain Policy Guardrails (`AgentPolicy`)**: Per-coin spend limits, recipient allowlists, and replay-protected nonces are enforced deterministically in Sui Move — independent of LLM behavior.
5. **Self-Sustaining Gas Station**: Gas is sponsored up front for seamless UX (including zero-balance onboarding), while funded vaults reimburse gas back to the Gas Station inside the same atomic PTB.

---

## 2. High-Level System Architecture

```mermaid
flowchart TB
    subgraph L1["Layer 1 — Multimodal Client & Device Key Custody (Next.js 16 / React 19)"]
        UI["Transact Studio (Chat · Live Voice · Morphing Search · Receipts)"]
        A2UI_FE["A2UI v1.0 Surface Renderer (NFT Studio · Collection Chooser · Charts)"]
        AUTH["Passkey WebAuthn (secp256r1) + Google OAuth Session"]
        SIGNER_B["Browser Prover (snarkjs WASM + WebCrypto AES-GCM IndexedDB)"]
        SIGNER_M["Local Machine ZK Vault Daemon (127.0.0.1:4789 · ~/.iwallet/zk-keys)"]
    end

    subgraph L2["Layer 2 — AI Orchestrator, DAG Planner & Atomic PTB Engine (NestJS)"]
        CTX["Context Engine & Domain Router (Chat-DAG · Memory · Confirmation Fast-Path)"]
        A2UI_BE["A2UI v1.0 Builder & Deterministic Action Executor"]
        AGENT["AgentService + Automatic Multi-Tool PTB Interceptor"]
        ORCH["Orchestrator (Planner · Blackboard · RiskGuard · Scheduler)"]
        SPEC["16 Specialist Agents (Wallet · Payroll · DeepBook · Cetus · Aftermath · 7K · Bluefin · Perps · Yield/Autopilot · Prediction · NFT · Launchpad · Identity · Market · Memory · Policy)"]
        PTB["Atomic Cross-Agent PTB Assembler (Up to 1,024 Move Calls · Single-Sign Bundle)"]
        SSE["Real-Time Settlement Bus (SSE Receipts & Progress Stream)"]
    end

    subgraph L3["Layer 3 — Federated 4-Server MCP Bus (111 Tools · Zero Duplicates)"]
        MCP_BUS["Federated McpService (InMemoryTransport Reads · Isolated Subprocess Turns · Idempotency)"]
        M1["wallet-kiosk-launch (71 tools)"]
        M2["spot-perps (24 tools)"]
        M3["yield-lp (10 tools)"]
        M4["prediction (6 tools)"]
    end

    subgraph L4["Layer 4 — ZK Single-Sign Relay, Vault Lock & Gas Layer"]
        ZK_EXEC["ZK Bundle & Intent Verifier (/api/zk/execute-bundle · HMAC Tokens)"]
        LOCK["Per-IIdentityV2 Mutation Mutex (Prevents Shared Object Version Contention)"]
        GAS["Self-Sustaining Gas Station (Sponsorship + Same-PTB Vault Gas Reimbursement)"]
        MOVE_COMP["Move 2024 NFT & Token Template Compiler (6 Archetypes · Schema v2.6)"]
    end

    subgraph L5["Layer 5 — Sui Blockchain & Ecosystem Protocols"]
        IW["iwallet-protocol (IIdentityV2 V7 · Groth16 Verifier · AgentPolicy · Coin & NFT Custody)"]
        NFT_P["nft-protocol & Dedicated Collection Packages (Display V2 · Kiosk · TransferPolicy Royalties)"]
        MEME_P["memcoin-protocol (Bonding Curve Launchpad · Agent Tunnel · Cetus Graduation)"]
        PRED_P["prediction-protocol (On-Chain Outcome Share Markets)"]
        SEAL_P["seal_policy (Mysten Seal Autonomous Vault Policy)"]
        SUI_ECO["Sui Ecosystem (DeepBook V3 CLOB · SuiNS .iwallet.sui · Sui Kiosk · Walrus)"]
    end

    subgraph L6["Layer 6 — Persistence, AI Memory & Decentralized Backup"]
        DB["Cloudflare D1 + Vectorize (memory-worker/: Profiles · Vault Tx Ledger · Chat DAG · Hot AI Memory · 512-d Cosine Recall)"]
        MEMWAL["MemWal Cloud Storage (Settings -> Memory: @mysten-incubation/memwal · Mysten Seal · Walrus Encrypted AI Memory & Chat DAG Backups)"]
    end

    UI --> CTX
    UI --> A2UI_FE
    A2UI_FE --> A2UI_BE
    AUTH --> CTX
    SIGNER_B --> ZK_EXEC
    SIGNER_M --> ZK_EXEC

    CTX --> AGENT
    CTX --> ORCH
    A2UI_BE --> MCP_BUS
    ORCH --> SPEC
    ORCH --> PTB
    AGENT --> PTB
    AGENT --> MCP_BUS
    SPEC --> MCP_BUS

    MCP_BUS --> M1
    MCP_BUS --> M2
    MCP_BUS --> M3
    MCP_BUS --> M4

    M1 --> PTB
    M1 --> MOVE_COMP
    M2 --> PTB
    M4 --> PTB

    PTB --> ZK_EXEC
    ZK_EXEC --> LOCK
    LOCK --> GAS
    MOVE_COMP --> GAS
    GAS --> IW
    GAS --> NFT_P
    GAS --> MEME_P
    GAS --> PRED_P
    IW --> SUI_ECO
    IW --> SEAL_P

    ZK_EXEC --> SSE
    SSE --> UI
    ORCH --> DB
    ZK_EXEC --> DB
    ORCH --> MEMWAL
```

---

## 3. Single-Sign Atomic PTB Execution Flow

Whether a multistep request comes through the **Orchestrator DAG** or an **LLM multi-tool turn**, iWallet resolves recipients in parallel, fuses every compatible on-chain leg into **1 atomic Sui PTB**, generates all required Groth16 proofs in **1 device pass**, and settles all actions atomically on Sui.

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant Client as Client UI + Device Prover
    participant Engine as Orchestrator / AgentService
    participant PTB as Atomic PTB Assembler
    participant Gas as Vault Lock + Gas Station
    participant Sui as Sui Network (IIdentityV2 V7)

    User->>Client: "Swap 5 SUI to USDC and send 3 USDC to @david"
    Client->>Engine: Submit intent (Chat / Voice / A2UI)
    Engine->>Engine: Parallel pre-resolve @david -> david.iwallet.sui -> 0x...
    Engine->>PTB: Fuse legs (checkTasksFusibility / tryBuildAtomicPtbFromToolCalls)
    Note over PTB: Folds Swap + Send onto 1 DeepBook leg with transferOutputTo

    alt Local Machine Vault (127.0.0.1:4789) reachable
        PTB->>Client: Loopback prove intent_hash(nonce, amount_or_tag, recipient)
        Client-->>PTB: Groth16 proof bytes (zero popups)
    else Remote Browser / Mobile (WebCrypto IndexedDB)
        PTB-->>Client: REQUIRES_CLIENT_ZK_PROOF_BUNDLE (1 signed HMAC bundleToken)
        Client->>Client: Verify keccak256 intent_hash & prove all legs via snarkjs WASM
        Client->>PTB: POST /api/zk/execute-bundle (single submission)
    end

    PTB->>Gas: Acquire per-IIdentityV2 mutex & assemble single Transaction
    Note over Gas,Sui: Single PTB: stage_receiving_coin (once) -> withdraw_with_proof_v2 -> DeepBook swap -> splitCoins + transfer -> return change -> vault gas reimbursement -> unstage (once) -> link_transaction_v2
    Gas->>Sui: Optional dry-run simulation + sponsorAndSignTransaction
    Sui-->>Gas: Atomic digest + effects (all-or-nothing finality)
    Gas->>Client: SSE ZK_RECEIPT_CONFIRMED (Action count, Move calls / 1,024, Suiscan link)
```

---

## 4. Supported Atomic PTB Leg Composition

Up to **1,024 Move commands** can be chained atomically in one `Transaction` via `execute_atomic_ptb` or automatic planner/agent fusion:

| Leg Type | On-Chain Mechanism | ZK Proof Binding | Composable Behavior |
| :--- | :--- | :--- | :--- |
| `transfer` | `withdraw_with_proof_v2` + `transferObjects` | `keccak256(nonce \|\| amount \|\| recipient)` | Multi-send stages each `Coin<T>` at most once and unstages change once. |
| `deepbook_swap` | DeepBook V3 CLOB swap via `BalanceManager` | Binds `recipient` when `transferOutputTo` is set, else vault `identityId` | Pipes output directly into `transferOutputTo` (full proceeds or `splitCoins` exact amount + vault change) **or** into a subsequent limit order with `0` extra withdrawal proofs. |
| `deepbook_limit_order` | DeepBook V3 `place_limit_order` | Collateral withdrawal (skipped if funded by prior in-tx swap) | Consumes in-tx swap output coin directly into `BalanceManager`. |
| `prediction_buy_shares` | `prediction-protocol::market::buy_shares` | Binds `marketId` + stake MIST | Combines seamlessly with transfers, swaps, or NFT ops. |
| `nft_mint` | Dedicated / shared Move 2024 collection mint | Vault / Kiosk authorization | Fuses `setup_display_v2` + mint + optional Kiosk lock in the same PTB. |
| `nft_transfer` / `nft_burn` / `nft_list_kiosk` | V7 `withdraw_object_with_proof_v7` / `transfer_object_with_proof_v7` | `keccak256(nonce \|\| object_id_tag_v7(nft_id) \|\| target)` | Vault-owned NFTs (`custody_state = WALLET`) are proven in the **same single-sign bundle** alongside coin withdrawals. |
| **Dedicated Collection Boot** | `setup_display_v2` + `royalty_rule::add` + `kiosk_lock_rule::add` + `create_collection_with_genesis` | Vault gas share / sponsor | Collapses collection setup + policy rules + Genesis Edition #1 into 1 atomic boot PTB (Move schema `v2.6`). |

---

## 5. On-Chain Object, Custody & Security Model

```mermaid
flowchart LR
    subgraph Device["User Device (Trust Boundary)"]
        PK["Passkey (WebAuthn secp256r1)"]
        ZKS["Poseidon Secret (zk_secret, salt -> w)"]
        PROVER["BN254 Groth16 Prover"]
    end

    subgraph OnChain["Sui Shared Object: IIdentityV2 (V7)"]
        IDH["identity_hash = Poseidon(w)"]
        VK["Prepared Groth16 Verification Key"]
        POL["AgentPolicy (Global & Per-Coin Caps · Allowlist)"]
        NONCE["used_nonces Table (Replay Protection)"]
        BAG["staged_balances Bag (Multi-Asset Coins)"]
        TTO["Transfer-To-Object Intake (Receiving Coins & Receiving NFTs)"]
    end

    subgraph Settlement["Atomic PTB Destinations"]
        REC["Recipients (@handle.iwallet.sui / 0x...)"]
        DBV3["DeepBook V3 BalanceManager"]
        KIOSK["Sui Kiosk + TransferPolicy"]
        PRED["Prediction Market Pool"]
        GASS["Gas Station Reimbursement"]
    end

    PK -->|"Owner Governance (set_policy_v2 · set_coin_policy_v3 · rotate_identity_hash_v6 · owner_withdraw_v2)"| POL
    ZKS --> PROVER
    PROVER -->|"Groth16 Proof + Public Inputs (identity_hash, intent_hash)"| VK
    VK -->|"Verified against"| IDH
    VK -->|"Enforces"| POL
    VK -->|"Consumes"| NONCE
    TTO -->|"stage once per PTB"| BAG
    BAG -->|"withdraw_with_proof_v2"| Settlement
    TTO -->|"withdraw/transfer_object_with_proof_v7"| KIOSK
    TTO -->|"transfer_object_with_proof_v7"| REC
```

### Cryptographic & Custody Invariants

- **Zero Server Key Custody**: `zk_secret`, `salt`, and witness `w` are generated exclusively on-device (`generateClientPoseidonIdentity`), stored encrypted in WebCrypto IndexedDB (AES-GCM) or the local Machine Vault (`~/.iwallet/zk-keys` on `127.0.0.1:4789`), and stripped from all backend memory/preference persistence.
- **Deterministic Intent Binding**:
  - **Coins**: `intent_hash = keccak256(nonce_32B || bcs::u64(amount_base) || bcs::address(recipient))` masked to BN254 scalar field.
  - **V7 Vault NFTs**: `intent_hash = keccak256(nonce_32B || bcs::u64(object_id_tag_v7(nft_id)) || bcs::address(target))`, where `object_id_tag_v7` deterministically packs the first 8 little-endian bytes of the NFT object ID.
- **Owner-Sovereign Recovery**: Passkey owners can rotate the ZK commitment (`rotate_identity_hash_v6`), update or revoke `AgentPolicy` (`set_policy_v2`, `set_coin_policy_v3`, `revoke_policy_v2`), or directly withdraw coins/NFTs (`owner_withdraw_v2`, `owner_receive_object_v7`) without backend cooperation.
- **Self-Sustaining Gas Economics**: Funded vaults reimburse gas inside the same PTB (`tryAppendVaultGasReimbursementToTx`), deferring SUI unstaging until reimbursement completes so `Receiving<Coin<SUI>>` is never double-received.

---

## 6. Dual-Tier AI Memory, Chat DAG Sync & MemWal Architecture

iWallet splits assistant memory and conversation persistence across a low-latency query tier and a user-controlled encrypted decentralized archival tier configured in **Settings → Memory**:

```mermaid
flowchart LR
    Settings["Settings -> Memory (MemWalBackupPanel + AgentMemoryPanel)"]
    MemSvc["MemoryService + ChatDagController (backend/src/memory/ & src/chat-dag/)"]
    Hot["Cloudflare D1 + Vectorize (memory-worker/: Hot Facts · 512-d Semantic Recall · FTS5 Chat Search)"]
    Sync["MemWalChatSyncService + MemWalBackupService (AES-GCM + Gzip · 30m Sweep · WAL Reserve)"]
    Walrus["MemWal / Walrus + Mysten Seal (@mysten-incubation/memwal · Per-User Account)"]

    Settings <-->|"Edit Facts / Configure Schedule & WAL Reserve"| MemSvc
    MemSvc <-->|"Sub-second Recall & Hybrid Scoring"| Hot
    MemSvc -->|"Include Assistant Memory Snapshot + Chat DAG Segments"| Sync
    Sync <-->|"Encrypted Envelopes (IWALLET_MEMWAL_BACKUP_V1)"| Walrus
```

### How Each Tier Works

1. **Hot Recall & Live Memory (`memory-worker/` — Cloudflare D1 + Vectorize):**
   - Stores active structured user facts (`agent_user_facts`), 512-d Matryoshka semantic memories (`agent_semantic_memories` + `MEMORY_VECTORS`), and FTS5 trigram + vector chat search (`chat_search_index` + `CHAT_VECTORS`) for real-time context assembly during chat and voice turns.
   - Enforces hygiene invariants: rejects secret material (`.env`, `.iwallet-key.json`, private keys) and transient balance strings so live balances are always read directly from chain.
   - Exposed in **Settings → Memory (`What Your Assistant Remembers`)** via `AgentMemoryPanel` for viewing, searching, editing, and pruning facts.
2. **Encrypted Decentralized Memory & Chat Backup via MemWal (`Settings → Memory → MemWal Cloud Backup`):**
   - **UI & Control Surface:** `frontend/app/components/MemWalBackupPanel.tsx` lets users trigger manual **Back Up Now** snapshots, choose automated **Daily / Weekly / Monthly** schedules (UTC hour), toggle **`Include Assistant Memory`**, and pre-fund WAL storage reserves.
   - **Per-User Provisioning & Cross-Device Chat DAG Sync (`backend/src/chat-dag/memwal-chat-sync.service.ts`):** Provisions an isolated `@mysten-incubation/memwal` account per user room (`namespace: iwallet-chat-dag-v1`), integrates Mysten Seal key servers on Sui, and pushes/pulls AES-GCM encrypted `ChatDagSegment` bundles (`POST /api/chat/memwal/push`, `POST /api/chat/memwal/pull`) with durable staging fallback and real-time WebSocket sync (`VaultEventsGateway`).
   - **AI Memory Archival (`backend/src/chat-dag/memwal-backup.service.ts`):** When **`Include Assistant Memory`** is enabled, snapshots persistent user facts (up to 200) and semantic memories (up to 120) — automatically stripping ephemeral 72-hour watcher alerts to conserve WAL — gzips them into an `IWALLET_MEMWAL_BACKUP_CHECKPOINT_V1` manifest, AES-GCM encrypts the payload with the room's derived payload key, and writes the envelope to Walrus via `client.remember(...)`.
   - **Pay-With-Any-Asset WAL Storage Desk (`/api/chat/memwal/backup/payment/prepare` & `/execute`):** Calculates exact WAL cost from compressed payload size (`WALRUS_WAL_PER_MB_PER_EPOCH`, `WALRUS_WRITE_FEE_WAL_PER_MB`), lets users pay from any Sui vault coin (SUI, USDC, WAL, etc.) via a single zero-gas sponsored Passkey `owner_withdraw`, converts to WAL backup credits (`1`, `7`, or `30` backup packs), and debits credits automatically during the 30-minute background scheduler sweep (`runScheduledSweep`).

---

## 7. Layer-by-Layer Component Map

| Layer | Directory / Module | Key Responsibilities |
| :--- | :--- | :--- |
| **Frontend Studio & UI** | `frontend/app/components/TransactStudio.tsx`, `ChatSearchOverlay.tsx`, `layout.tsx` | Unified chat & live voice workspace, morphing search pill, A2UI cards, receipts, and icon font shimmer skeleton. |
| **Client ZK & Auth** | `frontend/app/lib/zkClient.ts`, `localSignerClient.ts`, `googleAuth.ts` | Client-side Poseidon derivation, BN254 Groth16 WASM proving, bundle proving (`provePendingZkBundleOnDevice`), Passkey & OAuth sessions. |
| **Agent & Context Engine** | `backend/src/agent/agent.service.ts`, `context-engine.ts`, `receipts.ts` | Domain tool slicing, automatic multi-tool PTB fusion (`tryBuildAtomicPtbFromToolCalls`), deterministic confirmations, structured receipts. |
| **Multi-Agent Orchestrator** | `backend/src/orchestrator/{planner,blackboard,risk-guard,scheduler,ptb-assembler}.ts` | DAG task planning across 16 specialists, recipient pre-resolution, risk gating, cross-agent atomic PTB assembly, and dry-run validation. |
| **A2UI v1.0 Protocol** | `backend/src/a2ui/{a2ui.types,a2ui-surfaces.builder,a2ui-action.executor}.ts` | Strictly validated declarative UI surfaces (Autopilot Cockpit, Guarded TradePlanCard, NFT Collection Chooser, Marketplace Browser, Drop Card, Launch/Mint Studio) mapped deterministically to MCP tools. |
| **Federated MCP Bus** | `backend/src/mcp/{mcp.service.ts,servers/*,tools/*}` | 4 domain MCP servers (`wallet-kiosk-launch=71`, `spot-perps=24`, `yield-lp=10`, `prediction=6` = **111 tools**) with `InMemoryTransport` reads and isolated subprocess turns. |
| **AI Memory & MemWal Backup** | `backend/src/memory/`, `backend/src/chat-dag/memwal-{chat-sync,backup}.service.ts`, `memory-worker/`, `frontend/app/components/MemWalBackupPanel.tsx` | Hot D1 + 512-d Vectorize recall (`agent_user_facts`, `agent_semantic_memories`, FTS5 chat search) paired with Settings-managed `@mysten-incubation/memwal` + Mysten Seal + Walrus encrypted AI memory snapshots, Chat DAG sync, and pay-with-any-asset WAL reserves. |
| **ZK Relay & Gas Station** | `backend/src/zk/`, `backend/src/gas-station/`, `backend/src/iwallet_zk.ts` | HMAC-signed single/bundle ZK intent tokens, `/api/zk/execute-bundle`, vault mutex locking, adaptive gas estimation & vault reimbursement. |
| **NFT Studio & Compiler** | `backend/src/nft/{nft-kiosk.service,nft-template-compiler,dicebear-catalog}.ts` | Dynamic Move 2024 compilation (`v2.6`), single-PTB collection boot, Sui Kiosk + TransferPolicy royalties, V7 vault NFT custody, DiceBear art studio. |
| **Sui Move Packages** | `iwallet-protocol/`, `nft-protocol/`, `memcoin-protocol/`, `prediction-protocol/`, `seal_policy/` | On-chain ZK vault (`IIdentityV2` V7), NFT & royalty policies, bonding-curve launchpad + Cetus graduation, prediction markets, Mysten Seal policy. |

---

## 8. Deployment Topology

| Service | Runtime | Hosting / Local Port |
| :--- | :--- | :--- |
| **Frontend Web App** | Next.js 15 (App Router) + React 19 | Vercel (`frontend/` root) · Local `http://localhost:3000` |
| **Backend API, Orchestrator & MCP Bus** | NestJS + Node.js 22 / TypeScript + Sui CLI | Railway (`backend/` root) · Local `http://localhost:3001` |
| **Local Machine ZK Signer** *(optional desktop daemon)* | Local loopback HTTP signer (`~/.iwallet/zk-keys`) | Localhost only `http://127.0.0.1:4789` |
| **Primary DB & Hot AI Memory** | Cloudflare Worker + D1 + 512-d Vectorize (`memory-worker/`) | Cloudflare Workers · Local `http://127.0.0.1:8787` |
| **Decentralized AI Memory & Chat Backup** | `@mysten-incubation/memwal` + Mysten Seal + Walrus (configured in **Settings → Memory**) | Walrus / MemWal Relayer |
| **Blockchain Execution Layer** | Sui Mainnet (Move 2024) · Stellar Mainnet (Soroban V2) · Vaultless EVM & Cardano · NEAR Intents | Fullnode / Soroban / 1Click RPCs |

---

## 9. Related Architecture Specifications

- **Autonomous Trading ("Autopilot")**: See [AUTOPILOT_ARCHITECTURE.md](./AUTOPILOT_ARCHITECTURE.md) for the closed-loop `TradingSessionVault` (`autopilot-protocol/`), Mysten Seal `seal_approve_autopilot`, single-sign `autopilot_session_boot` PTB leg, CIO slow-loop / RiskDaemon fast-loop separation, and 4-milestone roadmap.
