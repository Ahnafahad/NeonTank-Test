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
  singlePlayer?: boolean;
  localPlayer?: 1 | 2;
  children?: ReactNode;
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
  singlePlayer,
  localPlayer = 1,
  children,
}: MobileControlsProps) {
  const orientation = useOrientation();
  const isMobile = useIsMobile();

  // Don't render controls on desktop
  if (!isMobile) return <>{children}</>;

  const p1Color = '#ff0055';
  const p2Color = '#00ffff';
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
            <ShootButton
              size={80}
              color={localColor}
              onShootStart={onLocalShootStart}
              onShootEnd={onLocalShootEnd}
              isReloading={localReloading}
              chargeLevel={localChargeLevel}
            />
          </div>
        </div>
      );
    }

    return (
      <div className="flex-1 min-h-0 flex flex-row items-stretch overflow-hidden">
        <div
          className="shrink-0 flex items-center justify-center touch-none"
          style={{
            width: '128px',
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
          className="shrink-0 flex items-center justify-center touch-none"
          style={{
            width: '128px',
            background: 'linear-gradient(to left, rgba(0,0,0,0.9), rgba(0,0,0,0.5))',
            borderLeft: `1px solid ${localColor}4d`,
          }}
        >
          <ShootButton
            size={80}
            color={localColor}
            onShootStart={onLocalShootStart}
            onShootEnd={onLocalShootEnd}
            isReloading={localReloading}
            chargeLevel={localChargeLevel}
          />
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
            borderBottom: '1px solid rgba(255,0,85,0.3)',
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
            borderTop: '1px solid rgba(0,255,255,0.3)',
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
          width: '128px',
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
          width: '128px',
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
