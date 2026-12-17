# Neon Tank Duel — agent notes

`HANDOVER.md` has the owner decisions and build history; this file is the current architecture. Keep it short and true.

## Rules
- **No ranking**: no Elo, tiers, leaderboards, match history. Private personal stats only.
- **$0 budget**: Vercel Hobby, Cloudflare TURN free tier, Turso free tier. Never sign up for or configure external services. Every feature needing a missing env var must degrade gracefully (the app must run with zero env vars).
- **Minimal diffs** (`ponytail` skill). One runnable check for non-trivial logic. Never use Codex. Never commit secrets or log IPs/ICE addresses.
- Work on `cloud-build`; never merge to `master` (the owner does).

## Stack
Next.js 16 app router, React 19, Tailwind 4, zustand, custom Canvas engine (no Phaser/Pixi), PeerJS (WebRTC), Turso via `@libsql/client` (route handlers only), `@vercel/analytics`.

## Engine (`src/engine`)
- `core/Game.ts`: fixed 60 Hz step + accumulator, renders every rAF. World is 1000x700, letterboxed by `resize(w,h,dpr)`. Modes: `local`, `ai`, `lan` (= online P2P). `window.__game` is exposed outside production.
- `map/MapPresets.ts` (hand-made arenas + legacy variants) and `map/MapGenerator.ts`: same `seed` + `mapVariant` give identical walls/crates/hazards/pads/lasers/spawns on both peers. `seededRandom.ts` is the shared PRNG.
- `entities/`, `systems/` (rules, entities, render), `ai/` (TankAI, A* pathfinding), `fx/` (particles, procedural WebAudio `Sfx`), `utils/Balance.ts` (all damage/speed numbers).
- `multiplayer/`: `netcodec.ts` (binary snapshots 30 Hz + guest inputs, `PROTOCOL_VERSION` byte; bump it on any wire change), `matchConfig.ts` (allowlist + clamp of synced settings, seed, series), `LANNetworkManager.ts` (game-side adapter), `lagSim.ts` (`?lag=&jitter=&loss=`, dev only).

## Online netcode (`src/lib/socket`)
Host-authoritative P2P: PeerJS public signaling + two DataChannels (`ctrl` reliable JSON, `fast` binary). `localServer.ts` (host, `rtcConfig()`), `localClient.ts` (guest), `netlog.ts` (connection log, candidate types only), `roomCode.ts`. Guest predicts its own tank and reconciles; remote entities interpolate with 100 ms delay; bullets are host-simulated. Reconnect grace 5 s. Protocol/version mismatch is rejected with a clear message.

### 2v2 (online only, 4 players)
- Star topology: up to 3 guests dial the host, which stays authoritative and simulates 4 tanks. `LocalMultiplayerServer` keeps one `Link` (ctrl + fast channels, heartbeat, rtt) per guest and a seat table by slot: 0 = host, 1..3 = guests. Teams: A = slots 0 and 1 (cyan `#00ffff` / azure), B = slots 2 and 3 (orange `#ff8800` / coral), see `Constants.TEAM_COLORS`. Friendly fire is always off; a team wins the round when both enemy tanks are dead, so scores/series/overtime/ring work on teams (`scores.p1` = team A).
- `matchConfig.teamSize` (1|2, synced in `settings`), `nicks` and `slot` ride in the ctrl `start`, which the host sends per guest with `slot` (= "you"). Host lobby has a 1v1 / 2v2 toggle; 2v2 starts only when all 3 seats have said `ready` (`server.allReady()`); a 4th guest gets ctrl `full` -> "Room full". A guest leaving during the start countdown sends `abort` to the others.
- Wire (`PROTOCOL_VERSION` 6): snapshot has a tank count byte (1..4, else rejected) and a `slot|team` byte per tank; bullet/mine owner is 2 bits. One snapshot is encoded and `withAck()` patches each guest's own input ack. Input messages are unchanged; the host keys the stream by link slot (`Game.guests[slot]`).
- Leaving: per-guest 5 s reconnect grace (`ready` resume carries `slot`); a guest that leaves for good is announced with ctrl `gone`, its tank stays dead and the match goes on. Host leaving, or the last guest leaving, ends the match with a message. Pause/away flags of any guest pause everyone (host aggregates in `LANNetworkManager.peerState`). Rematch needs the host and every guest; if a seat emptied there is no rematch.
- Maps: `chooseSpawns` also returns `p1b`/`p2b` (partner spawns, point-mirrored). HUD shows 4 compact bars (`getHud().t4`), nicknames are drawn over tanks (RenderSystem). Public rooms and Quick Match pass `mode: '2v2'` / `max_players: 4`.
- Test hooks: `window.__game.getMyTank()` is the tank this screen drives (`p2` still means the 1v1 guest's tank); `getTank(slot)`.

## API routes (`src/app/api`, Vercel serverless)
`turn` (Cloudflare short-lived ICE servers), `config` (which features are available), `rooms` + `rooms/[code]` (public room list/heartbeat/delete), `quickmatch` (atomic claim), `errors` (rate-limited client error log), `me` (nickname + private stats), `auth/[action]` (optional Google sign-in). DB helper `src/lib/db.ts` (Turso, creates tables lazily); client wrappers in `src/lib/api.ts`. Without Turso, `/api/config` reports it off and the UI hides Public Rooms and Quick Match; without TURN keys, STUN only; without auth vars, no sign-in button.

## Env vars (Vercel, Production + Preview; all server-only)
| Var | Purpose | If missing |
|---|---|---|
| `CF_TURN_KEY_ID`, `CF_TURN_API_TOKEN` | Cloudflare Realtime TURN | STUN only |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | Turso DB | no Public Rooms / Quick Match / stats |
| `AUTH_SECRET`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET` | Google sign-in | no sign-in button |
Analytics needs none.

## UI
`src/app/page.tsx` holds the menu flow, HUD wiring and game-over; `components/menus` (HomeMenu, LANLobby, OptionsMenu), `components/mobile` (touch controls), `LearnIntro` (learn-as-you-play), `Toasts`. State: `store/` (zustand: game, settings). Test hooks: `localStorage` `ntd.introDone` / `ntd.controlsSeen`; room code element `data-testid="room-code"`; `?join=CODE`.

## Verify (after every change set)
```
npx tsc --noEmit
npx tsx scripts/check-netcodec.ts   # netcodec OK
npx tsx scripts/check-api.ts        # api OK
npm run build
npm start &   # or npm run dev
CHROMIUM_PATH=/opt/pw-browsers/chromium node scripts/p2p-smoke.mjs   # p2p smoke OK (needs public PeerJS cloud)
node scripts/perf-check.mjs         # fps / p95 frame time, Practice vs AI
```
CI (`.github/workflows/ci.yml`) runs the same; the smoke step is non-blocking.

## Perf rules
No per-frame allocations in the hot loop (update/render/interpolate/collisions); static walls/grid are pre-rendered to an offscreen canvas; glow comes from cached sprites, not per-entity `shadowBlur`.
