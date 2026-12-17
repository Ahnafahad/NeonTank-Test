import React, { useState, useEffect, useRef, useSyncExternalStore } from 'react';
import { useLANMultiplayer } from '../../hooks/useLANMultiplayer';
import { getNetlog, subscribeNetlog } from '../../lib/socket/netlog';
import { ROOM_CODE_LEN, ROOM_CODE_RE, cleanRoomCode } from '../../lib/socket/roomCode';
import { getNickname } from '../../lib/identity';
import { checkNetwork, describeCheck } from '../../lib/socket/netcheck';

interface LANLobbyProps {
  onBack: () => void;
  onGameStart: (isHost: boolean, serverId?: any, clientId?: any) => void;
  initialCode?: string; // from an invite link (/?join=CODE)
}

type LobbyMode = 'select' | 'host' | 'join';

const CARD = 'flex flex-col items-center p-12 bg-gradient-to-br from-gray-900 to-gray-800 border-2 border-gray-700 rounded-xl w-full max-w-md';
const BACK_BTN = 'mt-8 px-8 py-3 text-lg font-bold border-2 border-gray-600 text-gray-400 rounded-full hover:border-white hover:text-white transition-all uppercase';

interface ConnectionLogPanelProps {
  expanded: boolean;
  onToggle: () => void;
}

const ConnectionLogPanel: React.FC<ConnectionLogPanelProps> = ({ expanded, onToggle }) => {
  const logText = useSyncExternalStore(subscribeNetlog, getNetlog, () => '');
  const [logCopied, setLogCopied] = useState(false);
  const logCopiedTimerRef = useRef<number | null>(null);
  const preRef = useRef<HTMLPreElement>(null);

  useEffect(() => () => {
    if (logCopiedTimerRef.current !== null) clearTimeout(logCopiedTimerRef.current);
  }, []);

  const handleCopyLog = async () => {
    try {
      await navigator.clipboard.writeText(logText);
      setLogCopied(true);
      if (logCopiedTimerRef.current !== null) clearTimeout(logCopiedTimerRef.current);
      logCopiedTimerRef.current = window.setTimeout(() => setLogCopied(false), 2000);
    } catch {
      const el = preRef.current;
      if (el) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
    }
  };

  return (
    <div className="w-full max-w-md mt-6 flex flex-col items-center">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="px-4 py-1.5 text-xs font-mono uppercase tracking-wider border border-gray-700 text-gray-400 rounded-full hover:border-blue-500 hover:text-blue-300 transition-colors"
      >
        {expanded ? '▾ Connection log' : '▸ Connection log'}
      </button>

      {expanded && (
        <div className="mt-3 w-full bg-gray-950 border border-gray-700 rounded-xl p-3 text-left shadow-[0_0_20px_rgba(59,130,246,0.12)]">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <span className="text-[11px] text-gray-400">Send this log to the developer</span>
            <button
              type="button"
              onClick={handleCopyLog}
              className="px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider border border-blue-500 text-blue-300 rounded hover:bg-blue-500 hover:text-white transition-colors"
            >
              {logCopied ? 'Copied!' : 'Copy log'}
            </button>
          </div>
          <pre
            ref={preRef}
            className="max-h-[40vh] overflow-y-auto font-mono text-[11px] leading-snug text-gray-300 bg-black/70 border border-gray-800 rounded-lg p-2 whitespace-pre-wrap break-all select-text"
          >
            {logText || 'No connection events yet.'}
          </pre>
        </div>
      )}
    </div>
  );
};

export const LANLobby: React.FC<LANLobbyProps> = ({ onBack, onGameStart, initialCode }) => {
  const validInitial = initialCode && ROOM_CODE_RE.test(initialCode) ? initialCode : '';
  const [mode, setMode] = useState<LobbyMode>(validInitial ? 'join' : 'select');
  const [inputCode, setInputCode] = useState(validInitial);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [nick, setNick] = useState('');
  useEffect(() => setNick(getNickname()), []);
  const [codeFocused, setCodeFocused] = useState(false);
  const [check, setCheck] = useState<{ text: string; ok: boolean } | 'running' | null>(null);
  const { state, startHosting, joinGame, disconnect, getServer, getClient, readyUp, releaseConnection } = useLANMultiplayer();
  const hasCalledReadyRef = useRef(false);
  const startedRef = useRef(false);
  const copiedTimerRef = useRef<number | null>(null);
  const codeInputRef = useRef<HTMLInputElement>(null);

  const connectAsGuest = (code: string) => {
    joinGame(code).catch(() => {
      // surfaced through state.status === 'error'
    });
  };

  // Invite link: connect straight away. Deferred so React StrictMode's double-mount only fires once.
  useEffect(() => {
    if (!validInitial) return;
    const t = window.setTimeout(() => connectAsGuest(validInitial), 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Guest tells the host it is ready; the host answers with seed + settings
  useEffect(() => {
    if (state.status === 'connected' && state.role === 'guest' && !hasCalledReadyRef.current) {
      const t = window.setTimeout(() => {
        hasCalledReadyRef.current = true;
        readyUp();
      }, 100);
      return () => clearTimeout(t);
    }
  }, [state.status, state.role, readyUp]);

  // Both sides ready -> countdown
  useEffect(() => {
    if (state.isReady && countdown === null && state.status === 'connected') {
      setCountdown(3);
    }
  }, [state.isReady, state.status, countdown]);

  // Opponent left during the countdown: back to waiting
  useEffect(() => {
    if (state.role === 'host' && state.status === 'connected' && !state.guestId && countdown !== null) {
      setCountdown(null);
    }
  }, [state.role, state.status, state.guestId, countdown]);

  // Countdown timer
  useEffect(() => {
    if (countdown === null) return;
    if (countdown > 0) {
      const t = window.setTimeout(() => setCountdown(countdown - 1), 1000);
      return () => clearTimeout(t);
    }
    if (!startedRef.current) {
      startedRef.current = true;
      releaseConnection(); // the game takes over the live connection
      if (state.role === 'host') onGameStart(true, getServer(), null);
      else if (state.role === 'guest') onGameStart(false, null, getClient());
    }
  }, [countdown, state.role, onGameStart, getServer, getClient, releaseConnection]);

  useEffect(() => () => {
    if (copiedTimerRef.current !== null) clearTimeout(copiedTimerRef.current);
  }, []);

  const resetLocal = () => {
    hasCalledReadyRef.current = false;
    startedRef.current = false;
    setCountdown(null);
  };

  const handleHostGame = async () => {
    resetLocal();
    setMode('host');
    try {
      await startHosting();
    } catch {
      // surfaced through state.status === 'error'
    }
  };

  const handleJoinGame = () => {
    if (!ROOM_CODE_RE.test(inputCode)) return;
    resetLocal();
    connectAsGuest(inputCode);
  };

  const handleBack = () => {
    disconnect();
    resetLocal();
    if (mode === 'select') {
      onBack();
    } else {
      setMode('select');
      setInputCode('');
    }
  };

  const handleCodeInput = (value: string) => {
    setInputCode(cleanRoomCode(value));
  };

  const runCheck = async () => {
    setCheck('running');
    try {
      setCheck(describeCheck(await checkNetwork()));
    } catch {
      setCheck({ text: 'Network check failed to run in this browser.', ok: false });
    }
  };

  const copyInvite = async () => {
    const link = `${window.location.origin}/?join=${state.roomCode}`;
    try {
      await navigator.clipboard.writeText(link);
    } catch {
      window.prompt('Copy this invite link:', link);
    }
    setCopied(true);
    if (copiedTimerRef.current !== null) clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => setCopied(false), 2000);
  };

  const failed = state.status === 'error' || state.status === 'disconnected';
  const failedMessage = state.error || (state.status === 'disconnected' ? 'Connection lost. The host left or your network dropped.' : 'Something went wrong.');

  useEffect(() => {
    if (failed) setLogOpen(true);
  }, [failed]);

  useEffect(() => {
    if (state.status !== 'connecting') return;
    const t = window.setTimeout(() => setLogOpen(true), 15000);
    return () => clearTimeout(t);
  }, [state.status]);

  // Mode selection screen
  if (mode === 'select') {
    return (
      <div className="min-h-screen bg-[#050505] flex flex-col items-center justify-center p-4">
        <h1 className="text-4xl md:text-5xl font-black text-white uppercase tracking-wider mb-2 text-center"
            style={{ textShadow: '0 0 20px rgba(59, 130, 246, 0.8)' }}>
          ONLINE
        </h1>
        <p className="text-gray-400 text-lg mb-12 text-center">
          Play a friend anywhere. Direct connection, no account needed.
        </p>
        {nick && <p className="text-cyan-300 text-sm -mt-8 mb-8" data-testid="lobby-nick">Playing as {nick}</p>}

        <div className="flex flex-col md:flex-row gap-6 mb-12 w-full max-w-4xl px-4">
          <button
            onClick={handleHostGame}
            className="flex-1 flex flex-col items-center p-8 bg-gradient-to-br from-gray-900 to-gray-800 border-2 border-gray-700 rounded-xl hover:border-blue-500 hover:shadow-[0_0_20px_rgba(59,130,246,0.3)] transition-all duration-300"
          >
            <div className="text-2xl font-bold text-white mb-2 uppercase tracking-wider">HOST</div>
            <div className="text-gray-400 text-center">Create a room and share the link or code</div>
          </button>

          <button
            onClick={() => setMode('join')}
            className="flex-1 flex flex-col items-center p-8 bg-gradient-to-br from-gray-900 to-gray-800 border-2 border-gray-700 rounded-xl hover:border-green-500 hover:shadow-[0_0_20px_rgba(34,197,94,0.3)] transition-all duration-300"
          >
            <div className="text-2xl font-bold text-white mb-2 uppercase tracking-wider">JOIN</div>
            <div className="text-gray-400 text-center">Enter a room code to join</div>
          </button>
        </div>

        <div className="mb-8 flex flex-col items-center gap-2" role="status">
          <button
            onClick={runCheck}
            disabled={check === 'running'}
            className="px-5 py-2 text-sm font-bold border border-gray-600 text-gray-300 rounded-full hover:border-white hover:text-white transition-all uppercase tracking-wider disabled:opacity-50"
          >
            {check === 'running' ? 'Checking...' : 'Check my network'}
          </button>
          {check && check !== 'running' && (
            <div className={`text-sm text-center max-w-sm ${check.ok ? 'text-green-400' : 'text-red-300'}`}>{check.text}</div>
          )}
        </div>

        <button onClick={handleBack} className="px-8 py-3 text-lg font-bold border-2 border-gray-600 text-gray-400 rounded-full hover:border-white hover:text-white transition-all uppercase tracking-wider">
          BACK TO MENU
        </button>

        <ConnectionLogPanel expanded={logOpen} onToggle={() => setLogOpen((v) => !v)} />
      </div>
    );
  }

  // Host mode
  if (mode === 'host') {
    return (
      <div className="min-h-screen bg-[#050505] flex flex-col items-center justify-center p-4">
        <h1 className="text-3xl md:text-4xl font-bold text-white uppercase tracking-wider mb-8">HOST A GAME</h1>

        {state.status === 'connecting' && (
          <div className={CARD}>
            <div className="w-12 h-12 border-4 border-gray-700 border-t-blue-500 rounded-full animate-spin mb-6"></div>
            <div className="text-gray-400 text-lg">Creating room...</div>
          </div>
        )}

        {state.status === 'connected' && countdown === null && (
          <div className={CARD}>
            <div className="mb-8 text-center">
              <div className="text-gray-400 text-lg mb-4">Room code</div>
              <div data-testid="room-code" className="text-5xl sm:text-6xl font-black text-blue-500 tracking-[0.15em] mb-4 break-all"
                   style={{ textShadow: '0 0 30px rgba(59, 130, 246, 0.6)' }}>
                {state.roomCode}
              </div>
              <button
                onClick={copyInvite}
                className="px-5 py-2 text-sm font-bold border-2 border-blue-500 text-white rounded-full hover:bg-blue-500 transition-all uppercase tracking-wider"
              >
                {copied ? 'Copied!' : 'Copy invite link'}
              </button>
            </div>

            <div className="flex flex-col items-center">
              <div className="w-10 h-10 border-4 border-gray-700 border-t-blue-500 rounded-full animate-spin mb-4"></div>
              <div className="text-gray-400">
                {state.guestId ? 'Opponent connected, getting ready...' : 'Waiting for opponent...'}
              </div>
              {state.error && <div role="alert" className="mt-3 text-red-300 text-sm text-center">{state.error}</div>}
            </div>
          </div>
        )}

        {state.status === 'connected' && countdown !== null && (
          <div className="flex flex-col items-center p-12 bg-gradient-to-br from-gray-900 to-gray-800 border-2 border-green-700 rounded-xl w-full max-w-md">
            <div className="text-green-500 text-xl mb-2">Opponent connected</div>
            <div className="text-gray-400 text-xl mt-4 mb-4">Game starting in</div>
            <div className="text-9xl font-black text-green-500 animate-pulse"
                 style={{ textShadow: '0 0 40px rgba(74, 222, 128, 0.6)' }}>
              {countdown}
            </div>
          </div>
        )}

        {failed && (
          <div className="flex flex-col items-center p-12 bg-gradient-to-br from-red-950 to-red-900 border-2 border-red-500 rounded-xl w-full max-w-md">
            <div role="alert" className="text-red-300 text-lg text-center mb-2">{failedMessage}</div>
            <button
              onClick={handleHostGame}
              className="mt-6 px-6 py-3 bg-red-600 hover:bg-red-700 text-white font-bold rounded-lg transition-all uppercase"
            >
              RETRY
            </button>
          </div>
        )}

        <button onClick={handleBack} className={BACK_BTN}>BACK</button>

        <ConnectionLogPanel expanded={logOpen} onToggle={() => setLogOpen((v) => !v)} />
      </div>
    );
  }

  // Join mode
  return (
    <div className="min-h-screen bg-[#050505] flex flex-col items-center justify-center p-4">
      <h1 className="text-3xl md:text-4xl font-bold text-white uppercase tracking-wider mb-8">JOIN A GAME</h1>

      {state.status === 'idle' && (
        <div className={CARD}>
          <div className="text-gray-400 text-lg mb-6">Enter room code</div>

          <div className="flex gap-2 mb-8 cursor-text" onClick={() => codeInputRef.current?.focus()}>
            {Array.from({ length: ROOM_CODE_LEN }, (_, index) => (
              <div
                key={index}
                className={`w-10 h-14 md:w-12 md:h-16 flex items-center justify-center text-3xl font-bold text-white bg-gray-950 border-2 rounded-lg shadow-inner ${codeFocused && index === Math.min(inputCode.length, ROOM_CODE_LEN - 1) ? 'border-blue-500 shadow-[0_0_12px_rgba(59,130,246,0.6)]' : 'border-gray-700'}`}
              >
                {inputCode[index] || ''}
              </div>
            ))}
          </div>

          <input
            ref={codeInputRef}
            type="text"
            inputMode="text"
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            value={inputCode}
            onChange={(e) => handleCodeInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleJoinGame()}
            onFocus={() => setCodeFocused(true)}
            onBlur={() => setCodeFocused(false)}
            maxLength={ROOM_CODE_LEN}
            autoFocus
            aria-label="Room code"
            className="absolute opacity-0 w-1 h-1"
          />

          <button
            onClick={handleJoinGame}
            disabled={!ROOM_CODE_RE.test(inputCode)}
            className="px-8 py-4 text-xl font-bold bg-gradient-to-r from-blue-600 to-blue-700 text-white rounded-lg hover:shadow-[0_0_30px_rgba(59,130,246,0.5)] transition-all disabled:opacity-50 disabled:cursor-not-allowed uppercase tracking-wider"
          >
            JOIN
          </button>
        </div>
      )}

      {state.status === 'connecting' && (
        <div className={CARD}>
          <div className="w-12 h-12 border-4 border-gray-700 border-t-green-500 rounded-full animate-spin mb-6"></div>
          <div className="text-gray-400 text-lg">Connecting to host...</div>
        </div>
      )}

      {state.status === 'connected' && (
        <div className="flex flex-col items-center p-12 bg-gradient-to-br from-gray-900 to-gray-800 border-2 border-green-700 rounded-xl w-full max-w-md">
          <div className="text-green-500 text-xl mb-4">Connected</div>
          {countdown !== null ? (
            <>
              <div className="text-gray-400 text-xl mb-4">Game starting in</div>
              <div className="text-9xl font-black text-green-500 animate-pulse"
                   style={{ textShadow: '0 0 40px rgba(74, 222, 128, 0.6)' }}>
                {countdown}
              </div>
            </>
          ) : (
            <div className="text-gray-400">Waiting for host...</div>
          )}
          {state.latency > 0 && <div className="text-green-500 text-sm mt-4">Ping: {state.latency}ms</div>}
        </div>
      )}

      {failed && (
        <div className="flex flex-col items-center p-12 bg-gradient-to-br from-red-950 to-red-900 border-2 border-red-500 rounded-xl w-full max-w-md">
          <div role="alert" className="text-red-300 text-lg text-center mb-6">{failedMessage}</div>
          <button
            onClick={() => {
              disconnect();
              resetLocal();
              if (ROOM_CODE_RE.test(inputCode)) connectAsGuest(inputCode);
            }}
            className="px-6 py-3 bg-red-600 hover:bg-red-700 text-white font-bold rounded-lg transition-all uppercase"
          >
            RETRY
          </button>
        </div>
      )}

      <button onClick={handleBack} className={BACK_BTN}>BACK</button>

      <ConnectionLogPanel expanded={logOpen} onToggle={() => setLogOpen((v) => !v)} />
    </div>
  );
};
