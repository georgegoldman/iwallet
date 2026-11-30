import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createScreenWakeLockController,
  type WakeLockDocumentLike,
  type WakeLockSentinelLike,
  type WakeLockStatus,
  type WakeLockWindowLike,
} from './mobileWakeLock';

function createMockEnv(options?: {
  initialVisibility?: string;
  shouldReject?: boolean;
  omitWakeLock?: boolean;
  deferRequest?: boolean;
}) {
  let visibility = options?.initialVisibility ?? 'visible';
  let shouldReject = Boolean(options?.shouldReject);
  let requestCount = 0;
  const sentinels: Array<{ released: boolean; triggerRelease: () => void }> = [];
  const docListeners = new Map<string, Set<() => void>>();
  const winListeners = new Map<string, Set<() => void>>();
  let pendingResolver: ((s: WakeLockSentinelLike) => void) | null = null;

  const makeSentinel = () => {
    const releaseListeners = new Set<() => void>();
    const rec = {
      released: false,
      triggerRelease() {
        if (this.released) return;
        this.released = true;
        for (const fn of releaseListeners) fn();
      },
    };
    sentinels.push(rec);
    const sentinel: WakeLockSentinelLike = {
      get released() {
        return rec.released;
      },
      async release() {
        rec.triggerRelease();
      },
      addEventListener(_type, fn) {
        releaseListeners.add(fn);
      },
      removeEventListener(_type, fn) {
        releaseListeners.delete(fn);
      },
    };
    return { sentinel, rec };
  };

  const doc: WakeLockDocumentLike = {
    get visibilityState() {
      return visibility;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type)!.add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
  };

  const win: WakeLockWindowLike = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type)!.add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
  };

  const wakeLock = options?.omitWakeLock
    ? null
    : {
        async request(_type: 'screen'): Promise<WakeLockSentinelLike> {
          requestCount += 1;
          if (shouldReject) {
            throw new Error('NotAllowedError');
          }
          if (options?.deferRequest) {
            return new Promise<WakeLockSentinelLike>((resolve) => {
              pendingResolver = resolve;
            });
          }
          return makeSentinel().sentinel;
        },
      };

  return {
    env: { wakeLock, document: doc, window: win },
    getRequestCount: () => requestCount,
    getSentinels: () => sentinels,
    setShouldReject(val: boolean) {
      shouldReject = val;
    },
    setVisibility(next: string) {
      visibility = next;
      if (next === 'hidden') {
        for (const s of sentinels) s.triggerRelease();
      }
      for (const fn of docListeners.get('visibilitychange') || []) fn();
    },
    resolveDeferredRequest() {
      const { sentinel } = makeSentinel();
      pendingResolver?.(sentinel);
      pendingResolver = null;
    },
  };
}

test('acquires Screen Wake Lock, re-acquires automatically after OS lock/unlock, and releases on idle', async () => {
  const mock = createMockEnv();
  const statuses: WakeLockStatus[] = [];
  const ctrl = createScreenWakeLockController(mock.env, (s) => statuses.push(s));

  const ok = await ctrl.setDesired(true);
  assert.equal(ok, true);
  assert.equal(ctrl.getStatus(), 'active');
  assert.equal(mock.getRequestCount(), 1);

  // OS hides page (screen locked) -> OS releases wake lock sentinel
  mock.setVisibility('hidden');
  assert.equal(mock.getSentinels()[0]?.released, true);

  // User unlocks phone -> visibility becomes visible -> automatically re-acquires sentinel
  mock.setVisibility('visible');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(mock.getRequestCount(), 2);
  assert.equal(ctrl.getStatus(), 'active');
  assert.equal(mock.getSentinels()[1]?.released, false);

  // Voice session ends -> cleanly releases held sentinel
  await ctrl.setDesired(false);
  assert.equal(ctrl.getStatus(), 'idle');
  assert.equal(mock.getSentinels()[1]?.released, true);
  assert.ok(statuses.includes('active'));

  ctrl.dispose();
});

test('cancels and releases sentinel if disabled while wakeLock.request is still in flight', async () => {
  const mock = createMockEnv({ deferRequest: true });
  const ctrl = createScreenWakeLockController(mock.env);

  const reqPromise = ctrl.setDesired(true);
  // Disabled before request resolves
  await ctrl.setDesired(false);
  mock.resolveDeferredRequest();
  const ok = await reqPromise;

  assert.equal(ok, false);
  assert.equal(ctrl.getStatus(), 'idle');
  assert.equal(mock.getSentinels()[0]?.released, true);

  ctrl.dispose();
});

test('handles unsupported browsers and OS-denied (Low Power Mode) wake lock gracefully with retry', async () => {
  const unsupportedMock = createMockEnv({ omitWakeLock: true });
  const unsupportedCtrl = createScreenWakeLockController(unsupportedMock.env);
  assert.equal(await unsupportedCtrl.setDesired(true), false);
  assert.equal(unsupportedCtrl.getStatus(), 'unsupported');
  unsupportedCtrl.dispose();

  const deniedMock = createMockEnv({ shouldReject: true });
  const deniedCtrl = createScreenWakeLockController(deniedMock.env);
  assert.equal(await deniedCtrl.setDesired(true), false);
  assert.equal(deniedCtrl.getStatus(), 'denied');

  // Low Power Mode turned off -> returning to foreground or manual retry succeeds
  deniedMock.setShouldReject(false);
  assert.equal(await deniedCtrl.retryAcquire(), true);
  assert.equal(deniedCtrl.getStatus(), 'active');
  deniedCtrl.dispose();
});
