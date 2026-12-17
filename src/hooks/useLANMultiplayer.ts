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
  guestId: string | null;
}

const INITIAL: LANMultiplayerState = {
  role: null,
  status: 'idle',
  roomCode: '',
  error: null,
  latency: 0,
  isReady: false,
  guestId: null,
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
  const startHosting = useCallback(async () => {
    teardown();
    const server = new LocalMultiplayerServer();
    serverRef.current = server;
    try {
      setState({ ...INITIAL, role: 'host', status: 'connecting' });

      server.onGuestJoined((guestId) => {
        if (serverRef.current !== server) return;
        setState((prev) => ({ ...prev, guestId }));
      });
      server.onGuestLeft(() => {
        if (serverRef.current !== server) return;
        setState((prev) => ({ ...prev, isReady: false, guestId: null, latency: 0 }));
      });
      server.onGuestReady(() => {
        if (serverRef.current !== server) return;
        // Announce seed + our gameplay settings so both sides play the same match
        server.startMatch(useSettingsStore.getState());
        setState((prev) => ({ ...prev, isReady: true }));
      });

      await server.startHosting();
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
  const readyUp = useCallback(() => {
    if (state.role === 'guest') {
      clientRef.current?.sendReady();
    }
    setState((prev) => ({ ...prev, isReady: true }));
  }, [state.role]);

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
