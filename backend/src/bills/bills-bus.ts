import type { ObligationAsset } from './bills.types.js';

export interface IncomingVaultFundsNotice {
  identityId?: string | null;
  recipientAddress?: string | null;
  recipientGmail?: string | null;
  chain: 'sui' | 'stellar';
  asset: ObligationAsset;
  amount: number;
  txHash?: string | null;
  sourceLabel?: string | null;
}

type IncomingFundsHandler = (notice: IncomingVaultFundsNotice) => Promise<unknown> | void;

let registeredIncomingFundsHandler: IncomingFundsHandler | null = null;

export function registerIncomingVaultFundsHandler(handler: IncomingFundsHandler | null): void {
  registeredIncomingFundsHandler = handler;
}

export function notifyIncomingVaultFunds(notice: IncomingVaultFundsNotice): void {
  if (!registeredIncomingFundsHandler) return;
  if (!Number.isFinite(notice.amount) || notice.amount <= 0) return;
  void Promise.resolve(registeredIncomingFundsHandler(notice)).catch((err) => {
    console.warn(
      '[BillsBus] Non-fatal incoming funds obligation hook error:',
      err instanceof Error ? err.message : String(err)
    );
  });
}
