import { netlog } from './netlog';
import { rtcConfig } from './localServer';

export interface NetCheck { direct: boolean; relay: boolean }

/** Pre-join probe: gather ICE candidates for a few seconds and report which kinds we got (types only). */
export async function checkNetwork(): Promise<NetCheck> {
  const pc = new RTCPeerConnection(await rtcConfig());
  const types = new Set<string>();
  try {
    pc.createDataChannel('probe');
    const gathered = new Promise<void>((resolve) => {
      pc.onicecandidate = (e) => {
        if (!e.candidate) return resolve();
        types.add(e.candidate.type ?? e.candidate.candidate.match(/\btyp\s+(\w+)/)?.[1] ?? 'unknown');
      };
      setTimeout(resolve, 5000);
    });
    await pc.setLocalDescription(await pc.createOffer());
    await gathered;
  } finally {
    pc.close();
  }
  netlog('netcheck', [...types].sort().join(',') || 'none');
  return { direct: types.has('srflx'), relay: types.has('relay') };
}

export function describeCheck(c: NetCheck): { text: string; ok: boolean } {
  if (c.direct && c.relay) return { text: 'Direct connection OK (relay ready as backup)', ok: true };
  if (c.direct) return { text: 'Direct connection OK', ok: true };
  if (c.relay) return { text: 'Relay only: your network blocks direct links, play will go through a relay', ok: true };
  return { text: 'Blocked: no route to other players found. Try another network or turn off your VPN.', ok: false };
}
