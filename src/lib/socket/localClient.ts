import Peer, { DataConnection } from 'peerjs';
import { readLagConfig, withLag } from '@/engine/multiplayer/lagSim';
import { getNickname } from '@/lib/identity';
import { parseMatchConfig, type MatchConfig } from '@/engine/multiplayer/matchConfig';
import { PROTOCOL_VERSION } from '@/engine/multiplayer/netcodec';
import {
  type CtrlMsg,
  AWAY_DEAD_AFTER_MS,
  DEAD_AFTER_MS,
  FAST_CHANNEL_INIT,
  GRACE_MS,
  PEER_PREFIX,
  PING_MS,
  RELOAD_MSG,
  attachRtcLogging,
  isCtrl,
  rtcConfig,
  toArrayBuffer,
} from './localServer';
import { clearNetlog, netlog } from './netlog';

const CONNECT_TIMEOUT_MS = 20000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class LocalMultiplayerClient {
  private peer: Peer | null = null;
  private ctrl: DataConnection | null = null;
  private fast: RTCDataChannel | null = null;
  private roomCode = '';
  private connected = false; // the link is live right now
  private closed = false; // destroy() was called
  private reconnecting = false;
  private inMatch = false; // between `start` and `gameover`
  private peerAway = false;
  private abort: (() => void) | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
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

  private onConnected?: () => void;
  private onDisconnected?: () => void;
  private onError?: (error: Error) => void;
  private onFast?: (buf: ArrayBuffer) => void;
  private onCtrlMsg?: (msg: CtrlMsg) => void;
  private onReconnecting?: () => void;
  private onReconnected?: () => void;

  /** First connection to a room. Rejects with a human-readable reason. */
  async connect(roomCode: string): Promise<void> {
    clearNetlog();
    this.roomCode = roomCode;
    try {
      await this.dial(CONNECT_TIMEOUT_MS, false);
    } catch (e) {
      const err = e instanceof Error ? e : new Error('Connection failed');
      if (err.message !== 'Cancelled') this.onError?.(err);
      this.destroy();
      throw err;
    }
  }

  /** One connection attempt: signaling -> ctrl channel -> fast channel. Closes its own link on failure. */
  private async dial(timeoutMs: number, resume: boolean): Promise<void> {
    const config = await rtcConfig();
    if (this.closed) throw new Error('Cancelled');
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let stage = 'signaling.open';
      const fail = (message: string, silent = false) => {
        if (settled) return;
        settled = true;
        if (silent) netlog('guest.abort', message);
        clearTimeout(timeout);
        this.abort = null;
        this.dropLink();
        reject(new Error(message));
      };
      this.abort = () => fail('Cancelled', true);
      const timeout = setTimeout(() => {
        netlog('guest.timeout', `expired after ${timeoutMs}ms in stage=${stage}`);
        fail(stage === 'signaling.open'
          ? 'Could not reach the connection service. Check your internet and try again.'
          : 'Could not connect to the host. The host may have left, or your network or VPN is blocking direct connections.');
      }, timeoutMs);

      const peer = new Peer({ config });
      this.peer = peer;
      const target = PEER_PREFIX + this.roomCode;
      netlog('guest.peer.create', resume ? 'resume' : 'join');

      peer.on('open', () => {
        netlog('guest.peer.open');
        stage = 'dc.ctrl.connecting';
        const ctrl = peer.connect(target, { label: 'ctrl', reliable: true, serialization: 'json' });
        if (!ctrl) return fail('Could not start the connection.');
        this.ctrl = ctrl;
        attachRtcLogging(ctrl, 'guest');
        ctrl.on('data', (d) => {
          this.lastRx = performance.now();
          if (isCtrl(d)) this.handleCtrl(d);
        });
        ctrl.on('error', (err) => {
          netlog('guest.dc.error', `label=ctrl ${err.type}: ${err.message}`);
          if (!settled) {
            fail(err.type === 'negotiation-failed'
              ? 'Could not establish a connection. Your network or VPN is blocking peer-to-peer. Try another network or turn the VPN off.'
              : 'Connection failed. Please try again.');
          }
        });
        ctrl.on('close', () => {
          netlog('guest.dc.close', 'label=ctrl');
          if (!settled) fail('The connection closed before it was established. The host may have left, or your network blocks peer-to-peer.');
          else if (this.ctrl === ctrl) this.lost();
        });
        ctrl.on('open', () => {
          netlog('guest.dc.open', 'label=ctrl');
          stage = 'dc.fast.connecting';
          // Unreliable, unordered, no retransmits: same RTCPeerConnection, so no second ICE run.
          const pc = ctrl.peerConnection as RTCPeerConnection | null;
          if (!pc) return fail('Could not start the connection.');
          const fast = pc.createDataChannel('fast', FAST_CHANNEL_INIT);
          fast.binaryType = 'arraybuffer';
          this.fast = fast;
          fast.onmessage = (e) => {
            this.lastRx = performance.now();
            const buf = toArrayBuffer(e.data);
            if (buf) this.onFast?.(buf);
          };
          fast.onerror = () => netlog('guest.dc.error', 'label=fast');
          fast.onclose = () => {
            netlog('guest.dc.close', 'label=fast');
            if (!settled) fail('Connection failed. Please try again.');
            else if (this.fast === fast) this.lost();
          };
          fast.onopen = () => {
            netlog('guest.dc.open', 'label=fast');
            if (settled) return;
            settled = true;
            stage = 'connected';
            clearTimeout(timeout);
            this.abort = null;
            this.connected = true;
            this.lastRx = performance.now();
            this.pingTimer = setInterval(() => {
              if (performance.now() - this.lastRx > (this.peerAway ? AWAY_DEAD_AFTER_MS : DEAD_AFTER_MS)) {
                netlog('guest.timeout', 'host heartbeat expired');
                return this.lost();
              }
              this.sendCtrl({ t: 'ping', ts: performance.now() });
            }, PING_MS);
            netlog('guest.connected', resume ? 'resumed link' : '');
            if (resume) this.sendCtrl({ t: 'ready', ver: PROTOCOL_VERSION, resume: true, slot: this.matchConfig?.slot });
            else this.onConnected?.();
            resolve();
          };
        });
      });

      peer.on('error', (err) => {
        netlog('guest.peer.error', `${err.type}: ${err.message}`);
        if (settled) return;
        fail(
          err.type === 'peer-unavailable'
            ? 'Room not found. Check the code, or the host may have closed the room.'
            : err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error'
              ? 'Could not reach the connection service. Try again in a moment.'
              : 'Connection error. Please try again.'
        );
      });
      peer.on('disconnected', () => {
        netlog('guest.peer.disconnected', `connected=${this.connected}`);
        // Signaling is only needed for the handshake; once connected P2P carries on without it.
        if (!settled && !peer.destroyed) {
          setTimeout(() => {
            if (!settled && !peer.destroyed && peer.disconnected) peer.reconnect();
          }, 1000);
        }
      });
      peer.on('close', () => netlog('guest.peer.close'));
    });
  }

  /** Tear down the current link (channels, peer, heartbeat) but keep this client reusable. */
  private dropLink(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    this.connected = false;
    this.peerAway = false;
    const { ctrl, fast, peer } = this;
    this.ctrl = this.fast = this.peer = null;
    if (fast) fast.onclose = fast.onmessage = fast.onopen = null;
    try {
      fast?.close();
    } catch {
      /* already closed */
    }
    ctrl?.close();
    peer?.destroy();
  }

  private lost(): void {
    if (this.closed || !this.ctrl) return;
    this.dropLink();
    if (this.reconnecting) return; // the recovery loop redials
    if (this.inMatch) void this.recover();
    else {
      this.destroy();
      this.onDisconnected?.();
    }
  }

  /** Redial the host for GRACE_MS (+slack). The host keeps the match paused meanwhile. */
  private async recover(): Promise<void> {
    this.reconnecting = true;
    netlog('guest.reconnect.start');
    this.onReconnecting?.();
    const deadline = performance.now() + GRACE_MS + 1500;
    while (!this.closed && this.reconnecting && performance.now() < deadline) {
      if (this.connected) await sleep(100);
      else {
        try {
          await this.dial(Math.min(4000, Math.max(1500, deadline - performance.now())), true);
        } catch {
          await sleep(300);
        }
      }
    }
    if (this.closed || !this.reconnecting) return;
    netlog('guest.reconnect.failed');
    this.destroy();
    this.onDisconnected?.();
  }

  private fatal(message: string): void {
    netlog('guest.fatal', message);
    this.onError?.(new Error(message));
    this.destroy();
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
      case 'start': {
        if (msg.ver !== PROTOCOL_VERSION) return this.fatal(RELOAD_MSG);
        const cfg = parseMatchConfig(msg.seed, msg.settings, msg);
        if (!cfg) return void netlog('guest.start.invalid');
        this.matchConfig = cfg;
        this.inMatch = true;
        this.onCtrlMsg?.({ t: 'start', seed: cfg.seed, settings: cfg.settings, ver: msg.ver });
        break;
      }
      case 'badver':
        this.fatal(RELOAD_MSG);
        break;
      case 'full':
        this.fatal('Room full. All the seats in this game are taken.');
        break;
      case 'abort':
        this.inMatch = false;
        this.matchConfig = null;
        this.onCtrlMsg?.(msg);
        break;
      case 'resume':
        if (this.reconnecting) {
          this.reconnecting = false;
          netlog('guest.reconnect.ok');
          this.onReconnected?.();
        }
        break;
      case 'away':
        this.peerAway = !!msg.away;
        this.onCtrlMsg?.(msg);
        break;
      case 'gameover':
        if ((msg.winner !== 1 && msg.winner !== 2) || !Number.isFinite(msg.scores?.p1) || !Number.isFinite(msg.scores?.p2)) return;
        if (msg.over) this.inMatch = false;
        this.onCtrlMsg?.(msg);
        break;
      default:
        this.onCtrlMsg?.(msg);
    }
  }

  sendCtrl(msg: CtrlMsg): void {
    try {
      if (this.ctrl?.open) this.ctrl.send(msg);
    } catch (e) {
      netlog('guest.send.error', e instanceof Error ? e.message : 'ctrl send failed');
    }
  }

  sendFast(buf: ArrayBuffer): void {
    this.sendFastLagged(buf);
  }

  sendReady(): void {
    this.sendCtrl({ t: 'ready', ver: PROTOCOL_VERSION, nick: getNickname() });
  }

  getRtt(): number {
    return Math.round(this.rtt);
  }

  isConnected(): boolean {
    return this.connected && !!this.ctrl?.open && this.fast?.readyState === 'open';
  }

  onConnect(cb: () => void): void { this.onConnected = cb; }
  onDisconnect(cb: () => void): void { this.onDisconnected = cb; }
  onErrorReceived(cb: (error: Error) => void): void { this.onError = cb; }
  onFastData(cb: (buf: ArrayBuffer) => void): void { this.onFast = cb; }
  onCtrl(cb: (msg: CtrlMsg) => void): void { this.onCtrlMsg = cb; }
  onReconnectStart(cb: () => void): void { this.onReconnecting = cb; }
  onReconnectDone(cb: () => void): void { this.onReconnected = cb; }

  destroy(): void {
    this.closed = true;
    this.reconnecting = false;
    this.abort?.();
    this.dropLink();
  }
}
