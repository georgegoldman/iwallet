# Repository Engineering Rules

## Local-First UX Verification Before Upstream Push

Never push commits upstream (`git push`) until the full stack has been built, booted locally, and verified:

1. **Run both servers locally first**
   - Use `./scripts/dev-local.sh` (or `./scripts/dev-local.sh --background`) to start:
     - Backend on `http://localhost:3001` (`pnpm --dir backend run dev`)
     - Frontend on `http://localhost:3000` (`pnpm --dir frontend run dev`, pointed at `http://localhost:3001` via `frontend/.env.local`)
2. **Verify API, tests, and builds locally**
   - `cd backend && npx tsx --test src/suins_match.spec.ts`
   - `cd backend && pnpm run typecheck && pnpm run build`
   - `cd frontend && pnpm run build`
   - `./scripts/dev-local.sh --status` (`GET http://127.0.0.1:3001/health`, `GET http://127.0.0.1:3001/api/platform-users`, and `http://127.0.0.1:3000`)
3. **Wait for manual browser UX verification**
   - Ensure the user has had the chance to test the interactive UX locally at `http://localhost:3000` before running `git push` to `origin`.
   - Do not modify Railway (`backend/`) or Vercel (`frontend/`) monorepo root auto-detection with a root `package.json`.
