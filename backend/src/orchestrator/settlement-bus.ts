import { EventEmitter } from 'node:events';
import type { ExecutionReceipt } from '../agent/receipts.js';

export interface SettlementEvent {
  kind: 'zk_intent' | 'passkey_owner_send' | 'passkey_policy_budget';
  status: 'done' | 'failed';
  principalKey: string;
  userAddress?: string;
  gmail?: string;
  intentId?: string;
  sendTicket?: string;
  policyTicket?: string;
  action: string;
  digest?: string;
  summary: string;
  receipt?: ExecutionReceipt;
  errorMessage?: string;
  timestamp: number;
}

export type SettlementListener = (event: SettlementEvent) => void;

/**
 * In-process settlement event bus emitted from device-proven / Passkey endpoints
 * (`POST /api/zk/execute-intent` and `POST /api/account/owner-send/execute`).
 * Closes the gap where the live voice bridge & orchestrator never learned the final
 * outcome of client-proven transactions.
 */
export class SettlementEventBus {
  private readonly emitter = new EventEmitter();
  private readonly recentEvents: SettlementEvent[] = [];
  private readonly maxRecent = 100;

  constructor() {
    this.emitter.setMaxListeners(100);
  }

  emit(event: SettlementEvent): void {
    this.recentEvents.push(event);
    if (this.recentEvents.length > this.maxRecent) {
      this.recentEvents.shift();
    }
    this.emitter.emit('settlement', event);
  }

  subscribe(listener: SettlementListener): () => void {
    this.emitter.on('settlement', listener);
    return () => {
      this.emitter.off('settlement', listener);
    };
  }

  getRecent(principalKey?: string): SettlementEvent[] {
    if (!principalKey) return [...this.recentEvents];
    return this.recentEvents.filter((e) => e.principalKey === principalKey);
  }

  clearForTests(): void {
    this.recentEvents.length = 0;
  }
}

export const settlementBus = new SettlementEventBus();
