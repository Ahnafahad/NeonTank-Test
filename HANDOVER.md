# HANDOVER — Neon Tank Duel (cloud session brief)

Read this whole file first, then `docs/AUDIT.md` and `docs/ROADMAP_100.md`. The root `CLAUDE.md` is **stale** (it describes an old Socket.IO/Render design). Where they disagree, this file wins.

## Goal (owner)
A fully functional, **real-time**, browser tank duel in the existing neon style:
- simple, clear UI with buttons that do exactly what they say
- the fastest possible real-time feel
- stable, complete features over flashy ones

**Budget is $0/month**: Vercel Hobby, Cloudflare TURN free tier and **Turso** free tier, nothing else.

## Owner decisions (final; don't re-ask)
- **Approved:** 84 of the 100 items in `docs/ROADMAP_100.md`, marked `[x]` under Y.
- **Rejected:** 21, 22, 23, 24, 25, 26, 28, 29, 38, 75, 76, 77, 78, 79, 80, 82.
- **No ranking of any kind:** no Elo, tiers, leaderboards, rating reports or match history. Don't sneak them back in.
- **Tutorial (79) is replaced by learn-as-you-play** (spec below).
- **Database = Turso** (libSQL). It is touched only from Vercel API routes; there is no DB access from the client. Every "Supabase" mention elsewhere is replaced by Turso.
- **No motion/tilt controls.**
- **Rule for anything unclear:** if the owner didn't reject it and it isn't ranking, it is approved. Build it without asking.
  - 19 and 20 are approved:
    - **19:** a device-bound anonymous id (UUID in `localStorage`) plus nickname.
    - **20:** optional Google sign-in via Auth.js. It links the anonymous id so nickname and personal stats follow the player across devices.
  - **Personal stats** (games played, wins, kills; private, shown only to that player, no leaderboard) are fine. They are not ranking.

## Hard rules
- $0 only. Never sign up for, or configure, external services yourself. The owner creates accounts and sets env vars.
- **Every feature that needs a missing env var must degrade gracefully.** No TURN key → STUN only. No Turso → hide Public Rooms and Quick Match and show only Play a Friend.
- Never commit secrets. `.env.local` and `.vercel/` are gitignored. Server-only secrets never get the `NEXT_PUBLIC_` prefix.
- Never log or store IPs, ICE candidate addresses, locations or network details. `netlog` records candidate *types* only.
- Never use Codex.
- Keep diffs minimal (`ponytail` skill): the simplest change that works, plus one runnable check for any non-trivial logic.
- Git: work on branch `cloud-build`, commit after each phase, and push the branch. **Do not merge to `master`.** The owner merges.

## Current architecture (master)
- **Engine:** custom Canvas in `src/engine`, no Phaser or Pixi.
  - `Game.ts` runs a fixed 60 Hz step with an accumulator and renders every rAF.
  - The 1000×700 world is letterboxed via `resize(w, h, dpr)`.
  - `setCanvas()` survives React remounting the canvas.
- **Online (P2P, $0):** PeerJS public signaling plus WebRTC DataChannels. The host is authoritative.
  - Host: `src/lib/socket/localServer.ts` (also `rtcConfig()` and `PEER_PREFIX`).
  - Guest: `src/lib/socket/localClient.ts`.
  - Connection log: `src/lib/socket/netlog.ts`, shown in the lobby with a Copy button.
  - Channels: `ctrl` is reliable JSON; `fast` is raw binary, meant to be unreliable. PeerJS 1.5.5 doesn't set `maxRetransmits`, so `fast` still retransmits (AUDIT §2).
  - `src/engine/multiplayer/netcodec.ts`: 30 Hz snapshots, plus the guest's redundant inputs (last 4, u16 seq).
  - Guest predicts and reconciles; remote entities use 100 ms interpolation; bullets are host-simulated.
  - Seeded map: `src/engine/utils/seededRandom.ts`. Settings sync: `src/engine/multiplayer/matchConfig.ts`.
- **Lag harness:** `?lag=120&jitter=20&loss=3`. Make it dev-only (AUDIT §7).
- **UI:** everything is inline in `src/app/page.tsx` (menu, HUD, game over) plus `src/components/menus/LANLobby.tsx` and `src/components/mobile/MobileControls.tsx`. Many other components are orphaned (AUDIT §6).
- **Legacy, unused, delete per item 96:** `server.ts`, `socket-entry.ts`, `src/lib/socket/{server,events,index}.ts`, `src/app/api/*`, `src/stores/`, `NetworkManager.ts`, and the `mode==='online'` branches in `Game.ts`.

## Env vars (owner sets them in Vercel, for both Production and Preview)
| Var | For | Server-only |
|-----|-----|-------------|
| `CF_TURN_KEY_ID`, `CF_TURN_API_TOKEN` | Cloudflare Realtime TURN credentials (item 1) | yes |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | Turso DB | yes |
| `AUTH_SECRET`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET` | Optional Google sign-in (item 20). The Google OAuth client is free. | yes |

At the end of your run, print the exact list of env vars the owner still needs to set.

## Build order

### Phase 1 — Connect reliably and fix what's broken
- **Items:** 1–11, and the "Fix first" table plus all P0s in `docs/AUDIT.md`.
- **TURN:**
  - Add `src/app/api/turn/route.ts`. It POSTs to Cloudflare's `generate-ice-servers` endpoint with a TTL of about 3600 s and sets `Cache-Control: no-store`. Check the endpoint against Cloudflare's current docs.
  - Make `rtcConfig()` async: fetch `/api/turn` with a 3 s timeout and merge in Google STUN. On failure, fall back to STUN only.
  - Include a `turns:…:443?transport=tcp` server.
- **Guest connect:**
  - Open both channels after `peer.open`.
  - Fail fast on a close before connect, and on ICE `failed`.
  - Every failure gets a clear reason and a Retry button.
- **Robustness:** reconnect within a 5 s grace period, pause with an overlay, a protocol version byte, ping and Direct/Relay badges, a room code from `crypto.getRandomValues`, wake lock, `visibilitychange` handling.
- **Bugs and performance:**
  - Use the real bullet damage.
  - Stop the 60 Hz React re-render: the HUD updates only when values change.
  - Reset scores between matches.
  - Validate the codec and `matchConfig` input.
  - Remove the `settingsStore` effect dependency.
- **Verify:** the netlog shows `ice.selected relay` when the TURN env vars are set.

### Phase 2 — Game feel and gameplay
- **Items:** 31–37, 39–55, and 56–72 (includes 71: `mapVariant` must actually work, by wiring in the existing `src/engine/map/MapGenerator.ts` with the match seed).
- **Sound:** procedural WebAudio (53), with no paid or licensed assets.
- **Effects:** respect the "Reduce effects" toggle (55).
- **Netcode:** everything visual is derived locally on each client from snapshot events. Don't bloat the codec; add event bits or flags only where needed (e.g. hit, pickup, weapon type).

### Phase 3 — UI/UX and onboarding
- **Items:** 16, 17, 18, 27, 30, 83–95.
- **Main menu (83):** Quick Match · Play a Friend · Practice vs AI · Local 2P · Options. Hide Quick Match if Turso isn't configured.
- **Learn-as-you-play (replaces 79):**
  - Runs only before the player's **first** Practice vs AI game. Flag it in `localStorage`; add a "Replay intro" link in Options.
  - The real match starts immediately against an EASY AI that stays passive until the steps are done, with a hard cap of 30 s total.
  - One tiny neon prompt at a time, each anchored near the player's tank. Each step auto-advances on the action itself:
    1. **Move.** Shows "WASD" or "Drag the left stick" depending on the device.
    2. **Shoot.** "SPACE" / "Tap FIRE".
    3. **Charge.** "Hold to charge a stronger shot". Skip this step if charging is disabled.
    4. **Power-up.** Spawn one power-up near the player: "Grab it".
  - Then show "Go!": the AI switches to normal behaviour and the match continues.
  - A small "Skip" button is always visible.
  - No separate screen, no text walls, no modal.

### Phase 4 — Public rooms and Quick Match (Turso)
- **Items:** 12, 13, 14, 15, 19, 20, 99.
- **Client:** `@libsql/client`, used in Vercel route handlers only.
- **Tables:**
  - `rooms(code TEXT PRIMARY KEY, host_name TEXT, is_public INT, players INT, max_players INT, mode TEXT, map TEXT, created_at INT, last_seen INT)`
  - `errors(id INTEGER PRIMARY KEY, at INT, kind TEXT, ua TEXT, detail TEXT)`. `detail` holds netlog stages and types only, with no addresses.
  - `players(id TEXT PRIMARY KEY, google_sub TEXT UNIQUE, nickname TEXT, games INT, wins INT, kills INT, updated_at INT)`. Private personal stats, never listed publicly.
- **Routes:**
  - `POST /api/rooms`: host upsert plus heartbeat every 10 s.
  - `GET /api/rooms`: public rooms with `last_seen > now - 30 s` and players below max.
  - `DELETE /api/rooms/[code]`.
  - `POST /api/quickmatch`: an atomic claim (`UPDATE rooms SET players=players+1 WHERE code=(SELECT … LIMIT 1) AND players<max_players RETURNING code`). If nothing is claimed, the client hosts a public room and waits.
  - `POST /api/errors`: rate-limited.
  - `GET/POST /api/me`: read and update your own nickname and stats.
- **Sign-in (20):** Auth.js (`next-auth`) with the Google provider. If the auth env vars are missing, hide the sign-in button.
- **Polling:** only while the room list or Quick Match screen is open, every 3 s. Stay well inside Turso's free limits.
- **Validation:** check every body. Cap the lengths: `host_name` at most 16 characters, `detail` at most 8 KB.

### Phase 5 — Content, 2v2 and ops
- **Items:** 73, 74, 81 (2v2), 96, 97, 98, 100.
- **2v2 (81):**
  - Star topology: every guest connects to the host. The host stays authoritative.
  - The tank count is variable in the codec, with team colours.
  - `matchConfig` gets `teamSize`.
  - Quick Match and public rooms carry `mode` and `max_players`.
  - Extend `scripts/p2p-smoke.mjs` to cover 4 pages.
- **Item 96:** also rewrite the root `CLAUDE.md` so it describes the real architecture.
- **Item 97:** GitHub Actions runs `tsc`, the netcodec check, the build and the P2P smoke test.

## How to verify (after every phase)
```bash
npm install
npx tsc --noEmit                    # 0 errors
npx tsx scripts/check-netcodec.ts   # "netcodec OK"
npm run build
npx playwright install chromium     # once
npm run dev &                       # http://localhost:3000
node scripts/p2p-smoke.mjs          # "p2p smoke OK"
```
Use the `web-game-playtest` and `frontend-visual-qa` skills for screenshot checks: a desktop at 1280×800, plus phone landscape 844×390 and portrait 390×844. Report the results plainly, including failures.

## Skills in this repo
- `.claude/skills/`:
  - `router`
  - `multiplayer-networking`
  - `web-game-playtest`
  - `game-detail-bar` (use it for Phase 2)
  - `game-asset-pipeline`
  - `frontend-visual-qa`
  - `webapp-testing`
  - `ponytail`
- `.claude/agents/network-engineer.md`

## Owner to-do (tell them at the end of your run)
1. Create a Cloudflare Realtime TURN key, then set `CF_TURN_KEY_ID` and `CF_TURN_API_TOKEN` in Vercel.
2. Create a Turso database and token, then set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` in Vercel.
3. Optionally create a Google OAuth client (free), then set `AUTH_SECRET`, `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET` in Vercel.
4. Optionally turn off Vercel Deployment Protection for previews, so phones can open preview links without a Vercel login.
5. Review the `cloud-build` branch and merge it to `master`.
