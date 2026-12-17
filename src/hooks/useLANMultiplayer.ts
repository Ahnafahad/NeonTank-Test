import { useState, useEffect, useCallback, useRef } from 'react';
import { LocalMultiplayerServer } from '../lib/socket/localServer';
import { LocalMultiplayerClient } from '../lib/socket/localClient';
import { useSettingsStore } from '../store/useSettingsStore';

export type LANRole = 'host' | 'guest' | null;
export type LANStatus = 'idle' | 'connecting' | 'connected' | 'error' | 'disconnected';

export interface LANMultiplayerState {
  role: LANRole;
  status: LANStatus;
  roomCode: string;
  error: string | null;
  latency: number;
  isReady: boolean;
  roster: string[]; // host: nicknames of the guests in the room, in seat order ('' = still introducing itself)
  maxGuests: number; // host: guests this room waits for (1 = 1v1, 3 = 2v2)
}

const INITIAL: LANMultiplayerState = {
  role: null,
  status: 'idle',
  roomCode: '',
  error: null,
  latency: 0,
  isReady: false,
  roster: [],
  maxGuests: 1,
};

export function useLANMultiplayer() {
  const [state, setState] = useState<LANMultiplayerState>(INITIAL);

  const serverRef = useRef<LocalMultiplayerServer | null>(null);
  const clientRef = useRef<LocalMultiplayerClient | null>(null);
  const latencyIntervalRef = useRef<number | null>(null);

  const stopLatency = () => {
    if (latencyIntervalRef.current !== null) {
      clearInterval(latencyIntervalRef.current);
      latencyIntervalRef.current = null;
    }
  };

  // Tear down any previous connection before starting a new one
  const teardown = useCallback(() => {
    stopLatency();
    serverRef.current?.destroy();
    clientRef.current?.destroy();
    serverRef.current = null;
    clientRef.current = null;
  }, []);

  // Start hosting
  const startHosting = useCallback(async (teamSize: 1 | 2 = 1) => {
    teardown();
    const server = new LocalMultiplayerServer();
    serverRef.current = server;
    try {
      setState({ ...INITIAL, role: 'host', status: 'connecting', maxGuests: teamSize * 2 - 1 });
      let started = false; // the start message went out; a guest leaving now cancels it

      server.onRoster(() => {
        if (serverRef.current !== server) return;
        setState((prev) => ({ ...prev, roster: server.roster().map((r) => r.nick), error: null }));
      });
      server.onGuestLeft(() => {
        if (serverRef.current !== server) return;
        if (started) server.abortStart();
        started = false;
        setState((prev) => ({ ...prev, isReady: false, latency: 0 }));
      });
      server.onSignalLost((message) => {
        if (serverRef.current !== server) return;
        stopLatency();
        setState((prev) => ({ ...prev, status: 'error', error: message }));
      });
      server.onVersionMismatch(() => {
        if (serverRef.current !== server) return;
        setState((prev) => ({
          ...prev,
          isReady: false,
          error: 'Your opponent is on a different version of the game. Ask them to reload the page.',
        }));
      });
      server.onGuestReady(() => {
        if (serverRef.current !== server || !server.allReady()) return;
        // Every seat is filled and ready: announce seed + our gameplay settings so everyone plays the same match
        started = true;
        server.startMatch(useSettingsStore.getState(), teamSize);
        setState((prev) => ({ ...prev, isReady: true }));
      });

      await server.startHosting(teamSize);
      if (serverRef.current !== server) return '';

      const roomCode = server.getRoomCode();
      setState((prev) => ({ ...prev, status: 'connected', roomCode }));

      stopLatency();
      latencyIntervalRef.current = window.setInterval(() => {
        const latency = server.getRtt();
        setState((prev) => (prev.latency === latency ? prev : { ...prev, latency }));
      }, 1000);

      return roomCode;
    } catch (error) {
      if (serverRef.current !== server) return '';
      setState((prev) => ({
        ...prev,
        status: 'error',
        error: error instanceof Error ? error.message : 'Failed to start hosting',
      }));
      throw error;
    }
  }, [teardown]);

  // Join game
  const joinGame = useCallback(async (roomCode: string) => {
    teardown();
    const client = new LocalMultiplayerClient();
    clientRef.current = client;
    try {
      setState({ ...INITIAL, role: 'guest', status: 'connecting', roomCode });

      client.onConnect(() => {
        if (clientRef.current !== client) return;
        setState((prev) => ({ ...prev, status: 'connected' }));
        stopLatency();
        latencyIntervalRef.current = window.setInterval(() => {
          const latency = client.getRtt();
          setState((prev) => (prev.latency === latency ? prev : { ...prev, latency }));
        }, 1000);
      });

      client.onDisconnect(() => {
        if (clientRef.current !== client) return;
        stopLatency();
        setState((prev) => ({ ...prev, status: 'disconnected', isReady: false }));
      });

      // Errors after connect (version mismatch, ...) and the host's `start` (= the match is really on)
      client.onErrorReceived((error) => {
        if (clientRef.current !== client) return;
        stopLatency();
        setState((prev) => ({ ...prev, status: 'error', error: error.message, isReady: false }));
      });
      client.onCtrl((msg) => {
        if (clientRef.current !== client) return;
        if (msg.t === 'start') setState((prev) => ({ ...prev, isReady: true }));
        else if (msg.t === 'abort') setState((prev) => ({ ...prev, isReady: false }));
      });

      // client.connect() enforces its own timeout and rejects with a readable message
      await client.connect(roomCode);
    } catch (error) {
      if (clientRef.current !== client) return;
      setState((prev) => ({
        ...prev,
        status: 'error',
        error: error instanceof Error ? error.message : 'Failed to connect',
      }));
      throw error;
    }
  }, [teardown]);

  // Disconnect
  const disconnect = useCallback(() => {
    teardown();
    setState(INITIAL);
  }, [teardown]);

  // Hand the live connection to the game (the page owns it from here on)
  const getServer = useCallback(() => serverRef.current, []);
  const getClient = useCallback(() => clientRef.current, []);

  // Signal ready (guest tells the host it is connected and set up)
  // The guest only counts as ready once the host's `start` arrives (see client.onCtrl above).
  const readyUp = useCallback(() => {
    clientRef.current?.sendReady();
  }, []);

  // Cleanup on unmount, unless the connection was handed to the game
  const handedOffRef = useRef(false);
  const releaseConnection = useCallback(() => {
    handedOffRef.current = true;
  }, []);
  useEffect(() => {
    return () => {
      if (!handedOffRef.current) teardown();
      else stopLatency();
    };
  }, [teardown]);

  return {
    state,
    startHosting,
    joinGame,
    disconnect,
    getServer,
    getClient,
    readyUp,
    releaseConnection,
  };
}
