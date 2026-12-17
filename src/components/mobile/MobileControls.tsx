'use client';

import type { ReactNode } from 'react';
import { useOrientation, useIsMobile } from '@/hooks/useResponsiveCanvas';
import { Vector } from '@/engine/utils/Vector';
import Joystick from './Joystick';
import ShootButton from './ShootButton';

interface MobileControlsProps {
  onP1Move: (vector: Vector) => void;
  onP1MoveEnd: () => void;
  onP1ShootStart: () => void;
  onP1ShootEnd: () => void;
  onP2Move: (vector: Vector) => void;
  onP2MoveEnd: () => void;
  onP2ShootStart: () => void;
  onP2ShootEnd: () => void;
  p1Reloading?: boolean;
  p2Reloading?: boolean;
  p1ChargeLevel?: number;
  p2ChargeLevel?: number;
  isOnlineMode?: boolean;
  // Single-player extras: dash / mine buttons and the optional twin-stick aim stick
  onDashStart?: () => void;
  onDashEnd?: () => void;
  onMineStart?: () => void;
  onMineEnd?: () => void;
  onAimMove?: (vector: Vector) => void;
  onAimEnd?: () => void;
  dashReady?: boolean;
  hasMine?: boolean;
  twinStick?: boolean;
  onToggleTwinStick?: () => void;
  singlePlayer?: boolean;
  localPlayer?: 1 | 2;
  children?: ReactNode;
}

/** Small round hold-button (DASH / MINE). Pointer events cover touch and mouse. */
function HoldButton({ label, color, size = 52, dim = false, onStart, onEnd }: {
  label: string; color: string; size?: number; dim?: boolean; onStart?: () => void; onEnd?: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      className="rounded-full font-bold text-[10px] uppercase tracking-wider touch-none select-none"
      style={{
        width: size, height: size, color: dim ? '#666' : color, background: 'rgba(0,0,0,0.6)',
        border: `2px solid ${dim ? '#555' : color}`, boxShadow: dim ? 'none' : `0 0 10px ${color}55`,
      }}
      onPointerDown={(e) => { e.preventDefault(); onStart?.(); }}
      onPointerUp={() => onEnd?.()}
      onPointerCancel={() => onEnd?.()}
      onPointerLeave={() => onEnd?.()}
    >
      {label}
    </button>
  );
}

export default function MobileControls({
  onP1Move,
  onP1MoveEnd,
  onP1ShootStart,
  onP1ShootEnd,
  onP2Move,
  onP2MoveEnd,
  onP2ShootStart,
  onP2ShootEnd,
  p1Reloading = false,
  p2Reloading = false,
  p1ChargeLevel = 0,
  p2ChargeLevel = 0,
  isOnlineMode = false,
  onDashStart,
  onDashEnd,
  onMineStart,
  onMineEnd,
  onAimMove,
  onAimEnd,
  dashReady = true,
  hasMine = false,
  twinStick = false,
  onToggleTwinStick,
  singlePlayer,
  localPlayer = 1,
  children,
}: MobileControlsProps) {
  const orientation = useOrientation();
  const isMobile = useIsMobile();

  // Don't render controls on desktop
  if (!isMobile) return <>{children}</>;

  const p1Color = '#00ffff';
  const p2Color = '#ff8800';
  const isSinglePlayer = singlePlayer ?? isOnlineMode;

  // Single-player modes (AI / Online): one joystick on the left, one FIRE button on the right
  if (isSinglePlayer) {
    const isP2Local = localPlayer === 2;
    const localColor = isP2Local ? p2Color : p1Color;
    const localLabel = isP2Local ? 'P2' : 'P1';
    const onLocalMove = isP2Local ? onP2Move : onP1Move;
    const onLocalMoveEnd = isP2Local ? onP2MoveEnd : onP1MoveEnd;
    const onLocalShootStart = isP2Local ? onP2ShootStart : onP1ShootStart;
    const onLocalShootEnd = isP2Local ? onP2ShootEnd : onP1ShootEnd;
    const localReloading = isP2Local ? p2Reloading : p1Reloading;
    const localChargeLevel = isP2Local ? p2ChargeLevel : p1ChargeLevel;
    // DASH (+ MINE while carrying one) and, in twin-stick mode, a second stick that aims
    const actions = (
      <div className="flex flex-col items-center gap-2">
        {hasMine && <HoldButton label="MINE" color="#ff3333" size={44} onStart={onMineStart} onEnd={onMineEnd} />}
        <HoldButton label="DASH" color={localColor} dim={!dashReady} onStart={onDashStart} onEnd={onDashEnd} />
      </div>
    );
    const aimStick = twinStick && onAimMove && onAimEnd ? (
      <Joystick size={88} color={localColor} playerLabel="AIM" onMove={onAimMove} onRelease={onAimEnd} />
    ) : null;
    const twinToggle = onToggleTwinStick ? (
      <button
        type="button"
        onClick={onToggleTwinStick}
        className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded border"
        style={{ color: twinStick ? localColor : '#888', borderColor: twinStick ? localColor : '#444' }}
      >
        {twinStick ? 'Twin stick: on' : 'Twin stick: off'}
      </button>
    ) : null;

    if (orientation === 'portrait') {
      return (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {children}
          <div
            className="shrink-0 flex items-center justify-between px-6 touch-none"
            style={{
              height: '148px',
              background: 'linear-gradient(to top, rgba(0,0,0,0.9), rgba(0,0,0,0.7))',
              borderTop: `1px solid ${localColor}4d`,
            }}
          >
            <Joystick
              size={104}
              color={localColor}
              playerLabel={localLabel}
              onMove={onLocalMove}
              onRelease={onLocalMoveEnd}
            />
            <div className="flex items-center gap-3">
              {aimStick}
              {actions}
              <div className="flex flex-col items-center gap-1">
                <ShootButton
                  size={80}
                  color={localColor}
                  onShootStart={onLocalShootStart}
                  onShootEnd={onLocalShootEnd}
                  isReloading={localReloading}
                  chargeLevel={localChargeLevel}
                />
                {twinToggle}
              </div>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="flex-1 min-h-0 flex flex-row items-stretch overflow-hidden">
        <div
          className="shrink-0 flex items-center justify-center touch-none"
          style={{
            width: 'calc(128px + env(safe-area-inset-left))',
            paddingLeft: 'env(safe-area-inset-left)',
            background: 'linear-gradient(to right, rgba(0,0,0,0.9), rgba(0,0,0,0.5))',
            borderRight: `1px solid ${localColor}4d`,
          }}
        >
          <Joystick
            size={96}
            color={localColor}
            playerLabel={localLabel}
            onMove={onLocalMove}
            onRelease={onLocalMoveEnd}
          />
        </div>

        {children}

        <div
          className="shrink-0 flex flex-col items-center justify-center gap-2 touch-none"
          style={{
            // room for DASH + FIRE side by side with a margin, plus the notch / rounded-corner inset
            width: 'calc(148px + env(safe-area-inset-right))',
            paddingRight: 'env(safe-area-inset-right)',
            background: 'linear-gradient(to left, rgba(0,0,0,0.9), rgba(0,0,0,0.5))',
            borderLeft: `1px solid ${localColor}4d`,
          }}
        >
          {aimStick}
          <div className="flex items-center gap-2">
            {actions}
            <ShootButton
              size={64}
              color={localColor}
              onShootStart={onLocalShootStart}
              onShootEnd={onLocalShootEnd}
              isReloading={localReloading}
              chargeLevel={localChargeLevel}
            />
          </div>
          {twinToggle}
        </div>
      </div>
    );
  }

  // Local 2-player portrait layout: P1 controls below HUD, P2 controls at bottom
  if (orientation === 'portrait') {
    return (
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {/* Player 1 Controls - Top */}
        <div
          className="shrink-0 flex items-center justify-between px-4 touch-none"
          style={{
            height: '132px',
            background: 'linear-gradient(to bottom, rgba(0,0,0,0.9), rgba(0,0,0,0.5))',
            borderBottom: '1px solid rgba(0,255,255,0.3)',
          }}
        >
          <Joystick
            size={90}
            color={p1Color}
            playerLabel="P1"
            onMove={onP1Move}
            onRelease={onP1MoveEnd}
          />
          <ShootButton
            size={64}
            color={p1Color}
            onShootStart={onP1ShootStart}
            onShootEnd={onP1ShootEnd}
            isReloading={p1Reloading}
            chargeLevel={p1ChargeLevel}
          />
        </div>

        {children}

        {/* Player 2 Controls - Bottom */}
        <div
          className="shrink-0 flex items-center justify-between px-4 touch-none"
          style={{
            height: '132px',
            background: 'linear-gradient(to top, rgba(0,0,0,0.9), rgba(0,0,0,0.5))',
            borderTop: '1px solid rgba(255,136,0,0.3)',
          }}
        >
          <ShootButton
            size={64}
            color={p2Color}
            onShootStart={onP2ShootStart}
            onShootEnd={onP2ShootEnd}
            isReloading={p2Reloading}
            chargeLevel={p2ChargeLevel}
          />
          <Joystick
            size={90}
            color={p2Color}
            playerLabel="P2"
            onMove={onP2Move}
            onRelease={onP2MoveEnd}
          />
        </div>
      </div>
    );
  }

  // Local 2-player landscape layout: Controls on sides
  return (
    <div className="flex-1 min-h-0 flex flex-row items-stretch overflow-hidden">
      {/* Player 1 Controls - Left Side */}
      <div
        className="shrink-0 flex flex-col items-center justify-center gap-3 touch-none"
        style={{
          width: 'calc(128px + env(safe-area-inset-left))',
          paddingLeft: 'env(safe-area-inset-left)',
          background: 'linear-gradient(to right, rgba(0,0,0,0.9), rgba(0,0,0,0.5))',
          borderRight: '1px solid #333',
        }}
      >
        <Joystick
          size={92}
          color={p1Color}
          playerLabel="P1"
          onMove={onP1Move}
          onRelease={onP1MoveEnd}
        />
        <ShootButton
          size={56}
          color={p1Color}
          onShootStart={onP1ShootStart}
          onShootEnd={onP1ShootEnd}
          isReloading={p1Reloading}
          chargeLevel={p1ChargeLevel}
        />
      </div>

      {children}

      {/* Player 2 Controls - Right Side */}
      <div
        className="shrink-0 flex flex-col items-center justify-center gap-3 touch-none"
        style={{
          width: 'calc(128px + env(safe-area-inset-right))',
          paddingRight: 'env(safe-area-inset-right)',
          background: 'linear-gradient(to left, rgba(0,0,0,0.9), rgba(0,0,0,0.5))',
          borderLeft: '1px solid #333',
        }}
      >
        <Joystick
          size={92}
          color={p2Color}
          playerLabel="P2"
          onMove={onP2Move}
          onRelease={onP2MoveEnd}
        />
        <ShootButton
          size={56}
          color={p2Color}
          onShootStart={onP2ShootStart}
          onShootEnd={onP2ShootEnd}
          isReloading={p2Reloading}
          chargeLevel={p2ChargeLevel}
        />
      </div>
    </div>
  );
}
