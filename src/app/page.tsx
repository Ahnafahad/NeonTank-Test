'use client';

import { Logger } from '@/lib/logging/Logger';
import { useEffect, useRef, useCallback, useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { useGameStore } from '@/store/useGameStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { useResponsiveCanvas, useIsMobile } from '@/hooks/useResponsiveCanvas';
import { Game } from '@/engine/core/Game';
import { Constants } from '@/engine/utils/Constants';
import { Vector } from '@/engine/utils/Vector';
import { MobileControls } from '@/components/mobile';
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

function GameContent() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gameRef = useRef<Game | null>(null);
  const animationRef = useRef<number | null>(null);
  const netRef = useRef<LANNetworkManager | null>(null);
  const searchParams = useSearchParams();
  const joinCode = searchParams.get('join') ?? '';
  const [showAIDifficultySelect, setShowAIDifficultySelect] = useState(false);
  const [showOnlineLobby, setShowOnlineLobby] = useState(() => /^\d{6}$/.test(joinCode)); // invite link opens the lobby
  const [aiDifficulty, setAIDifficulty] = useState<AIDifficulty>('medium');
  const [displayScores, setDisplayScores] = useState({ p1: 0, p2: 0 });
  const [isOnlineHost, setIsOnlineHost] = useState(false);
  const [rtt, setRtt] = useState(0);
  const [rematchWaiting, setRematchWaiting] = useState(false);
  const [peerWantsRematch, setPeerWantsRematch] = useState(false);
  const [matchNonce, setMatchNonce] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);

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
    updateStats,
  } = useGameStore();

  // Get all settings from store
  const settingsStore = useSettingsStore();

  const isMobile = useIsMobile();
  const {
    containerRef: canvasContainerRef,
    width,
    height,
    dpr,
    backingWidth,
    backingHeight,
  } = useResponsiveCanvas(Constants.GAME_WIDTH, Constants.GAME_HEIGHT, 6);

  // Game stats polling
  const pollGameStats = useCallback(() => {
    if (gameRef.current && gameRef.current.state === 'playing') {
      // Get scores from game engine (works for all modes including online)
      const currentScores = gameRef.current.getScores();
      setDisplayScores({ ...currentScores }); // Force new object for React comparison

      if (netRef.current) setRtt(netRef.current.getRtt());

      updateStats({
        p1Health: gameRef.current.getP1Health(),
        p2Health: gameRef.current.getP2Health(),
        elapsedTime: gameRef.current.getGameTime(),
        suddenDeath: gameRef.current.isSuddenDeath(),
      });
      animationRef.current = requestAnimationFrame(pollGameStats);
    } else if (gameRef.current?.state === 'gameover') {
      const p1Dead = gameRef.current.getP1Health() <= 0;
      endGame(gameRef.current.getWinner() ?? (p1Dead ? 2 : 1));
    }
  }, [updateStats, endGame]);

  // Initialize game when entering playing state
  useEffect(() => {
    if (currentScreen === 'playing' && canvasRef.current && !gameRef.current) {
      // Get snapshot of all settings from store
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
          { ...gameSettings, ...(cfg.settings as Partial<GameSettings>) },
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

      gameRef.current.start();
      animationRef.current = requestAnimationFrame(pollGameStats);
    }

    return () => {
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
      }
    };
  }, [currentScreen, mode, aiDifficulty, matchNonce, pollGameStats, settingsStore]);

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

  // Drop the online connection and return to the main menu
  const leaveOnline = useCallback((message?: string) => {
    destroyLANNetworkManager();
    netRef.current = null;
    gameRef.current?.destroy();
    gameRef.current = null;
    setRematchWaiting(false);
    setPeerWantsRematch(false);
    setRtt(0);
    setShowOnlineLobby(false);
    if (message) setNotice(message);
    goToMainMenu();
  }, [goToMainMenu]);

  const handleLeave = () => {
    if (mode === 'lan') leaveOnline();
    else goToMainMenu();
  };

  const handleRematch = () => {
    if (mode === 'lan' && netRef.current) {
      setRematchWaiting(true);
      netRef.current.requestRematch(settingsStore);
      return;
    }
    if (gameRef.current) {
      gameRef.current.destroy();
      gameRef.current = null;
    }
    startGame();
  };

  const handleStartGame = (selectedMode: 'local' | 'ai' | 'lan') => {
    setNotice(null);
    if (selectedMode === 'ai') {
      setShowAIDifficultySelect(true);
      return;
    }
    if (selectedMode === 'lan') {
      setShowOnlineLobby(true);
      return;
    }
    setMode(selectedMode);
    startGame();
  };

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
      onConnectionLost: () => leaveOnline('Opponent disconnected.'),
    });
    setIsOnlineHost(isHost);
    setShowOnlineLobby(false);
    setMode('lan');
    startGame();
  };

  const handleStartAIGame = (difficulty: AIDifficulty) => {
    setAIDifficulty(difficulty);
    setShowAIDifficultySelect(false);
    setMode('ai');
    startGame();
  };

  // Format time display
  const formatTime = (ms: number) => {
    const minutes = Math.floor(ms / 60000);
    const seconds = Math.floor((ms % 60000) / 1000);
    return `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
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
        <h1 className="text-4xl md:text-6xl font-bold mb-12 text-center tracking-widest bg-gradient-to-r from-[#ff0055] to-[#00ffff] bg-clip-text text-transparent drop-shadow-lg animate-pulse">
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
            className="px-8 py-4 text-xl font-bold border-2 border-[#ff0055] text-white rounded-full hover:bg-[#ff0055] hover:shadow-[0_0_30px_#ff0055] transition-all duration-200 uppercase tracking-wider"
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

        {notice && (
          <button
            onClick={() => setNotice(null)}
            className="mt-6 px-4 py-2 text-sm text-red-300 border border-red-500/60 rounded-lg hover:bg-red-500/10 transition-all"
          >
            {notice} (dismiss)
          </button>
        )}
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
    const winnerName = mode === 'lan'
      ? (lastWinner === myId ? 'YOU WIN' : 'YOU LOSE')
      : lastWinner === 1
        ? 'YOU WIN'
        : (mode === 'ai' ? 'CPU WINS' : 'BLUE WINS');

    return (
      <div className="min-h-screen bg-[#050505] flex flex-col items-center justify-center p-4">
        <div className="bg-black/80 backdrop-blur-md p-8 rounded-xl border border-gray-700 text-center">
          <h2
            className="text-5xl font-bold mb-4 uppercase"
            style={{ color: lastWinner === 1 ? '#ff0055' : '#00ffff' }}
          >
            {winnerName}!
          </h2>

          {mode === 'ai' && (
            <p className="text-gray-400 mb-4 capitalize">
              Difficulty: {aiDifficulty}
            </p>
          )}

          <div className="text-3xl font-bold mb-8">
            <span className="text-[#ff0055]">{scores.p1}</span>
            <span className="text-white mx-4">-</span>
            <span className="text-[#00ffff]">{scores.p2}</span>
          </div>

          {mode === 'lan' && (rematchWaiting || peerWantsRematch) && (
            <p className="text-gray-400 mb-4">
              {rematchWaiting ? 'Waiting for opponent...' : 'Opponent wants a rematch'}
            </p>
          )}

          <div className="flex gap-4 justify-center flex-wrap">
            <button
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
    <div className="h-dvh w-screen bg-[#050505] flex flex-col overflow-hidden">
      {/* HUD */}
      <div
        className="w-full px-3 md:px-4 py-1 md:py-2 flex justify-between items-center shrink-0"
        style={{ height: isMobile ? '56px' : '80px' }}
      >
        <div className="text-left">
          <div className="text-[#ff0055] font-bold text-xs md:text-sm mb-0.5 md:mb-1">
            {mode === 'lan' ? (isOnlineHost ? 'YOU' : 'OPPONENT') : 'PLAYER 1'}
          </div>
          <div className="w-28 md:w-48 h-3 md:h-4 bg-black border border-[#ff0055] rounded overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-[#88002d] to-[#ff0055] transition-all duration-200"
              style={{ width: `${currentStats.p1Health}%` }}
            />
          </div>
        </div>

        <div className="text-center leading-tight">
          <div className="text-xl md:text-2xl font-bold">
            <span className="text-[#ff0055]">{displayScores.p1}</span>
            <span className="text-white mx-2">-</span>
            <span className="text-[#00ffff]">{displayScores.p2}</span>
          </div>
          <div className={`text-xs md:text-sm ${currentStats.suddenDeath ? 'text-red-500 animate-pulse font-bold' : 'text-gray-400'}`}>
            {currentStats.suddenDeath ? 'SUDDEN DEATH!' : `Time: ${formatTime(currentStats.elapsedTime)}`}
          </div>
          <div className="text-[11px] md:text-xs text-gray-500 flex items-center justify-center gap-3">
            {mode === 'lan' && <span>Ping: {rtt} ms</span>}
            <button onClick={handleLeave} className="hover:text-white transition-colors uppercase">Leave</button>
          </div>
        </div>

        <div className="text-right">
          <div className="text-[#00ffff] font-bold text-xs md:text-sm mb-0.5 md:mb-1">
            {mode === 'ai'
              ? `CPU (${aiDifficulty.charAt(0).toUpperCase()})`
              : mode === 'lan'
                ? (isOnlineHost ? 'OPPONENT' : 'YOU')
                : 'PLAYER 2'}
          </div>
          <div className="w-28 md:w-48 h-3 md:h-4 bg-black border border-[#00ffff] rounded overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-[#008888] to-[#00ffff] transition-all duration-200"
              style={{ width: `${currentStats.p2Health}%` }}
            />
          </div>
        </div>
      </div>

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
        p1Reloading={false}
        p2Reloading={false}
        p1ChargeLevel={0}
        p2ChargeLevel={0}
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
