'use client';

import { track } from '@vercel/analytics';
import { MapPicker } from '@/components/MapPicker';
import { Logger } from '@/lib/logging/Logger';
import { useEffect, useRef, useCallback, useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { useGameStore } from '@/store/useGameStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { useResponsiveCanvas, useIsMobile, useOrientation } from '@/hooks/useResponsiveCanvas';
import { Game } from '@/engine/core/Game';
import { Constants } from '@/engine/utils/Constants';
import { Vector } from '@/engine/utils/Vector';
import { MobileControls } from '@/components/mobile';
import { GameHud } from '@/components/GameHud';
import { ConfettiBurst } from '@/components/ConfettiBurst';
import { toast } from '@/components/Toasts';
import { getAnonId, getNickname, setNickname, NICK_MAX } from '@/lib/identity';
import { Constants as C } from '@/engine/utils/Constants';
import { useWakeLock } from '@/hooks/useWakeLock';
import { ROOM_CODE_RE } from '@/lib/socket/roomCode';
import { LANLobby } from '@/components/menus/LANLobby';
import { OptionsMenu } from '@/components/menus/OptionsMenu';
import { HomeMenu } from '@/components/menus/HomeMenu';
import { LearnIntro } from '@/components/LearnIntro';
import { ControlsHint } from '@/components/ControlsHint';
import { useServerConfig } from '@/hooks/useServerConfig';
import { fetchMe, syncNickname, reportGame, installErrorReporting } from '@/lib/api';
import { useMenuNav } from '@/hooks/useMenuNav';
import { INTRO_KEY, getFlag, setFlag } from '@/lib/flags';
import {
  createLANNetworkManager,
  destroyLANNetworkManager,
  type LANNetworkManager,
} from '@/engine/multiplayer/LANNetworkManager';
import type { LocalMultiplayerServer } from '@/lib/socket/localServer';
import type { LocalMultiplayerClient } from '@/lib/socket/localClient';
import type { AIDifficulty } from '@/engine/ai';
import type { GameSettings } from '@/engine/core/Game';

export default function HomePage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#050505]" />}>
      <GameContent />
    </Suspense>
  );
}

/** Score that ticks up from its previous value (the winner's) with a pop, so the point is felt. */
function Tally({ value, won, color }: { value: number; won: boolean; color: string }) {
  const [shown, setShown] = useState(won ? Math.max(0, value - 1) : value);
  useEffect(() => {
    if (!won) return;
    const id = window.setTimeout(() => setShown(value), 450);
    return () => clearTimeout(id);
  }, [won, value]);
  return (
    <span
      key={shown}
      className="inline-block"
      style={{ color, animation: won && shown === value ? 'ntd-pop 0.45s ease-out' : undefined }}
    >
      {shown}
      <style>{`@keyframes ntd-pop{0%{transform:scale(1)}40%{transform:scale(1.7)}100%{transform:scale(1)}}`}</style>
    </span>
  );
}

const DIFF_BTN = 'px-8 py-4 text-xl font-bold border-2 text-white rounded-full transition-all duration-200 uppercase tracking-wider ';
const DIFFS: [AIDifficulty, string, string][] = [
  ['easy', 'Easy', 'border-green-500 hover:bg-green-500 hover:shadow-[0_0_30px_rgba(34,197,94,0.5)]'],
  ['medium', 'Medium', 'border-yellow-500 hover:bg-yellow-500 hover:text-black hover:shadow-[0_0_30px_rgba(234,179,8,0.5)]'],
  ['hard', 'Hard', 'border-red-500 hover:bg-red-500 hover:shadow-[0_0_30px_rgba(239,68,68,0.5)]'],
  ['expert', 'Expert', 'border-fuchsia-500 hover:bg-fuchsia-500 hover:shadow-[0_0_30px_rgba(217,70,239,0.5)]'],
];

function DifficultyPick({ onPick, onBack }: { onPick: (d: AIDifficulty) => void; onBack: () => void }) {
  const root = useMenuNav(onBack);
  return (
    <main ref={root} className="min-h-dvh bg-[#050505] flex flex-col items-center justify-center p-4">
      <h2 className="text-3xl md:text-4xl font-bold mb-4 text-white uppercase tracking-wider">Select Difficulty</h2>
      <MapPicker className="mb-4" />
      <div className="grid grid-cols-1 [@media(max-height:520px)]:grid-cols-2 gap-3 w-full max-w-xs [@media(max-height:520px)]:max-w-lg">
        {DIFFS.map(([d, label, cls], i) => (
          <button key={d} autoFocus={i === 0} onClick={() => onPick(d)} className={DIFF_BTN + cls}>{label}</button>
        ))}
        <button onClick={onBack} className="px-8 py-4 text-lg font-bold border-2 border-gray-600 text-gray-400 rounded-full hover:border-white hover:text-white transition-all duration-200 uppercase tracking-wider [@media(max-height:520px)]:col-span-2">Back</button>
      </div>
    </main>
  );
}

function LocalStart({ onStart, onBack }: { onStart: () => void; onBack: () => void }) {
  const root = useMenuNav(onBack);
  return (
    <main ref={root} className="min-h-dvh bg-[#050505] flex flex-col items-center justify-center p-4 gap-4">
      <h2 className="text-3xl md:text-4xl font-bold text-white uppercase tracking-wider">Local 2P</h2>
      <MapPicker />
      <button autoFocus onClick={onStart} className={DIFF_BTN + 'border-cyan-400 hover:bg-cyan-400 hover:text-black'}>Start</button>
      <button onClick={onBack} className="px-8 py-3 text-lg font-bold border-2 border-gray-600 text-gray-400 rounded-full hover:border-white hover:text-white uppercase tracking-wider">Back</button>
    </main>
  );
}

function GameContent() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gameRef = useRef<Game | null>(null);
  const netRef = useRef<LANNetworkManager | null>(null);
  const searchParams = useSearchParams();
  const joinCode = (searchParams.get('join') ?? '').toUpperCase();
  const [showAIDifficultySelect, setShowAIDifficultySelect] = useState(false);
  const [showLocalStart, setShowLocalStart] = useState(false);
  const [showOnlineLobby, setShowOnlineLobby] = useState(() => ROOM_CODE_RE.test(joinCode)); // invite link opens the lobby
  const [quick, setQuick] = useState(false);
  const [aiDifficulty, setAIDifficulty] = useState<AIDifficulty>('medium');
  const [isOnlineHost, setIsOnlineHost] = useState(false);
  // Opponent link state during an online match: dropped & redialing, or switched to another tab/app
  const [peerStatus, setPeerStatus] = useState<'ok' | 'reconnecting' | 'away'>('ok');
  const pauseFlags = useRef({ reconnecting: false, peerAway: false, selfAway: false, user: false, portrait: false });
  // Mobile fire button state; changes rarely, so the page re-renders only when it does
  const [fire, setFire] = useState({ p1Reloading: false, p2Reloading: false, p1Charge: 0, p2Charge: 0, mines: 0, dashReady: true });
  // Twin-stick aiming (touch): a per-device preference, kept in localStorage
  const [twinStick, setTwinStick] = useState(false);
  useEffect(() => {
    try { setTwinStick(localStorage.getItem('ntd.twinStick') === '1'); } catch { /* storage blocked */ }
  }, []);
  useEffect(() => {
    const im = gameRef.current?.getInputManager();
    if (im) im.twinStick = twinStick;
  });
  const [rematchWaiting, setRematchWaiting] = useState(false);
  const [peerWantsRematch, setPeerWantsRematch] = useState(false);
  const [matchNonce, setMatchNonce] = useState(0);
  const [nick, setNick] = useState('');
  const [paused, setPaused] = useState(false); // the player's own pause (local / AI only)
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [canFullscreen, setCanFullscreen] = useState(false);
  const [intro, setIntro] = useState(false); // learn-as-you-play is running (first Practice vs AI game only)
  const config = useServerConfig();
  const swapRef = useRef(false); // offline rematch: trade spawn sides every other match
  const leaveFromPause = useRef(false);
  const orientation = useOrientation();
  useEffect(() => {
    setNick(getNickname());
    getAnonId(); // creates the anonymous device id on first visit
    setCanFullscreen(!!document.fullscreenEnabled);
  }, []);

  // Optional backend features (only when /api/config says Turso is on): error reports, nickname + stats sync
  useEffect(() => {
    if (!config.turso) return;
    installErrorReporting();
    fetchMe().then((me) => {
      if (!me) return;
      if (me.signedIn && me.nickname) setNick(setNickname(me.nickname)); // signed in: the account's nickname follows you
      else if (getNickname() && getNickname() !== me.nickname) void syncNickname(getNickname());
    });
  }, [config.turso]);

  const {
    currentScreen,
    mode,
    scores,
    lastWinner,
    currentStats,
    startGame,
    endGame,
    goToMainMenu,
    setScreen,
    setMode,
  } = useGameStore();

  const isMobile = useIsMobile();
  const {
    containerRef: canvasContainerRef,
    width,
    height,
    dpr,
    backingWidth,
    backingHeight,
  } = useResponsiveCanvas(Constants.GAME_WIDTH, Constants.GAME_HEIGHT, 6);

  // Detect the end of a match (checked ~10x/s; no per-frame React work)
  useEffect(() => {
    if (currentScreen !== 'playing') return;
    const id = window.setInterval(() => {
      const g = gameRef.current;
      if (!g) return;
      if (g.state === 'gameover') {
        const winner = g.getWinner() ?? (g.getP1Health() <= 0 ? 2 : 1);
        const sc = g.getScores();
        endGame(winner, sc);
        if (config.turso && mode !== 'local') {
          const me = mode === 'lan' ? g.getMyTeam() : 1; // your team (a 1v1 guest is team 2)
          void reportGame(winner === me, me === 1 ? sc.p1 : sc.p2); // kills = rounds you won
        }
        return;
      }
      const h = g.getHud();
      const guest = mode === 'lan' && !isOnlineHost; // the guest's own tank is P2
      const own = h.t4[netRef.current?.getSlot() ?? 0]; // 2v2: your tank's own numbers
      const mines = own ? own.mines : guest ? h.p2Mines : h.p1Mines;
      const dashReady = own ? own.dash : guest ? h.p2Dash : h.p1Dash;
      const [r1, r2, c1, c2] = own ? [own.reloading, own.reloading, own.charge, own.charge] : [h.p1Reloading, h.p2Reloading, h.p1Charge, h.p2Charge];
      setFire((prev) =>
        prev.p1Reloading === r1 && prev.p2Reloading === r2 &&
        prev.p1Charge === c1 && prev.p2Charge === c2 && prev.mines === mines && prev.dashReady === dashReady
          ? prev
          : { p1Reloading: r1, p2Reloading: r2, p1Charge: c1, p2Charge: c2, mines, dashReady }
      );
    }, 100);
    return () => clearInterval(id);
  }, [currentScreen, matchNonce, endGame, mode, isOnlineHost, config.turso]);

  // Initialize game when entering playing state
  useEffect(() => {
    if (currentScreen === 'playing' && canvasRef.current && !gameRef.current) {
      // Snapshot of all settings (read here, not subscribed to: a settings change mid-game must not re-run this effect)
      const settingsStore = useSettingsStore.getState();
      const gameSettings = {
        charging: settingsStore.charging,
        ammoSystem: settingsStore.ammoSystem,
        powerUps: settingsStore.powerUps,
        destructibleCrates: settingsStore.destructibleCrates,
        hazards: settingsStore.hazards,
        suddenDeath: settingsStore.suddenDeath,
        bulletRicochet: settingsStore.bulletRicochet,
        recoil: settingsStore.recoil,
        particleEffects: settingsStore.particleEffects,
        soundEffects: settingsStore.soundEffects,
        bulletTrails: settingsStore.bulletTrails,
        bulletTrailLength: settingsStore.bulletTrailLength,
        screenShake: settingsStore.screenShake,
        screenShakeIntensity: settingsStore.screenShakeIntensity,
        weather: settingsStore.weather,
        particleDensity: settingsStore.particleDensity,
        damageNumbers: settingsStore.damageNumbers,
        friendlyFire: settingsStore.friendlyFire,
        gameSpeed: settingsStore.gameSpeed,
        unlimitedAmmo: settingsStore.unlimitedAmmo,
        lowGravity: settingsStore.lowGravity,
        maxBounces: settingsStore.maxBounces,
        startingHealth: settingsStore.startingHealth,
        mapVariant: settingsStore.mapVariant,
        powerupSpawnRate: settingsStore.powerupSpawnRate,
        timeLimitEnabled: settingsStore.timeLimitEnabled,
        timeLimitSeconds: settingsStore.timeLimitSeconds,
        scoreLimitEnabled: settingsStore.scoreLimitEnabled,
        scoreLimitValue: settingsStore.scoreLimitValue,
        minimap: settingsStore.minimap,
        killcam: settingsStore.killcam,
        musicEnabled: settingsStore.musicEnabled,
        musicVolume: settingsStore.musicVolume,
        sfxVolume: settingsStore.sfxVolume,
        colorblindMode: settingsStore.colorblindMode,
        bestOf: settingsStore.bestOf,
        swapSides: swapRef.current,
        aiDifficulty: 'medium' as AIDifficulty, // Default, will be overridden for AI mode
      };

      // Merge with mode-specific settings
      if (mode === 'ai') {
        gameRef.current = new Game(canvasRef.current, mode, {
          ...gameSettings,
          aiDifficulty,
        });
      } else if (mode === 'lan') {
        // Online (P2P): both sides play the host's gameplay settings and shared seed
        const net = netRef.current;
        const cfg = net?.getMatchConfig();
        if (!net || !cfg) {
          leaveOnline('Could not start the match. Please try again.');
          return;
        }
        gameRef.current = new Game(
          canvasRef.current,
          mode,
          { ...gameSettings, ...(cfg.settings as Partial<GameSettings>), swapSides: cfg.swap, nicks: cfg.nicks },
          net,
          cfg.seed
        );
      } else {
        gameRef.current = new Game(canvasRef.current, mode, gameSettings);
      }

      // Test hook: expose the running game in development builds only
      if (process.env.NODE_ENV !== 'production') {
        (window as unknown as { __game?: Game }).__game = gameRef.current;
      }

      gameRef.current.getInputManager().twinStick = twinStick;
      gameRef.current.start();
      toast(`Map: ${gameRef.current.mapName}`, 'info', 2500);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentScreen, mode, aiDifficulty, matchNonce]);

  // Keep canvas backing store synced with container size and DPR
  useEffect(() => {
    if (currentScreen === 'playing') {
      gameRef.current?.resize(width, height, dpr);
    }
  }, [currentScreen, width, height, dpr]);

  // Cleanup game on screen change
  useEffect(() => {
    if (currentScreen !== 'playing' && gameRef.current) {
      gameRef.current.destroy();
      gameRef.current = null;
    }
  }, [currentScreen, mode]);

  // Pause the sim while the opponent is reconnecting / away, or this tab is in the background
  const applyPause = useCallback(() => {
    const f = pauseFlags.current;
    const g = gameRef.current;
    if (!g) return;
    if (f.reconnecting || f.peerAway || f.selfAway || f.user || f.portrait) g.pause();
    else g.resume();
  }, []);
  const resetPause = useCallback(() => {
    pauseFlags.current = { reconnecting: false, peerAway: false, selfAway: false, user: false, portrait: false };
    setPeerStatus('ok');
    setPaused(false);
    setConfirmLeave(false);
  }, []);
  const setUserPause = useCallback((on: boolean) => {
    pauseFlags.current.user = on;
    setPaused(on);
    applyPause();
  }, [applyPause]);
  useEffect(() => {
    if (currentScreen !== 'playing') resetPause();
  }, [currentScreen, resetPause]);

  // Phones held upright: offline matches wait for landscape (online can't pause, the overlay just asks)
  const portraitBlock = isMobile && orientation === 'portrait' && currentScreen === 'playing';
  useEffect(() => {
    pauseFlags.current.portrait = portraitBlock && mode !== 'lan';
    applyPause();
  }, [portraitBlock, mode, applyPause]);

  // Online: tell the opponent when this tab is hidden (they pause instead of freezing), keep the screen awake
  useWakeLock(currentScreen === 'playing');
  useEffect(() => {
    if (currentScreen !== 'playing' || mode !== 'lan') return;
    const onVis = () => {
      const away = document.visibilityState === 'hidden';
      pauseFlags.current.selfAway = away;
      netRef.current?.sendAway(away);
      applyPause();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [currentScreen, mode, applyPause]);

  // Drop the online connection and return to the main menu
  const leaveOnline = useCallback((message?: string) => {
    destroyLANNetworkManager();
    netRef.current = null;
    gameRef.current?.destroy();
    gameRef.current = null;
    setRematchWaiting(false);
    setPeerWantsRematch(false);
    resetPause();
    setShowOnlineLobby(false);
    setQuick(false);
    if (message) toast(message, 'error');
    goToMainMenu();
  }, [goToMainMenu]);

  const handleLeave = () => {
    setIntro(false);
    resetPause();
    if (mode === 'lan') leaveOnline();
    else goToMainMenu();
  };

  const handleRematch = () => {
    if (mode === 'lan' && netRef.current) {
      setRematchWaiting(true);
      netRef.current.requestRematch(useSettingsStore.getState());
      return;
    }
    swapRef.current = !swapRef.current; // new sides for the next match
    restart();
  };

  // Fresh match with the same mode/settings (pause menu Restart, offline Rematch)
  const restart = () => {
    setIntro(false);
    gameRef.current?.destroy();
    gameRef.current = null;
    resetPause();
    setMatchNonce((n) => n + 1);
    startGame();
  };

  // Leave button / Esc online: always confirm. Offline the match waits behind the dialog.
  const askLeave = () => {
    leaveFromPause.current = pauseFlags.current.user;
    if (mode !== 'lan') setUserPause(true);
    setConfirmLeave(true);
  };
  const cancelLeave = () => {
    setConfirmLeave(false);
    if (mode !== 'lan' && !leaveFromPause.current) setUserPause(false);
  };
  const askLeaveRef = useRef(askLeave);
  askLeaveRef.current = askLeave;
  const togglePauseRef = useRef(() => {});
  togglePauseRef.current = () => setUserPause(!pauseFlags.current.user);

  // Esc / P (pause menu offline, leave dialog online) and the gamepad Start button
  useEffect(() => {
    if (currentScreen !== 'playing') return;
    const press = () => {
      if (confirmLeaveRef.current) return;
      if (mode === 'lan') askLeaveRef.current();
      else togglePauseRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || (e.code !== 'Escape' && !(e.code === 'KeyP' && mode !== 'lan'))) return;
      e.preventDefault();
      if (confirmLeaveRef.current) cancelLeaveRef.current();
      else press();
    };
    window.addEventListener('keydown', onKey);
    const im = gameRef.current?.getInputManager();
    if (im) im.onPadStart = press;
    const poll = window.setInterval(() => gameRef.current?.getInputManager().pollPads(), 80); // Start works while paused too
    return () => {
      window.removeEventListener('keydown', onKey);
      clearInterval(poll);
    };
  }, [currentScreen, mode, matchNonce]);

  const toggleFullscreen = () => {
    if (document.fullscreenElement) return void document.exitFullscreen().catch(() => {});
    document.documentElement.requestFullscreen()
      .then(() => (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock?.('landscape').catch(() => {}))
      .catch(() => toast('Fullscreen is not available on this device.', 'error'));
  };

  const handleStartGame = (selectedMode: 'local' | 'ai' | 'lan') => {
    swapRef.current = false;
    if (selectedMode === 'ai') {
      setShowAIDifficultySelect(true);
      return;
    }
    if (selectedMode === 'lan') {
      setShowOnlineLobby(true);
      return;
    }
    setShowLocalStart(true);
  };

  const startLocal = () => {
    track('mode_started', { mode: 'local' });
    setShowLocalStart(false);
    setMode('local');
    resetPause();
    startGame();
  };

  const confirmLeaveRef = useRef(false);
  confirmLeaveRef.current = confirmLeave;
  const cancelLeaveRef = useRef(cancelLeave);
  cancelLeaveRef.current = cancelLeave;

  const handleCancelLobby = () => {
    setShowOnlineLobby(false);
    setQuick(false);
  };

  const handleOnlineGameStart = (isHost: boolean, server: LocalMultiplayerServer | null, client: LocalMultiplayerClient | null) => {
    const link = isHost ? server : client;
    if (!link) return;
    const net = createLANNetworkManager(isHost ? 'host' : 'guest', link);
    netRef.current = net;
    net.setCallbacks({
      // Host or guest: a (re)match is starting with a fresh seed
      onStart: () => {
        setRematchWaiting(false);
        setPeerWantsRematch(false);
        gameRef.current?.destroy();
        gameRef.current = null;
        setMatchNonce((n) => n + 1);
        startGame();
      },
      onRematch: () => setPeerWantsRematch(true),
      onPeerStatus: (status) => {
        pauseFlags.current.reconnecting = status === 'reconnecting';
        pauseFlags.current.peerAway = status === 'away';
        setPeerStatus(status);
        applyPause();
      },
      onConnectionLost: (reason) => leaveOnline(reason ?? (!isHost ? 'The host left, so the match is over.' : (net.getMatchConfig()?.teamSize ?? 1) === 2 ? 'Everyone else left the match.' : 'Opponent disconnected.')),
    });
    resetPause();
    setIsOnlineHost(isHost);
    setShowOnlineLobby(false);
    setQuick(false);
    setMode('lan');
    startGame();
  };

  // Quick Match only shows when /api/config says turso is on; the lobby does the matchmaking.
  const handleQuickMatch = () => {
    setQuick(true);
    setShowOnlineLobby(true);
  };

  const handleStartAIGame = (difficulty: AIDifficulty) => {
    swapRef.current = false;
    // First ever Practice game: it is the tutorial (learn-as-you-play), against an EASY AI
    const first = !getFlag(INTRO_KEY);
    if (first) setFlag(INTRO_KEY);
    setIntro(first);
    if (first) difficulty = 'easy';
    setAIDifficulty(difficulty);
    setShowAIDifficultySelect(false);
    track('mode_started', { mode: 'ai' });
    setMode('ai');
    startGame();
  };

  const cfg = netRef.current?.getMatchConfig();
  const names = {
    p1: mode === 'lan' ? (isOnlineHost ? nick || 'YOU' : cfg?.nicks[0] || 'OPPONENT') : nick || (mode === 'ai' ? 'YOU' : 'PLAYER 1'),
    p2: mode === 'ai'
      ? `CPU (${aiDifficulty === 'expert' ? 'X' : aiDifficulty.charAt(0).toUpperCase()})`
      : mode === 'lan' ? (isOnlineHost ? cfg?.nicks[1] || 'OPPONENT' : nick || 'YOU') : 'PLAYER 2',
  };

  // Main Menu Screen
  if (currentScreen === 'menu') {
    // Online lobby (host / join by code or invite link)
    if (showOnlineLobby) {
      return (
        <LANLobby
          onBack={handleCancelLobby}
          onGameStart={handleOnlineGameStart}
          initialCode={joinCode}
          quick={quick}
        />
      );
    }

    if (showLocalStart) return <LocalStart onStart={startLocal} onBack={() => setShowLocalStart(false)} />;

    // AI Difficulty Selection
    if (showAIDifficultySelect) {
      return <DifficultyPick onPick={handleStartAIGame} onBack={() => setShowAIDifficultySelect(false)} />;
    }

    return (
      <HomeMenu
        quickMatch={config.turso}
        nick={nick}
        onNick={setNick}
        onNickCommit={() => { const n = setNickname(nick); setNick(n); if (config.turso) void syncNickname(n); }}
        onQuickMatch={handleQuickMatch}
        onFriend={() => handleStartGame('lan')}
        onAI={() => handleStartGame('ai')}
        onLocal={() => handleStartGame('local')}
        onOptions={() => setScreen('options')}
      />
    );
  }

  // Options Screen
  if (currentScreen === 'options') {
    return (
      <OptionsMenu
        onBack={goToMainMenu}
        isMobile={isMobile}
        twinStick={twinStick}
        onTwinStick={(on) => {
          setTwinStick(on);
          try { localStorage.setItem('ntd.twinStick', on ? '1' : '0'); } catch { /* storage blocked */ }
        }}
      />
    );
  }

  // Game Over Screen
  if (currentScreen === 'gameover') {
    const myId = netRef.current?.getMyTeam() ?? 1; // team 1 = A (cyan), 2 = B (orange)
    const two = cfg?.teamSize === 2;
    const { p1: n1, p2: n2 } = two ? { p1: 'TEAM CYAN', p2: 'TEAM ORANGE' } : names;
    const winnerName = mode === 'lan'
      ? (lastWinner === myId ? 'YOU WIN' : 'YOU LOSE')
      : mode === 'ai'
        ? (lastWinner === 1 ? 'YOU WIN' : 'CPU WINS')
        : `${(lastWinner === 1 ? n1 : n2).toUpperCase()} WINS`;
    const bestOf = mode === 'lan' ? Number(cfg?.settings.bestOf ?? 1) : useSettingsStore.getState().bestOf;

    const reduce = useSettingsStore.getState().reduceEffects;
    const iWon = mode === 'local' || (mode === 'lan' ? lastWinner === myId : lastWinner === 1);
    const winColor = lastWinner === 1 ? C.PLAYER1_COLOR : C.PLAYER2_COLOR;
    return (
      <div
        className="min-h-screen bg-[#050505] flex flex-col items-center justify-center p-4 relative overflow-hidden"
        style={{
          // win: the winner's colour floods the backdrop; defeat: the whole screen desaturates
          background: iWon && !reduce ? `radial-gradient(circle at 50% 45%, ${winColor}40, #050505 70%)` : undefined,
          filter: !iWon && !reduce ? 'grayscale(0.85) brightness(0.85)' : undefined,
        }}
      >
        {iWon && !reduce && <ConfettiBurst />}
        <div className="relative z-10 bg-black/80 backdrop-blur-md p-8 rounded-xl border border-gray-700 text-center">
          <h2
            className="text-5xl font-bold mb-4 uppercase"
            style={{ color: winColor }}
          >
            {winnerName}!
          </h2>

          {mode === 'ai' && (
            <p className="text-gray-400 mb-4 capitalize">
              Difficulty: {aiDifficulty}
            </p>
          )}

          {bestOf > 1 && <p className="text-gray-400 mb-2 -mt-2">Best of {bestOf}</p>}
          <div className="flex items-center justify-center gap-4 mb-8">
            <span className="text-sm font-bold max-w-[8rem] truncate" style={{ color: C.PLAYER1_COLOR }}>{n1}</span>
            <span className="text-3xl font-bold">
              <Tally value={scores.p1} won={lastWinner === 1} color={C.PLAYER1_COLOR} />
              <span className="text-white mx-4">-</span>
              <Tally value={scores.p2} won={lastWinner === 2} color={C.PLAYER2_COLOR} />
            </span>
            <span className="text-sm font-bold max-w-[8rem] truncate" style={{ color: C.PLAYER2_COLOR }}>{n2}</span>
          </div>

          {mode === 'lan' && (rematchWaiting || peerWantsRematch) && (
            <p role="status" className="text-gray-300 mb-4 max-w-xs mx-auto">
              {rematchWaiting ? 'Waiting for the others — everyone must accept' : 'A player wants a rematch. Press Rematch to accept.'}
            </p>
          )}
          {mode === 'lan' && !rematchWaiting && !peerWantsRematch && (
            <p className="text-gray-500 text-sm mb-4">Rematch swaps sides. Everyone must accept.</p>
          )}

          <div className="flex gap-4 justify-center flex-wrap">
            <button
              autoFocus
              onClick={handleRematch}
              disabled={rematchWaiting}
              className="px-8 py-4 text-xl font-bold border-2 border-white text-white rounded-full hover:bg-white hover:text-black transition-all uppercase disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Rematch
            </button>
            <button
              onClick={handleLeave}
              className="px-8 py-4 text-xl font-bold border-2 border-gray-500 text-gray-400 rounded-full hover:border-white hover:text-white transition-all uppercase"
            >
              Main Menu
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Playing Screen
  const p2InputPlayer = mode === 'lan' && !isOnlineHost ? 1 : 2;

  return (
    <div className="h-dvh w-screen bg-[#050505] flex flex-col overflow-hidden relative">
      {mode === 'lan' && peerStatus !== 'ok' && (
        <div
          role="status"
          className="absolute inset-0 z-50 flex flex-col items-center justify-center bg-black/75 text-center p-6"
        >
          <div className="w-10 h-10 border-4 border-gray-700 border-t-[#00ffff] rounded-full animate-spin mb-4" />
          <div className="text-2xl font-bold text-white uppercase tracking-wider">
            {peerStatus === 'reconnecting' ? 'Player reconnecting...' : 'Player switched away...'}
          </div>
          <div className="text-gray-400 mt-2 text-sm">
            {peerStatus === 'reconnecting' ? 'The match is paused. They have a few seconds to come back.' : 'The match is paused until they return.'}
          </div>
        </div>
      )}
      {mode === 'ai' && intro && !portraitBlock && (
        <LearnIntro gameRef={gameRef} canvasRef={canvasRef} isMobile={isMobile} onDone={() => setIntro(false)} />
      )}
      {(mode === 'local' || mode === 'lan') && !portraitBlock && <ControlsHint key={matchNonce} mode={mode} isMobile={isMobile} />}
      {portraitBlock && (
        <div role="status" className="absolute inset-0 z-[60] flex flex-col items-center justify-center bg-black/90 text-center p-6">
          <div className="text-5xl mb-4" aria-hidden>&#x21BB;</div>
          <div className="text-2xl font-bold text-white uppercase tracking-wider">Rotate your phone</div>
          <div className="text-gray-400 mt-2 text-sm">Neon Tank Duel plays in landscape.{mode !== 'lan' && ' The match is paused.'}</div>
        </div>
      )}
      {paused && !confirmLeave && (
        <div role="dialog" aria-label="Paused" className="absolute inset-0 z-50 flex flex-col items-center justify-center bg-black/75 text-center p-6">
          <h2 className="text-4xl font-bold text-white uppercase tracking-widest mb-6">Paused</h2>
          <div className="flex flex-col gap-3 w-56">
            <button autoFocus onClick={() => setUserPause(false)} className="px-6 py-3 text-lg font-bold border-2 border-[#00ffff] text-white rounded-full hover:bg-[#00ffff] hover:text-black transition-all uppercase">Resume</button>
            <button onClick={restart} className="px-6 py-3 text-lg font-bold border-2 border-white text-white rounded-full hover:bg-white hover:text-black transition-all uppercase">Restart</button>
            <button onClick={askLeave} className="px-6 py-3 text-lg font-bold border-2 border-gray-500 text-gray-300 rounded-full hover:border-white hover:text-white transition-all uppercase">Quit</button>
          </div>
          <p className="text-gray-500 text-xs mt-4">Esc / P to resume</p>
        </div>
      )}
      {confirmLeave && (
        <div role="alertdialog" aria-label="Leave match" className="absolute inset-0 z-[70] flex flex-col items-center justify-center bg-black/80 text-center p-6">
          <h2 className="text-2xl font-bold text-white uppercase tracking-wider mb-2">Leave the match?</h2>
          <p className="text-gray-400 text-sm mb-6">{mode === 'lan' ? (cfg?.teamSize === 2 ? (isOnlineHost ? 'The match ends for everyone.' : 'The others play on without you.') : 'Your opponent will be disconnected.') : 'Your progress in this match will be lost.'}</p>
          <div className="flex gap-3">
            <button autoFocus onClick={cancelLeave} className="px-6 py-3 font-bold border-2 border-[#00ffff] text-white rounded-full hover:bg-[#00ffff] hover:text-black transition-all uppercase">Keep playing</button>
            <button onClick={handleLeave} className="px-6 py-3 font-bold border-2 border-red-500 text-red-300 rounded-full hover:bg-red-500 hover:text-white transition-all uppercase">Leave</button>
          </div>
        </div>
      )}
      <GameHud
        gameRef={gameRef}
        netRef={netRef}
        mode={mode}
        p1Name={names.p1}
        p2Name={names.p2}
        mySlot={netRef.current?.getSlot() ?? 0}
        isMobile={isMobile}
        canPause={mode !== 'lan'}
        onPause={() => togglePauseRef.current()}
        onLeave={() => askLeaveRef.current()}
        onFullscreen={isMobile && canFullscreen ? toggleFullscreen : undefined}
      />

      {/* Game Canvas + Mobile Controls */}
      <MobileControls
        onP1Move={(vector: Vector) => {
          gameRef.current?.getInputManager().setJoystickMovement(1, vector);
        }}
        onP1MoveEnd={() => {
          gameRef.current?.getInputManager().resetJoystick(1);
        }}
        onP1ShootStart={() => {
          gameRef.current?.getInputManager().setShootButton(1, true);
        }}
        onP1ShootEnd={() => {
          gameRef.current?.getInputManager().setShootButton(1, false);
        }}
        onP2Move={(vector: Vector) => {
          gameRef.current?.getInputManager().setJoystickMovement(p2InputPlayer, vector);
        }}
        onP2MoveEnd={() => {
          gameRef.current?.getInputManager().resetJoystick(p2InputPlayer);
        }}
        onP2ShootStart={() => {
          gameRef.current?.getInputManager().setShootButton(p2InputPlayer, true);
        }}
        onP2ShootEnd={() => {
          gameRef.current?.getInputManager().setShootButton(p2InputPlayer, false);
        }}
        p1Reloading={fire.p1Reloading}
        p2Reloading={fire.p2Reloading}
        p1ChargeLevel={fire.p1Charge / 10}
        p2ChargeLevel={fire.p2Charge / 10}
        onDashStart={() => gameRef.current?.getInputManager().setDashButton(1, true)}
        onDashEnd={() => gameRef.current?.getInputManager().setDashButton(1, false)}
        onMineStart={() => gameRef.current?.getInputManager().setMineButton(1, true)}
        onMineEnd={() => gameRef.current?.getInputManager().setMineButton(1, false)}
        onAimMove={(v: Vector) => gameRef.current?.getInputManager().setAimStick(1, v)}
        onAimEnd={() => gameRef.current?.getInputManager().setAimStick(1, null)}
        dashReady={fire.dashReady}
        hasMine={fire.mines > 0}
        twinStick={twinStick}
        onToggleTwinStick={() => {
          const next = !twinStick;
          setTwinStick(next);
          try { localStorage.setItem('ntd.twinStick', next ? '1' : '0'); } catch { /* storage blocked */ }
        }}
        isOnlineMode={mode === 'lan'}
        singlePlayer={mode !== 'local'}
        localPlayer={mode === 'lan' && !isOnlineHost ? 2 : 1}
      >
        <div
          ref={canvasContainerRef}
          className="flex-1 min-w-0 min-h-0 self-stretch flex items-center justify-center overflow-hidden"
        >
          <div className="border-2 border-gray-700 shadow-[0_0_30px_rgba(0,255,255,0.1)]">
            <canvas
              ref={(el) => {
                canvasRef.current = el;
                if (el) gameRef.current?.setCanvas(el);
              }}
              width={backingWidth}
              height={backingHeight}
              style={{
                width: `${width}px`,
                height: `${height}px`,
              }}
            />
          </div>
        </div>
      </MobileControls>
    </div>
  );
}
