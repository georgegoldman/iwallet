/**
 * Adaptive jump-scroll math and fast cancellation-safe scroll controller for the chat stream.
 *
 * - Far jumps (`|distance| > max(480, 1.35 * viewportHeight)`): instant `0ms` teleport via
 *   direct `scrollTop` assignment so jumping across hundreds of messages never crawls.
 * - Nearby jumps (`|distance| <= threshold`): crisp cubic ease-out glide capped at `160ms`,
 *   immediately cancellable by rapid clicks (`↑`/`↓`) or user wheel/touch input.
 */

export interface CenteredScrollParams {
  containerScrollTop: number;
  containerTop: number;
  containerHeight: number;
  containerScrollHeight: number;
  targetTop: number;
  targetHeight: number;
  minTopPadding?: number;
}

export function computeCenteredScrollTop(params: CenteredScrollParams): number {
  const {
    containerScrollTop,
    containerTop,
    containerHeight,
    containerScrollHeight,
    targetTop,
    targetHeight,
    minTopPadding = 24,
  } = params;

  const targetOffsetInScroll = containerScrollTop + (targetTop - containerTop);
  const desiredTop =
    targetOffsetInScroll - Math.max(minTopPadding, (containerHeight - targetHeight) / 2.4);
  const maxScrollTop = Math.max(0, containerScrollHeight - containerHeight);
  return Math.max(0, Math.min(maxScrollTop, desiredTop));
}

export function shouldInstantScroll(
  currentTop: number,
  targetTop: number,
  viewportHeight: number
): boolean {
  const distance = Math.abs(targetTop - currentTop);
  const threshold = Math.max(480, viewportHeight * 1.35);
  return distance > threshold;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export interface AdaptiveScrollHandle {
  cancel: () => void;
}

/**
 * Scrolls `container` to `targetTop` using instant snap for far distances or a capped
 * short ease-out glide (`maxDurationMs = 160`) for nearby hops.
 */
export function scrollContainerToTop(
  container: HTMLElement,
  targetTop: number,
  opts: {
    forceInstant?: boolean;
    maxDurationMs?: number;
    previousHandle?: AdaptiveScrollHandle | null;
  } = {}
): AdaptiveScrollHandle {
  opts.previousHandle?.cancel();

  const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
  const clampedTarget = Math.max(0, Math.min(maxScrollTop, targetTop));
  const startTop = container.scrollTop;
  const delta = clampedTarget - startTop;

  if (
    Math.abs(delta) < 1 ||
    opts.forceInstant ||
    prefersReducedMotion() ||
    shouldInstantScroll(startTop, clampedTarget, container.clientHeight) ||
    typeof requestAnimationFrame !== 'function'
  ) {
    container.scrollTop = clampedTarget;
    return { cancel: () => {} };
  }

  let rafId: number | null = null;
  let cancelled = false;
  const durationMs = Math.max(60, Math.min(opts.maxDurationMs ?? 160, 220));
  const startTime = typeof performance !== 'undefined' ? performance.now() : Date.now();

  const stop = () => {
    if (cancelled) return;
    cancelled = true;
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    container.removeEventListener('wheel', stop);
    container.removeEventListener('touchstart', stop);
    container.removeEventListener('pointerdown', stop);
  };

  container.addEventListener('wheel', stop, { passive: true, once: true });
  container.addEventListener('touchstart', stop, { passive: true, once: true });
  container.addEventListener('pointerdown', stop, { passive: true, once: true });

  const step = (now: number) => {
    if (cancelled) return;
    const elapsed = Math.max(0, now - startTime);
    const t = Math.min(1, elapsed / durationMs);
    // Cubic ease-out: snappy arrival with gentle settle
    const eased = 1 - Math.pow(1 - t, 3);
    container.scrollTop = startTop + delta * eased;
    if (t < 1) {
      rafId = requestAnimationFrame(step);
    } else {
      stop();
    }
  };

  rafId = requestAnimationFrame(step);
  return { cancel: stop };
}
