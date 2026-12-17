// Mints short-lived Cloudflare Realtime TURN credentials. Server-only secrets; without them
// (or if Cloudflare is unreachable) we return an empty list and clients fall back to STUN only.
export const dynamic = 'force-dynamic';

const HEADERS = { 'Cache-Control': 'no-store' };
const TLS_443 = 'turns:turn.cloudflare.com:443?transport=tcp';

const empty = () => Response.json({ iceServers: [] }, { headers: HEADERS });

interface IceServer { urls: string | string[]; username?: string; credential?: string }

async function mint(): Promise<Response> {
  const keyId = process.env.CF_TURN_KEY_ID;
  const token = process.env.CF_TURN_API_TOKEN;
  if (!keyId || !token) return empty();
  try {
    const res = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: 3600 }),
        signal: AbortSignal.timeout(4000),
      }
    );
    if (!res.ok) return empty();
    const data = (await res.json()) as { iceServers?: IceServer[] | IceServer };
    const list = Array.isArray(data.iceServers) ? data.iceServers : data.iceServers ? [data.iceServers] : [];
    const iceServers = list.map((s) => {
      // Port 53 URLs make Firefox stall; drop them.
      const urls = (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => !/:53(\?|$)/.test(u));
      // TURN-over-TLS on 443 gets through VPNs / firewalls that only allow HTTPS.
      if (s.credential && !urls.some((u) => u.startsWith('turns:') && u.includes(':443'))) urls.push(TLS_443);
      return { ...s, urls };
    });
    return Response.json({ iceServers }, { headers: HEADERS });
  } catch {
    return empty();
  }
}

export const POST = mint;
export const GET = mint;
