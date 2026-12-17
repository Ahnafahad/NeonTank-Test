'use client';

import { useState, useEffect, useLayoutEffect, useCallback } from 'react';
import { Constants } from '@/engine/utils/Constants';

export interface CanvasDimensions {
  containerRef: (node: HTMLElement | null) => void;
  width: number;
  height: number;
  dpr: number;
  backingWidth: number;
  backingHeight: number;
  scale: number;
  offsetX: number;
  offsetY: number;
}

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function getCappedDpr(): number {
  if (typeof window === 'undefined') return 1;
  return Math.min(Math.max(window.devicePixelRatio || 1, 1), 2);
}

export function useResponsiveCanvas(
  baseWidth: number = Constants.GAME_WIDTH,
  baseHeight: number = Constants.GAME_HEIGHT,
  padding: number = 6,
  reservedTop: number = 0,
  reservedBottom: number = 0
): CanvasDimensions {
  const [containerEl, setContainerEl] = useState<HTMLElement | null>(null);
  const [dimensions, setDimensions] = useState<Omit<CanvasDimensions, 'containerRef'>>({
    width: baseWidth,
    height: baseHeight,
    dpr: 1,
    backingWidth: baseWidth,
    backingHeight: baseHeight,
    scale: 1,
    offsetX: 0,
    offsetY: 0,
  });

  const containerRef = useCallback((node: HTMLElement | null) => {
    setContainerEl(node);
  }, []);

  const calculateDimensions = useCallback(
    (boxWidth?: number, boxHeight?: number) => {
      if (typeof window === 'undefined') return;

      const dpr = getCappedDpr();

      let containerWidth: number;
      let containerHeight: number;
      let topOffset = 0;

      if (containerEl) {
        const rect = containerEl.getBoundingClientRect();
        containerWidth = boxWidth ?? rect.width;
        containerHeight = boxHeight ?? rect.height;
      } else {
        containerWidth = window.innerWidth;
        containerHeight = Math.max(0, window.innerHeight - reservedTop - reservedBottom);
        topOffset = reservedTop;
      }

      if (containerWidth <= 0 || containerHeight <= 0) return;

      // Available space inside container
      const availableWidth = Math.max(1, containerWidth - padding * 2);
      const availableHeight = Math.max(1, containerHeight - padding * 2);

      // Fit world aspect ratio inside available space (letterbox only)
      const scale = Math.min(availableWidth / baseWidth, availableHeight / baseHeight);

      const width = Math.max(1, Math.floor(baseWidth * scale));
      const height = Math.max(1, Math.floor(baseHeight * scale));
      const backingWidth = Math.max(1, Math.round(width * dpr));
      const backingHeight = Math.max(1, Math.round(height * dpr));

      const offsetX = Math.floor((containerWidth - width) / 2);
      const offsetY = Math.floor(topOffset + (containerHeight - height) / 2);

      setDimensions((prev) => {
        if (
          prev.width === width &&
          prev.height === height &&
          prev.dpr === dpr &&
          prev.backingWidth === backingWidth &&
          prev.backingHeight === backingHeight &&
          prev.scale === scale &&
          prev.offsetX === offsetX &&
          prev.offsetY === offsetY
        ) {
          return prev;
        }
        return {
          width,
          height,
          dpr,
          backingWidth,
          backingHeight,
          scale,
          offsetX,
          offsetY,
        };
      });
    },
    [containerEl, baseWidth, baseHeight, padding, reservedTop, reservedBottom]
  );

  useIsomorphicLayoutEffect(() => {
    calculateDimensions();
  }, [calculateDimensions]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    let observer: ResizeObserver | null = null;
    if (containerEl && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry) {
          calculateDimensions(entry.contentRect.width, entry.contentRect.height);
        } else {
          calculateDimensions();
        }
      });
      observer.observe(containerEl);
    }

    const handleResize = () => calculateDimensions();
    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', handleResize);

    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleResize);
    };
  }, [containerEl, calculateDimensions]);

  return {
    containerRef,
    ...dimensions,
  };
}

// Hook for detecting device orientation
export function useOrientation(): 'portrait' | 'landscape' {
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>('landscape');

  useEffect(() => {
    const updateOrientation = () => {
      if (typeof window !== 'undefined') {
        setOrientation(window.innerHeight > window.innerWidth ? 'portrait' : 'landscape');
      }
    };

    updateOrientation();
    window.addEventListener('resize', updateOrientation);
    window.addEventListener('orientationchange', updateOrientation);

    return () => {
      window.removeEventListener('resize', updateOrientation);
      window.removeEventListener('orientationchange', updateOrientation);
    };
  }, []);

  return orientation;
}

// Hook for detecting mobile device
export function useIsMobile(): boolean {
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    const checkMobile = () => {
      if (typeof window !== 'undefined') {
        // pointer:coarse catches iPads (desktop user agent, >= 1024 px) too
        const mobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
          navigator.userAgent
        ) || window.matchMedia('(pointer: coarse)').matches;
        setIsMobile(mobile);
      }
    };

    checkMobile();
    window.addEventListener('resize', checkMobile);

    return () => window.removeEventListener('resize', checkMobile);
  }, []);

  return isMobile;
}
