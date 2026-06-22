// src/agent/market_watcher.ts
// Multi-user price alert registry — one watcher loop handles ALL users

import { emitAgentEvent } from "../socket.ts";

export type AlertCondition = "above" | "below" | "cross_up" | "cross_down";
export type AlertStatus = "active" | "triggered" | "cancelled" | "expired";

export interface PriceAlert {
  id: string;
  iWalletId: string; // which user's wallet this belongs to
  poolKey: string; // e.g. "SUI_USDC"
  condition: AlertCondition;
  targetPrice: number;
  strategy: string; // the prompt to fire when triggered
  createdAt: number;
  expiresAt?: number; // optional TTL in ms
  status: AlertStatus;
  lastPrice?: number;
  triggerCount: number;
  maxTriggers: number; // 1 = one-shot, N = recurring
}

// In-memory registry — keyed by alertId
// Post-hackathon: swap this for a Redis/DB backed store
const alertRegistry = new Map<string, PriceAlert>();

let _onTrigger: (alert: PriceAlert) => Promise<void> = async () => {};
let watcherInterval: ReturnType<typeof setInterval> | null = null;

export function setAlertHandler(fn: (alert: PriceAlert) => Promise<void>) {
  _onTrigger = fn;
}

export function registerAlert(
  alert: Omit<PriceAlert, "createdAt" | "status" | "triggerCount">,
): string {
  const id = alert.id ?? crypto.randomUUID();
  alertRegistry.set(id, {
    ...alert,
    id,
    createdAt: Date.now(),
    status: "active",
    triggerCount: 0,
    maxTriggers: alert.maxTriggers ?? 1,
  });
  console.log(
    `📡 [Watcher] Registered alert ${id} — ${alert.poolKey} ${alert.condition} ${alert.targetPrice} for wallet ${alert.iWalletId}`,
  );
  return id;
}

export function cancelAlert(id: string): boolean {
  const alert = alertRegistry.get(id);
  if (!alert) return false;
  alert.status = "cancelled";
  alertRegistry.set(id, alert);
  return true;
}

export function getAlertsForWallet(iWalletId: string): PriceAlert[] {
  return Array.from(alertRegistry.values()).filter(
    (a) => a.iWalletId === iWalletId,
  );
}

export function getAllActiveAlerts(): PriceAlert[] {
  return Array.from(alertRegistry.values()).filter(
    (a) => a.status === "active",
  );
}

// The single poll tick — evaluates every active alert
async function tick(fetchMidPrice: (poolKey: string) => Promise<number>) {
  const active = getAllActiveAlerts();
  if (active.length === 0) return;

  // Group by pool so we only fetch each price once per tick
  const poolPrices = new Map<string, number>();

  for (const alert of active) {
    // Check expiry
    if (alert.expiresAt && Date.now() > alert.expiresAt) {
      alert.status = "expired";
      alertRegistry.set(alert.id, alert);
      console.log(`⏰ [Watcher] Alert ${alert.id} expired`);
      emitAgentEvent(alert.iWalletId, {
        type: "alert_expired",
        alertId: alert.id,
        poolKey: alert.poolKey,
      });
      continue;
    }

    try {
      if (!poolPrices.has(alert.poolKey)) {
        const price = await fetchMidPrice(alert.poolKey);
        poolPrices.set(alert.poolKey, price);
      }

      const currentPrice = poolPrices.get(alert.poolKey)!;
      const prevPrice = alert.lastPrice;

      // Update last seen price
      alert.lastPrice = currentPrice;
      alertRegistry.set(alert.id, alert);

      // Emit live price to the user's socket room
      emitAgentEvent(alert.iWalletId, {
        type: "price",
        poolKey: alert.poolKey,
        price: currentPrice,
        alertId: alert.id,
      });

      console.log(
        `📊 [Watcher] ${alert.poolKey} = ${currentPrice} (alert: ${alert.condition} ${alert.targetPrice})`,
      );

      // Evaluate condition
      const triggered = evaluateCondition(
        alert.condition,
        currentPrice,
        alert.targetPrice,
        prevPrice,
      );

      if (triggered) {
        alert.triggerCount += 1;

        if (alert.triggerCount >= alert.maxTriggers) {
          alert.status = "triggered";
        }
        alertRegistry.set(alert.id, alert);

        console.log(
          `🔔 [Watcher] Alert ${alert.id} TRIGGERED — ${alert.poolKey} ${alert.condition} ${alert.targetPrice} (price: ${currentPrice})`,
        );
        emitAgentEvent(alert.iWalletId, {
          type: "alert_triggered",
          alertId: alert.id,
          poolKey: alert.poolKey,
          price: currentPrice,
          strategy: alert.strategy,
        });

        // Fire strategy — don't await, let it run in background
        _onTrigger(alert).catch((err) =>
          console.error(
            `[Watcher] Strategy execution error for alert ${alert.id}:`,
            err,
          ),
        );
      }
    } catch (err) {
      console.error(
        `[Watcher] Error evaluating alert ${alert.id} (${alert.poolKey}):`,
        err,
      );
    }
  }
}

function evaluateCondition(
  condition: AlertCondition,
  current: number,
  target: number,
  prev?: number,
): boolean {
  switch (condition) {
    case "above":
      return current >= target;
    case "below":
      return current <= target;
    case "cross_up":
      return prev !== undefined && prev < target && current >= target;
    case "cross_down":
      return prev !== undefined && prev > target && current <= target;
    default:
      return false;
  }
}

export function startMarketWatcher(
  fetchMidPrice: (poolKey: string) => Promise<number>,
  intervalMs = 10_000,
) {
  if (watcherInterval) {
    console.warn("[Watcher] Already running — skipping duplicate start");
    return;
  }
  console.log(`👁️  [Watcher] Started — polling every ${intervalMs / 1000}s`);
  watcherInterval = setInterval(() => {
    tick(fetchMidPrice).catch((err) =>
      console.error("[Watcher] tick error:", err),
    );
  }, intervalMs);
}

export function stopMarketWatcher() {
  if (watcherInterval) {
    clearInterval(watcherInterval);
    watcherInterval = null;
    console.log("[Watcher] Stopped");
  }
}
