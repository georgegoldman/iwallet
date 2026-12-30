/**
 * Lightweight, zero-dependency event bus for automatic incoming Sui vault staging.
 *
 * Any balance reader (`getIWalletVaultPortfolio`, `getLiveVaultBalancesFast`) or
 * external settlement rail (Linq ₦ onramp/refund, `/pay/@username` invoices,
 * NEAR Intents swaps) can call `triggerAutoStageVaultIncoming(identityId, reason)`
 * without importing heavy Sui/Gas-Station modules or creating circular dependencies.
 *
 * - When `VaultEventListenerService` is running, triggers delegate immediately to
 *   its coalesced, zero-gas `nudgeVaultStaging` worker (and auto-register newly
 *   created vaults into the live gRPC transaction subscription).
 * - Outside NestJS (or before the listener starts), triggers fall back to a
 *   coalesced, cooldown-guarded direct `stageVaultIncomingAssetsByIdentityId` run
 *   if registered (skipped cleanly during `node --test` unless explicitly mocked).
 */

export interface AutoStageTriggerOptions {
  agentName?: string | null;
  /** Optional delayed re-check (ms) after the immediate trigger, to catch 1-checkpoint Sui finality lag. */
  followUpDelayMs?: number;
  /** Optional override runner for unit testing. */
  stageFn?: (identityId: string, opts?: { agentName?: string | null }) => Promise<unknown>;
  /** Override cooldown (ms) for fallback execution (defaults to 8_000 ms). */
  cooldownMs?: number;
}

export type VaultAutoStageHook = (
  identityId: string,
  reason: string,
  options?: { agentName?: string | null }
) => void;

export type VaultAutoStageFallbackRunner = (
  identityId: string,
  opts?: { agentName?: string | null }
) => Promise<unknown>;

const DEFAULT_FALLBACK_COOLDOWN_MS = 8_000;

const triggerHooks = new Set<VaultAutoStageHook>();
let fallbackRunner: VaultAutoStageFallbackRunner | null = null;

const fallbackInFlight = new Set<string>();
const fallbackPendingRetry = new Set<string>();
const fallbackLastCompletedAt = new Map<string, number>();
const followUpTimers = new Map<string, ReturnType<typeof setTimeout>>();

function normalizeSuiVaultId(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!/^0x[0-9a-fA-F]{16,64}$/.test(s)) return '';
  return `0x${s.slice(2).toLowerCase().padStart(64, '0')}`;
}

function isNodeTestRunner(): boolean {
  return process.execArgv.includes('--test') || process.argv.includes('--test');
}

export function registerVaultAutoStageTriggerHook(hook: VaultAutoStageHook): () => void {
  triggerHooks.add(hook);
  return () => {
    triggerHooks.delete(hook);
  };
}

export function registerVaultAutoStageFallbackRunner(
  runner: VaultAutoStageFallbackRunner
): () => void {
  fallbackRunner = runner;
  return () => {
    if (fallbackRunner === runner) {
      fallbackRunner = null;
    }
  };
}

function dispatchOnce(
  normalizedId: string,
  reason: string,
  options?: AutoStageTriggerOptions
): boolean {
  if (triggerHooks.size > 0 && !options?.stageFn) {
    for (const hook of triggerHooks) {
      try {
        hook(normalizedId, reason, { agentName: options?.agentName ?? null });
      } catch {
        // isolate hook failures
      }
    }
    return true;
  }

  const runner = options?.stageFn ?? (isNodeTestRunner() ? null : fallbackRunner);
  if (!runner) return false;

  const key = normalizedId.toLowerCase();
  if (fallbackInFlight.has(key)) {
    fallbackPendingRetry.add(key);
    return true;
  }

  const cooldownMs = options?.cooldownMs ?? DEFAULT_FALLBACK_COOLDOWN_MS;
  const lastDone = fallbackLastCompletedAt.get(key) || 0;
  if (cooldownMs > 0 && Date.now() - lastDone < cooldownMs) {
    return false;
  }

  fallbackInFlight.add(key);
  void Promise.resolve(runner(normalizedId, { agentName: options?.agentName ?? null }))
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[AutoStageBus] Fallback stage failed for ${normalizedId.slice(0, 10)}...: ${msg}`);
    })
    .finally(() => {
      fallbackLastCompletedAt.set(key, Date.now());
      fallbackInFlight.delete(key);
      if (fallbackPendingRetry.delete(key)) {
        const retryTimer = setTimeout(() => {
          void dispatchOnce(normalizedId, `${reason}:retry`, {
            ...options,
            cooldownMs: 0,
            followUpDelayMs: 0,
          });
        }, 400);
        retryTimer.unref?.();
      }
    });
  return true;
}

/**
 * Fires a non-blocking, zero-gas-when-empty automatic incoming deposit stage check
 * for a Sui `IIdentityV2` vault. Safe to call from any balance reader or settlement
 * webhook; non-Sui addresses (e.g., Stellar `G...`) are ignored cleanly.
 */
export function triggerAutoStageVaultIncoming(
  identityId: string | null | undefined,
  reason = 'auto',
  options?: AutoStageTriggerOptions
): boolean {
  const normalized = normalizeSuiVaultId(identityId);
  if (!normalized) return false;

  const triggered = dispatchOnce(normalized, reason, options);

  const followUpDelayMs = Number(options?.followUpDelayMs || 0);
  if (followUpDelayMs > 0 && (triggerHooks.size > 0 || options?.stageFn || (!isNodeTestRunner() && fallbackRunner))) {
    const key = normalized.toLowerCase();
    const existingTimer = followUpTimers.get(key);
    if (existingTimer) clearTimeout(existingTimer);
    const timer = setTimeout(() => {
      followUpTimers.delete(key);
      dispatchOnce(normalized, `${reason}:followup`, {
        ...options,
        followUpDelayMs: 0,
        cooldownMs: 0,
      });
    }, followUpDelayMs);
    timer.unref?.();
    followUpTimers.set(key, timer);
  }

  return triggered;
}

export function resetAutoStageTriggerStateForTest(): void {
  fallbackInFlight.clear();
  fallbackPendingRetry.clear();
  fallbackLastCompletedAt.clear();
  for (const timer of followUpTimers.values()) {
    clearTimeout(timer);
  }
  followUpTimers.clear();
}
