'use client';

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

function GameContent() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gameRef = useRef<Game | null>(null);
  const netRef = useRef<LANNetworkManager | null>(null);
  const searchParams = useSearchParams();
  const joinCode = (searchParams.get('join') ?? '').toUpperCase();
  const [showAIDifficultySelect, setShowAIDifficultySelect] = useState(false);
  const [showOnlineLobby, setShowOnlineLobby] = useState(() => ROOM_CODE_RE.test(joinCode)); // invite link opens the lobby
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
  const swapRef = useRef(false); // offline rematch: trade spawn sides every other match
  const leaveFromPause = useRef(false);
  const orientation = useOrientation();
  useEffect(() => {
    setNick(getNickname());
    getAnonId(); // creates the anonymous device id on first visit
    setCanFullscreen(!!document.fullscreenEnabled);
  }, []);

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
        endGame(g.getWinner() ?? (g.getP1Health() <= 0 ? 2 : 1), g.getScores());
        return;
      }
      const h = g.getHud();
      const guest = mode === 'lan' && !isOnlineHost; // the guest's own tank is P2
      const mines = guest ? h.p2Mines : h.p1Mines;
      const dashReady = guest ? h.p2Dash : h.p1Dash;
      setFire((prev) =>
        prev.p1Reloading === h.p1Reloading && prev.p2Reloading === h.p2Reloading &&
        prev.p1Charge === h.p1Charge && prev.p2Charge === h.p2Charge && prev.mines === mines && prev.dashReady === dashReady
          ? prev
          : { p1Reloading: h.p1Reloading, p2Reloading: h.p2Reloading, p1Charge: h.p1Charge, p2Charge: h.p2Charge, mines, dashReady }
      );
    }, 100);
    return () => clearInterval(id);
  }, [currentScreen, matchNonce, endGame, mode, isOnlineHost]);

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
          { ...gameSettings, ...(cfg.settings as Partial<GameSettings>), swapSides: cfg.swap },
          undefined,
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
    if (message) toast(message, 'error');
    goToMainMenu();
  }, [goToMainMenu]);

  const handleLeave = () => {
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
    setMode(selectedMode);
    resetPause();
    startGame();
  };

  const confirmLeaveRef = useRef(false);
  confirmLeaveRef.current = confirmLeave;
  const cancelLeaveRef = useRef(cancelLeave);
  cancelLeaveRef.current = cancelLeave;

  const handleCancelLobby = () => {
    setShowOnlineLobby(false);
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
      onConnectionLost: () => leaveOnline('Opponent disconnected.'),
    });
    resetPause();
    setIsOnlineHost(isHost);
    setShowOnlineLobby(false);
    setMode('lan');
    startGame();
  };

  const handleStartAIGame = (difficulty: AIDifficulty) => {
    swapRef.current = false;
    setAIDifficulty(difficulty);
    setShowAIDifficultySelect(false);
    setMode('ai');
    startGame();
  };

  const cfg = netRef.current?.getMatchConfig();
  const names = {
    p1: mode === 'lan' ? (isOnlineHost ? nick || 'YOU' : cfg?.hostNick || 'OPPONENT') : nick || (mode === 'ai' ? 'YOU' : 'PLAYER 1'),
    p2: mode === 'ai'
      ? `CPU (${aiDifficulty === 'expert' ? 'X' : aiDifficulty.charAt(0).toUpperCase()})`
      : mode === 'lan' ? (isOnlineHost ? cfg?.guestNick || 'OPPONENT' : nick || 'YOU') : 'PLAYER 2',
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
        />
      );
    }

    // AI Difficulty Selection
    if (showAIDifficultySelect) {
      return (
        <div className="min-h-screen bg-[#050505] flex flex-col items-center justify-center p-4">
          <h2 className="text-3xl md:text-4xl font-bold mb-8 text-white uppercase tracking-wider">
            Select Difficulty
          </h2>

          <div className="flex flex-col gap-4 w-full max-w-xs">
            <button
              onClick={() => handleStartAIGame('easy')}
              className="px-8 py-4 text-xl font-bold border-2 border-green-500 text-white rounded-full hover:bg-green-500 hover:shadow-[0_0_30px_rgba(34,197,94,0.5)] transition-all duration-200 uppercase tracking-wider"
            >
              Easy
            </button>

            <button
              onClick={() => handleStartAIGame('medium')}
              className="px-8 py-4 text-xl font-bold border-2 border-yellow-500 text-white rounded-full hover:bg-yellow-500 hover:text-black hover:shadow-[0_0_30px_rgba(234,179,8,0.5)] transition-all duration-200 uppercase tracking-wider"
            >
              Medium
            </button>

            <button
              onClick={() => handleStartAIGame('hard')}
              className="px-8 py-4 text-xl font-bold border-2 border-red-500 text-white rounded-full hover:bg-red-500 hover:shadow-[0_0_30px_rgba(239,68,68,0.5)] transition-all duration-200 uppercase tracking-wider"
            >
              Hard
            </button>

            <button
              onClick={() => handleStartAIGame('expert')}
              className="px-8 py-4 text-xl font-bold border-2 border-fuchsia-500 text-white rounded-full hover:bg-fuchsia-500 hover:shadow-[0_0_30px_rgba(217,70,239,0.5)] transition-all duration-200 uppercase tracking-wider"
            >
              Expert
            </button>

            <button
              onClick={() => setShowAIDifficultySelect(false)}
              className="px-8 py-4 text-lg font-bold border-2 border-gray-600 text-gray-400 rounded-full hover:border-white hover:text-white transition-all duration-200 uppercase tracking-wider mt-4"
            >
              Back
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className="min-h-screen bg-[#050505] flex flex-col items-center justify-center p-4">
        <h1 className="text-4xl md:text-6xl font-bold mb-12 text-center tracking-widest bg-gradient-to-r from-[#00ffff] to-[#ff8800] bg-clip-text text-transparent drop-shadow-lg animate-pulse">
          NEON TANK DUEL
        </h1>

        <div className="flex flex-col gap-4 w-full max-w-xs">
          <button
            onClick={() => handleStartGame('ai')}
            className="px-8 py-4 text-xl font-bold border-2 border-[#00ffff] text-white rounded-full hover:bg-[#00ffff] hover:text-black hover:shadow-[0_0_30px_#00ffff] transition-all duration-200 uppercase tracking-wider"
          >
            Play vs AI
          </button>

          <button
            onClick={() => handleStartGame('local')}
            className="px-8 py-4 text-xl font-bold border-2 border-[#ff8800] text-white rounded-full hover:bg-[#ff8800] hover:shadow-[0_0_30px_#ff8800] transition-all duration-200 uppercase tracking-wider"
          >
            Local 2 Players
          </button>

          <button
            onClick={() => handleStartGame('lan')}
            className="px-8 py-4 text-xl font-bold border-2 border-purple-500 text-white rounded-full hover:bg-purple-500 hover:shadow-[0_0_30px_rgba(168,85,247,0.5)] transition-all duration-200 uppercase tracking-wider"
          >
            Online
          </button>

          <button
            onClick={() => setScreen('options')}
            className="px-8 py-4 text-xl font-bold border-2 border-gray-500 text-gray-400 rounded-full hover:border-white hover:text-white transition-all duration-200 uppercase tracking-wider"
          >
            Options
          </button>
        </div>

        <div className="mt-12 text-gray-500 text-center text-sm">
          <p className="mb-1">Player 1: WASD + SPACE</p>
          <p>Player 2: Arrows + ENTER</p>
          <p className="mt-1">Online: WASD + SPACE</p>
        </div>

        <label className="mt-6 flex items-center gap-2 text-sm text-gray-400">
          Nickname
          <input
            value={nick}
            maxLength={NICK_MAX}
            onChange={(e) => setNick(e.target.value)}
            onBlur={() => setNick(setNickname(nick))}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            placeholder="Player"
            data-testid="nickname"
            className="w-36 px-3 py-1 bg-black border border-gray-600 rounded-lg text-white text-center focus:border-cyan-400 outline-none"
          />
        </label>
      </div>
    );
  }

  // Options Screen
  if (currentScreen === 'options') {
    return <OptionsMenu onBack={goToMainMenu} />;
  }

  // Game Over Screen
  if (currentScreen === 'gameover') {
    const myId = isOnlineHost ? 1 : 2;
    const { p1: n1, p2: n2 } = names;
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
              {rematchWaiting ? 'Waiting for opponent — both must accept' : 'Opponent wants a rematch. Press Rematch to accept.'}
            </p>
          )}
          {mode === 'lan' && !rematchWaiting && !peerWantsRematch && (
            <p className="text-gray-500 text-sm mb-4">Rematch swaps sides. Both players must accept.</p>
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
            {peerStatus === 'reconnecting' ? 'Opponent reconnecting...' : 'Opponent switched away...'}
          </div>
          <div className="text-gray-400 mt-2 text-sm">
            {peerStatus === 'reconnecting' ? 'The match is paused. They have a few seconds to come back.' : 'The match is paused until they return.'}
          </div>
        </div>
      )}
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
          <p className="text-gray-400 text-sm mb-6">{mode === 'lan' ? 'Your opponent will be disconnected.' : 'Your progress in this match will be lost.'}</p>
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
