#!/usr/bin/env bash
set -euo pipefail

# Deploy hardened immutable iWallet Stellar V2 BN254 Groth16 ZK Vault WASM + Factory.
# Usage:
#   Testnet: ./deploy-testnet.sh
#   Mainnet: STELLAR_DEPLOY_NETWORK=mainnet STELLAR_DEPLOY_IDENTITY=iwallet-mainnet-relayer ./deploy-testnet.sh

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NETWORK="${STELLAR_DEPLOY_NETWORK:-testnet}"
IDENTITY_NAME="${STELLAR_DEPLOY_IDENTITY:-iwallet-${NETWORK}-relayer}"

if [[ "${NETWORK}" == "mainnet" ]]; then
  NATIVE_SAC_DEFAULT="CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA"
else
  NATIVE_SAC_DEFAULT="CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"
fi
NATIVE_SAC="${STELLAR_NATIVE_SAC_ID:-${NATIVE_SAC_DEFAULT}}"

cd "${SCRIPT_DIR}"

echo "[1/5] Running Rust security test suite & building optimized Soroban WASM contracts..."
cargo test
stellar contract build

VAULT_WASM="${SCRIPT_DIR}/target/wasm32v1-none/release/iwallet_stellar_vault.wasm"
FACTORY_WASM="${SCRIPT_DIR}/target/wasm32v1-none/release/iwallet_stellar_factory.wasm"

if [[ ! -f "${VAULT_WASM}" || ! -f "${FACTORY_WASM}" ]]; then
  echo "ERROR: Expected built WASM artifacts missing." >&2
  exit 1
fi

echo "[2/5] Checking Stellar ${NETWORK} deployer identity (${IDENTITY_NAME})..."
if ! stellar keys address "${IDENTITY_NAME}" >/dev/null 2>&1; then
  if [[ "${NETWORK}" == "mainnet" ]]; then
    echo "ERROR: Mainnet identity '${IDENTITY_NAME}' not found. Import your funded Mainnet keypair first." >&2
    exit 1
  fi
  stellar keys generate "${IDENTITY_NAME}" --network "${NETWORK}" --fund
fi
RELAYER_PUBLIC="$(stellar keys address "${IDENTITY_NAME}")"
echo "  Deployer Public Address: ${RELAYER_PUBLIC}"
echo "  Pinned Native XLM SAC:   ${NATIVE_SAC}"

if [[ "${NETWORK}" == "testnet" ]]; then
  echo "  Ensuring Friendbot funding on Testnet..."
  curl -fsS "https://friendbot.stellar.org?addr=${RELAYER_PUBLIC}" >/dev/null 2>&1 || true
fi

echo "[3/5] Uploading IWalletStellarVault V2 WASM to Stellar ${NETWORK}..."
VAULT_WASM_HASH="$(stellar contract upload \
  --wasm "${VAULT_WASM}" \
  --source-account "${IDENTITY_NAME}" \
  --network "${NETWORK}" | tail -n 1 | tr -d '[:space:]')"
echo "  Uploaded Vault WASM Hash: ${VAULT_WASM_HASH}"

echo "[4/5] Deploying immutable IWalletStellarFactory V2 contract to Stellar ${NETWORK}..."
FACTORY_CONTRACT_ID="$(stellar contract deploy \
  --wasm "${FACTORY_WASM}" \
  --source-account "${IDENTITY_NAME}" \
  --network "${NETWORK}" \
  -- \
  --vault_wasm_hash "${VAULT_WASM_HASH}" \
  --native_token "${NATIVE_SAC}" | tail -n 1 | tr -d '[:space:]')"
echo "  Deployed Immutable Factory Contract ID: ${FACTORY_CONTRACT_ID}"

echo "[5/5] Verifying immutable Factory on-chain state..."
ONCHAIN_HASH="$(stellar contract invoke \
  --id "${FACTORY_CONTRACT_ID}" \
  --source-account "${IDENTITY_NAME}" \
  --network "${NETWORK}" \
  -- \
  get_vault_wasm_hash | tail -n 1 | tr -d '\"[:space:]')"
ONCHAIN_NATIVE="$(stellar contract invoke \
  --id "${FACTORY_CONTRACT_ID}" \
  --source-account "${IDENTITY_NAME}" \
  --network "${NETWORK}" \
  -- \
  get_native_token | tail -n 1 | tr -d '\"[:space:]')"
echo "  Verified On-Chain Vault WASM Hash: ${ONCHAIN_HASH}"
echo "  Verified On-Chain Native XLM SAC:  ${ONCHAIN_NATIVE}"

if [[ "${ONCHAIN_HASH}" != "${VAULT_WASM_HASH}" || "${ONCHAIN_NATIVE}" != "${NATIVE_SAC}" ]]; then
  echo "ERROR: On-chain immutable Factory state mismatch!" >&2
  exit 1
fi

echo ""
echo "=== Stellar ${NETWORK} V2 Deployment Complete ==="
echo "FACTORY_CONTRACT_ID=${FACTORY_CONTRACT_ID}"
echo "VAULT_WASM_HASH=${VAULT_WASM_HASH}"
echo "NATIVE_SAC_ID=${NATIVE_SAC}"
echo "RELAYER_PUBLIC=${RELAYER_PUBLIC}"
echo "Explorer: https://stellar.expert/explorer/${NETWORK}/contract/${FACTORY_CONTRACT_ID}"
