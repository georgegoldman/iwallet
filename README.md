# IWallet Architecture: Trustless ZK Agentic Authorization
**Architect:** George-Goldman

> **New from Dec 11, 2026 (Superteam Earn x CoinGecko Long Tail Hackathon, AI Agents Track):**
> Added a cleanly isolated **Solana Rail** (`solana-protocol/`, `backend/src/solana/`, `backend/src/mcp/servers/solana-coingecko.mcp-server.ts`, `frontend/app/components/SolanaRailPanel.tsx`) integrated directly into the existing iWallet Studio chat, Market Drawer (`Solana · CG`), and Settings (`Balances & Limits`) alongside Sui. Features a live Solana Devnet BN254 Groth16 ZK Spend-Policy Vault PDA (`DQjPrzkoJbRr1PWsyRNVHkiGZ7VJYfUnaRNpCt2HLmSP`, `groth16-solana 0.3.1`), deterministic CoinGecko Analyst Pro Risk & Price-Sanity Guard, Solana Actions/Blinks vault funding, and a standalone MCP server (`pnpm --dir backend run mcp:solana`). Zero entanglement with the Sui rail. See [solana-protocol/README.md](./solana-protocol/README.md) for full setup, CoinGecko API usage, live Solana Devnet proof transactions, and verification commands.

## Executive Summary
IWallet is a trustless, zero-knowledge authorization layer built on the Sui network. It enables autonomous AI agents to execute high-frequency decentralized finance (DeFi) operations on behalf of users without ever taking custody of user funds or requiring human-in-the-loop transaction signing. By combining Groth16 zero-knowledge proofs over the BN254 curve, Trusted Execution Environments (TEEs), and Sui's Programmable Transaction Blocks (PTBs), IWallet achieves true cryptographic sovereignty.

---

## Architecture Flow

```mermaid
flowchart LR
  User["Browser Studio (Next.js + WebAuthn Passkey)"]
  Api["NestJS Backend + 5-Domain Federated MCP Bus"]
  Cg["CoinGecko Guard & Official MCP"]
  Sui["Sui Rail: Move ZK Vault, Sponsored PTBs, Guard & MultiSig"]
  Sol["Solana Rail: Groth16 ZK Vault, Pinocchio PTB Router & Squads V4"]

  User <-->|"JWT / Passkey / WS"| Api
  Api <-->|"Spot, Pools, Risk & Price Guard"| Cg
  Api -->|"0-Gas Sponsored PTBs + Groth16 Proofs"| Sui
  Api -->|"0-Gas Relayer + Atomic PTB V1/V0+ALT"| Sol
```

*(Dual-chain non-custodial architecture: client-side WebAuthn Passkey & BN254 Groth16 genesis, isolated per-user MCP execution, deterministic CoinGecko risk/price guardrails, and live Sui Move + Solana Pinocchio PTB execution rails.)*

---

## 1. The Threat Model & Non-Custodial Genesis
Traditional "Web3 AI Agents" fall into the Custodial Trap: the backend server generates the agent's private keys, fundamentally creating a bank where users must trust the developers not to steal their funds. 

IWallet solves this by enforcing **Client-Side Genesis**:
1. The secret witness ($w$) is generated locally in the user's browser.
2. The browser computes the identity hash using a ZK-friendly function: $IdentityHash = Poseidon(w)$.
3. The user submits a transaction to Sui, permanently locking the $IdentityHash$ inside an `IIdentity` Shared Object.
4. Only after the blockchain vault is locked does the client delegate $w$ to the agent via an encrypted tunnel.

Because the user generated the initial witness, they maintain ultimate sovereignty. If the agent infrastructure goes offline, the user can generate their own ZK proofs locally to recover their funds.

## 2. The Secure Execution Enclave (TEE)
While the smart contract acts as the vault, the off-chain agent acts as the authorized proxy. To protect $w$ from host-level extraction (e.g., a compromised VPS or malicious cloud provider), the IWallet agent daemon is designed to run inside a Trusted Execution Environment (TEE), such as AWS Nitro Enclaves or Intel SGX. 

The TEE serves as a cryptographic black box. It holds $w$ in encrypted memory, observes market conditions, and calculates the Groth16 proofs locally. The TEE never leaks $w$ to the internet; it only broadcasts mathematically sound, computationally unforgeable proofs.

## 3. Cryptographic Intent Binding & Scalar Field Safety
To prevent a malicious actor from intercepting a valid ZK proof and altering the trade parameters (e.g., changing the recipient address), IWallet utilizes strict **On-Chain Intent Binding**.

The execution parameters (`nonce`, `amount`, `recipient`) are serialized and hashed to create an `intent_hash`, which is passed into the ZK circuit as a public input. The Move smart contract independently recalculates this hash during the transaction and asserts equality, guaranteeing the proof was generated specifically for the requested execution.

### Overcoming the BN254 Overflow
A critical architectural challenge in integrating Keccak256 with Groth16 is scalar field overflow. The BN254 curve operates on a 254-bit prime field ($r$). Because Keccak outputs 256 bits, roughly 14% of legitimate intent hashes will exceed $r$, causing the on-chain verifier to fatally abort.

**The Solution:** Rather than implementing prohibitively expensive BigNum modulo arithmetic in the Move Virtual Machine, IWallet applies a highly optimized bitmask. Both the off-chain TypeScript daemon and the on-chain Move contract apply a bitwise `AND` operation (`0x1F`) to the most significant byte of the intent hash. This truncates the top bits, strictly bounding the hash below the scalar field limit while maintaining 253 bits of collision resistance. Furthermore, the Move contract reverses the resulting byte array to Little-Endian (LE) to perfectly synchronize with Sui's underlying Arkworks cryptography backend.

## 4. Gas Abstraction and PTB Composability
IWallet eliminates the need for ephemeral wallets to hold network gas. By utilizing Sui's Programmable Transaction Blocks (PTBs) and Sponsored Transactions, the architecture achieves a frictionless agentic UX.

1. **The Sponsor:** A designated Gas Station signs the PTB to cover all network fees.
2. **The Atomic Trade:** Within a single PTB, the agent calls `withdraw_with_proof` to extract funds from the `IIdentity` shared object, routes those funds directly into a DEX (e.g., Cetus or Bluefin) for a swap, and routes the output asset back into the `IIdentity` bag storage via `receive_coin`. 

Because the `IIdentity` is a Shared Object rather than an Address-Owned Object, it acts as a universally composable, dumb vault that authenticates via pure mathematics rather than traditional Ed25519 signatures.