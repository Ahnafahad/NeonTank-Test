import { LocalMultiplayerServer, type CtrlMsg } from '../../lib/socket/localServer';
import { LocalMultiplayerClient } from '../../lib/socket/localClient';
import { netlog, getRoute, type Route } from '../../lib/socket/netlog';
import { parseMatchConfig, type MatchConfig } from './matchConfig';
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
  onInputs?: (slot: number, latestSeq: number, inputs: NetInput[]) => void; // host: one guest's inputs
  onSnapshot?: (snapshot: NetSnapshot) => void; // guest: authoritative host state
  onGameOver?: (winner: 1 | 2, scores: { p1: number; p2: number }, over: boolean) => void; // guest: a round ended (over = series decided)
  onRound?: (t0: number) => void; // guest: the host started the next round
  onStart?: (cfg: MatchConfig) => void; // a (re)match is starting
  onRematch?: () => void; // opponent asked for a rematch
  onConnectionLost?: (reason?: string) => void; // the match cannot go on (1v1: the opponent left; 2v2 host: everyone left; 2v2 guest: the host left)
  onSlotLeft?: (slot: number) => void; // 2v2: a guest left for good, its tank is out and the match goes on
  /** The opponent's link state: dropped and redialing, or switched away / back (backgrounded tab). */
  onPeerStatus?: (status: 'reconnecting' | 'ok' | 'away') => void;
}

/**
 * Host-authoritative P2P game link (PeerJS), star topology: 1 guest (1v1) or 3 (2v2). The host runs the
 * simulation and sends snapshots to every guest; each guest sends inputs. Binary game data goes over the unreliable 'fast'
 * channel, everything else over the reliable 'ctrl' channel.
 */
export class LANNetworkManager {
  private role: LANRole;
  private server: LocalMultiplayerServer | null = null;
  private client: LocalMultiplayerClient | null = null;
  private callbacks: LANNetworkCallbacks = {};
  private wantRematch = false;
  private rematchSlots = new Set<number>(); // host: guests that asked for a rematch
  private peerWantsRematch = false;
  private hostSettings: object = {};
  private decodeErrors = 0;
  // host: who is making the match pause (a tab in the background / a link in its reconnect grace)
  private hostAway = false;
  private awaySlots = new Set<number>();
  private lostSlots = new Set<number>();

  constructor(role: LANRole, serverOrClient: LocalMultiplayerServer | LocalMultiplayerClient) {
    this.role = role;

    if (role === 'host' && serverOrClient instanceof LocalMultiplayerServer) {
      this.server = serverOrClient;
      serverOrClient.onFastData((slot, buf) => this.onFast(buf, slot));
      serverOrClient.onCtrl((msg) => this.onCtrl(msg));
      serverOrClient.onGuestLeft((slot) => this.guestGone(slot));
      serverOrClient.onGuestLost((slot) => { this.lostSlots.add(slot); this.peerState(); });
      serverOrClient.onGuestResumed((slot) => { this.lostSlots.delete(slot); this.peerState(); });
    } else if (role === 'guest' && serverOrClient instanceof LocalMultiplayerClient) {
      this.client = serverOrClient;
      serverOrClient.onFastData((buf) => this.onFast(buf, 0));
      serverOrClient.onCtrl((msg) => this.onCtrl(msg));
      serverOrClient.onDisconnect(() => this.callbacks.onConnectionLost?.());
      serverOrClient.onReconnectStart(() => this.callbacks.onPeerStatus?.('reconnecting'));
      serverOrClient.onReconnectDone(() => this.callbacks.onPeerStatus?.('ok'));
    } else {
      throw new Error('[LANNetworkManager] Invalid role/server/client combination');
    }
  }

  private onFast(buf: ArrayBuffer, slot: number): void {
    try {
      const type = msgType(buf);
      if (type === MSG_INPUT && this.server) {
        const { latestSeq, inputs } = decodeInputs(buf);
        this.callbacks.onInputs?.(slot, latestSeq, inputs);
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
        this.rematchSlots.clear();
        this.callbacks.onStart?.(this.client?.matchConfig ?? parseMatchConfig(msg.seed, msg.settings, msg) ?? { seed: msg.seed, settings: msg.settings, swap: false, nicks: [], teamSize: 1, slot: 1 });
        break;
      case 'away':
        if (this.server) {
          if (msg.away) this.awaySlots.add(msg.slot ?? 0);
          else this.awaySlots.delete(msg.slot ?? 0);
          this.peerState();
        } else this.callbacks.onPeerStatus?.(msg.away ? (msg.rc ? 'reconnecting' : 'away') : 'ok');
        break;
      case 'gone':
        this.callbacks.onSlotLeft?.(msg.slot);
        break;
      case 'gameover':
        this.callbacks.onGameOver?.(msg.winner, msg.scores, msg.over !== false);
        break;
      case 'round':
        if (Number.isFinite(msg.t0)) this.callbacks.onRound?.(msg.t0);
        break;
      case 'rematch':
        this.peerWantsRematch = true;
        if (this.server && msg.slot) this.rematchSlots.add(msg.slot);
        this.callbacks.onRematch?.();
        this.maybeRematch();
        break;
    }
  }

  /** Host: recompute who pauses the match, tell this screen and every guest. */
  private peerState(): void {
    if (!this.server) return;
    const rc = this.lostSlots.size > 0;
    const away = this.awaySlots.size > 0;
    this.callbacks.onPeerStatus?.(rc ? 'reconnecting' : away ? 'away' : 'ok');
    this.server.sendCtrl({ t: 'away', away: rc || away || this.hostAway, rc });
  }

  /** Host: a guest left for good. */
  private guestGone(slot: number): void {
    const server = this.server;
    if (!server) return;
    this.lostSlots.delete(slot);
    this.awaySlots.delete(slot);
    this.rematchSlots.delete(slot);
    if (!server.liveSlots().length && ![1, 2, 3].some((s) => server.hasGrace(s))) return void this.callbacks.onConnectionLost?.();
    if (server.maxGuestCount() === 1) return void this.callbacks.onConnectionLost?.();
    server.sendCtrl({ t: 'gone', slot });
    this.callbacks.onSlotLeft?.(slot);
    this.peerState();
    this.maybeRematch();
  }

  /** Host: start the next match once the host and every guest still here have asked for it. */
  private maybeRematch(): void {
    const server = this.server;
    if (!server || !this.wantRematch) return;
    const live = server.liveSlots();
    if (live.length && live.every((s) => this.rematchSlots.has(s))) this.startMatch(this.hostSettings);
  }

  /** Merge handlers; pass `undefined` for a key to clear it. */
  public setCallbacks(callbacks: LANNetworkCallbacks): void {
    this.callbacks = { ...this.callbacks, ...callbacks };
  }

  public getRole(): LANRole {
    return this.role;
  }

  /** Tank id (1-based slot): the host drives tank 1, a guest the tank of its seat. */
  public getAssignedTankId(): number {
    return this.server ? 1 : (this.client?.matchConfig?.slot ?? 1) + 1;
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

  /** 0 = host, 1..3 = guest seat. */
  public getSlot(): number {
    return this.getAssignedTankId() - 1;
  }

  /** 1 / 2: the team (A = cyan, B = orange) this peer plays for. */
  public getMyTeam(): 1 | 2 {
    const cfg = this.getMatchConfig();
    const slot = this.getSlot();
    return (cfg?.teamSize === 2 ? slot >> 1 : slot) === 0 ? 1 : 2;
  }

  /** Guest -> host: the last few inputs (redundancy covers a dropped packet). */
  public sendInputs(latestSeq: number, inputs: NetInput[]): void {
    this.client?.sendFast(encodeInputs(latestSeq, inputs));
  }

  /** Host -> every guest: an already-encoded snapshot; `ackOf(slot)` is that guest's own input ack. */
  public sendSnapshot(buf: ArrayBuffer, ackOf: (slot: number) => number): void {
    this.server?.sendFast(buf, ackOf);
  }

  /** This tab went to the background (or came back): tell the others so they pause instead of freezing. */
  public sendAway(away: boolean): void {
    if (this.server) {
      this.hostAway = away;
      this.peerState();
    } else this.client?.sendCtrl({ t: 'away', away });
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

  /** Host: begin a new match (fresh seed) and tell the guests. */
  public startMatch(settings: object): void {
    if (!this.server) return;
    const cfg = this.server.startMatch(settings);
    this.wantRematch = this.peerWantsRematch = false;
    this.rematchSlots.clear();
    this.callbacks.onStart?.(cfg);
  }

  /** Anyone clicked Rematch. The host starts the match once it and every guest have asked. */
  public requestRematch(settings: object): void {
    this.wantRematch = true;
    if (this.server) {
      this.hostSettings = settings;
      if (this.server.liveSlots().length < this.server.maxGuestCount()) return void this.callbacks.onConnectionLost?.('A player has left, so there is no rematch. Host a new room to play again.');
      this.server.sendCtrl({ t: 'rematch' });
      this.maybeRematch();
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
