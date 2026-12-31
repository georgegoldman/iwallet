export interface ProfileVaultHoldingInput {
  symbol: string;
  name?: string;
  coinType: string;
  bagKey?: string;
  decimals?: number;
  stagedRaw?: string;
  receivingRaw?: string;
  totalRaw?: string;
  formattedBalance?: string;
}

export interface PortfolioTokenInput {
  symbol: string;
  name?: string;
  coinType: string;
  decimals?: number;
  balanceRaw?: string;
  stagedRaw?: string;
  receivingRaw?: string;
  balanceHuman?: number;
  balanceFormatted?: string;
  formattedBalance?: string;
}

export interface AggregatedProfileBalance {
  symbol: string;
  name: string;
  coinType: string;
  decimals: number;
  stagedRaw: string;
  receivingRaw: string;
  totalRaw: string;
  numericBalance: number;
  formattedBalance: string;
  bagKeyCount: number;
}

import { getSuiUsdcCoinTypeClient } from '../utils/constants';

export const DEFAULT_SUI_COIN_TYPE = '0x2::sui::SUI';
export const DEFAULT_USDC_TESTNET_COIN_TYPE = getSuiUsdcCoinTypeClient();
export const DEFAULT_USDT_MAINNET_COIN_TYPE =
  '0x375f70cf2ae4c00bf37117d0c85a2c71545e6ee05c4a5c7d282cd66a4504b068::usdt::USDT';

/**
 * Canonicalizes any Sui `Coin<T>` Move type string so zero-padded variants
 * (`0x0000...0002::sui::SUI`) and short variants (`0x2::sui::SUI`) produce the exact same key.
 */
export function normalizeCoinTypeKey(coinType?: string | null): string {
  const raw = String(coinType || '').trim();
  if (!raw) return '';
  const parts = raw.split('::');
  if (parts.length !== 3) return raw.toLowerCase();
  const pkg = parts[0]!.toLowerCase().replace(/^0x0*/, '') || '0';
  return `0x${pkg}::${parts[1]!.toLowerCase()}::${parts[2]!.toLowerCase()}`;
}

function parseRawBigInt(val?: string | number | bigint | null): bigint {
  if (typeof val === 'bigint') return val >= 0n ? val : 0n;
  const digits = String(val ?? '').trim();
  if (!digits || !/^\d+$/.test(digits)) return 0n;
  try {
    return BigInt(digits);
  } catch {
    return 0n;
  }
}

export function inferCoinDecimals(symbol?: string, explicitDecimals?: number): number {
  if (typeof explicitDecimals === 'number' && Number.isFinite(explicitDecimals) && explicitDecimals >= 0) {
    return Math.min(18, Math.trunc(explicitDecimals));
  }
  const sym = String(symbol || '').trim().toUpperCase();
  if (sym === 'USDC' || sym === 'DBUSDC' || sym === 'USDT' || sym === 'DBUSDT' || sym === 'DEEP') {
    return 6;
  }
  if (sym === 'DBTC' || sym === 'BTC' || sym === 'WBTC') {
    return 8;
  }
  return 9;
}

/**
 * Formats an exact raw `BigInt` token balance into a human-readable string with 2–6 decimal places
 * without float rounding errors (works uniformly for SUI, USDC, DBUSDC, DEEP, WAL, and launched coins).
 */
export function formatTokenAmount(totalRaw: bigint, decimals: number, symbol: string): string {
  const safeDec = Math.max(0, Math.min(18, Math.trunc(decimals || 0)));
  const cleanSym = String(symbol || 'TOKEN').trim().toUpperCase();
  if (totalRaw <= 0n) {
    return `0.00 ${cleanSym}`;
  }
  const divisor = 10n ** BigInt(safeDec);
  const whole = totalRaw / divisor;
  const frac = totalRaw % divisor;
  if (safeDec === 0) {
    return `${whole.toLocaleString('en-US')}.00 ${cleanSym}`;
  }
  const fullFrac = frac.toString().padStart(safeDec, '0');
  const maxFracDigits = Math.min(6, safeDec);
  const clipped = fullFrac.slice(0, maxFracDigits);

  if (safeDec > 6 && Number(fullFrac[6] || '0') >= 5) {
    const scaled = whole * 1_000_000n + BigInt(clipped || '0') + 1n;
    const roundedWhole = scaled / 1_000_000n;
    const roundedFrac = (scaled % 1_000_000n).toString().padStart(6, '0');
    const trimmed = roundedFrac.replace(/0+$/, '');
    const padded = trimmed.length < 2 ? trimmed.padEnd(2, '0') : trimmed;
    return `${roundedWhole.toLocaleString('en-US')}.${padded} ${cleanSym}`;
  }

  const trimmed = clipped.replace(/0+$/, '');
  const padded = trimmed.length < 2 ? trimmed.padEnd(2, '0') : trimmed;
  return `${whole.toLocaleString('en-US')}.${padded} ${cleanSym}`;
}

/**
 * Aggregates raw `/api/account/holdings` entries across all split `staged_balances` Bag keys
 * (e.g., `0x2::sui::SUI` + `0x0000...0002::sui::SUI` or split launched coin keys) by summing
 * exact `BigInt` base units per canonical `coinType` instead of overwriting duplicate keys.
 */
export function sumVaultHoldingsByCoinType(
  holdings: ReadonlyArray<ProfileVaultHoldingInput> = []
): AggregatedProfileBalance[] {
  const acc = new Map<
    string,
    {
      symbol: string;
      name: string;
      coinType: string;
      decimals: number;
      stagedRaw: bigint;
      receivingRaw: bigint;
      totalRaw: bigint;
      bagKeys: Set<string>;
      rowCount: number;
    }
  >();

  for (const h of holdings || []) {
    const k = normalizeCoinTypeKey(h.coinType);
    if (!k) continue;
    const sym = String(h.symbol || 'TOKEN').trim().toUpperCase();
    const dec = inferCoinDecimals(sym, h.decimals);
    const staged = parseRawBigInt(h.stagedRaw);
    const receiving = parseRawBigInt(h.receivingRaw);
    const explicitTotal = parseRawBigInt(h.totalRaw);
    const rowTotal = explicitTotal > 0n ? explicitTotal : staged + receiving;

    const existing = acc.get(k);
    if (!existing) {
      const bagKeys = new Set<string>();
      if (h.bagKey) bagKeys.add(h.bagKey);
      acc.set(k, {
        symbol: sym,
        name: h.name || sym,
        coinType: h.coinType,
        decimals: dec,
        stagedRaw: staged,
        receivingRaw: receiving,
        totalRaw: rowTotal,
        bagKeys,
        rowCount: 1,
      });
    } else {
      existing.stagedRaw += staged;
      existing.receivingRaw += receiving;
      existing.totalRaw += rowTotal;
      existing.rowCount += 1;
      if (h.bagKey) existing.bagKeys.add(h.bagKey);
      if (!existing.name && h.name) existing.name = h.name;
    }
  }

  return Array.from(acc.values()).map((entry) => {
    const divisor = Math.pow(10, entry.decimals);
    return {
      symbol: entry.symbol,
      name: entry.name,
      coinType: entry.coinType,
      decimals: entry.decimals,
      stagedRaw: entry.stagedRaw.toString(),
      receivingRaw: entry.receivingRaw.toString(),
      totalRaw: entry.totalRaw.toString(),
      numericBalance: Number(entry.totalRaw) / divisor,
      formattedBalance: formatTokenAmount(entry.totalRaw, entry.decimals, entry.symbol),
      bagKeyCount: Math.max(entry.bagKeys.size, entry.rowCount),
    };
  });
}

/**
 * Builds the canonical live **Your Balances** list for ANY platform user and ANY Sui coin
 * (`SUI`, `USDC`, `DBUSDC`, `DEEP`, `WAL`, launched memecoins, etc.) by summing split Bag keys
 * from `profileHoldings` and reconciling with live `agentPortfolio` and `onChainIWallet` snapshots.
 */
export function aggregateProfileBalances(params: {
  agentPortfolio?: {
    sui?: {
      coinType?: string;
      balanceMist?: string;
      stagedMist?: string;
      receivingMist?: string;
      balanceSui?: number;
      formattedBalance?: string;
    };
    usdc?: {
      coinType?: string;
      balanceRaw?: string;
      stagedRaw?: string;
      receivingRaw?: string;
      formattedBalance?: string;
    };
    tokens?: ReadonlyArray<PortfolioTokenInput>;
  } | null;
  onChainIWallet?: {
    mist?: string;
    stagedMist?: string;
    receivingMist?: string;
    sui?: number;
    formattedSui?: string;
  } | null;
  profileHoldings?: ReadonlyArray<ProfileVaultHoldingInput>;
  activeAgentSui?: string;
}): AggregatedProfileBalance[] {
  const { agentPortfolio, onChainIWallet, profileHoldings = [], activeAgentSui } = params;
  const byKey = new Map<string, AggregatedProfileBalance>();

  // 1. Canonical SUI row (always shown first)
  const suiCoinType = agentPortfolio?.sui?.coinType || DEFAULT_SUI_COIN_TYPE;
  const suiKey = normalizeCoinTypeKey(suiCoinType);
  const suiStaged = parseRawBigInt(agentPortfolio?.sui?.stagedMist ?? onChainIWallet?.stagedMist);
  const suiReceiving = parseRawBigInt(
    agentPortfolio?.sui?.receivingMist ?? onChainIWallet?.receivingMist
  );
  const suiTotal =
    parseRawBigInt(agentPortfolio?.sui?.balanceMist ?? onChainIWallet?.mist) ||
    suiStaged + suiReceiving;
  const suiFormatted =
    suiTotal > 0n
      ? formatTokenAmount(suiTotal, 9, 'SUI')
      : agentPortfolio?.sui?.formattedBalance ||
        (onChainIWallet?.formattedSui ? `${onChainIWallet.formattedSui} SUI` : null) ||
        activeAgentSui ||
        '0.00 SUI';

  byKey.set(suiKey, {
    symbol: 'SUI',
    name: 'Sui Native',
    coinType: suiCoinType,
    decimals: 9,
    stagedRaw: suiStaged.toString(),
    receivingRaw: suiReceiving.toString(),
    totalRaw: suiTotal.toString(),
    numericBalance: Number(suiTotal) / 1e9,
    formattedBalance: suiFormatted,
    bagKeyCount: suiStaged > 0n ? 1 : 0,
  });

  // 2. Canonical USDC row (always shown second)
  const usdcCoinType = agentPortfolio?.usdc?.coinType || DEFAULT_USDC_TESTNET_COIN_TYPE;
  const usdcKey = normalizeCoinTypeKey(usdcCoinType);
  const usdcStaged = parseRawBigInt(agentPortfolio?.usdc?.stagedRaw);
  const usdcReceiving = parseRawBigInt(agentPortfolio?.usdc?.receivingRaw);
  const usdcTotal = parseRawBigInt(agentPortfolio?.usdc?.balanceRaw) || usdcStaged + usdcReceiving;
  byKey.set(usdcKey, {
    symbol: 'USDC',
    name: 'USD Coin',
    coinType: usdcCoinType,
    decimals: 6,
    stagedRaw: usdcStaged.toString(),
    receivingRaw: usdcReceiving.toString(),
    totalRaw: usdcTotal.toString(),
    numericBalance: Number(usdcTotal) / 1e6,
    formattedBalance:
      usdcTotal > 0n
        ? formatTokenAmount(usdcTotal, 6, 'USDC')
        : agentPortfolio?.usdc?.formattedBalance || '0.00 USDC',
    bagKeyCount: usdcStaged > 0n ? 1 : 0,
  });

  // 2b. Canonical USDT row (always supported in the Sui smart vault alongside USDC)
  const usdtKey = normalizeCoinTypeKey(DEFAULT_USDT_MAINNET_COIN_TYPE);
  byKey.set(usdtKey, {
    symbol: 'USDT',
    name: 'Tether USD',
    coinType: DEFAULT_USDT_MAINNET_COIN_TYPE,
    decimals: 6,
    stagedRaw: '0',
    receivingRaw: '0',
    totalRaw: '0',
    numericBalance: 0,
    formattedBalance: '0.00 USDT',
    bagKeyCount: 0,
  });

  // 3. All non-zero tokens discovered by live `/api/agent-portfolio` (DBUSDC, DEEP, WAL, launched coins)
  for (const tok of agentPortfolio?.tokens || []) {
    const k = normalizeCoinTypeKey(tok.coinType);
    if (!k) continue;
    const sym = String(tok.symbol || 'TOKEN').trim().toUpperCase();
    const dec = inferCoinDecimals(sym, tok.decimals);
    const staged = parseRawBigInt(tok.stagedRaw);
    const receiving = parseRawBigInt(tok.receivingRaw);
    const total = parseRawBigInt(tok.balanceRaw) || staged + receiving;
    byKey.set(k, {
      symbol: sym,
      name: tok.name || sym,
      coinType: tok.coinType,
      decimals: dec,
      stagedRaw: staged.toString(),
      receivingRaw: receiving.toString(),
      totalRaw: total.toString(),
      numericBalance: Number(total) / Math.pow(10, dec),
      formattedBalance:
        total > 0n
          ? formatTokenAmount(total, dec, sym)
          : tok.balanceFormatted || tok.formattedBalance || `0.00 ${sym}`,
      bagKeyCount: staged > 0n ? 1 : 0,
    });
  }

  // 4. Sum split `bagKey` rows from live `/api/account/holdings` before merging (NEVER overwrite a coin with a single slot)
  const summedHoldings = sumVaultHoldingsByCoinType(profileHoldings);
  for (const h of summedHoldings) {
    const k = normalizeCoinTypeKey(h.coinType);
    if (!k) continue;
    byKey.set(k, h);
  }

  return Array.from(byKey.values());
}
