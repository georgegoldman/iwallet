#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SO_PATH="$SCRIPT_DIR/target/deploy/iwallet_sol_vault.so"

if [ ! -f "$SO_PATH" ]; then
  echo "Building iwallet_sol_vault.so..."
  (cd "$SCRIPT_DIR" && cargo build-sbf)
fi

solana config set --url https://api.devnet.solana.com >/dev/null
ADDR="$(solana address)"
echo "Deployer / Gas Station Relayer: $ADDR"
solana balance

echo "Deploying $SO_PATH to Solana Devnet..."
DEPLOY_OUT="$(solana program deploy "$SO_PATH" --commitment confirmed)"
echo "$DEPLOY_OUT"

PROGRAM_ID="$(echo "$DEPLOY_OUT" | awk '/Program Id:/ {print $3}')"
if [ -n "$PROGRAM_ID" ]; then
  echo ""
  echo "Deployed Program ID: $PROGRAM_ID"
  echo "Solana Explorer:     https://explorer.solana.com/address/$PROGRAM_ID?cluster=devnet"
  echo "Add to backend/.env: SOLANA_VAULT_PROGRAM_ID=$PROGRAM_ID"
fi
