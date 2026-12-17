import React, { useState, useEffect, useRef, useSyncExternalStore } from 'react';
import { useLANMultiplayer } from '../../hooks/useLANMultiplayer';
import { getNetlog, subscribeNetlog } from '../../lib/socket/netlog';
import { ROOM_CODE_LEN, ROOM_CODE_RE, cleanRoomCode } from '../../lib/socket/roomCode';
import { getNickname } from '../../lib/identity';
import { checkNetwork, describeCheck } from '../../lib/socket/netcheck';
import { useMenuNav } from '../../hooks/useMenuNav';
import { toast } from '../Toasts';
import QRCode from 'qrcode';
import { useServerConfig } from '../../hooks/useServerConfig';
import { useSettingsStore } from '../../store/useSettingsStore';
import { track } from '@vercel/analytics';
import { MapPicker } from '../MapPicker';
import { listRooms, heartbeatRoom, deleteRoom, quickMatch, sendConnectionLog, type PublicRoom } from '../../lib/api';

type Team = 1 | 2; // 1 = 1v1, 2 = 2v2
const modeOf = (t: Team) => (t === 2 ? '2v2' : '1v1') as '1v1' | '2v2';

interface LANLobbyProps {
  onBack: () => void;
  onGameStart: (isHost: boolean, serverId?: any, clientId?: any) => void;
  initialCode?: string; // from an invite link (/?join=CODE)
  quick?: boolean; // Quick Match: find a public room or host one and wait
}

type LobbyMode = 'select' | 'host' | 'join' | 'rooms' | 'quick';

const CARD = 'flex flex-col items-center p-6 sm:p-10 [@media(max-height:520px)]:p-4 bg-gradient-to-br from-gray-900 to-gray-800 border-2 border-gray-700 rounded-xl w-full max-w-md';
const BACK_BTN = 'mt-6 [@media(max-height:520px)]:mt-3 px-8 py-3 text-lg font-bold border-2 border-gray-600 text-gray-400 rounded-full hover:border-white hover:text-white transition-all uppercase';

interface ConnectionLogPanelProps {
  expanded: boolean;
  onToggle: () => void;
  canSend?: boolean; // backend configured: offer an opt-in "Send connection log"
}

const ConnectionLogPanel: React.FC<ConnectionLogPanelProps> = ({ expanded, onToggle, canSend }) => {
  const [sent, setSent] = useState<'idle' | 'sending' | 'ok' | 'fail'>('idle');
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
    <div className="w-full max-w-md mt-6 [@media(max-height:520px)]:mt-2 flex flex-col items-center">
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
            {canSend && (
              <button
                type="button"
                disabled={sent === 'sending' || sent === 'ok'}
                onClick={async () => { setSent('sending'); setSent((await sendConnectionLog()) ? 'ok' : 'fail'); }}
                className="px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider border border-cyan-500 text-cyan-300 rounded hover:bg-cyan-500 hover:text-black transition-colors disabled:opacity-60"
              >
                {sent === 'ok' ? 'Sent, thanks!' : sent === 'fail' ? 'Failed, retry?' : sent === 'sending' ? 'Sending...' : 'Send log'}
              </button>
            )}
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

/** 2v2 waiting room: 4 seats, team Cyan (you + seat 1) against team Orange (seats 2, 3). */
const Roster: React.FC<{ host: string; guests: string[] }> = ({ host, guests }) => {
  const seat = (i: number) => (i === 0 ? host || 'You' : guests[i - 1] === undefined ? null : guests[i - 1] || 'Player');
  const col = (title: string, color: string, ids: number[]) => (
    <div className="flex-1 min-w-0 text-left">
      <div className="text-xs font-bold uppercase tracking-wider mb-1" style={{ color }}>{title}</div>
      {ids.map((i) => (
        <div key={i} data-testid={`roster-${i}`} className={`px-2 py-1 mb-1 rounded border text-sm truncate ${seat(i) === null ? 'border-gray-700 text-gray-500' : 'text-white'}`} style={seat(i) === null ? undefined : { borderColor: color }}>
          {seat(i) ?? 'Waiting...'}
        </div>
      ))}
    </div>
  );
  return (
    <div className="w-full">
      <div className="text-center text-gray-300 mb-2" data-testid="roster-count">{guests.length + 1}/4 players</div>
      <div className="flex gap-3">
        {col('Team Cyan', '#00ffff', [0, 1])}
        {col('Team Orange', '#ff8800', [2, 3])}
      </div>
    </div>
  );
};

/** 1v1 / 2v2 picker. */
const FormatToggle: React.FC<{ value: Team; onChange: (t: Team) => void }> = ({ value, onChange }) => (
  <div className="flex gap-2" role="group" aria-label="Format">
    {([1, 2] as Team[]).map((t) => (
      <button
        key={t}
        type="button"
        data-testid={`format-${modeOf(t)}`}
        aria-pressed={value === t}
        onClick={() => onChange(t)}
        className={`px-5 py-2 text-sm font-bold border-2 rounded-full uppercase tracking-wider transition-all ${value === t ? 'border-[#00ffff] bg-[#00ffff] text-black' : 'border-gray-600 text-gray-300 hover:border-white'}`}
      >
        {modeOf(t)}
      </button>
    ))}
  </div>
);

/** Invite link as QR code + Share + Copy. "Copied" is only ever shown after a copy actually succeeded. */
const InviteShare: React.FC<{ link: string }> = ({ link }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  const [canShare, setCanShare] = useState(false);
  useEffect(() => setCanShare(typeof navigator !== 'undefined' && typeof navigator.share === 'function'), []);
  useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current); }, []);
  useEffect(() => {
    // Black modules on neon cyan: scans like a normal code but fits the look
    const c = canvasRef.current;
    if (!c) return;
    QRCode.toCanvas(c, link, { margin: 2, width: 176, color: { dark: '#050505', light: '#00ffff' } })
      .then(() => { c.style.width = c.style.height = ''; }) // the lib pins a pixel size; let CSS size it
      .catch(() => {});
  }, [link]);

  const flash = () => {
    setCopied(true);
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 2000);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      return flash();
    } catch { /* fall through to the manual path */ }
    const el = inputRef.current;
    el?.focus();
    el?.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* not allowed */ }
    if (ok) flash();
    else toast('Could not copy automatically. The link is selected: press Ctrl+C.', 'error');
  };
  const share = () => {
    navigator.share({ title: 'Neon Tank Duel', text: 'Play me in Neon Tank Duel!', url: link }).catch(() => { /* cancelled */ });
  };

  return (
    <div className="flex flex-col items-center gap-3 w-full">
      <canvas ref={canvasRef} data-testid="invite-qr" aria-label="QR code for the invite link" role="img" className="w-[176px] h-[176px] [@media(max-height:520px)]:w-[128px] [@media(max-height:520px)]:h-[128px] rounded-lg border-2 border-[#00ffff] shadow-[0_0_20px_rgba(0,255,255,0.45)]" />
      <input
        ref={inputRef}
        readOnly
        value={link}
        aria-label="Invite link"
        onFocus={(e) => e.currentTarget.select()}
        className="w-full px-3 py-1.5 text-xs text-center bg-black border border-gray-700 rounded-lg text-gray-300"
      />
      <div className="flex gap-2 flex-wrap justify-center">
        {canShare && (
          <button onClick={share} className="px-5 py-2 text-sm font-bold border-2 border-[#00ffff] text-white rounded-full hover:bg-[#00ffff] hover:text-black transition-all uppercase tracking-wider">Share</button>
        )}
        <button onClick={copy} className="px-5 py-2 text-sm font-bold border-2 border-blue-500 text-white rounded-full hover:bg-blue-500 transition-all uppercase tracking-wider">
          {copied ? 'Copied!' : 'Copy link'}
        </button>
      </div>
    </div>
  );
};

export const LANLobby: React.FC<LANLobbyProps> = ({ onBack, onGameStart, initialCode, quick }) => {
  const cfg = useServerConfig();
  const validInitial = initialCode && ROOM_CODE_RE.test(initialCode) ? initialCode : '';
  const [mode, setMode] = useState<LobbyMode>(validInitial ? 'join' : quick ? 'quick' : 'select');
  const [inputCode, setInputCode] = useState(validInitial);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const [nick, setNick] = useState('');
  useEffect(() => setNick(getNickname()), []);
  const [isPublic, setIsPublic] = useState(false);
  const [teamSize, setTeamSize] = useState<Team>(1); // Host: 1v1 or 2v2
  const [qTeam, setQTeam] = useState<Team | null>(null); // Quick Match: the chosen format (null = still choosing)
  const qTeamRef = useRef<Team>(1);
  qTeamRef.current = qTeam ?? 1;
  const [rooms, setRooms] = useState<PublicRoom[] | null>(null);
  const [qBusy, setQBusy] = useState(false); // Quick Match is still claiming / joining (not hosting yet)
  const [codeFocused, setCodeFocused] = useState(false);
  const [check, setCheck] = useState<{ text: string; ok: boolean } | 'running' | null>(null);
  const { state, startHosting, joinGame, disconnect, getServer, getClient, readyUp, releaseConnection } = useLANMultiplayer();
  const guests = state.roster.length; // host: seats filled besides your own
  const hasCalledReadyRef = useRef(false);
  const startedRef = useRef(false);
  const codeInputRef = useRef<HTMLInputElement>(null);
  const handleBackRef = useRef<() => void>(() => {});
  const root = useMenuNav<HTMLDivElement>(() => handleBackRef.current());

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

  // Public rooms: while a public (or Quick Match) host waits, heartbeat every 10 s; leaving, a guest arriving or closing the tab removes it
  const wantPublic = cfg.turso && (isPublic || mode === 'quick');
  useEffect(() => {
    if (!wantPublic || state.role !== 'host' || state.status !== 'connected' || !state.roomCode || guests >= state.maxGuests) return;
    const code = state.roomCode;
    const fmt = modeOf(state.maxGuests === 3 ? 2 : 1);
    const map = String(useSettingsStore.getState().mapVariant ?? '').replace(/[^\w -]/g, '').slice(0, 24);
    let n = 0;
    const beat = () => void heartbeatRoom(code, map, n++ % 3 === 2, fmt, 1 + guests); // every 3rd beat also corrects a seat claimed by someone who never arrived
    beat();
    const id = window.setInterval(beat, 10_000);
    const bye = () => void deleteRoom(code);
    window.addEventListener('pagehide', bye);
    return () => {
      clearInterval(id);
      window.removeEventListener('pagehide', bye);
      bye();
    };
  }, [wantPublic, state.role, state.status, state.roomCode, guests, state.maxGuests]);

  // Public Rooms list: polled every 3 s, only while that screen is open and the tab is visible
  useEffect(() => {
    if (mode !== 'rooms') return;
    let live = true;
    const load = async () => {
      if (document.visibilityState === 'hidden') return;
      const r = await listRooms();
      if (live) setRooms(r);
    };
    void load();
    const id = window.setInterval(load, 3000);
    return () => { live = false; clearInterval(id); };
  }, [mode]);

  // Quick Match: claim a seat in an open room and join it; if there is none (or it turns out dead twice), host a public room and wait
  const quickRun = useRef(0);
  const runQuick = async (fails = 0, claimed: string | null = null) => {
    const run = ++quickRun.current;
    setQBusy(true);
    resetLocal();
    const team = qTeamRef.current;
    const code = claimed ?? (fails < 2 ? await quickMatch(undefined, modeOf(team)) : null);
    if (quickRun.current !== run) return;
    if (code) {
      try {
        await joinGame(code);
        if (quickRun.current === run) setQBusy(false);
      } catch {
        if (quickRun.current === run) void runQuick(fails + 1);
      }
      return;
    }
    try {
      await startHosting(team);
    } catch { /* surfaced through state.status === 'error' */ }
    if (quickRun.current === run) setQBusy(false);
  };
  useEffect(() => {
    if (!quick || validInitial || !qTeam) return;
    const t = window.setTimeout(() => void runQuick(), 0); // deferred so StrictMode's double mount starts it once
    return () => { clearTimeout(t); quickRun.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qTeam]);
  // While waiting as host, keep looking: an OLDER open room wins (two waiting hosts never claim each other)
  useEffect(() => {
    if (mode !== 'quick' || qBusy || state.role !== 'host' || state.status !== 'connected' || guests > 0 || !state.roomCode) return;
    const own = state.roomCode;
    let live = true;
    const id = window.setInterval(async () => {
      const code = await quickMatch(own, modeOf(qTeamRef.current));
      if (live && code) { live = false; clearInterval(id); void runQuick(0, code); }
    }, 3000);
    return () => { live = false; clearInterval(id); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, qBusy, state.role, state.status, guests, state.roomCode]);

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

  // Someone left (or the host called it off) during the countdown: back to waiting
  useEffect(() => {
    if (state.status === 'connected' && !state.isReady && countdown !== null) setCountdown(null);
  }, [state.status, state.isReady, countdown]);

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
      track('mode_started', { mode: mode === 'quick' ? 'quickmatch' : 'online' });
      if (state.role === 'host') onGameStart(true, getServer(), null);
      else if (state.role === 'guest') { track('join', { ok: true }); onGameStart(false, null, getClient()); }
    }
  }, [countdown, state.role, mode, onGameStart, getServer, getClient, releaseConnection]);

  const resetLocal = () => {
    hasCalledReadyRef.current = false;
    startedRef.current = false;
    setCountdown(null);
  };

  const handleHostGame = async () => {
    resetLocal();
    setMode('host');
    try {
      await startHosting(teamSize);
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
    quickRun.current++;
    disconnect();
    resetLocal();
    if (mode === 'select' || mode === 'quick') {
      onBack();
    } else {
      setMode('select');
      setInputCode('');
    }
  };

  handleBackRef.current = handleBack;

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

  const failed = state.status === 'error' || state.status === 'disconnected';
  const failedMessage = state.error || (state.status === 'disconnected' ? 'Connection lost. The host left or your network dropped.' : 'Something went wrong.');

  useEffect(() => {
    if (failed) {
      setLogOpen(true);
      if (state.role === 'guest') track('join', { ok: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [failed]);

  useEffect(() => {
    if (state.status !== 'connecting') return;
    const t = window.setTimeout(() => setLogOpen(true), 15000);
    return () => clearTimeout(t);
  }, [state.status]);

  // Mode selection screen
  if (mode === 'select') {
    return (
      <div ref={root} className="min-h-dvh bg-[#050505] flex flex-col items-center justify-center p-4 py-8">
        <h1 className="text-4xl md:text-5xl font-black text-white uppercase tracking-wider mb-2 text-center"
            style={{ textShadow: '0 0 20px rgba(59, 130, 246, 0.8)' }}>
          PLAY A FRIEND
        </h1>
        <p className="text-gray-400 text-lg mb-12 text-center">
          Play a friend anywhere. Direct connection, no account needed.
        </p>
        {nick && <p className="text-cyan-300 text-sm -mt-8 mb-8" data-testid="lobby-nick">Playing as {nick}</p>}

        <div className="mb-6 flex flex-col items-center gap-1">
          <FormatToggle value={teamSize} onChange={setTeamSize} />
          <div className="text-xs text-gray-500">{teamSize === 2 ? 'Host a 2v2: 4 players, two teams of two' : 'Host a 1v1'}</div>
        </div>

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

        {cfg.turso && (
          <button
            onClick={() => setMode('rooms')}
            data-testid="public-rooms-btn"
            className="mb-6 px-8 py-3 text-lg font-bold border-2 border-[#00ffff] text-white rounded-full hover:bg-[#00ffff] hover:text-black transition-all uppercase tracking-wider shadow-[0_0_14px_rgba(0,255,255,0.35)]"
          >
            Public Rooms
          </button>
        )}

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

        <ConnectionLogPanel expanded={logOpen} onToggle={() => setLogOpen((v) => !v)} canSend={cfg.turso} />
      </div>
    );
  }

  // Host mode
  if (mode === 'host') {
    return (
      <div ref={root} className="min-h-dvh bg-[#050505] flex flex-col items-center justify-center p-4 py-8">
        <h1 className="text-3xl md:text-4xl font-bold text-white uppercase tracking-wider mb-4 [@media(max-height:520px)]:hidden">HOST A GAME</h1>

        {state.status === 'connecting' && (
          <div className={CARD}>
            <div className="w-12 h-12 border-4 border-gray-700 border-t-blue-500 rounded-full animate-spin mb-6"></div>
            <div className="text-gray-400 text-lg">Creating room...</div>
          </div>
        )}

        {state.status === 'connected' && countdown === null && (
          <div className={`${CARD} [@media(max-height:520px)]:grid [@media(max-height:520px)]:grid-cols-2 [@media(max-height:520px)]:max-w-2xl [@media(max-height:520px)]:gap-x-8 [@media(max-height:520px)]:items-center`}>
            <div className="mb-4 text-center">
              <div className="text-gray-400 text-lg mb-4">Room code</div>
              <div data-testid="room-code" className="text-[clamp(1.75rem,8.5vw,3.25rem)] whitespace-nowrap font-black text-blue-500 tracking-[0.08em] mb-2"
                   style={{ textShadow: '0 0 30px rgba(59, 130, 246, 0.6)' }}>
                {state.roomCode}
              </div>
            </div>
            <div className="w-full mb-4 [@media(max-height:520px)]:col-start-2 [@media(max-height:520px)]:row-start-1 [@media(max-height:520px)]:row-span-2 [@media(max-height:520px)]:mb-0">
              <InviteShare link={`${typeof window !== 'undefined' ? window.location.origin : ''}/?join=${state.roomCode}`} />
            </div>

            <div className="flex flex-col items-center">
              <div className="w-8 h-8 border-4 border-gray-700 border-t-blue-500 rounded-full animate-spin mb-2"></div>
              {state.maxGuests === 3 ? (
                <Roster host={nick} guests={state.roster} />
              ) : (
                <div className="text-gray-400">
                  {guests ? 'Opponent connected, getting ready...' : 'Waiting for opponent...'}
                </div>
              )}
              {guests > 0 && state.latency > 0 && <div className="text-green-500 text-sm mt-2">Ping: {state.latency}ms</div>}
              {state.error && <div role="alert" className="mt-3 text-red-300 text-sm text-center">{state.error}</div>}
              {guests === 0 && <MapPicker className="mt-3" />}
              {cfg.turso && guests < state.maxGuests && (
                <label className="mt-3 flex items-center gap-2 text-sm text-gray-300 cursor-pointer">
                  <input type="checkbox" data-testid="public-room" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} className="w-4 h-4 accent-cyan-400" />
                  Public room (listed for anyone)
                </label>
              )}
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

        <ConnectionLogPanel expanded={logOpen} onToggle={() => setLogOpen((v) => !v)} canSend={cfg.turso} />
      </div>
    );
  }

  // Public rooms list
  if (mode === 'rooms') {
    return (
      <div ref={root} className="min-h-dvh bg-[#050505] flex flex-col items-center justify-center p-4 py-8">
        <h1 className="text-3xl md:text-4xl font-bold text-white uppercase tracking-wider mb-6">PUBLIC ROOMS</h1>
        <div className={CARD} data-testid="rooms-list">
          {rooms === null && <div className="text-gray-400">Loading rooms...</div>}
          {rooms?.length === 0 && <div className="text-gray-400 text-center">No open rooms right now. Host one, or try Quick Match.</div>}
          <ul className="w-full flex flex-col gap-2">
            {rooms?.map((r) => (
              <li key={r.code} className="flex items-center justify-between gap-3 p-3 bg-black/50 border border-gray-700 rounded-lg">
                <div className="min-w-0">
                  <div className="text-white font-bold truncate">{r.host_name || 'Player'}</div>
                  <div className="text-xs text-gray-400">{r.mode} · {r.players}/{r.max_players}{r.map ? ` · ${r.map}` : ''}</div>
                </div>
                <button
                  onClick={() => { resetLocal(); setInputCode(r.code); setMode('join'); connectAsGuest(r.code); }}
                  className="px-5 py-2 text-sm font-bold border-2 border-green-500 text-white rounded-full hover:bg-green-500 hover:text-black transition-all uppercase"
                >
                  Join
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-4 text-[11px] text-gray-500">Updates every few seconds. Your ping shows once you connect.</div>
        </div>
        <button onClick={() => setMode('select')} className={BACK_BTN}>BACK</button>
      </div>
    );
  }

  // Quick Match
  if (mode === 'quick') {
    const waiting = !qBusy && state.role === 'host' && state.status === 'connected' && countdown === null;
    return (
      <div ref={root} className="min-h-dvh bg-[#050505] flex flex-col items-center justify-center p-4 py-8">
        <h1 className="text-3xl md:text-4xl font-bold text-white uppercase tracking-wider mb-8">QUICK MATCH</h1>
        {!qTeam && !validInitial && (
          <div className={CARD} data-testid="quick-format">
            <div className="text-gray-300 text-lg mb-4">Pick a format</div>
            <div className="flex gap-3">
              {([1, 2] as Team[]).map((t) => (
                <button key={t} data-testid={`quick-${modeOf(t)}`} onClick={() => setQTeam(t)}
                  className="px-6 py-3 text-lg font-bold border-2 border-[#00ffff] text-white rounded-full hover:bg-[#00ffff] hover:text-black transition-all uppercase tracking-wider">
                  {modeOf(t)}
                </button>
              ))}
            </div>
          </div>
        )}
        {(qBusy || waiting || state.status === 'connecting' || (state.status === 'connected' && countdown === null)) && !failed && (
          <div className={CARD} data-testid="quick-status">
            <div className="w-12 h-12 border-4 border-gray-700 border-t-[#00ffff] rounded-full animate-spin mb-6"></div>
            <div className="text-gray-300 text-lg text-center">
              {waiting ? (state.maxGuests === 3 ? 'Looking for players…' : 'Looking for an opponent…') : state.role === 'guest' && state.status === 'connected' ? 'Opponent found, getting ready…' : 'Finding a match…'}
            </div>
            {waiting && guests > 0 && <div className="text-green-500 text-sm mt-2">{state.maxGuests === 3 ? `${guests + 1}/4 players` : 'Opponent connected'}</div>}
          </div>
        )}
        {countdown !== null && (
          <div className="flex flex-col items-center p-12 bg-gradient-to-br from-gray-900 to-gray-800 border-2 border-green-700 rounded-xl w-full max-w-md">
            <div className="text-green-500 text-xl mb-2">Opponent found</div>
            <div className="text-gray-400 text-xl mt-4 mb-4">Game starting in</div>
            <div className="text-9xl font-black text-green-500 animate-pulse" style={{ textShadow: '0 0 40px rgba(74, 222, 128, 0.6)' }}>{countdown}</div>
            {state.latency > 0 && <div className="text-green-500 text-sm mt-4">Ping: {state.latency}ms</div>}
          </div>
        )}
        {failed && !qBusy && (
          <div className="flex flex-col items-center p-12 bg-gradient-to-br from-red-950 to-red-900 border-2 border-red-500 rounded-xl w-full max-w-md">
            <div role="alert" className="text-red-300 text-lg text-center mb-6">{failedMessage}</div>
            <button onClick={() => void runQuick()} className="px-6 py-3 bg-red-600 hover:bg-red-700 text-white font-bold rounded-lg transition-all uppercase">RETRY</button>
          </div>
        )}
        <button onClick={handleBack} className={BACK_BTN}>CANCEL</button>
        <ConnectionLogPanel expanded={logOpen} onToggle={() => setLogOpen((v) => !v)} canSend={cfg.turso} />
      </div>
    );
  }

  // Join mode
  return (
    <div ref={root} className="min-h-dvh bg-[#050505] flex flex-col items-center justify-center p-4 py-8">
      <h1 className="text-3xl md:text-4xl font-bold text-white uppercase tracking-wider mb-8">JOIN A GAME</h1>

      {state.status === 'idle' && (
        <div className={CARD}>
          <div className="text-gray-400 text-lg mb-6">Enter room code</div>

          <div className="relative flex gap-2 mb-8 cursor-text rounded-lg focus-within:shadow-[0_0_0_2px_#00ffff,0_0_16px_#00ffff]">
            {Array.from({ length: ROOM_CODE_LEN }, (_, index) => (
              <div
                key={index}
                className={`w-10 h-14 md:w-12 md:h-16 flex items-center justify-center text-3xl font-bold text-white bg-gray-950 border-2 rounded-lg shadow-inner ${codeFocused && index === Math.min(inputCode.length, ROOM_CODE_LEN - 1) ? 'border-blue-500 shadow-[0_0_12px_rgba(59,130,246,0.6)]' : 'border-gray-700'}`}
              >
                {inputCode[index] || ''}
              </div>
            ))}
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
            className="absolute inset-0 w-full h-full bg-transparent text-transparent caret-transparent selection:bg-transparent rounded-lg"
          />
          </div>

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

      <ConnectionLogPanel expanded={logOpen} onToggle={() => setLogOpen((v) => !v)} canSend={cfg.turso} />
    </div>
  );
};
