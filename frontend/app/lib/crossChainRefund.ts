'use client';

/**
 * Shared client-side helpers for optional NEAR Intents 1Click origin-chain refund addresses
 * across `/pay/@username` (`PublicPayView`) and the Receive modal (`OnboardingFlowModal`).
 * Zero browser-wallet extensions required — leaving the field blank lets NEAR Intents
 * handle refunds automatically via `refundType: 'INTENTS'`.
 */

export type CrossChainRefundFamily = 'evm' | 'sol' | 'cardano' | 'btc' | 'stellar' | 'sui' | 'other';

const STORAGE_KEY = 'iw_pay_refund_addrs_v1';

const EVM_CHAINS = new Set([
  'bsc',
  'bnb',
  'base',
  'pol',
  'polygon',
  'arb',
  'arbitrum',
  'eth',
  'ethereum',
  'op',
  'optimism',
  'avax',
  'avalanche',
  'gnosis',
  'bera',
  'berachain',
  'monad',
  'scroll',
  'xlayer',
  'abs',
  'abstract',
  'plasma',
  'hood',
  'hypercore',
  'adi',
]);

export function getCrossChainRefundFamily(chain?: string | null): CrossChainRefundFamily {
  const c = String(chain || '').trim().toLowerCase();
  if (EVM_CHAINS.has(c)) return 'evm';
  if (c === 'sol' || c === 'solana') return 'sol';
  if (c === 'cardano' || c === 'ada') return 'cardano';
  if (c === 'btc' || c === 'bitcoin') return 'btc';
  if (c === 'stellar' || c === 'xlm') return 'stellar';
  if (c === 'sui') return 'sui';
  return 'other';
}

export function getCrossChainDisplayLabel(chain?: string | null): string {
  const c = String(chain || '').trim().toLowerCase();
  switch (c) {
    case 'bsc':
    case 'bnb':
      return 'BNB Chain';
    case 'base':
      return 'Base';
    case 'pol':
    case 'polygon':
      return 'Polygon';
    case 'arb':
    case 'arbitrum':
      return 'Arbitrum';
    case 'eth':
    case 'ethereum':
      return 'Ethereum';
    case 'op':
    case 'optimism':
      return 'Optimism';
    case 'avax':
    case 'avalanche':
      return 'Avalanche';
    case 'sol':
    case 'solana':
      return 'Solana';
    case 'cardano':
    case 'ada':
      return 'Cardano';
    case 'btc':
    case 'bitcoin':
      return 'Bitcoin';
    case 'bch':
      return 'Bitcoin Cash';
    case 'ltc':
      return 'Litecoin';
    case 'doge':
      return 'Dogecoin';
    case 'zec':
      return 'Zcash';
    case 'dash':
      return 'Dash';
    case 'xrp':
      return 'XRP Ledger';
    case 'stellar':
    case 'xlm':
      return 'Stellar';
    case 'sui':
      return 'Sui';
    case 'near':
      return 'NEAR';
    case 'ton':
      return 'TON';
    case 'tron':
    case 'trx':
      return 'Tron';
    case 'aptos':
    case 'apt':
      return 'Aptos';
    case 'starknet':
    case 'strk':
      return 'Starknet';
    case 'gnosis':
      return 'Gnosis';
    case 'scroll':
      return 'Scroll';
    case 'bera':
    case 'berachain':
      return 'Berachain';
    case 'monad':
      return 'Monad';
    case 'xlayer':
      return 'X Layer';
    case 'abs':
    case 'abstract':
      return 'Abstract';
    case 'aleo':
      return 'Aleo';
    case 'movement':
      return 'Movement';
    case 'hypercore':
      return 'Hyperliquid';
    case 'fogo':
      return 'Fogo';
    case 'plasma':
      return 'Plasma';
    case 'miden':
      return 'Miden';
    case 'adi':
      return 'ADI';
    case 'hood':
      return 'Robinhood Chain';
    case 'prl':
      return 'Parallel';
    case 'qtc':
      return 'QTC';
    default:
      return c ? c.charAt(0).toUpperCase() + c.slice(1) : 'Origin Chain';
  }
}

export function getCrossChainRefundPlaceholder(chain?: string | null): string {
  const fam = getCrossChainRefundFamily(chain);
  const label = getCrossChainDisplayLabel(chain);
  switch (fam) {
    case 'evm':
      return `Optional 0x… ${label} address (leave blank for automatic)`;
    case 'sol':
      return 'Optional Solana address (leave blank for automatic)';
    case 'cardano':
      return 'Optional addr1… Cardano address (leave blank for automatic)';
    case 'btc':
      return 'Optional bc1… / 1… Bitcoin address (leave blank for automatic)';
    case 'stellar':
      return 'Optional G… Stellar address (leave blank for automatic)';
    case 'sui':
      return 'Optional 0x… Sui address (leave blank for automatic)';
    default:
      return `Optional ${label} address (leave blank for automatic)`;
  }
}

export function getCrossChainRefundFormatHint(chain?: string | null): string {
  const fam = getCrossChainRefundFamily(chain);
  const label = getCrossChainDisplayLabel(chain);
  switch (fam) {
    case 'evm':
      return `${label} (0x… 42-char EVM address)`;
    case 'sol':
      return 'Solana (base58 address)';
    case 'cardano':
      return 'Cardano (addr1… address)';
    case 'btc':
      return 'Bitcoin (bc1… or 1…/3… address)';
    case 'stellar':
      return 'Stellar (Classic G… address)';
    case 'sui':
      return 'Sui (0x… address)';
    default:
      return `${label} address`;
  }
}

export function isValidCrossChainRefundAddress(chain: string, address: string): boolean {
  const a = String(address || '').trim();
  if (!a) return false;
  const fam = getCrossChainRefundFamily(chain);
  switch (fam) {
    case 'evm':
      if (!/^0x[0-9a-fA-F]{40}$/.test(a)) return false;
      // Reject zero/burn addresses that NEAR Intents 1Click rejects
      if (/^0x0{40}$/i.test(a) || /^0x0{36}dead$/i.test(a)) return false;
      return true;
    case 'sol':
      return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a);
    case 'cardano':
      return /^(?:addr1[0-9a-z]{50,120}|Ae2[1-9A-HJ-NP-Za-km-z]{50,100}|DdzFF[1-9A-HJ-NP-Za-km-z]{50,120})$/.test(
        a
      );
    case 'btc':
      return /^(?:bc1[a-z0-9]{25,62}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/.test(a);
    case 'stellar':
      return /^G[A-Z2-7]{55}$/.test(a);
    case 'sui':
      return /^0x[0-9a-fA-F]{16,64}$/.test(a);
    default:
      return a.length >= 16 && !/\s/.test(a);
  }
}

export function readSavedCrossChainRefundAddress(chain?: string | null): string {
  if (typeof window === 'undefined') return '';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return '';
    const parsed = JSON.parse(raw) as Record<string, string>;
    const fam = getCrossChainRefundFamily(chain);
    const saved = String(parsed?.[fam] || '').trim();
    return saved && isValidCrossChainRefundAddress(chain || '', saved) ? saved : '';
  } catch {
    return '';
  }
}

export function saveCrossChainRefundAddress(chain: string, address: string): void {
  if (typeof window === 'undefined') return;
  const clean = String(address || '').trim();
  if (!clean || !isValidCrossChainRefundAddress(chain, clean)) return;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    parsed[getCrossChainRefundFamily(chain)] = clean;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
  } catch {
    // ignore storage quota errors
  }
}
