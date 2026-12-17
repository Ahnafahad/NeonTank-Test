# Handover prompt — Neon Tank Duel (paste this into the cloud session)

You are continuing work on **Neon Tank Duel** (this repo). Read this file, then `docs/AUDIT.md` and `docs/ROADMAP_100.md`, before doing anything.

## Goal (from the owner)
A fully functional, **real-time**, browser tank duel. Simple, clear UI ("buttons on point"), neon theme, fastest possible real-time gameplay, stable features over flashy ones. **Budget is $0/month** — free tiers only ("if it costs more than $5, I'm out"). No tilt/motion controls.

## Hard rules
- $0 hosting: Vercel Hobby + free tiers only (Cloudflare TURN free, Supabase free). Ask before signing up for or configuring any external service.
- Do not commit secrets (`.env.local`, `.vercel/` are gitignored — keep it that way).
- Commit/push only when the owner asks. Branch first if on `master`.
- Never use Codex. (Locally the owner routed work to "Hydrogen" = AGY model `gemini-4-hydrogen-*` and Hermes; those tools are **not** available in the cloud — do the work directly or with Claude subagents.)
- Never log or store IPs, ICE candidate addresses, locations or network details (netlog only records candidate *types*).
- Keep diffs minimal (project uses the `ponytail` skill: simplest working change, leave one runnable check).

## Current state (master @ c9af154 + this commit)
- **Engine**: custom Canvas, fixed 60 Hz step with accumulator (`src/engine/core/Game.ts`), renders each rAF, world 1000×700 letterboxed via `resize(displayW, displayH, dpr)`. `setCanvas()` handles React remounting the canvas on mobile.
- **Online (P2P, $0)**: PeerJS public signaling + WebRTC DataChannels. Host is authoritative.
  - `src/lib/socket/localServer.ts` (host, `rtcConfig()`, `PEER_PREFIX='neontank-'`), `localClient.ts` (guest), `netlog.ts` (connection log ring buffer, shown in lobby with Copy button).
  - Channels: `ctrl` reliable JSON (start/seed/matchConfig/rematch), `fast` unreliable raw binary.
  - `src/engine/multiplayer/netcodec.ts` binary snapshots (30 Hz) + redundant inputs (last 4, u16 seq).
  - Guest predicts own tank, reconciles (ack + replay, decaying `renderOffset`), remote entities interpolated 100 ms. Bullets host-simulated, no rewind.
  - Deterministic map from mulberry32 seed (`src/engine/utils/seededRandom.ts`); gameplay settings sent in `start` (`matchConfig.ts`).
  - Lag harness: `?lag=120&jitter=20&loss=3`.
  - TURN optional via `NEXT_PUBLIC_TURN_URL`, `NEXT_PUBLIC_TURN_USERNAME`, `NEXT_PUBLIC_TURN_CREDENTIAL` (not set yet).
- **UI**: menu = PLAY VS AI / LOCAL 2 PLAYERS / ONLINE / OPTIONS. Online = HOST / JOIN. Mobile = left joystick + right FIRE, responsive canvas.
- **Legacy, unused**: `server.ts`, `socket-entry.ts`, `src/lib/socket/server.ts`, `src/app/api/*`. Root `CLAUDE.md` still describes the old Socket.IO/Render design — it is stale; trust this file.

## Known open problem (top priority)
Laptop + phone, **both on Wi-Fi with VPN**, never connect (guest stuck on "Connecting to host…"). Cause: STUN-only; VPN blocks/obscures direct UDP paths. Fix = TURN relay (roadmap #1, #2, #4). Plan:
1. Owner creates a Cloudflare Realtime TURN key (free). Store `CLOUDFLARE_TURN_KEY_ID` / `CLOUDFLARE_TURN_API_TOKEN` as Vercel env vars (server-only, not `NEXT_PUBLIC_`).
2. Add `src/app/api/turn/route.ts` that POSTs to Cloudflare's generate-ice-servers endpoint with a short TTL and returns `iceServers`.
3. `rtcConfig()` becomes async: fetch `/api/turn`, fall back to STUN-only on failure. Include `turns:...:443?transport=tcp`.
4. Verify with the connection log: `ice.selected` should show `relay` when VPN is on.

Also: Vercel previews are behind Vercel SSO (Deployment Protection). Phones must be signed in, or the owner disables protection / uses production (`master` deploys there if Git integration is on — confirm).

## How to run / verify
```bash
npm install
npx tsc --noEmit                 # must be 0 errors
npx tsx scripts/check-netcodec.ts   # prints "netcodec OK"
npm run build
npm run dev                       # http://localhost:3000
node scripts/p2p-smoke.mjs        # needs dev server + playwright; prints "p2p smoke OK"
```
Two-device test: Host on laptop → Join on phone with the code; open **Connection log → Copy log** on failure.

## Skills shipped in this repo (`.claude/skills/`, `.claude/agents/`)
- `router` — gamedev router (custom Canvas engine here; no Phaser/Pixi/three).
- `multiplayer-networking` + agent `network-engineer` — netcode patterns, NAT traversal, reconciliation.
- `web-game-playtest` — Playwright playtesting of browser games.
- `game-detail-bar`, `game-asset-pipeline` — game-feel/polish checklist and asset pipeline.
- `frontend-visual-qa`, `webapp-testing` — rendered UI audits and browser testing.
- `ponytail` — minimal-diff coding discipline (owner's default).

## What to do next
1. Read `docs/ROADMAP_100.md`; the owner marks Y/N per item. **Only build approved items.** If none are marked yet, ask the owner to mark them (suggested first batch is at the bottom of that file).
2. Fix P0/P1 items in `docs/AUDIT.md` that are not product decisions.
3. After each change: tsc, netcodec, build, p2p smoke. Report results plainly.
