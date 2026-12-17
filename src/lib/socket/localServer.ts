import Peer, { DataConnection } from 'peerjs';
import { readLagConfig, withLag } from '@/engine/multiplayer/lagSim';
import { newMatchConfig, type MatchConfig } from '@/engine/multiplayer/matchConfig';
import { clearNetlog, netlog } from './netlog';

// ---- Shared by host and guest -------------------------------------------------------

// Messages on the reliable, ordered JSON 'ctrl' channel. Game data (snapshots/inputs)
// travels as raw binary on the separate unordered 'fast' channel.
export type CtrlMsg =
  | { t: 'start'; seed: number; settings: Record<string, unknown> }
  | { t: 'ready' }
  | { t: 'ping'; ts: number }
  | { t: 'pong'; ts: number }
  | { t: 'gameover'; winner: 1 | 2; scores: { p1: number; p2: number } }
  | { t: 'rematch' };

// Namespace on the shared public PeerJS cloud so a 6-digit code can't clash with other apps.
export const PEER_PREFIX = 'neontank-';

export function rtcConfig(): RTCConfiguration {
  const iceServers: RTCIceServer[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];
  // Optional TURN relay for networks where direct P2P is impossible (symmetric NAT).
  if (process.env.NEXT_PUBLIC_TURN_URL) {
    iceServers.push({
      urls: process.env.NEXT_PUBLIC_TURN_URL,
      username: process.env.NEXT_PUBLIC_TURN_USERNAME,
      credential: process.env.NEXT_PUBLIC_TURN_CREDENTIAL,
    });
  }
  return { iceServers };
}

export function toArrayBuffer(d: unknown): ArrayBuffer | null {
  if (d instanceof ArrayBuffer) return d;
  if (ArrayBuffer.isView(d)) return d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer;
  return null;
}

export const PING_MS = 1000;
export const DEAD_AFTER_MS = 10000;

function parseCandidateField(sdp: string, regex: RegExp): string | undefined {
  return sdp.match(regex)?.[1];
}

export function attachRtcLogging(conn: DataConnection, role: 'host' | 'guest'): void {
  const tag = `${role}.${conn.label || 'dc'}`;
  let attached = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let polls = 0;

  const stopPoll = () => {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const hook = (pc: RTCPeerConnection) => {
    if (attached) return;
    attached = true;
    stopPoll();

    const counts = { host: 0, srflx: 0, relay: 0 };
    let summaryLogged = false;
    let statsLogged = false;

    const logSummaryIfComplete = () => {
      if (summaryLogged || pc.iceGatheringState !== 'complete') return;
      summaryLogged = true;
      netlog(
        `${tag}.ice.summary`,
        `host=${counts.host} srflx=${counts.srflx} relay=${counts.relay}`
      );
      if (counts.relay === 0) {
        netlog(
          `${tag}.ice.warn`,
          'no TURN relay candidates: strict NAT / mobile data will fail without TURN'
        );
      }
    };

    const logSelectedPair = () => {
      if (statsLogged) return;
      statsLogged = true;
      pc.getStats()
        .then((stats) => {
          let pair: Record<string, unknown> | undefined;
          stats.forEach((report) => {
            const r = report as unknown as Record<string, unknown>;
            if (r.type === 'transport' && typeof r.selectedCandidatePairId === 'string') {
              const found = stats.get(r.selectedCandidatePairId) as unknown as
                | Record<string, unknown>
                | undefined;
              if (found) pair = found;
            }
          });
          if (!pair) {
            stats.forEach((report) => {
              const r = report as unknown as Record<string, unknown>;
              if (
                r.type === 'candidate-pair' &&
                (r.selected === true || (r.nominated === true && r.state === 'succeeded'))
              ) {
                pair = r;
              }
            });
          }
          if (!pair) {
            netlog(`${tag}.ice.selected`, 'none');
            return;
          }
          const local = stats.get(String(pair.localCandidateId ?? '')) as unknown as
            | Record<string, unknown>
            | undefined;
          const remote = stats.get(String(pair.remoteCandidateId ?? '')) as unknown as
            | Record<string, unknown>
            | undefined;
          const localType = String(local?.candidateType ?? 'unknown');
          const remoteType = String(remote?.candidateType ?? 'unknown');
          netlog(`${tag}.ice.selected`, `selected ${localType}<->${remoteType}`);
        })
        .catch((err: unknown) => {
          netlog(
            `${tag}.ice.selected`,
            `getStats error: ${err instanceof Error ? err.message : String(err)}`
          );
        });
    };

    netlog(
      `${tag}.pc.attach`,
      `sig=${pc.signalingState} ice=${pc.iceConnectionState} gath=${pc.iceGatheringState} conn=${pc.connectionState ?? 'n/a'}`
    );

    pc.addEventListener('signalingstatechange', () => {
      netlog(`${tag}.pc.signaling`, pc.signalingState);
    });
    pc.addEventListener('icegatheringstatechange', () => {
      netlog(`${tag}.pc.iceGathering`, pc.iceGatheringState);
      logSummaryIfComplete();
    });
    pc.addEventListener('iceconnectionstatechange', () => {
      netlog(`${tag}.pc.iceConnection`, pc.iceConnectionState);
      if (
        pc.connectionState === undefined &&
        (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed')
      ) {
        logSelectedPair();
      }
    });
    pc.addEventListener('connectionstatechange', () => {
      netlog(`${tag}.pc.connection`, pc.connectionState);
      if (pc.connectionState === 'connected') {
        logSelectedPair();
      }
    });
    pc.addEventListener('icecandidate', (ev) => {
      if (!ev.candidate) {
        netlog(`${tag}.ice.candidate`, 'end');
        logSummaryIfComplete();
        return;
      }
      const c = ev.candidate;
      const cType = c.type ?? parseCandidateField(c.candidate, /\btyp\s+(\w+)/) ?? 'unknown';
      const proto =
        c.protocol ??
        parseCandidateField(c.candidate, /^candidate:\S+\s+\d+\s+(\w+)/i)?.toLowerCase() ??
        'unknown';
      if (cType === 'host') counts.host++;
      else if (cType === 'srflx') counts.srflx++;
      else if (cType === 'relay') counts.relay++;
      netlog(`${tag}.ice.candidate`, `${cType}/${proto}`);
    });
    pc.addEventListener('icecandidateerror', (ev) => {
      const errEv = ev as RTCPeerConnectionIceErrorEvent;
      netlog(
        `${tag}.ice.error`,
        `code=${errEv.errorCode} text=${errEv.errorText || '-'} url=${errEv.url || '-'}`
      );
    });

    logSummaryIfComplete();
    if (pc.connectionState === 'connected') {
      logSelectedPair();
    }
  };

  const tryAttach = (): boolean => {
    const pc = conn.peerConnection as RTCPeerConnection | undefined | null;
    if (!pc) return false;
    hook(pc);
    return true;
  };

  if (tryAttach()) return;

  conn.once('close', stopPoll);
  conn.once('error', stopPoll);
  pollTimer = setInterval(() => {
    polls++;
    if (tryAttach() || polls >= 400) {
      if (!attached && polls >= 400) {
        netlog(`${tag}.pc.timeout`, 'peerConnection not created within 10000ms');
      }
      stopPoll();
    }
  }, 25);
}

// ---- Host ------------------------------------------------------------------------------

export class LocalMultiplayerServer {
  private peer: Peer | null = null;
  private ctrl: DataConnection | null = null;
  private fast: DataConnection | null = null;
  private roomCode = LocalMultiplayerServer.newCode();
  private joined = false;
  private guestReady = false;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private joinTimer: ReturnType<typeof setTimeout> | null = null;
  private lastRx = 0;
  private rtt = 0;
  private sendFastLagged = withLag((b) => {
    if (this.fast?.open) this.fast.send(b);
  }, readLagConfig());

  matchConfig: MatchConfig | null = null;

  private onJoin?: (guestId: string) => void;
  private onLeave?: (guestId: string) => void;
  private onReady?: () => void;
  private onFast?: (buf: ArrayBuffer) => void;
  private onCtrlMsg?: (msg: CtrlMsg) => void;

  private static newCode(): string {
    return Math.floor(100000 + Math.random() * 900000).toString();
  }

  getRoomCode(): string {
    return this.roomCode;
  }

  async startHosting(): Promise<void> {
    clearNetlog();
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await this.openPeer(attempt + 1);
        return;
      } catch (e) {
        // Code already taken on the shared signaling server: pick another and retry.
        if ((e as { type?: string }).type !== 'unavailable-id' || attempt === 2) throw e;
        this.peer?.destroy();
        this.peer = null;
        this.roomCode = LocalMultiplayerServer.newCode();
      }
    }
  }

  private openPeer(attempt: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        netlog('host.timeout', 'signaling open expired after 20000ms');
        this.peer?.destroy();
        this.peer = null;
        reject(new Error('Could not reach the connection service. Check your internet and try again.'));
      }, 20000);

      const peerId = PEER_PREFIX + this.roomCode;
      const peer = new Peer(peerId, { config: rtcConfig() });
      this.peer = peer;
      netlog('host.peer.create', `id=${peerId} attempt=${attempt}`);

      peer.on('open', (id) => {
        clearTimeout(timeout);
        netlog('host.peer.open', `id=${id}`);
        resolve();
      });
      peer.on('connection', (conn) => this.accept(conn));
      peer.on('error', (err) => {
        clearTimeout(timeout);
        netlog('host.peer.error', `${err.type}: ${err.message}`);
        if (err.type === 'unavailable-id') {
          reject(err);
        } else {
          reject(new Error(err.type === 'network' || err.type === 'server-error'
            ? 'Could not reach the connection service. Try again in a moment.'
            : 'Connection error. Please try again.'));
        }
      });
      peer.on('disconnected', (currentId) => {
        netlog('host.peer.disconnected', `id=${currentId} destroyed=${peer.destroyed}`);
        // Lost the signaling server (only needed to accept new guests); try to get it back.
        if (!peer.destroyed) peer.reconnect();
      });
      peer.on('close', () => {
        netlog('host.peer.close');
      });
    });
  }

  private accept(conn: DataConnection): void {
    netlog('host.peer.connection', `label=${conn.label} remote=${conn.peer}`);
    if (conn.label === 'ctrl') {
      if (this.ctrl) {
        netlog('host.dc.reject', `label=ctrl remote=${conn.peer} reason=already-occupied`);
        return void conn.close(); // one opponent only
      }
      this.ctrl = conn;
      this.joinTimer = setTimeout(() => {
        netlog(
          'host.timeout',
          `guest handshake expired after 30000ms (ctrlOpen=${Boolean(this.ctrl?.open)} fastOpen=${Boolean(this.fast?.open)})`
        );
        this.dropGuest();
      }, 30000);
    } else if (conn.label === 'fast') {
      if (this.fast || !this.ctrl || conn.peer !== this.ctrl.peer) {
        netlog('host.dc.reject', `label=fast remote=${conn.peer} reason=unexpected`);
        return void conn.close();
      }
      this.fast = conn;
    } else {
      netlog('host.dc.reject', `label=${conn.label} remote=${conn.peer} reason=unknown-label`);
      return void conn.close();
    }

    attachRtcLogging(conn, 'host');

    conn.on('open', () => {
      netlog('host.dc.open', `label=${conn.label}`);
      if (!this.joined && this.ctrl?.open && this.fast?.open) {
        this.joined = true;
        if (this.joinTimer) clearTimeout(this.joinTimer);
        this.joinTimer = null;
        this.lastRx = performance.now();
        this.pingTimer = setInterval(() => {
          if (performance.now() - this.lastRx > DEAD_AFTER_MS) {
            netlog('host.timeout', `guest heartbeat expired after ${DEAD_AFTER_MS}ms`);
            return this.dropGuest();
          }
          this.sendCtrl({ t: 'ping', ts: performance.now() });
        }, PING_MS);
        netlog('host.joined', `guest=${this.ctrl.peer}`);
        this.onJoin?.(this.ctrl.peer);
      }
    });
    conn.on('data', (data) => {
      this.lastRx = performance.now();
      if (conn.label === 'fast') {
        const buf = toArrayBuffer(data);
        if (buf) this.onFast?.(buf);
      } else {
        this.handleCtrl(data as CtrlMsg);
      }
    });
    conn.on('close', () => {
      netlog('host.dc.close', `label=${conn.label}`);
      this.dropGuest();
    });
    conn.on('error', (err) => {
      netlog('host.dc.error', `label=${conn.label} ${err.type}: ${err.message}`);
      this.dropGuest();
    });
  }

  private handleCtrl(msg: CtrlMsg): void {
    switch (msg?.t) {
      case 'ping':
        this.sendCtrl({ t: 'pong', ts: msg.ts });
        break;
      case 'pong': {
        const sample = performance.now() - msg.ts;
        this.rtt = this.rtt ? this.rtt * 0.7 + sample * 0.3 : sample;
        break;
      }
      case 'ready':
        this.guestReady = true;
        this.onReady?.();
        break;
      default:
        this.onCtrlMsg?.(msg);
    }
  }

  private dropGuest(): void {
    const guestId = this.ctrl?.peer;
    const wasJoined = this.joined;
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.joinTimer) clearTimeout(this.joinTimer);
    this.pingTimer = this.joinTimer = null;
    const { ctrl, fast } = this;
    this.ctrl = this.fast = null;
    this.joined = this.guestReady = false;
    this.rtt = 0;
    ctrl?.close();
    fast?.close();
    if (wasJoined && guestId) this.onLeave?.(guestId);
  }

  sendCtrl(msg: CtrlMsg): void {
    if (this.ctrl?.open) this.ctrl.send(msg);
  }

  sendFast(buf: ArrayBuffer): void {
    this.sendFastLagged(buf);
  }

  /** New seed + the host's current gameplay settings, announced to the guest. */
  startMatch(settings: object): MatchConfig {
    const cfg = newMatchConfig(settings);
    this.matchConfig = cfg;
    this.sendCtrl({ t: 'start', seed: cfg.seed, settings: cfg.settings });
    return cfg;
  }

  getRtt(): number {
    return Math.round(this.rtt);
  }

  isGuestReady(): boolean {
    return this.guestReady;
  }

  onGuestJoined(cb: (guestId: string) => void): void {
    this.onJoin = cb;
  }
  onGuestLeft(cb: (guestId: string) => void): void {
    this.onLeave = cb;
  }
  onGuestReady(cb: () => void): void {
    this.onReady = cb;
  }
  onFastData(cb: (buf: ArrayBuffer) => void): void {
    this.onFast = cb;
  }
  onCtrl(cb: (msg: CtrlMsg) => void): void {
    this.onCtrlMsg = cb;
  }

  destroy(): void {
    this.onJoin = this.onLeave = this.onReady = this.onFast = this.onCtrlMsg = undefined;
    this.dropGuest();
    this.peer?.destroy();
    this.peer = null;
  }
}
