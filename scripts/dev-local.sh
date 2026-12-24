#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
STATE_DIR="/tmp/iwallet-local"
mkdir -p "$STATE_DIR"

BACKEND_PID_FILE="$STATE_DIR/backend.pid"
FRONTEND_PID_FILE="$STATE_DIR/frontend.pid"
SIGNER_PID_FILE="$STATE_DIR/local-signer.pid"
LOCAL_DB_PID_FILE="$STATE_DIR/local-d1.pid"
BACKEND_LOG="$STATE_DIR/backend.log"
FRONTEND_LOG="$STATE_DIR/frontend.log"
SIGNER_LOG="$STATE_DIR/local-signer.log"
LOCAL_DB_LOG="$STATE_DIR/local-d1.log"

MODE="foreground"
FORCE_KILL=0
for arg in "$@"; do
  case "$arg" in
    --background|-b) MODE="background" ;;
    --stop|stop) MODE="stop" ;;
    --status|status) MODE="status" ;;
    --force|-f) FORCE_KILL=1 ;;
    --help|-h)
      cat <<'EOF'
Usage: ./scripts/dev-local.sh [option]
  (default)         Run backend (:3001) and frontend (:3000) in foreground (Ctrl+C stops both)
  --background, -b  Start managed servers in the background (reuses healthy external terminals)
  --status, status  Show local server process and HTTP health status
  --stop, stop      Stop managed local backend and frontend servers (add --force to kill external port owners)
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

kill_pid_group() {
  local pid_file="$1"
  if [[ -f "$pid_file" ]]; then
    local pid
    pid="$(cat "$pid_file" 2>/dev/null || true)"
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
      for _ in $(seq 1 15); do
        if ! kill -0 "$pid" 2>/dev/null; then
          break
        fi
        sleep 0.2
      done
      if kill -0 "$pid" 2>/dev/null; then
        kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
      fi
    fi
    rm -f "$pid_file"
  fi
}

stop_servers() {
  kill_pid_group "$FRONTEND_PID_FILE"
  kill_pid_group "$BACKEND_PID_FILE"
  kill_pid_group "$SIGNER_PID_FILE"
  kill_pid_group "$LOCAL_DB_PID_FILE"
  if [[ "${FORCE_KILL:-0}" == "1" ]] && command -v fuser >/dev/null 2>&1; then
    fuser -k -TERM 3000/tcp >/dev/null 2>&1 || true
    fuser -k -TERM 3001/tcp >/dev/null 2>&1 || true
    fuser -k -TERM 4789/tcp >/dev/null 2>&1 || true
    fuser -k -TERM 8787/tcp >/dev/null 2>&1 || true
  fi
  echo "Stopped managed local iWallet DB (:8787), backend (:3001), frontend (:3000), and local machine signer (:4789)."
}

uses_local_d1() {
  [[ -f "$ROOT_DIR/backend/.env" ]] && grep -qE '^CF_MEMORY_WORKER_URL=http://(127\.0\.0\.1|localhost):8787' "$ROOT_DIR/backend/.env"
}

local_d1_token() {
  if [[ -f "$ROOT_DIR/memory-worker/.dev.vars" ]]; then
    grep -E '^MEMORY_API_TOKEN=' "$ROOT_DIR/memory-worker/.dev.vars" | head -n1 | cut -d= -f2- | tr -d "\"'"
  else
    echo "iwallet-local-dev-token"
  fi
}

check_status() {
  local b_http f_http s_http db_http users_json signer_json
  if uses_local_d1; then
    local tok
    tok="$(local_d1_token)"
    db_http="$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $tok" http://127.0.0.1:8787/v1/health || echo 000)"
    echo "Local DB http://127.0.0.1:8787/v1/health -> HTTP $db_http (log: $LOCAL_DB_LOG)"
  fi
  b_http="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/health || echo 000)"
  f_http="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000 || echo 000)"
  s_http="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4789/health || echo 000)"
  echo "Backend  http://127.0.0.1:3001/health -> HTTP $b_http (log: $BACKEND_LOG)"
  if [[ "$b_http" == "200" ]]; then
    health_json="$(curl -sf http://127.0.0.1:3001/health || true)"
    if echo "$health_json" | grep -q '"stale":true'; then
      echo "  !! BACKEND RUNNING STALE CODE - dist/ is newer than the running process. Restart it (Ctrl+C then: pnpm --dir backend run dev)."
    fi
  fi
  echo "Frontend http://127.0.0.1:3000        -> HTTP $f_http (log: $FRONTEND_LOG)"
  echo "Signer   http://127.0.0.1:4789/health -> HTTP $s_http (log: $SIGNER_LOG)"
  if [[ "$s_http" == "200" ]]; then
    signer_json="$(curl -sf http://127.0.0.1:4789/health || true)"
    if [[ -n "$signer_json" ]]; then
      node -e "
        const d = JSON.parse(process.argv[1]);
        console.log('Machine ZK Vault:', d.vaultDir, '-> keys:', d.keyCount);
      " "$signer_json" 2>/dev/null || true
    fi
  fi
  if [[ "$b_http" == "200" ]]; then
    users_json="$(curl -sf http://127.0.0.1:3001/api/platform-users || true)"
    if [[ -n "$users_json" ]]; then
      node -e "
        const data = JSON.parse(process.argv[1]);
        const list = (data.users || []).map(u => u.handle + ' (' + u.domain + ')').join(', ');
        console.log('Verified platform users:', data.users?.length || 0, list ? '-> ' + list : '');
      " "$users_json" 2>/dev/null || echo "Platform users payload received."
    fi
  fi
  [[ "$b_http" == "200" && "$f_http" == "200" && "$s_http" == "200" ]]
}

if [[ "$MODE" == "stop" ]]; then
  stop_servers
  exit 0
fi

if [[ "$MODE" == "status" ]]; then
  check_status
  exit $?
fi

if ! command -v pnpm >/dev/null 2>&1; then
  echo "Error: pnpm is required in PATH." >&2
  exit 1
fi

if [[ ! -f "$ROOT_DIR/backend/.env" ]]; then
  echo "Warning: $ROOT_DIR/backend/.env not found. Copy backend/.env.example before relying on SuiNS/agent features." >&2
fi

if [[ ! -f "$ROOT_DIR/frontend/.env.local" ]]; then
  echo "Error: $ROOT_DIR/frontend/.env.local not found. Create it with NEXT_PUBLIC_BACKEND_URL=http://localhost:3001." >&2
  exit 1
fi

stop_servers >/dev/null 2>&1 || true

if uses_local_d1; then
  local_tok="$(local_d1_token)"
  existing_db_http="$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $local_tok" http://127.0.0.1:8787/v1/health || echo 000)"
  if [[ "$existing_db_http" == "200" ]]; then
    echo "Reusing existing healthy local D1 worker on http://127.0.0.1:8787."
  else
    echo "Starting local-disk D1 dev worker (http://127.0.0.1:8787)..."
    setsid pnpm --dir "$ROOT_DIR/memory-worker" exec wrangler dev --local --ip 127.0.0.1 --port 8787 </dev/null >"$LOCAL_DB_LOG" 2>&1 &
    echo $! > "$LOCAL_DB_PID_FILE"
    for _ in $(seq 1 30); do
      db_ready="$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $local_tok" http://127.0.0.1:8787/v1/health || echo 000)"
      [[ "$db_ready" == "200" ]] && break
      sleep 1
    done
  fi
fi

existing_b_http="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/health || echo 000)"
if [[ "$existing_b_http" == "200" ]]; then
  echo "Reusing existing healthy iWallet backend on http://localhost:3001 (external terminal)."
else
  echo "Starting local iWallet backend (http://localhost:3001)..."
  setsid pnpm --dir "$ROOT_DIR/backend" run dev </dev/null >"$BACKEND_LOG" 2>&1 &
  echo $! > "$BACKEND_PID_FILE"
fi

existing_f_http="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000 || echo 000)"
if [[ "$existing_f_http" == "200" ]]; then
  echo "Reusing existing healthy iWallet frontend on http://localhost:3000 (external terminal)."
else
  echo "Starting local iWallet frontend (http://localhost:3000)..."
  setsid pnpm --dir "$ROOT_DIR/frontend" run dev </dev/null >"$FRONTEND_LOG" 2>&1 &
  echo $! > "$FRONTEND_PID_FILE"
fi

existing_s_http="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4789/health || echo 000)"
if [[ "$existing_s_http" == "200" ]]; then
  echo "Reusing existing healthy iWallet local machine signer on http://127.0.0.1:4789 (external terminal)."
else
  echo "Starting local machine ZK signer (http://127.0.0.1:4789 -> ~/.iwallet/zk-keys/)..."
  setsid pnpm --dir "$ROOT_DIR/backend" run signer </dev/null >"$SIGNER_LOG" 2>&1 &
  echo $! > "$SIGNER_PID_FILE"
fi

if [[ "$MODE" == "foreground" ]]; then
  trap 'echo ""; stop_servers; exit 0' INT TERM EXIT
fi

echo "Waiting for local servers to become ready..."
ready=0
for _ in $(seq 1 90); do
  b_ok="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/health || echo 000)"
  f_ok="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000 || echo 000)"
  s_ok="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4789/health || echo 000)"
  if [[ "$b_ok" == "200" && "$f_ok" == "200" && "$s_ok" == "200" ]]; then
    ready=1
    break
  fi
  sleep 1
done

if [[ "$ready" -ne 1 ]]; then
  echo "Timed out waiting for local servers. Tail logs below:" >&2
  echo "=== backend ($BACKEND_LOG) ===" >&2
  tail -n 30 "$BACKEND_LOG" >&2 || true
  echo "=== frontend ($FRONTEND_LOG) ===" >&2
  tail -n 30 "$FRONTEND_LOG" >&2 || true
  echo "=== signer ($SIGNER_LOG) ===" >&2
  tail -n 30 "$SIGNER_LOG" >&2 || true
  [[ "$MODE" == "foreground" ]] && exit 1
  exit 1
fi

echo ""
check_status
echo ""
echo "Local UX test URL: http://localhost:3000"

if [[ "$MODE" == "foreground" ]]; then
  echo "Press Ctrl+C to stop both servers."
  while true; do
    sleep 2
  done
fi
