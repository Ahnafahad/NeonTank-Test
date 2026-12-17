import Peer, { DataConnection } from 'peerjs';
import { readLagConfig, withLag } from '@/engine/multiplayer/lagSim';
import { newMatchConfig, type MatchConfig } from '@/engine/multiplayer/matchConfig';
import { PROTOCOL_VERSION } from '@/engine/multiplayer/netcodec';
import { getNickname, sanitizeNick } from '@/lib/identity';
import { clearNetlog, netlog, setRoute } from './netlog';
import { newRoomCode } from './roomCode';

// ---- Shared by host and guest -------------------------------------------------------

// Messages on the reliable, ordered JSON 'ctrl' channel. Game data (snapshots/inputs)
// travels as raw binary on the separate unreliable 'fast' channel (same RTCPeerConnection).
export type CtrlMsg =
  | { t: 'start'; seed: number; settings: Record<string, unknown>; ver: number; swap?: boolean; hn?: string; gn?: string }
  | { t: 'ready'; ver: number; resume?: boolean; nick?: string }
  | { t: 'resume' }
  | { t: 'badver'; ver: number }
  | { t: 'away'; away: boolean }
  | { t: 'ping'; ts: number }
  | { t: 'pong'; ts: number }
  | { t: 'gameover'; winner: 1 | 2; scores: { p1: number; p2: number }; over?: boolean } // a round ended; over = the series is decided
  | { t: 'round'; t0: number } // host: next round of the series starts now (t0 = host sim clock, ms)
  | { t: 'rematch' };

// Namespace on the shared public PeerJS cloud so a room code can't clash with other apps.
export const PEER_PREFIX = 'neontank-';

export const RELOAD_MSG = 'Your opponent is on a different version of the game. Reload the page to update, then try again.';
export const GRACE_MS = 5000; // how long a dropped guest has to come back before the match ends

const STUN: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

/** ICE config: Google STUN + short-lived TURN from /api/turn. Any failure falls back to STUN only. */
export async function rtcConfig(): Promise<RTCConfiguration> {
  const iceServers: RTCIceServer[] = [...STUN];
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 3000);
  try {
    const res = await fetch('/api/turn', { method: 'POST', cache: 'no-store', signal: ctl.signal });
    if (res.ok) {
      const data = (await res.json()) as { iceServers?: RTCIceServer[] };
      if (Array.isArray(data.iceServers)) iceServers.push(...data.iceServers);
    }
    const hasTurn = iceServers.some((s) => [s.urls].flat().some((u) => /^turns?:/.test(u)));
    netlog('turn.config', hasTurn ? 'relay available' : 'stun only');
  } catch {
    netlog('turn.config', 'fetch failed or timed out: stun only');
  } finally {
    clearTimeout(timer);
  }
  return { iceServers };
}

/** Structural check for ctrl messages coming off the wire. */
export function isCtrl(d: unknown): d is CtrlMsg {
  return !!d && typeof d === 'object' && typeof (d as { t?: unknown }).t === 'string';
}

/** The unreliable game-data channel: created on the ctrl connection's own RTCPeerConnection. */
export const FAST_CHANNEL_INIT: RTCDataChannelInit = { ordered: false, maxRetransmits: 0 };

export function toArrayBuffer(d: unknown): ArrayBuffer | null {
  if (d instanceof ArrayBuffer) return d;
  if (ArrayBuffer.isView(d)) return d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer;
  return null;
}

export const PING_MS = 1000;
export const DEAD_AFTER_MS = 5000;
export const AWAY_DEAD_AFTER_MS = 30000; // a backgrounded peer's timers are throttled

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
          const types = [localType, remoteType];
          const kind = types.includes('relay') ? 'relay' : types.some((t) => t === 'srflx' || t === 'prflx') ? 'srflx' : 'host';
          setRoute(kind);
          netlog(`${tag}.ice.selected`, kind);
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
  private fast: RTCDataChannel | null = null;
  private roomCode = newRoomCode();
  private joined = false;
  private guestReady = false;
  private guestNick = '';
  private matches = 0;
  private inMatch = false; // a match is live: a dropped guest gets GRACE_MS to come back
  private inGrace = false;
  private peerAway = false;
  private guestId: string | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private joinTimer: ReturnType<typeof setTimeout> | null = null;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private sigTimer: ReturnType<typeof setTimeout> | null = null;
  private lastRx = 0;
  private rtt = 0;
  private sendFastLagged = withLag((b) => {
    const f = this.fast;
    if (f?.readyState === 'open' && f.bufferedAmount < 65536) {
      try {
        f.send(b);
      } catch {
        /* channel closing */
      }
    }
  }, readLagConfig());

  matchConfig: MatchConfig | null = null;

  private onJoin?: (guestId: string) => void;
  private onLeave?: (guestId: string) => void;
  private onReady?: () => void;
  private onFast?: (buf: ArrayBuffer) => void;
  private onCtrlMsg?: (msg: CtrlMsg) => void;
  private onLost?: () => void;
  private onResumed?: () => void;
  private onSignal?: (message: string) => void;
  private onBadVersion?: () => void;

  getRoomCode(): string {
    return this.roomCode;
  }

  async startHosting(): Promise<void> {
    clearNetlog();
    const config = await rtcConfig();
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await this.openPeer(attempt + 1, config);
        return;
      } catch (e) {
        // Code already taken on the shared signaling server: pick another and retry.
        if ((e as { type?: string }).type !== 'unavailable-id' || attempt === 2) throw e;
        this.peer?.destroy();
        this.peer = null;
        this.roomCode = newRoomCode();
      }
    }
  }

  private openPeer(attempt: number, config: RTCConfiguration): Promise<void> {
    return new Promise((resolve, reject) => {
      let opened = false;
      const timeout = setTimeout(() => {
        netlog('host.timeout', 'signaling open expired after 20000ms');
        this.peer?.destroy();
        this.peer = null;
        reject(new Error('Could not reach the connection service. Check your internet and try again.'));
      }, 20000);

      const peerId = PEER_PREFIX + this.roomCode;
      const peer = new Peer(peerId, { config });
      this.peer = peer;
      netlog('host.peer.create', `attempt=${attempt}`);

      peer.on('open', () => {
        clearTimeout(timeout);
        netlog('host.peer.open');
        if (!opened) {
          opened = true;
          resolve();
        }
      });
      peer.on('connection', (conn) => this.accept(conn));
      peer.on('error', (err) => {
        netlog('host.peer.error', `${err.type}: ${err.message}`);
        if (!opened) {
          clearTimeout(timeout);
          if (err.type === 'unavailable-id') return reject(err);
          return reject(new Error(err.type === 'network' || err.type === 'server-error'
            ? 'Could not reach the connection service. Try again in a moment.'
            : 'Connection error. Please try again.'));
        }
        // After open: a signaling problem. The live P2P link doesn't need it, a waiting room does.
        if (err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error' || err.type === 'socket-closed') {
          this.watchSignal(peer);
        }
      });
      peer.on('disconnected', () => {
        netlog('host.peer.disconnected', `destroyed=${peer.destroyed}`);
        this.watchSignal(peer);
      });
      peer.on('close', () => netlog('host.peer.close'));
    });
  }

  /** Signaling dropped: reconnect with capped exponential backoff, then report if nobody has joined. */
  private watchSignal(peer: Peer): void {
    if (this.sigTimer !== null || peer.destroyed) return;
    let attempt = 0;
    const tick = () => {
      this.sigTimer = null;
      if (peer.destroyed || !peer.disconnected) return;
      if (attempt >= 6) {
        netlog('host.signal.lost', `gave up after ${attempt} attempts`);
        if (!this.joined && !this.inGrace) this.onSignal?.('Lost the connection service. Your room code no longer works. Tap Retry for a new room.');
        return;
      }
      attempt++;
      netlog('host.signal.reconnect', `attempt=${attempt}`);
      try {
        peer.reconnect();
      } catch {
        /* retried on the next tick */
      }
      this.sigTimer = setTimeout(tick, Math.min(1000 * 2 ** attempt, 8000));
    };
    tick();
  }

  private accept(conn: DataConnection): void {
    netlog('host.peer.connection', `label=${conn.label}`);
    if (conn.label !== 'ctrl') {
      netlog('host.dc.reject', `label=${conn.label} reason=unexpected`);
      return void conn.close();
    }
    if (this.ctrl) {
      // A half-open handshake (e.g. a guest retrying) must not block the slot; a live guest does.
      if (this.joined) {
        netlog('host.dc.reject', 'label=ctrl reason=already-occupied');
        return void conn.close();
      }
      netlog('host.dc.replace', 'half-open ctrl replaced by a new attempt');
      this.teardownLink();
    }
    this.ctrl = conn;
    this.joinTimer = setTimeout(() => {
      netlog('host.timeout', `guest handshake expired after 15000ms (ctrlOpen=${Boolean(this.ctrl?.open)} fastOpen=${this.fast?.readyState === 'open'})`);
      this.linkLost();
    }, 15000);

    attachRtcLogging(conn, 'host');

    // The guest opens 'fast' on this same RTCPeerConnection. PeerJS's own ondatachannel would treat
    // it as the ctrl channel, so route by label.
    const pc = conn.peerConnection as RTCPeerConnection | null;
    if (pc) {
      const orig = pc.ondatachannel;
      pc.ondatachannel = (ev) => {
        if (ev.channel.label === 'fast') this.adoptFast(conn, ev.channel);
        else orig?.call(pc, ev);
      };
    } else {
      netlog('host.pc.missing');
    }

    conn.on('open', () => {
      netlog('host.dc.open', 'label=ctrl');
      this.checkJoined();
    });
    conn.on('data', (data) => {
      if (this.ctrl !== conn) return;
      this.lastRx = performance.now();
      if (isCtrl(data)) this.handleCtrl(data);
    });
    conn.on('close', () => {
      netlog('host.dc.close', 'label=ctrl');
      if (this.ctrl === conn) this.linkLost();
    });
    conn.on('error', (err) => {
      netlog('host.dc.error', `label=ctrl ${err.type}: ${err.message}`);
      if (this.ctrl === conn) this.linkLost();
    });
  }

  private adoptFast(conn: DataConnection, ch: RTCDataChannel): void {
    if (this.ctrl !== conn || this.fast) return void ch.close();
    ch.binaryType = 'arraybuffer';
    this.fast = ch;
    ch.onopen = () => {
      netlog('host.dc.open', 'label=fast');
      this.checkJoined();
    };
    ch.onmessage = (e) => {
      if (this.fast !== ch) return;
      this.lastRx = performance.now();
      const buf = toArrayBuffer(e.data);
      if (buf) this.onFast?.(buf);
    };
    ch.onclose = () => {
      netlog('host.dc.close', 'label=fast');
      if (this.fast === ch) this.linkLost();
    };
    ch.onerror = () => netlog('host.dc.error', 'label=fast');
    if (ch.readyState === 'open') ch.onopen(new Event('open'));
  }

  private checkJoined(): void {
    if (this.joined || !this.ctrl?.open || this.fast?.readyState !== 'open') return;
    this.joined = true;
    if (this.joinTimer) clearTimeout(this.joinTimer);
    this.joinTimer = null;
    this.lastRx = performance.now();
    this.pingTimer = setInterval(() => {
      if (performance.now() - this.lastRx > (this.peerAway ? AWAY_DEAD_AFTER_MS : DEAD_AFTER_MS)) {
        netlog('host.timeout', 'guest heartbeat expired');
        return this.linkLost();
      }
      this.sendCtrl({ t: 'ping', ts: performance.now() });
    }, PING_MS);
    this.guestId = this.ctrl.peer;
    netlog('host.joined', this.inGrace ? 'returning guest' : '');
    if (!this.inGrace) this.onJoin?.(this.ctrl.peer);
  }

  private handleCtrl(msg: CtrlMsg): void {
    switch (msg.t) {
      case 'ping':
        this.sendCtrl({ t: 'pong', ts: msg.ts });
        break;
      case 'pong': {
        const sample = performance.now() - msg.ts;
        this.rtt = this.rtt ? this.rtt * 0.7 + sample * 0.3 : sample;
        break;
      }
      case 'away':
        this.peerAway = !!msg.away;
        this.onCtrlMsg?.(msg);
        break;
      case 'ready':
        if (msg.ver !== PROTOCOL_VERSION) {
          netlog('host.version', `guest=${msg.ver} host=${PROTOCOL_VERSION}`);
          this.sendCtrl({ t: 'badver', ver: PROTOCOL_VERSION });
          this.onBadVersion?.();
          setTimeout(() => this.linkLost(), 500);
        } else if (msg.resume) {
          if (!this.inGrace) break;
          if (this.graceTimer) clearTimeout(this.graceTimer);
          this.graceTimer = null;
          this.inGrace = false;
          netlog('host.resumed');
          this.sendCtrl({ t: 'resume' });
          this.onResumed?.();
        } else if (!this.inGrace) {
          this.guestNick = sanitizeNick(msg.nick);
          this.guestReady = true;
          this.onReady?.();
        }
        break;
      default:
        this.onCtrlMsg?.(msg);
    }
  }

  /** Close the current guest link without telling anyone. */
  private teardownLink(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.joinTimer) clearTimeout(this.joinTimer);
    this.pingTimer = this.joinTimer = null;
    const { ctrl, fast } = this;
    this.ctrl = this.fast = null;
    this.joined = this.guestReady = this.peerAway = false;
    this.rtt = 0;
    if (fast) fast.onclose = fast.onmessage = fast.onopen = null;
    try {
      fast?.close();
    } catch {
      /* already closed */
    }
    ctrl?.close();
  }

  /** The guest's link died. In a live match they get GRACE_MS to come back; otherwise they are gone. */
  private linkLost(): void {
    if (!this.ctrl && !this.fast) return;
    const wasJoined = this.joined;
    const guestId = this.guestId ?? this.ctrl?.peer ?? '';
    this.teardownLink();
    if (this.inGrace) return; // a returning guest's retry failed; the grace clock keeps running
    if (wasJoined && this.inMatch) {
      this.inGrace = true;
      netlog('host.grace.start', `${GRACE_MS}ms`);
      this.onLost?.();
      this.graceTimer = setTimeout(() => {
        netlog('host.grace.expired');
        this.graceTimer = null;
        this.inGrace = false;
        this.inMatch = false;
        this.teardownLink();
        this.onLeave?.(guestId);
      }, GRACE_MS);
    } else if (wasJoined) {
      this.onLeave?.(guestId);
    }
  }

  sendCtrl(msg: CtrlMsg): void {
    try {
      if (this.ctrl?.open) this.ctrl.send(msg);
    } catch (e) {
      netlog('host.send.error', e instanceof Error ? e.message : 'ctrl send failed');
    }
  }

  sendFast(buf: ArrayBuffer): void {
    this.sendFastLagged(buf);
  }

  /** New seed + the host's current gameplay settings, announced to the guest. */
  startMatch(settings: object): MatchConfig {
    const cfg = newMatchConfig(settings, this.matches++ % 2 === 1, getNickname(), this.guestNick); // every other match swaps sides
    this.matchConfig = cfg;
    this.inMatch = true;
    this.sendCtrl({ t: 'start', seed: cfg.seed, settings: cfg.settings, ver: PROTOCOL_VERSION, swap: cfg.swap, hn: cfg.hostNick, gn: cfg.guestNick });
    return cfg;
  }

  /** The match is over: a disconnect from now on is a plain leave, not a reconnect case. */
  matchEnded(): void {
    this.inMatch = false;
  }

  getRtt(): number {
    return Math.round(this.rtt);
  }

  isGuestReady(): boolean {
    return this.guestReady;
  }

  onGuestJoined(cb: (guestId: string) => void): void { this.onJoin = cb; }
  onGuestLeft(cb: (guestId: string) => void): void { this.onLeave = cb; }
  onGuestReady(cb: () => void): void { this.onReady = cb; }
  onGuestLost(cb: () => void): void { this.onLost = cb; }
  onGuestResumed(cb: () => void): void { this.onResumed = cb; }
  onSignalLost(cb: (message: string) => void): void { this.onSignal = cb; }
  onVersionMismatch(cb: () => void): void { this.onBadVersion = cb; }
  onFastData(cb: (buf: ArrayBuffer) => void): void { this.onFast = cb; }
  onCtrl(cb: (msg: CtrlMsg) => void): void { this.onCtrlMsg = cb; }

  destroy(): void {
    this.onJoin = this.onLeave = this.onReady = this.onFast = this.onCtrlMsg = undefined;
    this.onLost = this.onResumed = this.onSignal = this.onBadVersion = undefined;
    if (this.graceTimer) clearTimeout(this.graceTimer);
    if (this.sigTimer) clearTimeout(this.sigTimer);
    this.graceTimer = this.sigTimer = null;
    this.inGrace = this.inMatch = false;
    this.teardownLink();
    this.peer?.destroy();
    this.peer = null;
  }
}
