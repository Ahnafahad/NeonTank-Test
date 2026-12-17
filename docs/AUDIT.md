# Neon Tank Duel — deep audit (2026-12-18, master @ c9af154)

Sources:
- Hydrogen (`gemini-4-hydrogen-high`): full-repo read-only audit.
- Claude `network-engineer` agent: netcode audit.
- Claude: spot-checked the top claims (confirmed: hit damage hardcoded, settings-store effect dependency, starter page metadata).

Paths are relative to the repo root. **P0** = broken or crashes, **P1** = clearly hurts players, **P2** = polish.

## Fix first (top 12)

| # | Pri | Where | Problem | Fix |
|---|-----|-------|---------|-----|
| 1 | P0 | `src/lib/socket/localServer.ts:21-35` | No TURN server, so VPN, strict NAT and mobile-data peers never connect; guest hangs for 30 s | Cloudflare TURN via `/api/turn`, including `turns:…:443?transport=tcp` (see HANDOVER.md) |
| 2 | P0 | `src/lib/socket/localClient.ts:68-160` | `fast` opens only after `ctrl` (two ICE runs in series); a close before connect → `lost()` returns early, `fail()` never called → hang | Open both channels at once after `peer.open`; `if (!settled) fail()` in the close handlers; fail fast about 8 s after ICE `failed` |
| 3 | P0 | `src/engine/core/Game.ts:1539`, `src/engine/entities/Tank.ts:376` | `tank.hit()` ignores `b.damage`; every bullet does 10 damage (charge, shotgun and laser are pointless) | `tank.hit(false, b.damage)` |
| 4 | P0 | (none) | No protocol version check; an old tab against a new deploy decodes garbage silently | Version byte in the binary header plus `ver` in ctrl `ready`/`start`; "Reload to update" message |
| 5 | P0 | `src/app/page.tsx:79-98` | `pollGameStats` sets React state on every rAF frame, re-rendering the whole page at 60–120 Hz | Update the HUD only when values change; memoized HUD child |
| 6 | P0 | `src/app/page.tsx:214-230`, `src/store/useGameStore.ts:122` | Game Over scores pile up across matches (`resetScores` never called) and don't match the HUD | Reset when leaving or starting a match; keep one source of truth |
| 7 | P0 | `src/store/useSettingsStore.ts` + legacy `src/stores/useSettingsStore.ts` | Both persist to the same localStorage key with different schemas | Delete `src/stores/`; whitelist keys in `merge` |
| 8 | P1 | `src/app/page.tsx:183` | `settingsStore` in effect deps → a settings change mid-game cancels the stats loop and the HUD freezes | Use `useSettingsStore.getState()` inside the effect |
| 9 | P1 | `src/components/menus/OptionsMenu.tsx` | Around 20 settings do nothing (sounds, shake, trails, weather, damage numbers, colorblind, map variant, score limit…) | Wire the few that matter; hide the rest |
| 10 | P1 | `src/hooks/useLANMultiplayer.ts:147` | Guest marks itself ready before the host's `start` arrives; a late `start` → `cfg === null` → match aborts | Mark the guest ready only after `start` is received |
| 11 | P1 | `src/lib/socket/localServer.ts:240` | 6-digit codes on the public PeerJS cloud are guessable; a stranger can take the single slot | Use `crypto.getRandomValues` with a longer code, or a secret token in the invite link |
| 12 | P1 | `src/engine/multiplayer/netcodec.ts` | No length, count or NaN checks; overflowing the 16 KB scratch buffer throws inside the host loop | Clamp counts, check byte length, reject NaN, try/catch around send |

## 1. Bugs and crash risks
- [P0] `localServer.ts:284-294` — A PeerJS error after `open` only rejects an already-settled promise. A signaling drop is invisible, and the lobby shows a dead code. Fix: a persistent error handler that surfaces it as `onSignalLost`.
- [P1] `localServer.ts:295` / `localClient.ts:147` — `peer.reconnect()` has no backoff or cap. Fix: retry with backoff, capped, then report the error.
- [P1] `localServer.ts:322` — A half-open `ctrl` blocks a retrying guest for 30 s. Fix: let the same peer id replace it, or shorten the timer to about 12 s.
- [P1] `Game.ts:1282` — `gameSpeed` only affects sudden death; tanks ignore it, and the guest's clock drifts. Fix: scale the number of ticks, or remove the setting.
- [P1] `Tank.ts:129-151` — Radiation uses `Math.random`, bypasses the shield path, and a simultaneous death goes to P2. Fix: route radiation through `hit(true)` and handle ties explicitly.
- [P1] `Game.ts:518-537`, `netcodec.ts` — Only a `rapid` bit is sent: LASER shows as SHOTGUN on the guest, and bullet type is guessed from speed. Fix: encode the weapon and bullet type (2 bits each).
- [P1] `Game.ts:462-478` vs `InputManager.ts:69` — Deadzone 0.5 vs 0.3 → host and guest disagree on small stick tilts. Fix: one shared constant.
- [P1] `Tank.ts:246-254` — Tank-vs-tank blocking rejects every move under 35 px, and recoil can push tanks inside that range → they wedge together permanently. Fix: only reject moves that reduce the distance.
- [P1] `Game.ts:1417` — The AI snaps its angle instantly, and arrow/Enter keys leak into the AI tank. Fix: rotate with `rotationSpeed`; ignore keyboard input for the AI.
- [P1] `InputManager.ts:38-52` — Keyboard listeners are never removed, and there is no `blur` reset (keys stay stuck after alt-tab). Fix: keep references, remove them in `destroy()`, clear keys on blur.
- [P1] `PathFinding.ts:116` — Start or goal inside an obstacle → empty path → the AI drives into the wall; the AI also uses `Date.now()`. Fix: snap to the nearest walkable cell; drive the AI from sim time.
- [P1] `Game.ts:1697` (verify) — `reset()` doesn't re-seed the RNG → maps can diverge on rematch if `reset()` is used instead of a new `Game`. Fix: re-seed in `reset()`. Also reset `guestLast`, `guestRecvSeq` and `guestAckSeq`.
- [P2] `Bullet.ts:74-123` — Fast bullets can tunnel through thin walls. Fix: swept segment-vs-box collision.

## 2. Netcode quality
- [P1] PeerJS 1.5.5 `reliable:false` only sets `ordered:false` (no `maxRetransmits`). The fast channel still retransmits → snapshot bursts. Fix: create the channel on the raw `RTCPeerConnection` with `maxRetransmits: 0`.
- [P1] `Game.ts:583` — Snapshots are timestamped by arrival time, not host tick, so jitter clumps them and the opponent's tank teleports. Fix: timestamp from `tick × 16.67 ms` with a smoothed clock offset.
- [P1] `Game.ts:563-570` — The guest sees damage or death about 100 ms before the bullet visibly arrives. Fix: delay hit effects by the interpolation delay.
- [P1] `Game.ts:540` — Prediction collides against the interpolated (stale) opponent → rubber-banding when close. Fix: use the latest snapshot position, or skip tank-vs-tank in prediction.
- [P1] `Game.ts:463` — An input queue of 6 can add about 100 ms of latency on high-Hz guests. Fix: cap at 2–3; consume 2 inputs per tick when it backs up.
- [P1] Guest's own shots appear after RTT/2 + 133 ms. Fix: local cosmetic muzzle flash or bullet immediately, reconciled by id.
- [P2] `Game.ts:469` — The host repeats the guest's last input forever (a frozen guest keeps firing for up to 10 s). Fix: zero the input after about 12 empty ticks.
- [P2] Codec: tank `vx`/`vy` are always 0 (8 wasted bytes); crates are sent in full every snapshot. Fix: send only changed crates.
- [P2] `LANNetworkManager.ts:69` — Decode errors are swallowed silently. Fix: count them in the netlog.
- OK: seq wraparound, ack unwrap and the 20-entry snapshot buffer are correct.

## 3. Mobile and robustness
- [P1] No `visibilitychange`/`pagehide`/wake-lock handling. When the phone sleeps, the host repeats the last input for 10 s, and iOS kills the RTC connection. Fix: send an `away` ctrl message, pause, and use Screen Wake Lock.
- [P1] No reconnect. A Wi-Fi blip ends the match. Fix: redial for 10 s while the host keeps the state.
- [P1] `useLANMultiplayer.ts:345` — "Connection lost." with no cause or retry. Fix: give the reason and a Retry button.
- [P1] `useResponsiveCanvas.ts:175` — `useIsMobile` misses iPad (desktop UA at ≥1024 px). Fix: `matchMedia('(pointer: coarse)')`.
- [P1] `page.tsx:538` — The mobile fire button gets hardcoded reload and charge state of 0 → it animates a charge even when reloading or when charging is disabled.

## 4. UI / UX
- [P1] HUD: the health bar assumes 100 max health; there is no ammo, weapon or power-up timer; no Pause button (`pause()` is unreachable); Leave has no confirmation.
- [P1] `app/layout.tsx:16` — Title is "Create Next App", so tabs and invite-link previews look broken. Fix: a real title, description and OG tags.
- [P1] `LANLobby.tsx:333-355` — The code input is hidden with `opacity-0` and the digit boxes have no focus indicator.
- [P1] Menu control hints always show keyboard controls (even on phones); charge shot and power-ups are never explained; rematch doesn't say "both must accept".
- [P2] `globals.css:96` — `button:focus { outline: none }` removes focus rings globally; collapsible sections lack `aria-expanded`.
- [P2] `LANLobby.tsx:192` — The `prompt()` fallback marks "copied" even when cancelled; latency is shown only to the guest.
- [P2] `page.tsx:384` — The error notice sits at the bottom, without `role="status"`.

## 5. Performance
- [P1] `shadowBlur` is set on every wall, hazard, power-up, tank, bullet and trail segment every frame. This is the biggest mobile fill-rate cost. Fix: pre-render static walls, hazards and grid to an offscreen canvas; cache glow sprites.
- [P1] The AI rebuilds the nav grid at 60 Hz; A* uses `sort()` and string keys. Fix: rebuild the grid only when a crate breaks; use a min-heap with numeric keys.
- [P1] Hot-path allocations: `[...walls, ...crates]` in tank, bullet and aim code; a new `Map`/`Set`/array per frame in `interpolateWorld`. Fix: pass the arrays separately; reuse scratch containers.
- [P1] DPR 2 on phones means 4× the pixels, with unbounded particles. Fix: cap DPR at 1.5 on mobile; pool and cap particles.
- [P2] `page.tsx:552` — The inline canvas ref runs on every render. Fix: `useCallback`.

## 6. Dead code and stale docs
- [P1] `CLAUDE.md` / `claude.md` (same file; Windows is case-insensitive) and `IMPLEMENTATION_PLAN.md` describe the old Socket.IO + Render design. **Trust `HANDOVER.md`.**
- [P1] Orphaned: `src/stores/useSettingsStore.ts`, `src/engine/map/MapGenerator.ts` + `MapPresets.ts` (never called, which is why `mapVariant` is ignored), `src/components/GameCanvas.tsx`, `src/components/hud/*`, `menus/{MainMenu,ModeSelector,GameOverScreen,MatchmakingScreen}.tsx`, `ui/{Button,Modal}.tsx`, `useMultiplayerStore`, `useMultiplayer`, `NetworkManager.ts`, and the `mode === 'online'` branches in `Game.ts`.
- [P2] Unused backend: `server.ts`, `socket-entry.ts`, `src/lib/socket/{server,events,index}.ts`, `src/app/api/*`. Unused deps: `socket.io`, `socket.io-client`, `@socket.io/redis-adapter`, `howler`, `uuid` (verify before removing).
- [P2] Scratch files: `/test` route, `Game.ts.backup`, `SpatialGrid.ts`, `replace-console-log.mjs`, `test-*.mjs`, `test-game-render.png`.

## 7. Security / abuse
- [P1] `NEXT_PUBLIC_TURN_*` would ship static TURN credentials in the JS bundle. Fix: short-lived credentials from `/api/turn` (roadmap #1).
- [P1] Ctrl JSON is trusted without validation; `cfg.settings` is spread straight into the game settings (a malicious host can set `gameSpeed: 100` or add prototype keys). Fix: allowlist plus min/max clamping in `matchConfig.ts`.
- [P2] `/api/matchmaking/join` is live, unauthenticated, and writes to an unbounded in-memory Map. Fix: delete it.
- [P2] `?lag=&loss=` works in production, so a crafted invite link can sabotage a guest. Fix: allow it only in dev builds, or show a badge.

## 8. Game design
- [P1] Charge, shotgun and laser are meaningless while all damage is 10 (see #3); rebalance after fixing.
- [P1] Aim is locked to the movement direction (no strafing). Consider a twin-stick or strafe option (roadmap #62).
- [P1] Almost no feedback: silent, no shake, no damage numbers, a shield block looks like a hit, power-ups vanish silently (roadmap C).
- [P1] Death jumps straight to Game Over and the explosion is never seen; there are no rounds, so `drawRoundWinnerOverlay()` is unused. Fix: a 1.2 s slow-mo before the results screen; restore best-of rounds.
- [P1] Power-ups show as tiny 2-letter codes with no legend or timer; ammo pips show even when ammo is off.
- [P2] Fixed spawn points and one map; sudden death starts at 60 s with no warning.
