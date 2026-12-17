import { LocalMultiplayerServer, type CtrlMsg } from '../../lib/socket/localServer';
import { LocalMultiplayerClient } from '../../lib/socket/localClient';
import { netlog, getRoute, type Route } from '../../lib/socket/netlog';
import type { MatchConfig } from './matchConfig';
import {
  MSG_INPUT,
  MSG_SNAPSHOT,
  decodeInputs,
  decodeSnapshot,
  encodeInputs,
  msgType,
  type NetInput,
  type NetSnapshot,
} from './netcodec';

export type LANRole = 'host' | 'guest';

export interface LANNetworkCallbacks {
  onInputs?: (latestSeq: number, inputs: NetInput[]) => void; // host: guest inputs
  onSnapshot?: (snapshot: NetSnapshot) => void; // guest: authoritative host state
  onGameOver?: (winner: 1 | 2, scores: { p1: number; p2: number }, over: boolean) => void; // guest: a round ended (over = series decided)
  onRound?: (t0: number) => void; // guest: the host started the next round
  onStart?: (cfg: MatchConfig) => void; // a (re)match is starting
  onRematch?: () => void; // opponent asked for a rematch
  onConnectionLost?: () => void;
  /** The opponent's link state: dropped and redialing, or switched away / back (backgrounded tab). */
  onPeerStatus?: (status: 'reconnecting' | 'ok' | 'away') => void;
}

/**
 * Host-authoritative P2P game link (PeerJS). The host runs the simulation and sends
 * snapshots; the guest sends inputs. Binary game data goes over the unreliable 'fast'
 * channel, everything else over the reliable 'ctrl' channel.
 */
export class LANNetworkManager {
  private role: LANRole;
  private server: LocalMultiplayerServer | null = null;
  private client: LocalMultiplayerClient | null = null;
  private callbacks: LANNetworkCallbacks = {};
  private assignedTankId: number;
  private wantRematch = false;
  private peerWantsRematch = false;
  private hostSettings: object = {};
  private decodeErrors = 0;

  constructor(role: LANRole, serverOrClient: LocalMultiplayerServer | LocalMultiplayerClient) {
    this.role = role;
    this.assignedTankId = role === 'host' ? 1 : 2;

    if (role === 'host' && serverOrClient instanceof LocalMultiplayerServer) {
      this.server = serverOrClient;
      serverOrClient.onFastData((buf) => this.onFast(buf));
      serverOrClient.onCtrl((msg) => this.onCtrl(msg));
      serverOrClient.onGuestLeft(() => this.callbacks.onConnectionLost?.());
      serverOrClient.onGuestLost(() => this.callbacks.onPeerStatus?.('reconnecting'));
      serverOrClient.onGuestResumed(() => this.callbacks.onPeerStatus?.('ok'));
    } else if (role === 'guest' && serverOrClient instanceof LocalMultiplayerClient) {
      this.client = serverOrClient;
      serverOrClient.onFastData((buf) => this.onFast(buf));
      serverOrClient.onCtrl((msg) => this.onCtrl(msg));
      serverOrClient.onDisconnect(() => this.callbacks.onConnectionLost?.());
      serverOrClient.onReconnectStart(() => this.callbacks.onPeerStatus?.('reconnecting'));
      serverOrClient.onReconnectDone(() => this.callbacks.onPeerStatus?.('ok'));
    } else {
      throw new Error('[LANNetworkManager] Invalid role/server/client combination');
    }
  }

  private onFast(buf: ArrayBuffer): void {
    try {
      const type = msgType(buf);
      if (type === MSG_INPUT && this.server) {
        const { latestSeq, inputs } = decodeInputs(buf);
        this.callbacks.onInputs?.(latestSeq, inputs);
      } else if (type === MSG_SNAPSHOT && this.client) {
        this.callbacks.onSnapshot?.(decodeSnapshot(buf));
      }
    } catch (e) {
      // Malformed, truncated or wrong-version packet from the peer: drop it, but count it.
      this.decodeErrors++;
      if (this.decodeErrors === 1 || this.decodeErrors % 100 === 0) {
        netlog('net.decode.error', `count=${this.decodeErrors} ${e instanceof Error ? e.message : ''}`);
      }
    }
  }

  private onCtrl(msg: CtrlMsg): void {
    switch (msg.t) {
      case 'start':
        this.wantRematch = this.peerWantsRematch = false;
        this.callbacks.onStart?.(this.client?.matchConfig ?? { seed: msg.seed, settings: msg.settings, swap: false, hostNick: '', guestNick: '' });
        break;
      case 'away':
        this.callbacks.onPeerStatus?.(msg.away ? 'away' : 'ok');
        break;
      case 'gameover':
        this.callbacks.onGameOver?.(msg.winner, msg.scores, msg.over !== false);
        break;
      case 'round':
        if (Number.isFinite(msg.t0)) this.callbacks.onRound?.(msg.t0);
        break;
      case 'rematch':
        this.peerWantsRematch = true;
        this.callbacks.onRematch?.();
        if (this.wantRematch && this.server) this.startMatch(this.hostSettings);
        break;
    }
  }

  /** Merge handlers; pass `undefined` for a key to clear it. */
  public setCallbacks(callbacks: LANNetworkCallbacks): void {
    this.callbacks = { ...this.callbacks, ...callbacks };
  }

  public getRole(): LANRole {
    return this.role;
  }

  public getAssignedTankId(): number {
    return this.assignedTankId;
  }

  public isHost(): boolean {
    return this.role === 'host';
  }

  public isGuest(): boolean {
    return this.role === 'guest';
  }

  public getMatchConfig(): MatchConfig | null {
    return (this.server ?? this.client)?.matchConfig ?? null;
  }

  /** Guest -> host: the last few inputs (redundancy covers a dropped packet). */
  public sendInputs(latestSeq: number, inputs: NetInput[]): void {
    this.client?.sendFast(encodeInputs(latestSeq, inputs));
  }

  /** Host -> guest: an already-encoded snapshot. */
  public sendSnapshot(buf: ArrayBuffer): void {
    this.server?.sendFast(buf);
  }

  /** This tab went to the background (or came back): tell the opponent so they pause instead of freezing. */
  public sendAway(away: boolean): void {
    (this.server ?? this.client)?.sendCtrl({ t: 'away', away });
  }

  public getRoute(): Route {
    return getRoute();
  }

  /** Host: a round ended. `over` = the whole series is decided (a later disconnect is then a plain leave). */
  public sendGameOver(winner: 1 | 2, scores: { p1: number; p2: number }, over: boolean): void {
    if (over) this.server?.matchEnded();
    this.server?.sendCtrl({ t: 'gameover', winner, scores, over });
  }

  /** Host: the next round of the series starts now. */
  public sendRound(t0: number): void {
    this.server?.sendCtrl({ t: 'round', t0 });
  }

  /** Host: begin a new match (fresh seed) and tell the guest. */
  public startMatch(settings: object): void {
    if (!this.server) return;
    const cfg = this.server.startMatch(settings);
    this.wantRematch = this.peerWantsRematch = false;
    this.callbacks.onStart?.(cfg);
  }

  /** Either side clicked Rematch. The host starts the match once both have asked. */
  public requestRematch(settings: object): void {
    this.wantRematch = true;
    if (this.server) {
      this.hostSettings = settings;
      if (this.peerWantsRematch) this.startMatch(settings);
      else this.server.sendCtrl({ t: 'rematch' });
    } else {
      this.client?.sendCtrl({ t: 'rematch' });
    }
  }

  public getRtt(): number {
    return (this.server ?? this.client)?.getRtt() ?? 0;
  }

  public disconnect(): void {
    this.server?.destroy();
    this.client?.destroy();
    this.server = this.client = null;
  }

  public isConnected(): boolean {
    return this.role === 'host' ? this.server !== null : !!this.client?.isConnected();
  }
}

// Singleton instance for the current online match
let instance: LANNetworkManager | null = null;

export function createLANNetworkManager(
  role: LANRole,
  serverOrClient: LocalMultiplayerServer | LocalMultiplayerClient
): LANNetworkManager {
  instance?.disconnect();
  instance = new LANNetworkManager(role, serverOrClient);
  return instance;
}

export function destroyLANNetworkManager(): void {
  instance?.disconnect();
  instance = null;
}
