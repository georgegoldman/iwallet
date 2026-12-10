# iWallet Autopilot — Autonomous Trading Architecture

> **Closed-loop, non-custodial 24/7 autonomous trading on Sui** built directly on top of iWallet's V7 `IIdentityV2` vault, Atomic PTB Assembler, Federated MCP Bus, and Mysten Seal.

---

## 1. Two Foundational Design Laws

1. **Strict Separation of Probabilistic AI from Deterministic Hot Execution**
   - **Slow Loop (30–60 min — LLM CIO)**: `CioAllocatorService` reads deterministic indicators (`EMA_20`, `EMA_50`, `RSI_14`, `ATR%`, DEX volume delta, stablecoin netflows, lending APRs) from `OrchestratorBlackboard`, classifies market regime (`TREND_UP`, `RANGING`, `HIGH_VOL_DEFENSIVE`), and emits a Zod-validated `CIOAllocationPlan`. Confidence `< 0.70` deterministically forces `100% SafeHarborYieldCartridge`.
   - **Fast Loop (< 400 ms — Pure TypeScript Watchdog)**: `RiskDaemonService` consumes Pyth Hermes SSE price streams and Sui gRPC event subscriptions, executing trailing high-water stops, hard stops, stagnation time-stops, solvency rescues, and 24h drawdown circuit breakers with zero LLM latency.
2. **Closed-Loop Non-Custodial Session Vault (`autopilot_protocol::trading_session`)**
   - Bridges offline 24/7 execution with iWallet's Zero-Server-Key-Custody invariant: the user signs **1 on-device Groth16 proof** (`autopilot_session_boot` PTB leg) moving a ring-fenced allocation from `IIdentityV2` into a shared `TradingSessionVault` object.
   - **Zero Arbitrary External Transfers**: Move bytecode physically restricts external coin exits exclusively back to `vault.parent_identity_address` (`IIdentityV2` via Sui Transfer-To-Object `Receiving<Coin<T>>`). Even under full backend compromise, zero MIST can leave to an external address.
   - **Zero-Ability Hot Potato (`FlashTradeReceipt<InCoin, OutCoin>`)**: Every DEX/yield swap borrows `Coin<InCoin>` + a non-droppable receipt and MUST settle `>= min_amount_out` of whitelisted `OutCoin` back into `TradingSessionVault` in the same PTB, or the Sui VM aborts the entire transaction.
   - **Mysten Seal Gating (`seal_approve_autopilot`)**: Seal key servers dry-run session prefix, keeper address, `STATUS_ACTIVE`, and `sui::clock::Clock <= expires_at_ms` before releasing ephemeral keeper key shares.
   - **Owner-Sovereign Kill Switch (`owner_recall_session<T>`)**: Passkey owner can permanently close the session and sweep 100% of funds back to `IIdentityV2` without backend cooperation.

---

## 2. End-to-End Autopilot Control Loop

```mermaid
flowchart TB
    subgraph Client["Client (TransactStudio + Device Prover)"]
        BOOT["Single-Sign Boot (1 Groth16 Proof -> autopilot_session_boot)"]
        COCKPIT["A2UI AutopilotCockpitSurface (Regime · P&L · Pause to Yield · Recall to Vault)"]
    end

    subgraph Slow["Slow Loop (30–60m — Probabilistic AI CIO)"]
        FEAT["FeatureEngineService (Pyth Hermes + Sui gRPC/GraphQL Indicators)"]
        CIO["CioAllocatorService (Regime Classification · Confidence >= 0.70 Gate)"]
        CART["Strategy Cartridges (SafeHarborYield · SpotMomentum · RangeGridDCA · DeepBookMargin)"]
    end

    subgraph Fast["Fast Loop (<400ms — Deterministic Risk Watchdog)"]
        RISK["RiskDaemonService (Trailing HWM · Hard Stop · Stagnation · 24h Drawdown · LP Drain)"]
        QUEUE["ExecutionQueue (VaultMutex keyed on sessionVaultId · gRPC SimulateTransaction · GasStation)"]
    end

    subgraph OnChain["Sui Move 2024 Closed-Loop Boundary"]
        IDV2["IIdentityV2 V7 (Parent Vault · Receiving<Coin<T>>)"]
        TSV["TradingSessionVault (autopilot_protocol::trading_session · FlashTradeReceipt Hot Potato)"]
        SEAL["Mysten Seal Policy (seal_approve_autopilot · Active & Unexpired Clock Check)"]
        VENUES["Sui Venues (Cetus Aggregator · DeepBook V3 TradeCap · Suilend · Scallop · Aftermath)"]
    end

    BOOT -->|"1 Atomic PTB (withdraw_with_proof_v2 + create_and_fund_session)"| TSV
    IDV2 -->|"Ring-fenced capital"| TSV
    TSV -->|"unwind_all_to_identity / owner_recall_session (TTO ONLY)"| IDV2

    FEAT --> CIO
    CIO --> CART
    CART --> QUEUE
    RISK --> QUEUE
    QUEUE -->|"Dry-run Seal check"| SEAL
    QUEUE -->|"take_for_strategy -> Venue -> settle_strategy_output"| TSV
    TSV <-->|"Same-PTB Hot Potato"| VENUES
    QUEUE -->|"SSE AUTOPILOT_CALL_OFF_CONFIRMED / REBALANCE"| COCKPIT
```

---

## 3. Milestone Implementation Status

| Milestone | Scope | Artifacts & Status |
| :--- | :--- | :--- |
| **Milestone 1** | Closed-Loop Move Vault, Seal Policy, `autopilot_session_boot` PTB Leg, Supabase Schema | **Implemented & Tested**: `autopilot-protocol/sources/trading_session.move` (7/7 Move tests), `seal_policy/sources/zk_vault.move` (`seal_approve_autopilot`), `ptb-assembler.ts` + `atomic-ptb.tool.ts` (`autopilot_session_boot`), `backend/supabase/migrations/20261207_autopilot_sessions.sql` |
| **Milestone 2** | Market Sensor, CIO Allocator, Safe Harbor Yield & Positive Micro-Margin Scanner in `PAPER_TRADE=true` Shadow Mode | **Implemented & Tested**: `backend/src/autopilot/feature-engine.service.ts`, `cio-allocator.service.ts`, `safe-harbor-yield.service.ts`, `autopilot.store.ts`, `autopilot.service.ts`, `backend/src/mcp/tools/autopilot.tool.ts` |
| **Milestone 3** | Deterministic `RiskDaemonService` (Profit-Lock Trailing Stops, Hard Stops, Stagnation, 24h Drawdown Breaker) + `AutopilotCockpit` A2UI & Live Refresh | **Implemented & Tested**: `backend/src/autopilot/risk-daemon.service.ts`, `autopilot.controller.ts` (read-only), `a2ui-surfaces.builder.ts` (`iwallet:AutopilotCockpit`), `a2ui-action.executor.ts`, `frontend/app/components/a2ui/iWalletCatalog.tsx` |
| **Milestone 4** | DeepBook V3 `BalanceManager` + `TradeCap` Maker Grid & Capped Margin (`risk_ratio >= 1.28`) | Planned (`RangeGridDcaCartridge`, `DeepBookMarginCartridge`) |
