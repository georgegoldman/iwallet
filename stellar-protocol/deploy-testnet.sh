#!/usr/bin/env bash
set -euo pipefail

# Deploy iWallet Stellar BN254 Groth16 ZK Vault WASM + Deterministic Factory to Stellar Testnet.
# All runtime configuration is written to backend/.env & frontend/.env.local (both gitignored).

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
NETWORK="${STELLAR_DEPLOY_NETWORK:-testnet}"
IDENTITY_NAME="${STELLAR_DEPLOY_IDENTITY:-iwallet-testnet-relayer}"

cd "${SCRIPT_DIR}"

echo "[1/5] Building optimized Soroban WASM contracts..."
stellar contract build

VAULT_WASM="${SCRIPT_DIR}/target/wasm32v1-none/release/iwallet_stellar_vault.wasm"
FACTORY_WASM="${SCRIPT_DIR}/target/wasm32v1-none/release/iwallet_stellar_factory.wasm"

if [[ ! -f "${VAULT_WASM}" || ! -f "${FACTORY_WASM}" ]]; then
  echo "ERROR: Expected built WASM artifacts missing." >&2
  exit 1
fi

echo "[2/5] Ensuring Stellar ${NETWORK} deployer/relayer identity (${IDENTITY_NAME})..."
if ! stellar keys address "${IDENTITY_NAME}" >/dev/null 2>&1; then
  stellar keys generate "${IDENTITY_NAME}" --network "${NETWORK}" --fund
fi
RELAYER_PUBLIC="$(stellar keys address "${IDENTITY_NAME}")"
echo "  Relayer Public Address: ${RELAYER_PUBLIC}"

if [[ "${NETWORK}" == "testnet" ]]; then
  echo "  Ensuring Friendbot funding on Testnet..."
  curl -fsS "https://friendbot.stellar.org?addr=${RELAYER_PUBLIC}" >/dev/null 2>&1 || true
fi

echo "[3/5] Uploading IWalletStellarVault WASM to Stellar ${NETWORK}..."
VAULT_WASM_HASH="$(stellar contract upload \
  --wasm "${VAULT_WASM}" \
  --source-account "${IDENTITY_NAME}" \
  --network "${NETWORK}" | tail -n 1 | tr -d '[:space:]')"
echo "  Uploaded Vault WASM Hash: ${VAULT_WASM_HASH}"

echo "[4/5] Deploying IWalletStellarFactory contract to Stellar ${NETWORK}..."
FACTORY_CONTRACT_ID="$(stellar contract deploy \
  --wasm "${FACTORY_WASM}" \
  --source-account "${IDENTITY_NAME}" \
  --network "${NETWORK}" \
  -- \
  --admin "${RELAYER_PUBLIC}" \
  --vault_wasm_hash "${VAULT_WASM_HASH}" | tail -n 1 | tr -d '[:space:]')"
echo "  Deployed Factory Contract ID: ${FACTORY_CONTRACT_ID}"

echo "[5/5] Verifying Factory on-chain state..."
ONCHAIN_HASH="$(stellar contract invoke \
  --id "${FACTORY_CONTRACT_ID}" \
  --source-account "${IDENTITY_NAME}" \
  --network "${NETWORK}" \
  -- \
  get_vault_wasm_hash | tail -n 1 | tr -d '\"[:space:]')"
echo "  Verified On-Chain Vault WASM Hash: ${ONCHAIN_HASH}"

if [[ "${ONCHAIN_HASH}" != "${VAULT_WASM_HASH}" ]]; then
  echo "ERROR: On-chain WASM hash mismatch!" >&2
  exit 1
fi

echo ""
echo "=== Stellar ${NETWORK} Deployment Complete ==="
echo "FACTORY_CONTRACT_ID=${FACTORY_CONTRACT_ID}"
echo "VAULT_WASM_HASH=${VAULT_WASM_HASH}"
echo "RELAYER_PUBLIC=${RELAYER_PUBLIC}"
echo "Explorer: https://stellar.expert/explorer/${NETWORK}/contract/${FACTORY_CONTRACT_ID}"
