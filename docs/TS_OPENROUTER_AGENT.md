# iWallet — The Engine for Agentic Commerce on Sui

**iWallet** solves the single biggest bottleneck in crypto AI today: **secure, high-frequency, autonomous execution**.

Instead of giving an LLM raw private keys or forcing it to wait seconds for every on-chain block confirmation, iWallet connects AI brains (OpenRouter / GPT / Gemini) to the **Sui blockchain** through the **Model Context Protocol (MCP)**. Your AI agent acts as the strategist; **iWallet acts as the Hands and the Vault**.

---

## Executive Pitch (For Co-Founders, Marketing & Investors)

### The Problem
Right now, if an AI agent wants to launch a token, buy a coin, or trade on a DEX, it faces two fatal flaws:
1. **Key Custody & Hallucination Risk**: Developers give AI agents direct access to raw private keys or unconstrained wallets. One prompt injection or hallucination can drain the entire treasury.
2. **Blockchain Latency**: Blockchains are too slow for real-time AI inference. If an AI wants to execute 10,000 micro-trades based on real-time social sentiment, waiting seconds per block and paying gas on every tick is impossible.

### The Solution: Three Pillars of Agentic Commerce

```mermaid
flowchart LR
    subgraph Brain["🧠 AI Brain (OpenRouter LLM)"]
        Agent["NestJS app (src/main.ts)"]
    end

    subgraph Hands["🛠️ Pillar 1: Headless Launchpad (MCP)"]
        MCP["src/mcp_server.ts / src/index.ts"]
        Compiler["Dynamic Move Compiler"]
    end

    subgraph Sui["⛓️ Sui Blockchain (Move Smart Contracts)"]
        Tunnel["⚡ Pillar 2: High-Frequency Tunnel\n(agent_tunnel.move)"]
        Policy["🛡️ Pillar 3A: Risk Guardrails\n(agent_policy.move)"]
        Grad["🔒 Pillar 3B: Anti-Rug DEX Graduation\n(cetus_graduation.move)"]
    end

    Agent <-->|"MCP Stdio Tool Calls"| MCP
    MCP -->|"Compiles Bytecode"| Compiler
    MCP -->|"PTB Execution"| Tunnel
    MCP -->|"Enforces Exposure Cap"| Policy
    MCP -->|"Locks Liquidity in Cetus"| Grad
```

---

### 1. The Headless Launchpad (The Tools)
* **Files**: [`index.ts`](./backend/src/index.ts), [`mcp_server.ts`](./backend/src/mcp_server.ts), [`move_templates/`](./move_templates)
* **How it works**: An AI agent simply issues a natural-language tool call like *"Launch a meme coin called $PEPE."* Behind the scenes, `compileDynamicToken` and `launchAndTunnel` inject the token metadata into Move templates, compile bytecode in milliseconds, publish the package to Sui, and immediately burn both the `UpgradeCap` and `TreasuryCap` to `@0x0` so the supply can never be inflated.

### 2. The High-Frequency Tunnel (The Speed)
* **File**: [`memcoin-protocol/sources/agent_tunnel.move`](./memcoin-protocol/sources/agent_tunnel.move)
* **How it works**: Rather than executing every micro-trade on-chain, `open_tunnel` locks initial SUI funding and the entire token supply inside a generic `BondingCurveTunnel<T>` state channel. The AI can execute **10,000+ trades per second off-chain with zero gas fees**. When trading finishes, `close_tunnel` unpacks the shared object by value, settles the final balances on-chain, and reclaims the Sui storage rebate.

### 3. The Un-Ruggable Guardrails (The Safety)
* **Files**: [`memcoin-protocol/sources/agent_policy.move`](./memcoin-protocol/sources/agent_policy.move), [`memcoin-protocol/sources/cetus_graduation.move`](./memcoin-protocol/sources/cetus_graduation.move)
* **How it works**:
  * **Mathematical Spending Caps (`AgentPolicy`)**: `create_risk_policy` and `validate_agent_trade` enforce a strict `max_sui_exposure` limit at the Move VM level. Even if the AI hallucinates, any trade exceeding the human-defined cap aborts on-chain (`EExceedsRiskLimit`).
  * **Zero-Custody DEX Graduation (`GraduationVault<T>`)**: When a token graduates to **Cetus CLMM**, `initiate_graduation` spawns the pool and traps the SUI and token reserves inside an on-chain `GraduationVault<T>`—the agent never touches the raw coins. In Step B, `execute_graduation` injects the liquidity into Cetus using its flash-receipt pattern (`add_liquidity_fix_coin` → `repay_add_liquidity`) and **permanently freezes the Cetus `Position` NFT** (`transfer::public_freeze_object`), making liquidity 100% un-ruggable.

---

## MCP Tools Available to the AI Agent

| Pillar | MCP Tool Name | Description |
| :--- | :--- | :--- |
| **1. Headless Launchpad** | `compile_dynamic_token` | Dynamically compiles a Move coin template into base64 bytecode. |
| **1 & 2. Launch + Tunnel** | `launch_and_tunnel` | Publishes the coin, burns `UpgradeCap` & `TreasuryCap`, and opens a `BondingCurveTunnel`. |
| **2. High-Frequency Tunnel** | `close_tunnel` | Settles the `BondingCurveTunnel` on-chain and claims the storage rebate. |
| **3. Guardrails** | `create_risk_policy` | Mints an on-chain `AgentPolicy` capping the agent's maximum SUI exposure. |
| **3. Guardrails** | `validate_agent_trade` | Verifies a trade against `AgentPolicy` before execution. |
| **3. Cetus Graduation** | `initiate_graduation` | Creates the Cetus CLMM pool and traps reserves in `GraduationVault<T>`. |
| **3. Cetus Graduation** | `execute_graduation` | Injects `GraduationVault<T>` reserves into Cetus and permanently freezes the LP Position NFT. |

---

## Quick Start

### 1. Build & Publish the Move Contracts
```bash
cd move
sui move build
sui client publish
```

### 2. Run the Autonomous MCP Agent
```bash
cd ..
pnpm dev   # NestJS (nest start --watch); `pnpm build && pnpm start:prod` for production
```
