#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"

echo "🔨 Building iWallet Solana PTB Router (Pinocchio SBF)..."
cargo build-sbf --manifest-path "$ROOT_DIR/router/Cargo.toml"

SO_PATH="$ROOT_DIR/router/target/deploy/iwallet_sol_ptb_router.so"
if [ ! -f "$SO_PATH" ]; then
  echo "❌ Expected SBF binary not found at $SO_PATH"
  exit 1
fi

echo "✅ Built SBF binary: $SO_PATH ($(wc -c < "$SO_PATH") bytes)"
echo "🚀 Deploying to Solana Devnet..."
solana program deploy "$SO_PATH" --url devnet
