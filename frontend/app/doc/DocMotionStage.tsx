'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import IWalletLogo from '../components/IWalletLogo';
import { getStoredGoogleSession } from '../lib/googleAuth';
import LiquidCurveNav from './LiquidCurveNav';
import ParticleBridgeHero, { type ParticleBridgeHeroHandle } from './ParticleBridgeHero';

interface MatrixColumn {
  heading: string;
  links: Array<{ label: string; href: string }>;
}

interface DocMotionStageProps {
  matrixColumns: MatrixColumn[];
  isHome?: boolean;
  children: React.ReactNode;
}

export default function DocMotionStage({ matrixColumns, isHome = false, children }: DocMotionStageProps) {
  const heroRef = useRef<ParticleBridgeHeroHandle | null>(null);
  const coalesceRef = useRef<number>(0);
  const scrollProgressRef = useRef<{ stage: number; page: number }>({ stage: 0, page: 0 });
  const wasmReadyRef = useRef<boolean>(false);
  const scrollRootRef = useRef<HTMLDivElement | null>(null);
  const topbarWrapRef = useRef<HTMLDivElement | null>(null);
  const openingCanvasRef = useRef<HTMLDivElement | null>(null);
  const scrollCueRef = useRef<HTMLButtonElement | null>(null);
  const progressWrapRef = useRef<HTMLDivElement | null>(null);
  const progressBarRef = useRef<HTMLDivElement | null>(null);
  const lastActiveSectionRef = useRef<HTMLElement | null>(null);

  const [progress, setProgress] = useState(0);
  const [counterDismissed, setCounterDismissed] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [preloaderMounted, setPreloaderMounted] = useState(true);
  const [cycleId, setCycleId] = useState(0);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [scrollMotionReady, setScrollMotionReady] = useState(false);

  useEffect(() => {
    const syncAuth = () => {
      setIsAuthenticated(Boolean(getStoredGoogleSession()));
    };
    syncAuth();
    window.addEventListener('iwallet-session-changed', syncAuth);
    window.addEventListener('storage', syncAuth);
    return () => {
      window.removeEventListener('iwallet-session-changed', syncAuth);
      window.removeEventListener('storage', syncAuth);
    };
  }, []);

  const handleWasmReady = useCallback(() => {
    wasmReadyRef.current = true;
  }, []);

  const replayIntro = useCallback(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      heroRef.current?.triggerPulse(-0.035, 0.595);
      return;
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
    coalesceRef.current = 0;
    setProgress(0);
    setCounterDismissed(false);
    setRevealed(false);
    setScrollMotionReady(false);
    scrollProgressRef.current = { stage: 0, page: 0 };
    lastActiveSectionRef.current = null;
    topbarWrapRef.current?.setAttribute('data-scrolled', 'false');
    if (openingCanvasRef.current) {
      openingCanvasRef.current.style.opacity = '';
      openingCanvasRef.current.style.transform = '';
      openingCanvasRef.current.style.filter = '';
    }
    setPreloaderMounted(true);
    heroRef.current?.restartScatter();
    setCycleId((c) => c + 1);
  }, []);

  useEffect(() => {
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (reduceMotion) {
      coalesceRef.current = 1;
      setProgress(100);
      setCounterDismissed(true);
      setRevealed(true);
      setPreloaderMounted(false);
      return;
    }

    let cancelled = false;
    const steps: Array<{ target: number; delayMs: number }> = [
      { target: 20, delayMs: 70 },
      { target: 44, delayMs: 130 },
      { target: 70, delayMs: 150 },
      { target: 90, delayMs: 150 },
      { target: 100, delayMs: 160 },
    ];

    let stepIdx = 0;
    let wasmHoldTicks = 0;
    let timerId: number | null = null;
    let rafCoalesceId = 0;
    let currentTargetProgress = 0;

    const tickCoalesce = () => {
      if (cancelled) return;
      const desired = currentTargetProgress / 100;
      const diff = desired - coalesceRef.current;
      coalesceRef.current += diff >= 0 ? Math.min(diff, Math.max(diff * 0.24, 0.03)) : diff * 0.24;
      if (Math.abs(desired - coalesceRef.current) < 0.004) {
        coalesceRef.current = desired;
      }
      if (!cancelled) {
        rafCoalesceId = window.requestAnimationFrame(tickCoalesce);
      }
    };
    rafCoalesceId = window.requestAnimationFrame(tickCoalesce);

    const runStep = () => {
      if (cancelled) return;
      if (stepIdx >= steps.length) return;
      const next = steps[stepIdx];
      // Hold at 86 until WASM buffer is instantiated (capped cleanly at ~1.5s)
      if (next.target === 100 && !wasmReadyRef.current && stepIdx > 0 && wasmHoldTicks < 25) {
        wasmHoldTicks += 1;
        timerId = window.setTimeout(runStep, 60);
        return;
      }

      currentTargetProgress = next.target;
      setProgress(next.target);
      stepIdx += 1;

      if (next.target >= 100) {
        coalesceRef.current = 1;
        window.setTimeout(() => {
          if (cancelled) return;
          setCounterDismissed(true);
          setRevealed(true);
        }, 110);
        window.setTimeout(() => {
          if (!cancelled) setPreloaderMounted(false);
        }, 680);
        return;
      }

      timerId = window.setTimeout(runStep, next.delayMs);
    };

    timerId = window.setTimeout(runStep, 60);

    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
      if (rafCoalesceId) window.cancelAnimationFrame(rafCoalesceId);
    };
  }, [cycleId]);

  // Mature minimalist scroll choreography: GPU reading hairline, subtle hero recede,
  // per-batch staggered reveals, and active chapter rail tracking.
  useEffect(() => {
    if (!revealed) return;
    const root = scrollRootRef.current;
    if (!root) return;

    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (reduceMotion) return;

    setScrollMotionReady(true);

    const REVEAL_SELECTOR = [
      '.doc-matrix-col',
      '.doc-hairline-footer',
      '.doc-section',
      '.doc-section-rail',
      '.doc-section-body > p',
      '.doc-panel',
      '.doc-step',
      '.doc-prompt-row',
      '.doc-callout',
      '.doc-faq-item',
      '.doc-bottom-footer',
    ].join(', ');

    const heroEl = root.querySelector<HTMLElement>('.doc-hero-split');
    const observedSet = new WeakSet<HTMLElement>();
    let targets: HTMLElement[] = [];
    let sections: HTMLElement[] = [];
    let heroPulsed = false;

    const revealElement = (el: HTMLElement, delayMs = 0) => {
      if (el.getAttribute('data-in-view') === 'true') return;
      if (delayMs > 0) {
        el.style.setProperty('--reveal-delay', `${delayMs}ms`);
      } else {
        el.style.removeProperty('--reveal-delay');
      }
      el.setAttribute('data-in-view', 'true');
    };

    const triggerHeroArrival = () => {
      if (!heroEl || heroEl.getAttribute('data-in-view') === 'true') return;
      heroEl.setAttribute('data-in-view', 'true');
      if (!heroPulsed) {
        heroPulsed = true;
        heroRef.current?.triggerPulse(-0.035, 0.595);
      }
    };

    // Dedicated sightline observer for "One intelligent wallet..." so its 3-line focus-pull
    // unfolds right in the viewer's sightline rather than prematurely at the bottom edge.
    const heroObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            triggerHeroArrival();
          }
        }
      },
      {
        threshold: 0.12,
        rootMargin: '0px 0px -8% 0px',
      }
    );
    if (heroEl) {
      if (heroEl.getBoundingClientRect().top < (window.innerHeight || 800) * 0.88) {
        triggerHeroArrival();
      }
      heroObserver.observe(heroEl);
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entering = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);

        let batchIdx = 0;
        for (const entry of entering) {
          const el = entry.target as HTMLElement;
          if (el.getAttribute('data-in-view') !== 'true') {
            const isSectionRule = el.classList.contains('doc-section');
            const delayMs = isSectionRule ? 0 : Math.min(batchIdx * 55, 200);
            if (!isSectionRule) batchIdx += 1;
            revealElement(el, delayMs);
          }
          observer.unobserve(el);
        }
      },
      {
        threshold: 0.01,
        rootMargin: '0px 0px 40px 0px',
      }
    );

    // Sweep every unrevealed element in or above the current viewport so fast scrolling,
    // anchor jumps, mobile viewports, or React updates NEVER leave any section stuck hidden.
    const sweepVisibleElements = () => {
      const vh = window.innerHeight || 800;
      let batchIdx = 0;
      for (const el of targets) {
        if (el.getAttribute('data-in-view') === 'true') continue;
        const rect = el.getBoundingClientRect();
        if (rect.top <= vh * 0.98) {
          const isSectionRule = el.classList.contains('doc-section');
          const delayMs = isSectionRule ? 0 : Math.min(batchIdx * 45, 180);
          if (!isSectionRule) batchIdx += 1;
          revealElement(el, delayMs);
          observer.unobserve(el);
        }
      }
    };

    const syncTargetsFromDom = () => {
      targets = Array.from(root.querySelectorAll<HTMLElement>(REVEAL_SELECTOR));
      sections = Array.from(root.querySelectorAll<HTMLElement>('.doc-section'));
      for (const el of targets) {
        if (el.getAttribute('data-in-view') !== 'true' && !observedSet.has(el)) {
          observedSet.add(el);
          observer.observe(el);
        }
      }
      sweepVisibleElements();
    };

    syncTargetsFromDom();

    // Keep targets & observer synced whenever sections mount/update (e.g. hydration or Fast Refresh)
    const mutationObserver = new MutationObserver(() => {
      syncTargetsFromDom();
    });
    mutationObserver.observe(root, { childList: true, subtree: true });

    const CHAPTER_PULSES: Array<[number, number]> = [
      [-0.22, 0.36],
      [0.18, 0.12],
      [-0.3, -0.14],
      [0.28, 0.28],
      [0.0, 0.45],
      [-0.18, -0.05],
      [0.22, -0.18],
      [-0.12, 0.24],
      [0.15, -0.08],
      [-0.035, 0.595],
    ];

    let rafId = 0;
    const updateScrollVisuals = () => {
      rafId = 0;
      const scrollY = window.scrollY || window.pageYOffset || 0;
      const docHeight = Math.max(
        1,
        document.documentElement.scrollHeight - window.innerHeight
      );
      const ratio = Math.max(0, Math.min(1, scrollY / docHeight));

      // 1. Frosted header bar, hairline reading progress bar & opening scroll cue fade
      if (topbarWrapRef.current) {
        topbarWrapRef.current.setAttribute('data-scrolled', scrollY > 40 ? 'true' : 'false');
      }
      if (progressBarRef.current) {
        progressBarRef.current.style.transform = `scaleX(${ratio.toFixed(4)})`;
      }
      if (progressWrapRef.current) {
        progressWrapRef.current.setAttribute('data-visible', scrollY > 36 ? 'true' : 'false');
      }
      if (scrollCueRef.current) {
        scrollCueRef.current.setAttribute('data-hidden', scrollY > 24 ? 'true' : 'false');
      }

      // 2. Whisper-soft optical veil + live 3D camera glide:
      //    keeps every sparkling dune wave clearly visible & animated behind scrolled text.
      const stageHeight = Math.max(360, window.innerHeight * 0.85);
      const stageProgress = Math.max(0, Math.min(1, scrollY / stageHeight));
      const eased = stageProgress * stageProgress * (3 - 2 * stageProgress);
      scrollProgressRef.current.stage = eased;
      scrollProgressRef.current.page = ratio;

      if (openingCanvasRef.current) {
        const opacity = 1 - eased * 0.44; // settles at 0.56 so the animated wave stays vividly visible
        const blurPx = Math.round(eased * 8) / 10; // 0px -> 0.8px subtle atmospheric softness (no fog)
        const scale = 1 + eased * 0.02;
        openingCanvasRef.current.style.opacity = opacity.toFixed(3);
        openingCanvasRef.current.style.filter = blurPx > 0.05 ? `blur(${blurPx}px)` : 'none';
        openingCanvasRef.current.style.transform = `scale(${scale.toFixed(4)})`;
      }

      // 2b. Fast-scroll safety & replayable arrival for "One intelligent wallet..."
      if (heroEl) {
        if (scrollY < 28) {
          if (heroEl.getAttribute('data-in-view') === 'true') {
            heroEl.removeAttribute('data-in-view');
            heroPulsed = false;
          }
        } else if (heroEl.getBoundingClientRect().top < window.innerHeight * 0.9) {
          triggerHeroArrival();
        }
      }

      // 3. Active chapter rail indicator + subtle WASM kinetic ripple on chapter change
      const anchorLine = window.innerHeight * 0.34;
      let activeSection: HTMLElement | null = null;
      let activeIdx = -1;
      for (let idx = 0; idx < sections.length; idx += 1) {
        const sec = sections[idx]!;
        const rect = sec.getBoundingClientRect();
        if (rect.top <= anchorLine && rect.bottom > 80) {
          activeSection = sec;
          activeIdx = idx;
        }
      }
      for (const sec of sections) {
        if (sec === activeSection) {
          if (sec.getAttribute('data-active') !== 'true') {
            sec.setAttribute('data-active', 'true');
          }
        } else if (sec.hasAttribute('data-active')) {
          sec.removeAttribute('data-active');
        }
      }
      if (activeSection && activeSection !== lastActiveSectionRef.current) {
        lastActiveSectionRef.current = activeSection;
        const pulse = CHAPTER_PULSES[activeIdx % CHAPTER_PULSES.length] ?? [-0.035, 0.595];
        heroRef.current?.triggerPulse(pulse[0], pulse[1]);
      } else if (!activeSection && scrollY < 100) {
        lastActiveSectionRef.current = null;
      }

      // 4. Live viewport sweep on every scroll/resize frame so NO section or card ever stays hidden
      sweepVisibleElements();
      if (scrollY + window.innerHeight >= document.documentElement.scrollHeight - 72) {
        triggerHeroArrival();
        for (const el of targets) {
          if (el.getAttribute('data-in-view') !== 'true') {
            revealElement(el, 0);
            observer.unobserve(el);
          }
        }
      }
    };

    const scheduleScrollUpdate = () => {
      if (!rafId) {
        rafId = window.requestAnimationFrame(updateScrollVisuals);
      }
    };

    const handleHashJump = () => {
      const hash = window.location.hash.replace(/^#/, '');
      if (!hash) return;
      triggerHeroArrival();
      const targetEl = document.getElementById(hash);
      if (!targetEl) return;
      const sectionEl = targetEl.closest('.doc-section') as HTMLElement | null;
      const scope = sectionEl || targetEl;
      revealElement(scope, 0);
      scope.querySelectorAll<HTMLElement>(REVEAL_SELECTOR).forEach((child, idx) => {
        revealElement(child, Math.min(idx * 40, 160));
        observer.unobserve(child);
      });
      scheduleScrollUpdate();
    };

    updateScrollVisuals();
    window.addEventListener('scroll', scheduleScrollUpdate, { passive: true });
    window.addEventListener('resize', scheduleScrollUpdate, { passive: true });
    window.addEventListener('hashchange', handleHashJump);

    return () => {
      heroObserver.disconnect();
      observer.disconnect();
      mutationObserver.disconnect();
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', scheduleScrollUpdate);
      window.removeEventListener('resize', scheduleScrollUpdate);
      window.removeEventListener('hashchange', handleHashJump);
    };
  }, [revealed]);

  return (
    <>
      {/* Minimalist top-edge hairline reading progress indicator */}
      <div
        ref={progressWrapRef}
        className="doc-scroll-progress"
        data-visible="false"
        aria-hidden="true"
      >
        <div ref={progressBarRef} className="doc-scroll-progress-bar" />
      </div>

      {/* vovavindar.com signature top-edge travelling progress indicator */}
      {preloaderMounted && (
        <div
          className="doc-preloader"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress}
          aria-label="Loading iWallet interactive scene"
        >
          <div
            className="doc-preloader-track"
            style={{
              opacity: counterDismissed ? 0 : 1,
              filter: counterDismissed ? 'blur(8px)' : 'blur(0px)',
              transform: counterDismissed ? 'translateY(-26px)' : 'translateY(0px)',
              transition:
                'opacity 0.52s cubic-bezier(0.2, 0.6, 0.15, 1), filter 0.52s cubic-bezier(0.2, 0.6, 0.15, 1), transform 0.52s cubic-bezier(0.2, 0.6, 0.15, 1)',
            }}
          >
            <div className="doc-preloader-runner">
              <p
                className="doc-preloader-digits"
                aria-hidden="true"
                style={{
                  marginLeft: `calc(${progress}% - 3ch)`,
                  opacity: progress > 0 ? 0.96 : 0.7,
                }}
              >
                {progress}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Iconic Right-Edge Liquid Curve Nav (Desktop) / Top-Right Clean Full-Screen Nav (Mobile) */}
      {!isAuthenticated && <LiquidCurveNav />}

      {/* Minimal Header — transparent at top, frosted obsidian hairline once scrolled */}
      <div ref={topbarWrapRef} className="doc-topbar-wrap" data-scrolled="false">
        <header className="doc-topbar" style={{ opacity: revealed ? 1 : 0.35, transition: 'opacity 0.7s ease' }}>
          <Link href="/" className="doc-brand">
            <IWalletLogo variant="mark" size={14} />
            <span>iWallet</span>
          </Link>
          {!isHome ? (
            <Link href="/" className="doc-back-link">
              {isAuthenticated ? '← Back to Studio' : '← Back to Home'}
            </Link>
          ) : null}
        </header>
      </div>

      {/* Fixed Full-Viewport 3D Particle Bridge — stays crisp, animated & subtly orbiting behind scrolling content */}
      <div className="doc-opening-stage" aria-label="iWallet Interactive Scene">
        <div ref={openingCanvasRef} className="doc-opening-canvas">
          <ParticleBridgeHero
            ref={heroRef}
            coalesceRef={coalesceRef}
            scrollProgressRef={scrollProgressRef}
            startScattered
            onWasmReady={handleWasmReady}
          />
        </div>
      </div>

      {/* Full-Viewport Opening Spacer with Minimal Scroll Cue (passes pointer events through to 3D bridge) */}
      <section className="doc-opening-spacer" aria-label="Scroll to overview">
        <button
          ref={scrollCueRef}
          type="button"
          className="doc-scroll-cue"
          data-hidden={!revealed ? 'true' : 'false'}
          onClick={() => {
            window.scrollTo({ top: window.innerHeight, behavior: 'smooth' });
          }}
          aria-label="Scroll to overview"
        >
          <span>Scroll</span>
          <span className="doc-scroll-cue-track" aria-hidden="true">
            <span className="doc-scroll-cue-tick" />
          </span>
        </button>
      </section>

      {/* Translucent Editorial Layer — glides smoothly over the fainted, blurred particle bridge */}
      <div
        ref={scrollRootRef}
        className="doc-curtain-sheet"
        data-doc-scroll-ready={scrollMotionReady ? 'true' : undefined}
      >
        <div
          className="doc-container"
          style={{
            opacity: revealed ? 1 : 0,
            transition: 'opacity 0.6s ease',
          }}
        >
          <div id="overview" className="doc-hero-split">
            <div className="doc-hero-copy">
              <h1 className="doc-hero-headline">
                <span className="doc-hero-line">
                  <span
                    className="doc-hero-line-inner"
                    style={{ '--line-delay': '40ms' } as React.CSSProperties}
                  >
                    One <strong>intelligent wallet</strong>
                  </span>
                </span>
                <span className="doc-hero-line">
                  <span
                    className="doc-hero-line-inner"
                    style={{ '--line-delay': '145ms' } as React.CSSProperties}
                  >
                    for transfers, trading,
                  </span>
                </span>
                <span className="doc-hero-line">
                  <span
                    className="doc-hero-line-inner"
                    style={{ '--line-delay': '250ms' } as React.CSSProperties}
                  >
                    and autonomous finance
                  </span>
                </span>
              </h1>
            </div>
            <div className="doc-hero-cta-wrap">
              <Link href={isAuthenticated ? '/' : '/login'} className="doc-primary-cta">
                Open iWallet Studio
              </Link>
            </div>
          </div>

          <nav className="doc-matrix" aria-label="Documentation Index">
            {matrixColumns.map((col) => (
              <div key={col.heading} className="doc-matrix-col">
                <h2 className="doc-matrix-heading">{col.heading}</h2>
                <ul className="doc-matrix-list">
                  {col.links.map((item) => (
                    <li key={`${col.heading}-${item.label}`}>
                      <a href={item.href} className="doc-matrix-link">
                        {item.label}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>

          <div className="doc-hairline-footer">
            <span>iWallet · Your Everyday Smart Wallet on Sui</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap' }}>
              <a
                href="https://x.com/iwalletfi"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Follow iWallet on X (@iwalletfi)"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
              >
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
                </svg>
                <span>@iwalletfi ↗</span>
              </a>
              <a href="#voice-chat">Explore capabilities ↓</a>
            </div>
          </div>
        </div>

        {/* Server-rendered manual sections below */}
        <div
          style={{
            opacity: revealed ? 1 : 0,
            transition: 'opacity 0.9s cubic-bezier(0.2, 0.6, 0.15, 1) 0.12s',
          }}
        >
          {children}
        </div>
      </div>
    </>
  );
}
