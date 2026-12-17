# Neon Tank Duel — 100-item roadmap (approve / reject)

**DECIDED 2026-12-18 by owner** — `[x]` in Y = approved, in N = rejected. No ranking/rating features at all (21–26 out). Anything not rejected and not ranking = approved. Item 79 (tutorial) is replaced by a short learn-as-you-play intro before the first AI game. Database = **Turso** (replaces every "Supabase" below).
All items keep the neon theme and stay at **$0/month** (free tiers only). Effort: S = < 2 h, M = half-day–1 day, L = multi-day.

Free services this list assumes (only where an item says so):
- **Cloudflare Realtime TURN** — relay for VPN / strict-NAT players (free tier, credentials minted by a Vercel function).
- **Turso free** (libSQL/SQLite) — public room list, quick-match queue, error log. Accessed only from Vercel API routes; clients poll.
- **Vercel Hobby** — hosting + tiny API routes (already used).

---

## A. Connection & reliability (fixes the "phone won't connect" class of bugs)

| # | Item | Why | Free via | Effort | Y | N |
|---|------|-----|----------|--------|---|---|
| 1 | Cloudflare TURN relay via `/api/turn` (short-lived creds) | Connects through VPNs, CGNAT, mobile data | Cloudflare + Vercel fn | M | [x] | [ ] |
| 2 | TURN over TLS :443 fallback in ICE servers | Gets through VPNs/firewalls that only allow HTTPS | Cloudflare | S | [x] | [ ] |
| 3 | Pre-join "network check" (STUN/TURN reachability, shows Direct / Relay / Blocked) | Tells players *why* before they wait | – | S | [x] | [ ] |
| 4 | Join timeout with clear reason + Retry button (no endless "Connecting…") | Biggest current UX failure | – | S | [x] | [ ] |
| 5 | Auto-reconnect on brief drop (5 s grace, game pauses) | Phones switching Wi-Fi/backgrounding | – | M | [x] | [ ] |
| 6 | Pause + "Opponent reconnecting…" overlay | Instead of silent freeze | – | S | [x] | [ ] |
| 7 | Protocol version check in handshake | Old tab vs new deploy = clear error, not desync | – | S | [x] | [ ] |
| 8 | Ping / packet-loss / Direct-vs-Relay badge in HUD | Players know if lag is network | – | S | [x] | [ ] |
| 9 | Handle PeerJS signaling drop (auto `peer.reconnect()`) | Public signaling server hiccups | – | S | [x] | [ ] |
| 10 | Room-code collision retry (regenerate on `unavailable-id`) | Rare but fatal host failure | – | S | [x] | [ ] |
| 11 | Wake-lock + visibility handling on mobile host | Host screen sleep kills the match | Screen Wake Lock API | S | [x] | [ ] |
| 12 | Send "connection log" to a free error sink on failure (opt-in) | You see failures without asking players | Supabase table | M | [x] | [ ] |

## B. Online play: rooms, matchmaking, rating

| # | Item | Why | Free via | Effort | Y | N |
|---|------|-----|----------|--------|---|---|
| 13 | Public room list (host can tick "Public") | Play with strangers, no code sharing | Supabase Realtime presence | M | [x] | [ ] |
| 14 | Quick Match button (auto-pair from queue) | One tap to play | Supabase presence | M | [x] | [ ] |
| 15 | Region/ping hint per public room (measured RTT after join probe) | Avoid laggy hosts | – | M | [x] | [ ] |
| 16 | Private room (code/link) stays as now | Friends | – | – | [x] | [ ] |
| 17 | Share-link + QR code on host screen | Phone joins by scanning laptop | qrcode lib (tiny) or canvas | S | [x] | [ ] |
| 18 | Nickname (stored locally) shown in lobby/HUD | Identity without accounts | localStorage | S | [x] | [ ] |
| 19 | Anonymous account (device-bound) for stats | Rating without sign-up friction | Supabase anon auth | M | [x] | [ ] |
| 20 | Optional Google sign-in to keep stats across devices | Persistence | Supabase auth | M | [x] | [ ] |
| 21 | Elo / Glicko rating for ranked matches | Matchmaking rating | Supabase table + RPC | M | [ ] | [x] |
| 22 | Ranked vs Casual toggle (ranked = fixed rules) | Fair ratings | – | S | [ ] | [x] |
| 23 | Rank tiers with neon badges (Bronze→Neon) | Goal to chase | – | S | [ ] | [x] |
| 24 | Global + weekly leaderboard | Retention | Supabase | M | [ ] | [x] |
| 25 | Match history (last 20) | Progress feel | Supabase | S | [ ] | [x] |
| 26 | Both-client result report; rating only if both agree | Basic anti-cheat for P2P ratings | Supabase RPC | M | [ ] | [x] |
| 27 | Rematch with side swap | Fairness | – | S | [x] | [ ] |
| 28 | Quick chat / emotes (6 preset, no free text) | Social, no moderation needed | – | S | [ ] | [x] |
| 29 | Spectator slot (3rd peer, view only) | Friends watch | – | L | [ ] | [x] |
| 30 | Best-of-3 / best-of-5 series | Real "match" structure | – | S | [x] | [ ] |

## C. Game feel: hit, power-up, win effects (all canvas, no assets needed)

| # | Item | Why | Free via | Effort | Y | N |
|---|------|-----|----------|--------|---|---|
| 31 | Hit-stop (40–60 ms freeze on hit) | Hits feel heavy | – | S | [x] | [ ] |
| 32 | White hit-flash on damaged tank | Instant readability | – | S | [x] | [ ] |
| 33 | Directional screen shake (toward impact) | Feel, respects setting | – | S | [x] | [ ] |
| 34 | Spark burst + neon ring at bullet impact | Juice | – | S | [x] | [ ] |
| 35 | Wall ricochet spark + tick sound | Reads bounces | – | S | [x] | [ ] |
| 36 | Damage numbers with crit color for charged shots | Feedback | – | S | [x] | [ ] |
| 37 | Tank explosion: shockwave ring + debris + scorch decal | Kill payoff | – | M | [x] | [ ] |
| 38 | Kill-cam slow-mo (0.3 s) on final blow | Drama | – | S | [ ] | [x] |
| 39 | Charge-shot glow that grows + audible pitch rise | Telegraphs danger | – | S | [x] | [ ] |
| 40 | Muzzle flash + recoil kick on sprite | Shooting feel | – | S | [x] | [ ] |
| 41 | Bullet trails with additive neon glow | Theme | – | S | [x] | [ ] |
| 42 | Power-up spawn beam + pulse; despawn blink | Players notice them | – | S | [x] | [ ] |
| 43 | Pickup burst + name popup ("SHIELD!") | Clear what you got | – | S | [x] | [ ] |
| 44 | Active power-up aura per type (shield bubble, speed streaks, rapid sparks) | Readable on both tanks | – | S | [x] | [ ] |
| 45 | Power-up timer ring under tank | Know when it ends | – | S | [x] | [ ] |
| 46 | Low-health pulse + red vignette | Tension | – | S | [x] | [ ] |
| 47 | Crate break: chunks + dust | Destructibles feel real | – | S | [x] | [ ] |
| 48 | Round-start countdown with zoom + beeps | Clear start | – | S | [x] | [ ] |
| 49 | Victory screen: winner color flood, confetti in neon, score tally | Win effect | – | M | [x] | [ ] |
| 50 | Defeat screen: desaturate + "REMATCH" focus | Fast re-entry | – | S | [x] | [ ] |
| 51 | Round win banner between rounds ("P1 +1") | Score clarity | – | S | [x] | [ ] |
| 52 | Haptics on hit/fire for phones (`navigator.vibrate`) | Mobile feel | Vibration API | S | [x] | [ ] |
| 53 | Procedural SFX (WebAudio synth: fire, hit, pickup, explode) | No asset licensing | WebAudio | M | [x] | [ ] |
| 54 | Synthwave loop music (procedural or CC0 track) | Atmosphere | CC0 | S | [x] | [ ] |
| 55 | "Reduce effects" master toggle (accessibility + low-end phones) | Perf + motion sensitivity | – | S | [x] | [ ] |

## D. Gameplay depth inside current rules

| # | Item | Why | Free via | Effort | Y | N |
|---|------|-----|----------|--------|---|---|
| 56 | Balance pass: TTK, bullet speed, reload, charge curve (data-driven table) | Fair, tunable | – | M | [x] | [ ] |
| 57 | Spawn protection (1 s invuln + blink) | No spawn kills | – | S | [x] | [ ] |
| 58 | Spawn points far from enemy | Fairness | – | S | [x] | [ ] |
| 59 | Power-up spawn telegraph (2 s before) | Skillful contest | – | S | [x] | [ ] |
| 60 | Dash/boost on cooldown | Skill expression, dodge | – | M | [x] | [ ] |
| 61 | Aim-assist (light) for touch players only | Phone vs laptop fairness | – | M | [x] | [ ] |
| 62 | Separate aim stick on mobile (twin-stick option) | Better phone control | – | M | [x] | [ ] |
| 63 | New power-up: Bounce+ (extra ricochets) | Variety | – | S | [x] | [ ] |
| 64 | New power-up: Spread shot (3 bullets) | Variety | – | S | [x] | [ ] |
| 65 | New power-up: Mine (drop a proximity mine) | Area denial | – | M | [x] | [ ] |
| 66 | New power-up: Cloak (2 s semi-invisible) | Mind games | – | S | [x] | [ ] |
| 67 | Sudden-death shrinking ring that actually closes | Ends stalemates | – | M | [x] | [ ] |
| 68 | Overtime: next hit wins when timer ends tied | No draws | – | S | [x] | [ ] |
| 69 | Map hazards that move (sweeping laser) | Dynamic arenas | – | M | [x] | [ ] |
| 70 | Teleport pads | Map variety | – | M | [x] | [ ] |
| 71 | Make `mapVariant` setting actually apply (currently ignored) | Broken setting | – | S | [x] | [ ] |
| 72 | AI difficulty "Expert" uses prediction + dodging | Solo challenge | – | M | [x] | [ ] |

## E. Content & modes

| # | Item | Why | Free via | Effort | Y | N |
|---|------|-----|----------|--------|---|---|
| 73 | 5 hand-made neon arenas (symmetrical, competitive) | Ranked needs fair maps | – | M | [x] | [ ] |
| 74 | Map vote / random rotation in lobby | Variety | – | S | [x] | [ ] |
| 75 | Tank classes: Light / Medium / Heavy (stat tradeoffs) | Choice | – | M | [ ] | [x] |
| 76 | Cosmetic color + trail unlocks from wins | Progression, no pay | localStorage/Supabase | M | [ ] | [x] |
| 77 | Daily challenge (fixed seed, vs AI, leaderboard) | Daily reason to return | Supabase | M | [ ] | [x] |
| 78 | Practice range (targets, show DPS) | Learn the weapons | – | S | [ ] | [x] |
| 79 | Tutorial (30 s interactive: move, shoot, charge, pickup) | Onboarding | – | M | [ ] | [x] |
| 80 | King-of-the-hill mode (hold zone) | Second mode | – | M | [ ] | [x] |
| 81 | 2v2 (4 peers, host-authoritative mesh-to-host) | Bigger games | – | L | [x] | [ ] |
| 82 | Replay of last match (record inputs, replay locally) | Share highlights | – | L | [ ] | [x] |

## F. UI / UX

| # | Item | Why | Free via | Effort | Y | N |
|---|------|-----|----------|--------|---|---|
| 83 | Main menu = 3 big buttons: Quick Match, Play Friend, Practice vs AI | Simplest path | – | S | [x] | [ ] |
| 84 | Settings split: Basic (5 toggles) / Advanced (rest, collapsed) | 30 settings overwhelm | – | S | [x] | [ ] |
| 85 | Hide settings that do nothing (audit list) | Trust | – | S | [x] | [ ] |
| 86 | Controls overlay on first play (keys / touch zones) | Discoverability | – | S | [x] | [ ] |
| 87 | Rotate-to-landscape prompt on phones | Playable layout | – | S | [x] | [ ] |
| 88 | Fullscreen button (mobile) | More arena | Fullscreen API | S | [x] | [ ] |
| 89 | Pause menu (local/AI) with Resume / Restart / Quit | Basic expectation | – | S | [x] | [ ] |
| 90 | Keyboard + gamepad menu navigation with visible focus ring | Accessibility | Gamepad API | M | [x] | [ ] |
| 91 | Gamepad support in game | Couch play | Gamepad API | M | [x] | [ ] |
| 92 | HUD redesign: health bars at top corners, ammo pips, timer center | Readability | – | S | [x] | [ ] |
| 93 | Colorblind-safe player colors by default (cyan vs orange) | Accessibility | – | S | [x] | [ ] |
| 94 | Toasts for errors instead of silent failures | Clarity | – | S | [x] | [ ] |
| 95 | PWA install (offline AI mode, home-screen icon) | App feel | Next manifest | S | [x] | [ ] |

## G. Tech / ops

| # | Item | Why | Free via | Effort | Y | N |
|---|------|-----|----------|--------|---|---|
| 96 | Delete legacy Socket.IO server + `/api/socket` + matchmaking routes; update CLAUDE.md | Dead code confuses everyone | – | S | [x] | [ ] |
| 97 | CI: tsc + netcodec + build + p2p smoke on every push (GitHub Actions) | Catch regressions | GitHub Actions free | S | [x] | [ ] |
| 98 | Vercel Web Analytics (free) for mode usage + join success rate | Know what's used | Vercel Hobby | S | [x] | [ ] |
| 99 | Production error reporting (window.onerror → Supabase/Sentry free) | See crashes | Sentry free / Supabase | S | [x] | [ ] |
| 100 | Perf budget: zero per-frame allocations in hot loop, 60 fps on mid phone | Fastest real-time feel | – | M | [x] | [ ] |

---
