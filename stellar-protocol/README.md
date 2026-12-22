# iWallet Stellar Protocol (`stellar-protocol/`)

Isolated, non-custodial **BN254 Groth16 ZK Spend-Policy Vault** & deterministic **Vault Factory** smart contracts on **Stellar Soroban** (Protocol 25+ native BN254 pairing host functions).

## Architecture

- **`contracts/vault` (`IWalletStellarVault`, ~16.8 KB WASM):**
  - Verifies browser-generated `snarkjs` BN254 Groth16 proofs (`iwallet.circom`, 2 public inputs `[identity_hash, intent_hash]`) natively on-chain via `env.crypto().bn254().pairing_check(...)` (`g1_mul`, `g1_add`, `g1_is_on_curve`, `Neg`).
  - Uses domain-separated identity witness `w_stellar = Poseidon(master_secret, STELLAR_CHAIN_DOMAIN)` (`domain = 3`, completely isolated from Sui `1` and Solana `2`).
  - Domain-separated intent hash: `keccak256("IWALLET_STELLAR_V1" || vault.to_xdr() || token.to_xdr() || nonce_32 || amount_i128_le || recipient.to_xdr())` masked with `out[0] &= 0x1F` (`< BN254_R`).
  - Unified SAC / SEP-41 token engine supporting **Native XLM SAC**, **Stellar USDC SAC**, and any custom SEP-41 Soroban token with independent per-tx caps, rolling 24-hour daily caps, persistent single-use nonce replay protection, global emergency pause kill-switch, and owner-sovereign recovery (`owner_withdraw`, functional even while paused).
- **`contracts/factory` (`IWalletStellarFactory`, ~3.9 KB WASM):**
  - Deterministically deploys one isolated, immutable `IWalletStellarVault` contract (`C...`) per user from `salt = sha256(owner.to_xdr())`, gated by `owner.require_auth()` to prevent front-running.
  - Zero funds are ever pooled across users; each user receives a unique `C...` deposit address predictable before deployment.

## Live Stellar Testnet Verification (Protocol 30)

- **Factory Contract ID:** [`CBL5QJMYFBJPMGY5N3EO5QTGGFLA77XO7JJ4RMPOWON7YDY6X5Q2R6GQ`](https://stellar.expert/explorer/testnet/contract/CBL5QJMYFBJPMGY5N3EO5QTGGFLA77XO7JJ4RMPOWON7YDY6X5Q2R6GQ)
- **Vault WASM Hash:** `cc54c4425707686bc6d56738580cc8791e7ccfaadbab5ca1a4a4fde2742c4bd1`
- **Verified E2E Transactions:**
  - Vault Deployment (0-Gas Fee-Bump): [`c5e06775...`](https://stellar.expert/explorer/testnet/tx/c5e067757027a44c5ad268ada7b7aa2744a376badb7b1a4404ee8c7b7eb1525b)
  - On-Chain BN254 Groth16 Withdrawal (`1.5 XLM`, zero owner signature): [`55a6fe58...`](https://stellar.expert/explorer/testnet/tx/55a6fe58add65dbad646df88ea8ae244b6c57ccf7adeb397661e6094e3c9730e)
  - Pause Kill-Switch (0-Gas Fee-Bump): [`6c5bb082...`](https://stellar.expert/explorer/testnet/tx/6c5bb082f8c2bb21335ccbea8d37cd4d72327630dbf8443a5781231824d9b278)
  - Owner-Sovereign Recovery While Paused (`2 XLM`, 0-Gas Fee-Bump): [`87cd7a6a...`](https://stellar.expert/explorer/testnet/tx/87cd7a6a27b0d730f64da57bd2ed98cbe8acf52933b896898c2b9a583c792617)

## Build, Test & Deploy

All RPC URLs, SAC IDs, passphrases, factory contract IDs, and relayer keys are configured strictly via `backend/.env` and `frontend/.env.local` (see `.env.example` files).

```bash
cd stellar-protocol
cargo test
stellar contract build
./deploy-testnet.sh

# Live Testnet E2E verification (BN254 Groth16 proof + Fee-Bump + Replay Rejection + Owner Recovery)
cd ../backend && npx tsx scripts/e2e-stellar-testnet.ts
```
