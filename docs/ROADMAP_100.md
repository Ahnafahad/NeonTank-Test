# Neon Tank Duel — 100-item roadmap (approve / reject)

Mark each line: put `x` in **Y** (approve) or **N** (reject). Leave both blank = decide later.
All items keep the neon theme and stay at **$0/month** (free tiers only). Effort: S = < 2 h, M = half-day–1 day, L = multi-day.

Free services this list assumes (only where an item says so):
- **Cloudflare Realtime TURN** — relay for VPN / strict-NAT players (free tier, credentials minted by a Vercel function).
- **Supabase free** (Postgres + Realtime presence + anonymous auth) — public room list, matchmaking queue, ratings, leaderboards. Pauses after ~1 week idle; first visit wakes it.
- **Vercel Hobby** — hosting + tiny API routes (already used).

---

## A. Connection & reliability (fixes the "phone won't connect" class of bugs)

| # | Item | Why | Free via | Effort | Y | N |
|---|------|-----|----------|--------|---|---|
| 1 | Cloudflare TURN relay via `/api/turn` (short-lived creds) | Connects through VPNs, CGNAT, mobile data | Cloudflare + Vercel fn | M | [ ] | [ ] |
| 2 | TURN over TLS :443 fallback in ICE servers | Gets through VPNs/firewalls that only allow HTTPS | Cloudflare | S | [ ] | [ ] |
| 3 | Pre-join "network check" (STUN/TURN reachability, shows Direct / Relay / Blocked) | Tells players *why* before they wait | – | S | [ ] | [ ] |
| 4 | Join timeout with clear reason + Retry button (no endless "Connecting…") | Biggest current UX failure | – | S | [ ] | [ ] |
| 5 | Auto-reconnect on brief drop (5 s grace, game pauses) | Phones switching Wi-Fi/backgrounding | – | M | [ ] | [ ] |
| 6 | Pause + "Opponent reconnecting…" overlay | Instead of silent freeze | – | S | [ ] | [ ] |
| 7 | Protocol version check in handshake | Old tab vs new deploy = clear error, not desync | – | S | [ ] | [ ] |
| 8 | Ping / packet-loss / Direct-vs-Relay badge in HUD | Players know if lag is network | – | S | [ ] | [ ] |
| 9 | Handle PeerJS signaling drop (auto `peer.reconnect()`) | Public signaling server hiccups | – | S | [ ] | [ ] |
| 10 | Room-code collision retry (regenerate on `unavailable-id`) | Rare but fatal host failure | – | S | [ ] | [ ] |
| 11 | Wake-lock + visibility handling on mobile host | Host screen sleep kills the match | Screen Wake Lock API | S | [ ] | [ ] |
| 12 | Send "connection log" to a free error sink on failure (opt-in) | You see failures without asking players | Supabase table | M | [ ] | [ ] |

## B. Online play: rooms, matchmaking, rating

| # | Item | Why | Free via | Effort | Y | N |
|---|------|-----|----------|--------|---|---|
| 13 | Public room list (host can tick "Public") | Play with strangers, no code sharing | Supabase Realtime presence | M | [ ] | [ ] |
| 14 | Quick Match button (auto-pair from queue) | One tap to play | Supabase presence | M | [ ] | [ ] |
| 15 | Region/ping hint per public room (measured RTT after join probe) | Avoid laggy hosts | – | M | [ ] | [ ] |
| 16 | Private room (code/link) stays as now | Friends | – | – | [ ] | [ ] |
| 17 | Share-link + QR code on host screen | Phone joins by scanning laptop | qrcode lib (tiny) or canvas | S | [ ] | [ ] |
| 18 | Nickname (stored locally) shown in lobby/HUD | Identity without accounts | localStorage | S | [ ] | [ ] |
| 19 | Anonymous account (device-bound) for stats | Rating without sign-up friction | Supabase anon auth | M | [ ] | [ ] |
| 20 | Optional Google sign-in to keep stats across devices | Persistence | Supabase auth | M | [ ] | [ ] |
| 21 | Elo / Glicko rating for ranked matches | Matchmaking rating | Supabase table + RPC | M | [ ] | [ ] |
| 22 | Ranked vs Casual toggle (ranked = fixed rules) | Fair ratings | – | S | [ ] | [ ] |
| 23 | Rank tiers with neon badges (Bronze→Neon) | Goal to chase | – | S | [ ] | [ ] |
| 24 | Global + weekly leaderboard | Retention | Supabase | M | [ ] | [ ] |
| 25 | Match history (last 20) | Progress feel | Supabase | S | [ ] | [ ] |
| 26 | Both-client result report; rating only if both agree | Basic anti-cheat for P2P ratings | Supabase RPC | M | [ ] | [ ] |
| 27 | Rematch with side swap | Fairness | – | S | [ ] | [ ] |
| 28 | Quick chat / emotes (6 preset, no free text) | Social, no moderation needed | – | S | [ ] | [ ] |
| 29 | Spectator slot (3rd peer, view only) | Friends watch | – | L | [ ] | [ ] |
| 30 | Best-of-3 / best-of-5 series | Real "match" structure | – | S | [ ] | [ ] |

## C. Game feel: hit, power-up, win effects (all canvas, no assets needed)

| # | Item | Why | Free via | Effort | Y | N |
|---|------|-----|----------|--------|---|---|
| 31 | Hit-stop (40–60 ms freeze on hit) | Hits feel heavy | – | S | [ ] | [ ] |
| 32 | White hit-flash on damaged tank | Instant readability | – | S | [ ] | [ ] |
| 33 | Directional screen shake (toward impact) | Feel, respects setting | – | S | [ ] | [ ] |
| 34 | Spark burst + neon ring at bullet impact | Juice | – | S | [ ] | [ ] |
| 35 | Wall ricochet spark + tick sound | Reads bounces | – | S | [ ] | [ ] |
| 36 | Damage numbers with crit color for charged shots | Feedback | – | S | [ ] | [ ] |
| 37 | Tank explosion: shockwave ring + debris + scorch decal | Kill payoff | – | M | [ ] | [ ] |
| 38 | Kill-cam slow-mo (0.3 s) on final blow | Drama | – | S | [ ] | [ ] |
| 39 | Charge-shot glow that grows + audible pitch rise | Telegraphs danger | – | S | [ ] | [ ] |
| 40 | Muzzle flash + recoil kick on sprite | Shooting feel | – | S | [ ] | [ ] |
| 41 | Bullet trails with additive neon glow | Theme | – | S | [ ] | [ ] |
| 42 | Power-up spawn beam + pulse; despawn blink | Players notice them | – | S | [ ] | [ ] |
| 43 | Pickup burst + name popup ("SHIELD!") | Clear what you got | – | S | [ ] | [ ] |
| 44 | Active power-up aura per type (shield bubble, speed streaks, rapid sparks) | Readable on both tanks | – | S | [ ] | [ ] |
| 45 | Power-up timer ring under tank | Know when it ends | – | S | [ ] | [ ] |
| 46 | Low-health pulse + red vignette | Tension | – | S | [ ] | [ ] |
| 47 | Crate break: chunks + dust | Destructibles feel real | – | S | [ ] | [ ] |
| 48 | Round-start countdown with zoom + beeps | Clear start | – | S | [ ] | [ ] |
| 49 | Victory screen: winner color flood, confetti in neon, score tally | Win effect | – | M | [ ] | [ ] |
| 50 | Defeat screen: desaturate + "REMATCH" focus | Fast re-entry | – | S | [ ] | [ ] |
| 51 | Round win banner between rounds ("P1 +1") | Score clarity | – | S | [ ] | [ ] |
| 52 | Haptics on hit/fire for phones (`navigator.vibrate`) | Mobile feel | Vibration API | S | [ ] | [ ] |
| 53 | Procedural SFX (WebAudio synth: fire, hit, pickup, explode) | No asset licensing | WebAudio | M | [ ] | [ ] |
| 54 | Synthwave loop music (procedural or CC0 track) | Atmosphere | CC0 | S | [ ] | [ ] |
| 55 | "Reduce effects" master toggle (accessibility + low-end phones) | Perf + motion sensitivity | – | S | [ ] | [ ] |

## D. Gameplay depth inside current rules

| # | Item | Why | Free via | Effort | Y | N |
|---|------|-----|----------|--------|---|---|
| 56 | Balance pass: TTK, bullet speed, reload, charge curve (data-driven table) | Fair, tunable | – | M | [ ] | [ ] |
| 57 | Spawn protection (1 s invuln + blink) | No spawn kills | – | S | [ ] | [ ] |
| 58 | Spawn points far from enemy | Fairness | – | S | [ ] | [ ] |
| 59 | Power-up spawn telegraph (2 s before) | Skillful contest | – | S | [ ] | [ ] |
| 60 | Dash/boost on cooldown | Skill expression, dodge | – | M | [ ] | [ ] |
| 61 | Aim-assist (light) for touch players only | Phone vs laptop fairness | – | M | [ ] | [ ] |
| 62 | Separate aim stick on mobile (twin-stick option) | Better phone control | – | M | [ ] | [ ] |
| 63 | New power-up: Bounce+ (extra ricochets) | Variety | – | S | [ ] | [ ] |
| 64 | New power-up: Spread shot (3 bullets) | Variety | – | S | [ ] | [ ] |
| 65 | New power-up: Mine (drop a proximity mine) | Area denial | – | M | [ ] | [ ] |
| 66 | New power-up: Cloak (2 s semi-invisible) | Mind games | – | S | [ ] | [ ] |
| 67 | Sudden-death shrinking ring that actually closes | Ends stalemates | – | M | [ ] | [ ] |
| 68 | Overtime: next hit wins when timer ends tied | No draws | – | S | [ ] | [ ] |
| 69 | Map hazards that move (sweeping laser) | Dynamic arenas | – | M | [ ] | [ ] |
| 70 | Teleport pads | Map variety | – | M | [ ] | [ ] |
| 71 | Make `mapVariant` setting actually apply (currently ignored) | Broken setting | – | S | [ ] | [ ] |
| 72 | AI difficulty "Expert" uses prediction + dodging | Solo challenge | – | M | [ ] | [ ] |

## E. Content & modes

| # | Item | Why | Free via | Effort | Y | N |
|---|------|-----|----------|--------|---|---|
| 73 | 5 hand-made neon arenas (symmetrical, competitive) | Ranked needs fair maps | – | M | [ ] | [ ] |
| 74 | Map vote / random rotation in lobby | Variety | – | S | [ ] | [ ] |
| 75 | Tank classes: Light / Medium / Heavy (stat tradeoffs) | Choice | – | M | [ ] | [ ] |
| 76 | Cosmetic color + trail unlocks from wins | Progression, no pay | localStorage/Supabase | M | [ ] | [ ] |
| 77 | Daily challenge (fixed seed, vs AI, leaderboard) | Daily reason to return | Supabase | M | [ ] | [ ] |
| 78 | Practice range (targets, show DPS) | Learn the weapons | – | S | [ ] | [ ] |
| 79 | Tutorial (30 s interactive: move, shoot, charge, pickup) | Onboarding | – | M | [ ] | [ ] |
| 80 | King-of-the-hill mode (hold zone) | Second mode | – | M | [ ] | [ ] |
| 81 | 2v2 (4 peers, host-authoritative mesh-to-host) | Bigger games | – | L | [ ] | [ ] |
| 82 | Replay of last match (record inputs, replay locally) | Share highlights | – | L | [ ] | [ ] |

## F. UI / UX

| # | Item | Why | Free via | Effort | Y | N |
|---|------|-----|----------|--------|---|---|
| 83 | Main menu = 3 big buttons: Quick Match, Play Friend, Practice vs AI | Simplest path | – | S | [ ] | [ ] |
| 84 | Settings split: Basic (5 toggles) / Advanced (rest, collapsed) | 30 settings overwhelm | – | S | [ ] | [ ] |
| 85 | Hide settings that do nothing (audit list) | Trust | – | S | [ ] | [ ] |
| 86 | Controls overlay on first play (keys / touch zones) | Discoverability | – | S | [ ] | [ ] |
| 87 | Rotate-to-landscape prompt on phones | Playable layout | – | S | [ ] | [ ] |
| 88 | Fullscreen button (mobile) | More arena | Fullscreen API | S | [ ] | [ ] |
| 89 | Pause menu (local/AI) with Resume / Restart / Quit | Basic expectation | – | S | [ ] | [ ] |
| 90 | Keyboard + gamepad menu navigation with visible focus ring | Accessibility | Gamepad API | M | [ ] | [ ] |
| 91 | Gamepad support in game | Couch play | Gamepad API | M | [ ] | [ ] |
| 92 | HUD redesign: health bars at top corners, ammo pips, timer center | Readability | – | S | [ ] | [ ] |
| 93 | Colorblind-safe player colors by default (cyan vs orange) | Accessibility | – | S | [ ] | [ ] |
| 94 | Toasts for errors instead of silent failures | Clarity | – | S | [ ] | [ ] |
| 95 | PWA install (offline AI mode, home-screen icon) | App feel | Next manifest | S | [ ] | [ ] |

## G. Tech / ops

| # | Item | Why | Free via | Effort | Y | N |
|---|------|-----|----------|--------|---|---|
| 96 | Delete legacy Socket.IO server + `/api/socket` + matchmaking routes; update CLAUDE.md | Dead code confuses everyone | – | S | [ ] | [ ] |
| 97 | CI: tsc + netcodec + build + p2p smoke on every push (GitHub Actions) | Catch regressions | GitHub Actions free | S | [ ] | [ ] |
| 98 | Vercel Web Analytics (free) for mode usage + join success rate | Know what's used | Vercel Hobby | S | [ ] | [ ] |
| 99 | Production error reporting (window.onerror → Supabase/Sentry free) | See crashes | Sentry free / Supabase | S | [ ] | [ ] |
| 100 | Perf budget: zero per-frame allocations in hot loop, 60 fps on mid phone | Fastest real-time feel | – | M | [ ] | [ ] |

---

**Suggested first batch (if you just want a default):** 1, 2, 4, 6, 7, 8, 13, 14, 17, 18, 31–34, 37, 42–45, 49, 52, 53, 57, 71, 83, 84, 87, 96, 97.
