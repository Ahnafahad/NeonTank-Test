# Deploying Neon Tank Duel

This game uses a peer-to-peer architecture and runs entirely in the browser. No backend server is required.

## 1. Deploy to Vercel
1. Import this repository into Vercel.
2. Choose the Next.js framework.
3. Deploy. No environment variables are required.

## 2. Optional: Free TURN Server
If players are behind strict/symmetric NAT (e.g., on some mobile networks), connection may fail. You can configure an optional TURN server (e.g., from Metered.ca) by adding the following environment variables in your Vercel project settings:
- NEXT_PUBLIC_TURN_URL
- NEXT_PUBLIC_TURN_USERNAME
- NEXT_PUBLIC_TURN_CREDENTIAL

## 3. How to Play Online
1. Host: Select Online mode, then host a game to generate a room code.
2. Share: Send the invite link (e.g., https://<your-site>/?join=CODE) to a player.
3. Join: The other player opens the link to establish a direct WebRTC peer-to-peer connection.

## 4. Troubleshooting
- Stuck on "Connecting": This is likely due to strict NAT. Ensure you have TURN configured if NAT is an issue.
- Network issues: Peer-to-peer connections work best when players are on the same Wi-Fi. Corporate networks often block WebRTC data channels.
- Connection failure: If connection fails despite TURN configuration, the players' network environment may be incompatible with WebRTC.

## 5. Local Development
- Run the development server: `npm run dev`
- Network codec self-check: `npx tsx scripts/check-netcodec.ts`
- Smoke test (requires local dev server): `scripts/p2p-smoke.mjs`
- Latency testing: Append `?lag=120&jitter=20&loss=3` to your URL to test under simulated lag, jitter, and packet loss.

## Note on Legacy Files
The repository contains files for the deprecated Socket.IO/Render server architecture. These are not used for gameplay in the current P2P configuration and can be ignored.

## Note on old server files
`server.ts`, `socket-entry.ts` and `src/lib/socket/server.ts` (the old Socket.IO/Render backend) are still in the repo but are not used for play.
