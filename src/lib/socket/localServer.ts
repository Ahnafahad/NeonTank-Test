import Peer, { DataConnection } from 'peerjs';
import { readLagConfig, withLag } from '@/engine/multiplayer/lagSim';
import { newMatchConfig, type MatchConfig } from '@/engine/multiplayer/matchConfig';
import { PROTOCOL_VERSION, withAck } from '@/engine/multiplayer/netcodec';
import { getNickname, sanitizeNick } from '@/lib/identity';
import { clearNetlog, netlog, setRoute } from './netlog';
import { newRoomCode } from './roomCode';

// ---- Shared by host and guest -------------------------------------------------------

// Messages on the reliable, ordered JSON 'ctrl' channel. Game data (snapshots/inputs)
// travels as raw binary on the separate unreliable 'fast' channel (same RTCPeerConnection).
export type CtrlMsg =
  | { t: 'start'; seed: number; settings: Record<string, unknown>; ver: number; swap?: boolean; nicks?: string[]; slot?: number }
  | { t: 'ready'; ver: number; resume?: boolean; nick?: string; slot?: number } // slot: which seat a reconnecting guest held
  | { t: 'resume' }
  | { t: 'badver'; ver: number }
  | { t: 'full' } // host -> would-be guest: no seat left
  | { t: 'abort' } // host -> guests: the countdown is off (someone left before the match began)
  | { t: 'away'; away: boolean; rc?: boolean; slot?: number } // rc: because a peer is reconnecting; slot is stamped by the host on receipt
  | { t: 'gone'; slot: number } // host -> guests: this guest left for good, its tank is out
  | { t: 'ping'; ts: number }
  | { t: 'pong'; ts: number }
  | { t: 'gameover'; winner: 1 | 2;  // winner = team (1 = A, 2 = B)
    scores: { p1: number; p2: number }; over?: boolean } // a round ended; over = the series is decided
  | { t: 'round'; t0: number } // host: next round of the series starts now (t0 = host sim clock, ms)
  | { t: 'rematch'; slot?: number };

// Namespace on the shared public PeerJS cloud so a room code can't clash with other apps.
export const PEER_PREFIX = 'neontank-';

export const RELOAD_MSG = 'The other players are on a different version of the game. Reload the page to update, then try again.';
export const GRACE_MS = 5000; // how long a dropped guest has to come back before it is out of the match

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

/** One guest connection. `slot` 0 = not seated yet (a returning guest is seated by its `ready` resume). */
class Link {
  slot = 0;
  ctrl: DataConnection;
  fast: RTCDataChannel | null = null;
  joined = false;
  ready = false;
  away = false;
  nick = '';
  rtt = 0;
  lastRx = 0;
  pingTimer: ReturnType<typeof setInterval> | null = null;
  joinTimer: ReturnType<typeof setTimeout> | null = null;
  sendFast = withLag((b) => {
    const f = this.fast;
    if (f?.readyState === 'open' && f.bufferedAmount < 65536) {
      try {
        f.send(b);
      } catch {
        /* channel closing */
      }
    }
  }, readLagConfig());
  constructor(ctrl: DataConnection) {
    this.ctrl = ctrl;
  }
}

export interface RosterEntry { slot: number; nick: string; ready: boolean }

export class LocalMultiplayerServer {
  private peer: Peer | null = null;
  private roomCode = newRoomCode();
  private links = new Set<Link>(); // live connections (seated or not)
  private seats: (Link | null)[] = [null, null, null, null]; // by slot; [0] is the host and stays empty
  private graces = new Map<number, ReturnType<typeof setTimeout>>(); // slot -> GRACE_MS timer
  private maxGuests = 1;
  private matches = 0;
  private inMatch = false; // a match is live: a dropped guest gets GRACE_MS to come back
  private sigTimer: ReturnType<typeof setTimeout> | null = null;

  matchConfig: MatchConfig | null = null;

  private onJoin?: (slot: number) => void;
  private onLeave?: (slot: number) => void;
  private onReady?: (slot: number) => void;
  private onFast?: (slot: number, buf: ArrayBuffer) => void;
  private onCtrlMsg?: (msg: CtrlMsg) => void;
  private onLost?: (slot: number) => void;
  private onResumed?: (slot: number) => void;
  private onSignal?: (message: string) => void;
  private onBadVersion?: () => void;
  private onRosterChange?: () => void;

  getRoomCode(): string {
    return this.roomCode;
  }

  /** `teamSize` 1 = a 1v1 room (1 guest), 2 = a 2v2 room (3 guests). */
  async startHosting(teamSize: 1 | 2 = 1): Promise<void> {
    this.maxGuests = teamSize * 2 - 1;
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

  /** Signaling dropped: reconnect with capped exponential backoff, then report if the room is still waiting for players. */
  private watchSignal(peer: Peer): void {
    if (this.sigTimer !== null || peer.destroyed) return;
    let attempt = 0;
    const tick = () => {
      this.sigTimer = null;
      if (peer.destroyed || !peer.disconnected) return;
      if (attempt >= 6) {
        netlog('host.signal.lost', `gave up after ${attempt} attempts`);
        if (!this.inMatch && this.links.size < this.maxGuests) this.onSignal?.('Lost the connection service. Your room code no longer works. Tap Retry for a new room.');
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

  /** Tell a would-be guest the room is full, then hang up. */
  private rejectFull(conn: DataConnection): void {
    netlog('host.dc.reject', 'label=ctrl reason=full');
    const bye = () => {
      try {
        conn.send({ t: 'full' });
      } catch {
        /* closing */
      }
      setTimeout(() => conn.close(), 400);
    };
    if (conn.open) bye();
    else conn.once('open', bye);
  }

  private accept(conn: DataConnection): void {
    netlog('host.peer.connection', `label=${conn.label}`);
    if (conn.label !== 'ctrl') {
      netlog('host.dc.reject', `label=${conn.label} reason=unexpected`);
      return void conn.close();
    }
    if (this.links.size >= this.maxGuests) {
      // A half-open handshake (e.g. a guest retrying) must not take a seat; a live guest does.
      const stale = [...this.links].find((l) => !l.joined);
      if (!stale) return this.rejectFull(conn);
      netlog('host.dc.replace', 'half-open ctrl replaced by a new attempt');
      this.dropLink(stale);
    }
    const L = new Link(conn);
    this.links.add(L);
    L.joinTimer = setTimeout(() => {
      netlog('host.timeout', `guest handshake expired after 15000ms (ctrlOpen=${Boolean(L.ctrl.open)} fastOpen=${L.fast?.readyState === 'open'})`);
      this.linkLost(L);
    }, 15000);

    attachRtcLogging(conn, 'host');

    // The guest opens 'fast' on this same RTCPeerConnection. PeerJS's own ondatachannel would treat
    // it as the ctrl channel, so route by label.
    const pc = conn.peerConnection as RTCPeerConnection | null;
    if (pc) {
      const orig = pc.ondatachannel;
      pc.ondatachannel = (ev) => {
        if (ev.channel.label === 'fast') this.adoptFast(L, ev.channel);
        else orig?.call(pc, ev);
      };
    } else {
      netlog('host.pc.missing');
    }

    conn.on('open', () => {
      netlog('host.dc.open', 'label=ctrl');
      this.checkJoined(L);
    });
    conn.on('data', (data) => {
      if (!this.links.has(L)) return;
      L.lastRx = performance.now();
      if (isCtrl(data)) this.handleCtrl(L, data);
    });
    conn.on('close', () => {
      netlog('host.dc.close', 'label=ctrl');
      this.linkLost(L);
    });
    conn.on('error', (err) => {
      netlog('host.dc.error', `label=ctrl ${err.type}: ${err.message}`);
      this.linkLost(L);
    });
  }

  private adoptFast(L: Link, ch: RTCDataChannel): void {
    if (!this.links.has(L) || L.fast) return void ch.close();
    ch.binaryType = 'arraybuffer';
    L.fast = ch;
    ch.onopen = () => {
      netlog('host.dc.open', 'label=fast');
      this.checkJoined(L);
    };
    ch.onmessage = (e) => {
      if (L.fast !== ch) return;
      L.lastRx = performance.now();
      const buf = toArrayBuffer(e.data);
      if (buf && L.slot) this.onFast?.(L.slot, buf);
    };
    ch.onclose = () => {
      netlog('host.dc.close', 'label=fast');
      if (L.fast === ch) this.linkLost(L);
    };
    ch.onerror = () => netlog('host.dc.error', 'label=fast');
    if (ch.readyState === 'open') ch.onopen(new Event('open'));
  }

  private checkJoined(L: Link): void {
    if (L.joined || !this.links.has(L) || !L.ctrl.open || L.fast?.readyState !== 'open') return;
    L.joined = true;
    if (L.joinTimer) clearTimeout(L.joinTimer);
    L.joinTimer = null;
    L.lastRx = performance.now();
    L.pingTimer = setInterval(() => {
      if (performance.now() - L.lastRx > (L.away ? AWAY_DEAD_AFTER_MS : DEAD_AFTER_MS)) {
        netlog('host.timeout', 'guest heartbeat expired');
        return this.linkLost(L);
      }
      this.sendCtrl({ t: 'ping', ts: performance.now() }, L);
    }, PING_MS);
    if (this.inMatch) {
      // Only a guest that held a seat may come back, and it says so with `ready` + resume (see handleCtrl).
      L.joinTimer = setTimeout(() => this.linkLost(L), 5000);
      return void netlog('host.joined', 'returning guest?');
    }
    const slot = [1, 2, 3].find((s) => s <= this.maxGuests && !this.seats[s]);
    if (!slot) return void this.dropLink(L);
    L.slot = slot;
    this.seats[slot] = L;
    netlog('host.joined', `slot=${slot}`);
    this.onJoin?.(slot);
    this.onRosterChange?.();
  }

  private handleCtrl(L: Link, msg: CtrlMsg): void {
    switch (msg.t) {
      case 'ping':
        this.sendCtrl({ t: 'pong', ts: msg.ts }, L);
        break;
      case 'pong': {
        const sample = performance.now() - msg.ts;
        L.rtt = L.rtt ? L.rtt * 0.7 + sample * 0.3 : sample;
        break;
      }
      case 'away':
        L.away = !!msg.away;
        this.onCtrlMsg?.({ ...msg, slot: L.slot });
        break;
      case 'ready':
        if (msg.ver !== PROTOCOL_VERSION) {
          netlog('host.version', `guest=${msg.ver} host=${PROTOCOL_VERSION}`);
          this.sendCtrl({ t: 'badver', ver: PROTOCOL_VERSION }, L);
          this.onBadVersion?.();
          setTimeout(() => this.linkLost(L), 500);
        } else if (msg.resume) {
          const slot = typeof msg.slot === 'number' ? msg.slot : 0;
          const grace = this.graces.get(slot);
          if (L.slot || grace === undefined) break;
          clearTimeout(grace);
          this.graces.delete(slot);
          if (L.joinTimer) clearTimeout(L.joinTimer);
          L.joinTimer = null;
          L.slot = slot;
          this.seats[slot] = L;
          netlog('host.resumed', `slot=${slot}`);
          this.sendCtrl({ t: 'resume' }, L);
          this.onResumed?.(slot);
        } else if (this.inMatch || !L.slot) {
          this.sendCtrl({ t: 'full' }, L);
          setTimeout(() => this.linkLost(L), 500);
        } else {
          L.nick = sanitizeNick(msg.nick);
          L.ready = true;
          this.onReady?.(L.slot);
          this.onRosterChange?.();
        }
        break;
      default:
        this.onCtrlMsg?.(msg.t === 'rematch' ? { ...msg, slot: L.slot } : msg);
    }
  }

  /** Close one connection without telling anyone. */
  private dropLink(L: Link): void {
    if (L.pingTimer) clearInterval(L.pingTimer);
    if (L.joinTimer) clearTimeout(L.joinTimer);
    L.pingTimer = L.joinTimer = null;
    this.links.delete(L);
    if (L.slot && this.seats[L.slot] === L) this.seats[L.slot] = null;
    const { ctrl, fast } = L;
    L.fast = null;
    if (fast) fast.onclose = fast.onmessage = fast.onopen = null;
    try {
      fast?.close();
    } catch {
      /* already closed */
    }
    ctrl.close();
  }

  /** A guest's link died. In a live match its seat is held for GRACE_MS; otherwise it is simply gone. */
  private linkLost(L: Link): void {
    if (!this.links.has(L)) return;
    const slot = L.slot;
    const wasJoined = L.joined;
    this.dropLink(L);
    if (!wasJoined || !slot) return;
    if (!this.inMatch) {
      this.onLeave?.(slot);
      return void this.onRosterChange?.();
    }
    netlog('host.grace.start', `slot=${slot} ${GRACE_MS}ms`);
    this.onLost?.(slot);
    this.graces.set(slot, setTimeout(() => {
      netlog('host.grace.expired', `slot=${slot}`);
      this.graces.delete(slot);
      if (!this.seats.some(Boolean) && !this.graces.size) this.inMatch = false;
      this.onLeave?.(slot);
    }, GRACE_MS));
  }

  /** Send a ctrl message to one guest, or to every seated guest. */
  sendCtrl(msg: CtrlMsg, to?: Link): void {
    const send = (l: Link) => {
      try {
        if (l.ctrl.open) l.ctrl.send(msg);
      } catch (e) {
        netlog('host.send.error', e instanceof Error ? e.message : 'ctrl send failed');
      }
    };
    if (to) send(to);
    else for (const l of this.links) if (l.slot) send(l);
  }

  /** Send ctrl to one slot (or everyone but `except`). */
  sendCtrlSlot(msg: CtrlMsg, slot?: number, except?: number): void {
    for (const l of this.links) if (l.slot && (slot === undefined || l.slot === slot) && l.slot !== except) this.sendCtrl(msg, l);
  }

  /** Broadcast a snapshot; `ackOf(slot)` patches in each guest's own input ack. */
  sendFast(buf: ArrayBuffer, ackOf?: (slot: number) => number): void {
    for (const l of this.links) if (l.slot) l.sendFast(ackOf ? withAck(buf, ackOf(l.slot)) : buf);
  }

  /** New seed + the host's current gameplay settings, announced to every seated guest. */
  startMatch(settings: object, teamSize: 1 | 2 = this.maxGuests === 3 ? 2 : 1): MatchConfig {
    const nicks = [getNickname(), '', '', ''];
    for (const l of this.links) if (l.slot) nicks[l.slot] = l.nick;
    const cfg = newMatchConfig(settings, this.matches++ % 2 === 1, nicks.slice(0, teamSize * 2), teamSize); // every other match swaps sides
    this.matchConfig = cfg;
    this.inMatch = true;
    for (const l of this.links) if (l.slot) this.sendCtrl({ t: 'start', seed: cfg.seed, settings: cfg.settings, ver: PROTOCOL_VERSION, swap: cfg.swap, nicks: cfg.nicks, slot: l.slot }, l);
    return cfg;
  }

  /** The countdown is off (a guest left before the match began): tell the others to go back to waiting. */
  abortStart(): void {
    this.inMatch = false;
    this.sendCtrl({ t: 'abort' });
  }

  /** The match is over: a disconnect from now on is a plain leave, not a reconnect case. */
  matchEnded(): void {
    this.inMatch = false;
  }

  /** Seated guests, by slot. */
  liveSlots(): number[] {
    return [1, 2, 3].filter((s) => this.seats[s]);
  }

  maxGuestCount(): number {
    return this.maxGuests;
  }

  hasGrace(slot: number): boolean {
    return this.graces.has(slot);
  }

  roster(): RosterEntry[] {
    return this.liveSlots().map((slot) => ({ slot, nick: this.seats[slot]!.nick, ready: this.seats[slot]!.ready }));
  }

  /** Every seat in the room is taken and every guest has said ready. */
  allReady(): boolean {
    const r = this.roster();
    return r.length === this.maxGuests && r.every((e) => e.ready);
  }

  /** Worst round-trip among the guests (ms). */
  getRtt(): number {
    let m = 0;
    for (const l of this.links) m = Math.max(m, l.rtt);
    return Math.round(m);
  }

  onGuestJoined(cb: (slot: number) => void): void { this.onJoin = cb; }
  onGuestLeft(cb: (slot: number) => void): void { this.onLeave = cb; }
  onGuestReady(cb: (slot: number) => void): void { this.onReady = cb; }
  onGuestLost(cb: (slot: number) => void): void { this.onLost = cb; }
  onGuestResumed(cb: (slot: number) => void): void { this.onResumed = cb; }
  onSignalLost(cb: (message: string) => void): void { this.onSignal = cb; }
  onVersionMismatch(cb: () => void): void { this.onBadVersion = cb; }
  onFastData(cb: (slot: number, buf: ArrayBuffer) => void): void { this.onFast = cb; }
  onCtrl(cb: (msg: CtrlMsg) => void): void { this.onCtrlMsg = cb; }
  onRoster(cb: () => void): void { this.onRosterChange = cb; }

  destroy(): void {
    this.onJoin = this.onLeave = this.onReady = this.onFast = this.onCtrlMsg = this.onRosterChange = undefined;
    this.onLost = this.onResumed = this.onSignal = this.onBadVersion = undefined;
    for (const t of this.graces.values()) clearTimeout(t);
    this.graces.clear();
    if (this.sigTimer) clearTimeout(this.sigTimer);
    this.sigTimer = null;
    this.inMatch = false;
    for (const l of [...this.links]) this.dropLink(l);
    this.peer?.destroy();
    this.peer = null;
  }
}
