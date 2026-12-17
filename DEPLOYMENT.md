# Deploying Neon Tank Duel

Peer-to-peer game on Vercel Hobby (Next.js). Gameplay needs no backend; optional features use Vercel API routes.

1. Import the repo into Vercel (Next.js preset) and deploy. Zero env vars still works (STUN only, Play a Friend / Practice / Local 2P).
2. Optional env vars (Production + Preview), see `CLAUDE.md`:
   - `CF_TURN_KEY_ID`, `CF_TURN_API_TOKEN`: Cloudflare Realtime TURN, for strict NATs.
   - `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`: Turso; enables Public Rooms, Quick Match, private stats.
   - `AUTH_SECRET`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`: optional Google sign-in.
3. Vercel Web Analytics: enable it in the project dashboard (free); no env var.

Local: `npm run dev`. Checks: `npx tsc --noEmit`, `npx tsx scripts/check-netcodec.ts`, `npx tsx scripts/check-api.ts`, `node scripts/p2p-smoke.mjs`, `node scripts/perf-check.mjs`. Lag test: `?lag=120&jitter=20&loss=3` (dev builds).
