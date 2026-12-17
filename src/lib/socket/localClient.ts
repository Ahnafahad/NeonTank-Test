import Peer, { DataConnection } from 'peerjs';
import { readLagConfig, withLag } from '@/engine/multiplayer/lagSim';
import type { MatchConfig } from '@/engine/multiplayer/matchConfig';
import {
  type CtrlMsg,
  PEER_PREFIX,
  PING_MS,
  DEAD_AFTER_MS,
  attachRtcLogging,
  rtcConfig,
  toArrayBuffer,
} from './localServer';
import { clearNetlog, netlog } from './netlog';

export class LocalMultiplayerClient {
  private peer: Peer | null = null;
  private ctrl: DataConnection | null = null;
  private fast: DataConnection | null = null;
  private connected = false;
  private closed = false;
  private abort: (() => void) | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private lastRx = 0;
  private rtt = 0;
  private sendFastLagged = withLag((b) => {
    if (this.fast?.open) this.fast.send(b);
  }, readLagConfig());

  matchConfig: MatchConfig | null = null;

  private onConnected?: () => void;
  private onDisconnected?: () => void;
  private onError?: (error: Error) => void;
  private onFast?: (buf: ArrayBuffer) => void;
  private onCtrlMsg?: (msg: CtrlMsg) => void;

  connect(roomCode: string): Promise<void> {
    clearNetlog();
    return new Promise((resolve, reject) => {
      let settled = false;
      let stage = 'signaling.open';
      const fail = (message: string, silent = false) => {
        if (settled) return;
        settled = true;
        if (silent) netlog('guest.abort', message);
        clearTimeout(timeout);
        this.abort = null;
        this.destroy();
        if (!silent) this.onError?.(new Error(message));
        reject(new Error(message));
      };
      this.abort = () => fail('Cancelled', true);
      const timeout = setTimeout(() => {
        netlog('guest.timeout', `expired after 30000ms in stage=${stage}`);
        fail('Connection timed out. The host may have left, or your network blocks direct connections.');
      }, 30000);

      const peer = new Peer({ config: rtcConfig() });
      this.peer = peer;
      const target = PEER_PREFIX + roomCode;
      netlog('guest.peer.create', `target=${target}`);

      peer.on('open', (id) => {
        netlog('guest.peer.open', `id=${id}`);
        stage = 'dc.ctrl.connecting';
        // Two channels: reliable JSON control, then unreliable raw binary for game data.
        netlog('guest.dc.connect', `label=ctrl target=${target}`);
        const ctrl = peer.connect(target, { label: 'ctrl', reliable: true, serialization: 'json' });
        if (!ctrl) {
          netlog('guest.dc.error', 'label=ctrl connect returned null');
          return fail('Could not start the connection.');
        }
        this.ctrl = ctrl;
        attachRtcLogging(ctrl, 'guest');
        ctrl.on('data', (d) => {
          this.lastRx = performance.now();
          this.handleCtrl(d as CtrlMsg);
        });
        ctrl.on('error', (err) => {
          netlog('guest.dc.error', `label=ctrl ${err.type}: ${err.message}`);
          fail('Connection failed. Please try again.');
        });
        ctrl.on('close', () => {
          netlog('guest.dc.close', 'label=ctrl');
          this.lost();
        });
        ctrl.on('open', () => {
          netlog('guest.dc.open', 'label=ctrl');
          stage = 'dc.fast.connecting';
          netlog('guest.dc.connect', `label=fast target=${target}`);
          const fast = peer.connect(target, { label: 'fast', reliable: false, serialization: 'raw' });
          if (!fast) {
            netlog('guest.dc.error', 'label=fast connect returned null');
            return fail('Could not start the connection.');
          }
          this.fast = fast;
          attachRtcLogging(fast, 'guest');
          fast.on('data', (d) => {
            this.lastRx = performance.now();
            const buf = toArrayBuffer(d);
            if (buf) this.onFast?.(buf);
          });
          fast.on('error', (err) => {
            netlog('guest.dc.error', `label=fast ${err.type}: ${err.message}`);
            fail('Connection failed. Please try again.');
          });
          fast.on('close', () => {
            netlog('guest.dc.close', 'label=fast');
            this.lost();
          });
          fast.on('open', () => {
            netlog('guest.dc.open', 'label=fast');
            if (settled) return;
            settled = true;
            stage = 'connected';
            clearTimeout(timeout);
            this.abort = null;
            this.connected = true;
            this.lastRx = performance.now();
            this.pingTimer = setInterval(() => {
              if (performance.now() - this.lastRx > DEAD_AFTER_MS) {
                netlog('guest.timeout', `host heartbeat expired after ${DEAD_AFTER_MS}ms`);
                return this.lost();
              }
              this.sendCtrl({ t: 'ping', ts: performance.now() });
            }, PING_MS);
            netlog('guest.connected', `target=${target}`);
            this.onConnected?.();
            resolve();
          });
        });
      });

      peer.on('error', (err) => {
        netlog('guest.peer.error', `${err.type}: ${err.message}`);
        fail(
          err.type === 'peer-unavailable'
            ? 'Room not found. Check the code and try again.'
            : err.type === 'network' || err.type === 'server-error'
              ? 'Could not reach the connection service. Try again in a moment.'
              : 'Connection error. Please try again.'
        );
      });
      peer.on('disconnected', (currentId) => {
        netlog('guest.peer.disconnected', `id=${currentId} connected=${this.connected} destroyed=${peer.destroyed}`);
        // Signaling is only needed for the handshake; once connected P2P carries on without it.
        if (!this.connected && !peer.destroyed) peer.reconnect();
      });
      peer.on('close', () => {
        netlog('guest.peer.close');
      });
    });
  }

  private lost(): void {
    if (!this.connected || this.closed) return;
    this.closed = true;
    this.destroy();
    this.onDisconnected?.();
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
      case 'start':
        this.matchConfig = { seed: msg.seed, settings: msg.settings };
        this.onCtrlMsg?.(msg);
        break;
      default:
        this.onCtrlMsg?.(msg);
    }
  }

  sendCtrl(msg: CtrlMsg): void {
    if (this.ctrl?.open) this.ctrl.send(msg);
  }

  sendFast(buf: ArrayBuffer): void {
    this.sendFastLagged(buf);
  }

  sendReady(): void {
    this.sendCtrl({ t: 'ready' });
  }

  getRtt(): number {
    return Math.round(this.rtt);
  }

  isConnected(): boolean {
    return this.connected && !!this.ctrl?.open && !!this.fast?.open;
  }

  onConnect(cb: () => void): void {
    this.onConnected = cb;
  }
  onDisconnect(cb: () => void): void {
    this.onDisconnected = cb;
  }
  onErrorReceived(cb: (error: Error) => void): void {
    this.onError = cb;
  }
  onFastData(cb: (buf: ArrayBuffer) => void): void {
    this.onFast = cb;
  }
  onCtrl(cb: (msg: CtrlMsg) => void): void {
    this.onCtrlMsg = cb;
  }

  destroy(): void {
    this.closed = true;
    this.abort?.();
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    const { ctrl, fast, peer } = this;
    this.ctrl = this.fast = this.peer = null;
    ctrl?.close();
    fast?.close();
    peer?.destroy();
  }
}
