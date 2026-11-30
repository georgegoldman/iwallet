'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

export type WakeLockStatus = 'idle' | 'active' | 'unsupported' | 'denied';

export interface WakeLockSentinelLike {
  readonly released: boolean;
  release(): Promise<void>;
  addEventListener?(type: 'release', listener: () => void): void;
  removeEventListener?(type: 'release', listener: () => void): void;
}

export interface WakeLockApiLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}

export interface WakeLockDocumentLike {
  readonly visibilityState: string;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface WakeLockWindowLike {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface WakeLockEnvironment {
  wakeLock?: WakeLockApiLike | null;
  document?: WakeLockDocumentLike | null;
  window?: WakeLockWindowLike | null;
}

export interface ScreenWakeLockController {
  getStatus(): WakeLockStatus;
  setDesired(active: boolean): Promise<boolean>;
  retryAcquire(): Promise<boolean>;
  dispose(): void;
}

function getDefaultEnvironment(): WakeLockEnvironment {
  const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { wakeLock?: WakeLockApiLike }) : null;
  return {
    wakeLock: nav?.wakeLock ?? null,
    document: typeof document !== 'undefined' ? document : null,
    window: typeof window !== 'undefined' ? window : null,
  };
}

/**
 * Standards-first W3C Screen Wake Lock controller.
 * - Holds `'screen'` wake lock only while `desired === true` and page is visible.
 * - Automatically re-acquires when returning from background (`visibilitychange` / `pageshow` / `focus`).
 * - Prevents overlapping acquire races and never leaks a sentinel if disabled mid-request.
 */
export function createScreenWakeLockController(
  envOverride?: WakeLockEnvironment,
  onStatusChange?: (status: WakeLockStatus) => void
): ScreenWakeLockController {
  const env = envOverride ?? getDefaultEnvironment();
  let status: WakeLockStatus = 'idle';
  let desired = false;
  let disposed = false;
  let sentinel: WakeLockSentinelLike | null = null;
  let inFlight: Promise<boolean> | null = null;

  const setStatus = (next: WakeLockStatus) => {
    if (status === next) return;
    status = next;
    onStatusChange?.(next);
  };

  const handleSentinelRelease = () => {
    sentinel = null;
    if (disposed || !desired) {
      setStatus('idle');
      return;
    }
    // If released while still visible (e.g. battery saver / OS revocation), reflect idle until re-acquired
    if (!env.document || env.document.visibilityState === 'visible') {
      setStatus('idle');
    }
  };

  const releaseHeldSentinel = async () => {
    const activeSentinel = sentinel;
    sentinel = null;
    if (activeSentinel) {
      try {
        activeSentinel.removeEventListener?.('release', handleSentinelRelease);
      } catch {
        // ignore
      }
      if (!activeSentinel.released) {
        try {
          await activeSentinel.release();
        } catch {
          // ignore
        }
      }
    }
  };

  const acquire = async (): Promise<boolean> => {
    if (disposed || !desired) return false;
    if (!env.wakeLock || typeof env.wakeLock.request !== 'function') {
      setStatus('unsupported');
      return false;
    }
    if (env.document && env.document.visibilityState === 'hidden') {
      return false;
    }
    if (sentinel && !sentinel.released) {
      setStatus('active');
      return true;
    }
    if (inFlight) {
      return inFlight;
    }

    const req = (async () => {
      try {
        const nextSentinel = await env.wakeLock!.request('screen');
        if (disposed || !desired) {
          try {
            if (!nextSentinel.released) {
              await nextSentinel.release();
            }
          } catch {
            // ignore
          }
          setStatus('idle');
          return false;
        }
        sentinel = nextSentinel;
        try {
          nextSentinel.addEventListener?.('release', handleSentinelRelease);
        } catch {
          // ignore
        }
        setStatus('active');
        return true;
      } catch {
        if (!disposed && desired) {
          setStatus('denied');
        }
        return false;
      }
    })();

    inFlight = req;
    try {
      return await req;
    } finally {
      if (inFlight === req) {
        inFlight = null;
      }
    }
  };

  const handleForeground = () => {
    if (disposed || !desired) return;
    if (env.document && env.document.visibilityState === 'hidden') return;
    if (!sentinel || sentinel.released) {
      void acquire();
    }
  };

  env.document?.addEventListener('visibilitychange', handleForeground);
  env.window?.addEventListener('pageshow', handleForeground);
  env.window?.addEventListener('focus', handleForeground);

  return {
    getStatus: () => status,
    async setDesired(active: boolean): Promise<boolean> {
      if (disposed) return false;
      desired = active;
      if (!active) {
        await releaseHeldSentinel();
        setStatus('idle');
        return false;
      }
      return acquire();
    },
    async retryAcquire(): Promise<boolean> {
      if (disposed || !desired) return false;
      return acquire();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      desired = false;
      env.document?.removeEventListener('visibilitychange', handleForeground);
      env.window?.removeEventListener('pageshow', handleForeground);
      env.window?.removeEventListener('focus', handleForeground);
      void releaseHeldSentinel();
      setStatus('idle');
    },
  };
}

/**
 * React hook managing a Screen Wake Lock while `enabled && active` is true.
 */
export function useScreenWakeLock(params: {
  enabled: boolean;
  active: boolean;
}): {
  status: WakeLockStatus;
  retryAcquire: () => Promise<boolean>;
} {
  const [status, setStatus] = useState<WakeLockStatus>('idle');
  const controllerRef = useRef<ScreenWakeLockController | null>(null);

  useEffect(() => {
    const controller = createScreenWakeLockController(undefined, setStatus);
    controllerRef.current = controller;
    return () => {
      controller.dispose();
      controllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    void controller.setDesired(Boolean(params.enabled && params.active));
  }, [params.enabled, params.active]);

  const retryAcquire = useCallback(async () => {
    const controller = controllerRef.current;
    if (!controller) return false;
    return controller.retryAcquire();
  }, []);

  return { status, retryAcquire };
}

/**
 * Hints Safari 17+ (`navigator.audioSession`) that a two-way voice conversation is active
 * (`play-and-record`) so iOS routes audio cleanly without ducking/hijacking mic focus.
 */
export function configureMobileAudioSession(active: boolean): void {
  if (typeof navigator === 'undefined') return;
  const audioSession = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  if (!audioSession || typeof audioSession !== 'object') return;
  try {
    audioSession.type = active ? 'play-and-record' : 'auto';
  } catch {
    // Ignore unsupported or restricted audioSession transitions
  }
}

/**
 * Syncs Web MediaSession metadata & lock-screen pause/stop controls during active voice sessions.
 */
export function syncVoiceMediaSession(params: {
  active: boolean;
  aiState: 'idle' | 'listening' | 'thinking' | 'speaking';
  agentName?: string | null;
  onInterrupt?: () => void;
  onStop?: () => void;
}): void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
  const ms = navigator.mediaSession;
  if (!ms) return;

  try {
    if (!params.active) {
      ms.playbackState = 'none';
      ms.setActionHandler('pause', null);
      ms.setActionHandler('stop', null);
      return;
    }

    const label = (params.agentName || 'iWallet Voice').trim() || 'iWallet Voice';
    if (typeof MediaMetadata !== 'undefined') {
      ms.metadata = new MediaMetadata({
        title: label,
        artist:
          params.aiState === 'speaking'
            ? 'Speaking'
            : params.aiState === 'thinking'
              ? 'Thinking'
              : 'Listening',
        album: 'iWallet Live Voice',
      });
    }
    ms.playbackState = params.aiState === 'speaking' ? 'playing' : 'paused';
    ms.setActionHandler('pause', () => {
      if (params.aiState === 'speaking' && params.onInterrupt) {
        params.onInterrupt();
      } else {
        params.onStop?.();
      }
    });
    ms.setActionHandler('stop', () => {
      params.onStop?.();
    });
  } catch {
    // Ignore browsers that restrict specific MediaSession actions
  }
}
