import { SUI_EXPLORER_BASE_URL, SUI_GRAPHQL_URL } from '../utils/constants.js';

const SUI_TESTNET_GRAPHQL = SUI_GRAPHQL_URL;

const MAX_FETCH_ALL_TXS = 250;
const GRAPHQL_PAGE_SIZE = 50;

const TX_FIELDS_FRAGMENT = `
fragment TxHistoryFields on Transaction {
  digest
  sender {
    address
  }
  kind {
    __typename
    ... on ProgrammableTransaction {
      commands(first: 25) {
        nodes {
          __typename
          ... on MoveCallCommand {
            function {
              module {
                package {
                  address
                }
                name
              }
              name
            }
          }
        }
      }
    }
  }
  effects {
    status
    timestamp
    checkpoint {
      sequenceNumber
    }
    balanceChanges {
      nodes {
        owner {
          address
        }
        coinType {
          repr
        }
        amount
      }
    }
    events {
      nodes {
        contents {
          type {
            repr
          }
          json
        }
      }
    }
  }
}
`;

const ONCHAIN_HISTORY_OBJECT_QUERY = `
${TX_FIELDS_FRAGMENT}
query IWalletObjectHistory($id: SuiAddress!, $first: Int!, $before: String) {
  transactions(last: $first, before: $before, filter: { affectedObject: $id }) {
    pageInfo {
      hasPreviousPage
      startCursor
    }
    nodes {
      ...TxHistoryFields
    }
  }
}
`;

const ONCHAIN_HISTORY_ADDRESS_QUERY = `
${TX_FIELDS_FRAGMENT}
query IWalletAddressHistory($id: SuiAddress!, $first: Int!, $before: String) {
  transactions(last: $first, before: $before, filter: { affectedAddress: $id }) {
    pageInfo {
      hasPreviousPage
      startCursor
    }
    nodes {
      ...TxHistoryFields
    }
  }
}
`;

export type HistoryRowCategory =
  | 'send'
  | 'receive'
  | 'policy'
  | 'identity'
  | 'launchpad'
  | 'other';

export type HistoryRowDirection = 'OUT' | 'IN' | 'SELF' | 'INFO';

export interface HistoryDirectoryProfile {
  address: string;
  handle: string;
  domain: string;
  callName?: string | null;
}

export interface OnChainMoveCallSummary {
  packageAddress: string;
  module: string;
  function: string;
}

export interface OnChainEventSummary {
  eventType: string;
  shortName: string;
  data: Record<string, any>;
}

export interface OnChainBalanceChangeSummary {
  owner: string;
  coinType: string;
  amount: string;
  formattedAmount: string;
  ownerHandle: string | null;
  ownerDomain: string | null;
}

export interface OnChainHistoryEntry {
  rowNumber: number;
  digest: string;
  suiscanUrl: string;
  timestamp: string | null;
  checkpoint: number | null;
  status: string;
  sender: string | null;
  senderHandle: string | null;
  protocol: string;
  action: string;
  category: HistoryRowCategory;
  direction: HistoryRowDirection;
  title: string;
  subtitle: string;
  amountFormatted: string | null;
  counterpartyAddress: string | null;
  counterpartyHandle: string | null;
  counterpartyDomain: string | null;
  spokenDetail: string;
  reference: string;
  summary: string;
  moveCalls: OnChainMoveCallSummary[];
  events: OnChainEventSummary[];
  balanceChanges: OnChainBalanceChangeSummary[];
}

export interface OnChainHistoryCursor {
  objCursor: string | null;
  addrCursor: string | null;
}

export interface OnChainHistoryResponse {
  identityId: string;
  subjectHandle: string | null;
  subjectSuinsName: string | null;
  totalFetched: number;
  returnedCount: number;
  hasMoreOnChain: boolean;
  nextCursor: OnChainHistoryCursor | null;
  transactions: OnChainHistoryEntry[];
}

export function shortCoinSymbol(coinType?: string | null): string {
  if (!coinType) return 'SUI';
  const clean = String(coinType).trim();
  if (!clean) return 'SUI';
  const withoutGenerics = clean.split('<')[0] || clean;
  const parts = withoutGenerics.split('::');
  const rawSym = parts[parts.length - 1] || 'COIN';
  return rawSym.toUpperCase();
}

export function coinDecimalsForType(coinType?: string | null): number {
  const sym = shortCoinSymbol(coinType);
  if (sym === 'USDC' || sym === 'DBUSDC' || sym === 'USDT' || sym === 'DEEP') {
    return 6;
  }
  return 9;
}

function formatDecimalStringFromBigInt(
  absRaw: bigint,
  decimals: number,
  maxFractionDigits = 4
): string {
  const base = 10n ** BigInt(decimals);
  const whole = absRaw / base;
  const frac = absRaw % base;
  const wholeFormatted = whole.toLocaleString('en-US');
  if (frac === 0n) return wholeFormatted;

  const fullFrac = frac.toString().padStart(decimals, '0');
  let trimmed = fullFrac.slice(0, maxFractionDigits).replace(/0+$/, '');
  if (!trimmed && frac > 0n) {
    trimmed = fullFrac.slice(0, Math.min(decimals, 6)).replace(/0+$/, '');
  }
  return trimmed ? `${wholeFormatted}.${trimmed}` : wholeFormatted;
}

/**
 * Formats raw base-unit integer strings (MIST, 6-decimal USDC, 9-decimal tokens) into
 * clean human-readable strings (e.g. `5000000` + `USDC` -> `"5 USDC"`, `-100000000` + `SUI` -> `"-0.1 SUI"`).
 */
export function formatRawCoinAmount(
  rawAmount: string | number | bigint | null | undefined,
  coinType?: string | null,
  options?: { signed?: boolean }
): { formatted: string; numericText: string; symbol: string; isNegative: boolean; isZero: boolean } {
  const symbol = shortCoinSymbol(coinType);
  const decimals = coinDecimalsForType(coinType);
  let bi = 0n;
  try {
    const str = String(rawAmount ?? '0').trim();
    bi = str ? BigInt(str.split('.')[0] || '0') : 0n;
  } catch {
    bi = 0n;
  }
  const isNegative = bi < 0n;
  const isZero = bi === 0n;
  const abs = isNegative ? -bi : bi;
  const numericText = formatDecimalStringFromBigInt(abs, decimals);
  const prefix = isZero ? '' : isNegative ? '-' : options?.signed ? '+' : '';
  return {
    formatted: `${prefix}${numericText} ${symbol}`,
    numericText: `${prefix}${numericText}`,
    symbol,
    isNegative,
    isZero,
  };
}

function shortAddrDisplay(addr?: string | null): string {
  const clean = (addr || '').trim();
  if (!clean) return '';
  if (clean.length <= 14) return clean;
  return `${clean.slice(0, 6)}…${clean.slice(-4)}`;
}

function shortEventName(typeRepr: string): string {
  const withoutGenerics = typeRepr.split('<')[0] || typeRepr;
  const parts = withoutGenerics.split('::');
  return parts[parts.length - 1] || typeRepr;
}

function parseMoveCalls(node: any): OnChainMoveCallSummary[] {
  const cmds = node?.kind?.commands?.nodes;
  if (!Array.isArray(cmds)) return [];
  const calls: OnChainMoveCallSummary[] = [];
  for (const cmd of cmds) {
    if (cmd?.__typename !== 'MoveCallCommand') continue;
    const fn = cmd.function;
    const pkg = fn?.module?.package?.address;
    const mod = fn?.module?.name;
    const name = fn?.name;
    if (pkg && mod && name) {
      calls.push({ packageAddress: String(pkg), module: String(mod), function: String(name) });
    }
  }
  return calls;
}

function parseEvents(node: any): OnChainEventSummary[] {
  const evNodes = node?.effects?.events?.nodes;
  if (!Array.isArray(evNodes)) return [];
  return evNodes
    .map((ev: any) => {
      const eventType = String(ev?.contents?.type?.repr || '');
      if (!eventType) return null;
      return {
        eventType,
        shortName: shortEventName(eventType),
        data: (ev?.contents?.json && typeof ev.contents.json === 'object'
          ? ev.contents.json
          : {}) as Record<string, any>,
      };
    })
    .filter((e): e is OnChainEventSummary => e !== null);
}

function lookupDirectoryProfile(
  addr: string | null | undefined,
  directoryByAddress?: ReadonlyMap<string, HistoryDirectoryProfile>
): HistoryDirectoryProfile | null {
  if (!addr || !directoryByAddress) return null;
  return directoryByAddress.get(addr.trim().toLowerCase()) || null;
}

function parseBalanceChanges(
  node: any,
  directoryByAddress?: ReadonlyMap<string, HistoryDirectoryProfile>
): OnChainBalanceChangeSummary[] {
  const nodes = node?.effects?.balanceChanges?.nodes;
  if (!Array.isArray(nodes)) return [];
  return nodes
    .map((b: any) => {
      const owner = String(b?.owner?.address || '');
      const coinType = String(b?.coinType?.repr || '');
      const amount = String(b?.amount || '0');
      const fmt = formatRawCoinAmount(amount, coinType, { signed: true });
      const profile = lookupDirectoryProfile(owner, directoryByAddress);
      return {
        owner,
        coinType,
        amount,
        formattedAmount: fmt.formatted,
        ownerHandle: profile?.handle || null,
        ownerDomain: profile?.domain || null,
      };
    })
    .filter((b) => b.amount !== '0');
}

function formatSpokenTimestamp(isoTimestamp: string | null): string {
  if (!isoTimestamp) return '';
  const ms = Date.parse(isoTimestamp);
  if (!Number.isFinite(ms)) return '';
  return new Date(ms).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function buildSpokenCounterpartyLabel(
  profile: HistoryDirectoryProfile | null,
  fallbackRole: 'recipient' | 'sender' | 'destination'
): string {
  if (profile) {
    return `${profile.handle} (${profile.domain})`;
  }
  if (fallbackRole === 'sender') return 'an external Sui wallet';
  if (fallbackRole === 'destination') return 'your destination wallet';
  return 'an external Sui address';
}

interface EnrichedClassification {
  protocol: string;
  action: string;
  category: HistoryRowCategory;
  direction: HistoryRowDirection;
  title: string;
  subtitle: string;
  amountFormatted: string | null;
  counterpartyAddress: string | null;
  counterpartyHandle: string | null;
  counterpartyDomain: string | null;
  reference: string;
  summary: string;
  spokenBody: string;
}

function classifyAndEnrichHistoryEntry(params: {
  identityId: string;
  sender: string | null;
  events: OnChainEventSummary[];
  moveCalls: OnChainMoveCallSummary[];
  balanceChanges: OnChainBalanceChangeSummary[];
  status: string;
  directoryByAddress?: ReadonlyMap<string, HistoryDirectoryProfile>;
}): EnrichedClassification {
  const { identityId, sender, events, moveCalls, balanceChanges, status, directoryByAddress } =
    params;
  const idLower = identityId.trim().toLowerCase();

  const linked = events.find((e) => e.shortName === 'IdentityTxLinkedEvent');
  const tunnelOpened = events.find((e) => e.shortName === 'TunnelOpenedEvent');
  const tunnelTrade = events.find((e) => e.shortName === 'TunnelTradeEvent');
  const tunnelClosed = events.find((e) => e.shortName === 'TunnelClosedEvent');
  const gradInit = events.find((e) => e.shortName === 'GraduationInitiatedEvent');
  const gradExec = events.find((e) => e.shortName === 'GraduationExecutedEvent');
  const orderInfo = events.find((e) => e.shortName === 'OrderInfo');
  const orderPlaced = events.find((e) => e.shortName === 'OrderPlaced');
  const orderCanceled = events.find((e) => e.shortName === 'OrderCanceled');
  const balanceEvents = events.filter((e) => e.shortName === 'BalanceEvent');
  const exec = events.find((e) => e.shortName === 'AgentExecutionEvent');
  const deposit = events.find((e) => e.shortName === 'VaultDepositEvent');
  const ownerWd = events.find((e) => e.shortName === 'OwnerWithdrawEvent');
  const created = events.find((e) => e.shortName === 'IdentityCreated');
  const policyUpd = events.find((e) => e.shortName === 'PolicyUpdatedEvent');
  const coinPolicyUpd = events.find((e) => e.shortName === 'CoinPolicyUpdatedEvent');

  // Vault-specific vs counterparty balance deltas
  const vaultChanges = balanceChanges.filter((b) => b.owner.trim().toLowerCase() === idLower);
  const externalChanges = balanceChanges.filter((b) => b.owner.trim().toLowerCase() !== idLower);

  // DeepBook V3 CLOB swap / market order / limit order classification (prioritized above generic AgentExecutionEvent)
  const isDeepBookMoveCall = moveCalls.some(
    (c) => c.module === 'pool' || c.module === 'balance_manager'
  );
  if (orderInfo || orderPlaced || orderCanceled || (isDeepBookMoveCall && balanceEvents.length > 0)) {
    const normalizeEventAsset = (raw?: string | null): string => {
      const s = String(raw || '').trim();
      if (!s) return '';
      return s.startsWith('0x') ? s : `0x${s}`;
    };
    const bmDeposits = balanceEvents.filter((e) => Boolean(e.data.deposit));
    const bmWithdraws = balanceEvents.filter((e) => e.data.deposit === false);
    const depositCoinTypes = bmDeposits.map((e) => normalizeEventAsset(e.data.asset)).filter(Boolean);
    const withdrawCoinTypes = bmWithdraws.map((e) => normalizeEventAsset(e.data.asset)).filter(Boolean);

    if (orderInfo && (Boolean(orderInfo.data.market_order) || BigInt(String(orderInfo.data.executed_quantity || '0')) > 0n)) {
      const isBid = Boolean(orderInfo.data.is_bid);
      const execBaseRaw = String(orderInfo.data.executed_quantity || '0');
      const execQuoteRaw = String(orderInfo.data.cumulative_quote_quantity || '0');
      const inputAssetType =
        depositCoinTypes[0] || String(exec?.data?.coin_type || '') || '0x2::sui::SUI';
      const outputAssetType =
        withdrawCoinTypes.find(
          (ct) => shortCoinSymbol(ct) !== shortCoinSymbol(inputAssetType)
        ) ||
        vaultChanges.find(
          (c) => !c.amount.startsWith('-') && shortCoinSymbol(c.coinType) !== shortCoinSymbol(inputAssetType)
        )?.coinType ||
        (shortCoinSymbol(inputAssetType) === 'SUI'
          ? '0xf7152c05930480cd740d7311b5b8b45c6f488e3a53a11c3f74a6fac36a52e0d7::DBUSDC::DBUSDC'
          : '0x2::sui::SUI');

      const baseType = isBid ? outputAssetType : inputAssetType;
      const quoteType = isBid ? inputAssetType : outputAssetType;
      const baseFmt = formatRawCoinAmount(execBaseRaw, baseType);
      const quoteFmt = formatRawCoinAmount(execQuoteRaw, quoteType);
      const soldFmt = isBid ? quoteFmt : baseFmt;
      const boughtFmt = isBid ? baseFmt : quoteFmt;

      const refundedEv = bmWithdraws.find(
        (e) => shortCoinSymbol(normalizeEventAsset(e.data.asset)) === shortCoinSymbol(inputAssetType)
      );
      const refundFmt = refundedEv
        ? formatRawCoinAmount(refundedEv.data.amount, inputAssetType)
        : null;
      const hasRefund = Boolean(refundFmt && !refundFmt.isZero);

      const title = `Swapped ${soldFmt.formatted} → ${boughtFmt.formatted}`;
      const subtitle = hasRefund
        ? `DeepBook V3 • Returned ${refundFmt!.formatted} unfilled to vault`
        : 'DeepBook V3 • Groth16 ZK CLOB Swap';
      return {
        protocol: 'deepbook',
        action: 'deepbook_swap',
        category: 'other',
        direction: 'SELF',
        title,
        subtitle,
        amountFormatted: `+${boughtFmt.formatted}`,
        counterpartyAddress: String(orderInfo.data.pool_id || '') || null,
        counterpartyHandle: null,
        counterpartyDomain: null,
        reference: String(orderInfo.data.pool_id || `${soldFmt.symbol}_${boughtFmt.symbol}`),
        summary: `[deepbook] ${title} — ${status}`,
        spokenBody: `Swapped ${soldFmt.formatted} for ${boughtFmt.formatted} on DeepBook V3.`,
      };
    }

    if (orderPlaced) {
      const isBid = Boolean(orderPlaced.data.is_bid);
      const side = isBid ? 'BUY' : 'SELL';
      const title = `DeepBook ${side} Limit Order`;
      return {
        protocol: 'deepbook',
        action: 'deepbook_limit_order',
        category: 'other',
        direction: 'SELF',
        title,
        subtitle: `DeepBook V3 • Order #${String(orderPlaced.data.order_id || '').slice(-8) || 'CLOB'}`,
        amountFormatted: side,
        counterpartyAddress: String(orderPlaced.data.pool_id || '') || null,
        counterpartyHandle: null,
        counterpartyDomain: null,
        reference: String(orderPlaced.data.order_id || orderPlaced.data.pool_id || ''),
        summary: `[deepbook] ${title} — ${status}`,
        spokenBody: `Placed a DeepBook V3 ${side.toLowerCase()} limit order.`,
      };
    }

    if (orderCanceled) {
      return {
        protocol: 'deepbook',
        action: 'cancel_deepbook_orders',
        category: 'other',
        direction: 'SELF',
        title: 'Canceled DeepBook Order',
        subtitle: 'DeepBook V3 • Settled funds returned to vault',
        amountFormatted: 'Canceled',
        counterpartyAddress: String(orderCanceled.data.pool_id || '') || null,
        counterpartyHandle: null,
        counterpartyDomain: null,
        reference: String(orderCanceled.data.order_id || orderCanceled.data.pool_id || ''),
        summary: `[deepbook] Canceled DeepBook order — ${status}`,
        spokenBody: 'Canceled your DeepBook V3 order and returned funds to your vault.',
      };
    }
  }

  if (exec) {
    const coinType = String(exec.data.coin_type || '0x2::sui::SUI');
    const amt = formatRawCoinAmount(exec.data.amount, coinType);
    const recipAddr = String(exec.data.recipient || '').trim() || null;
    const recipProfile = lookupDirectoryProfile(recipAddr, directoryByAddress);
    const recipShort = recipProfile?.handle || shortAddrDisplay(recipAddr) || 'Recipient';
    const title = `Sent ${amt.formatted} → ${recipShort}`;
    const subtitle = recipProfile
      ? `Groth16 ZK Proof • ${recipProfile.domain}`
      : `Groth16 ZK Proof${recipAddr ? ` • ${shortAddrDisplay(recipAddr)}` : ''}`;
    const spokenTarget = buildSpokenCounterpartyLabel(recipProfile, 'recipient');
    return {
      protocol: 'iwallet',
      action: 'withdraw_with_proof',
      category: 'send',
      direction: 'OUT',
      title,
      subtitle,
      amountFormatted: `-${amt.formatted}`,
      counterpartyAddress: recipAddr,
      counterpartyHandle: recipProfile?.handle || null,
      counterpartyDomain: recipProfile?.domain || null,
      reference: recipAddr || coinType,
      summary: `[iwallet] ${title} — ${status}`,
      spokenBody: `Sent ${amt.formatted} to ${spokenTarget} via Groth16 zero-knowledge proof.`,
    };
  }

  if (ownerWd) {
    const coinType = String(ownerWd.data.coin_type || '0x2::sui::SUI');
    const amt = formatRawCoinAmount(ownerWd.data.amount, coinType);
    const destChange = externalChanges.find((c) => !c.amount.startsWith('-'));
    const destAddr = String(ownerWd.data.recipient || destChange?.owner || '').trim() || null;
    const destProfile = lookupDirectoryProfile(destAddr, directoryByAddress);
    const destLabel = destProfile?.handle || (destAddr ? shortAddrDisplay(destAddr) : '');
    const title = destLabel
      ? `Passkey Sweep ${amt.formatted} → ${destLabel}`
      : `Passkey Sweep (${amt.formatted})`;
    return {
      protocol: 'iwallet',
      action: 'owner_withdraw',
      category: 'send',
      direction: 'OUT',
      title,
      subtitle: 'Owner WebAuthn Passkey Sweep',
      amountFormatted: `-${amt.formatted}`,
      counterpartyAddress: destAddr,
      counterpartyHandle: destProfile?.handle || null,
      counterpartyDomain: destProfile?.domain || null,
      reference: coinType,
      summary: `[iwallet] ${title} — ${status}`,
      spokenBody: `Swept ${amt.formatted} from the vault to ${buildSpokenCounterpartyLabel(destProfile, 'destination')} with Passkey authorization.`,
    };
  }

  if (deposit) {
    const coinType = String(deposit.data.coin_type || '0x2::sui::SUI');
    const amt = formatRawCoinAmount(deposit.data.amount, coinType);
    const senderProfile = lookupDirectoryProfile(sender, directoryByAddress);
    const isStageCall = moveCalls.some(
      (c) =>
        c.function === 'receive_funds_v2' ||
        c.function === 'receive_coin_v2' ||
        c.function === 'receive_funds' ||
        c.function === 'receive_coin'
    );
    const title = isStageCall
      ? `Staged ${amt.formatted} into Vault`
      : senderProfile
        ? `Deposited ${amt.formatted} ← ${senderProfile.handle}`
        : `Deposited ${amt.formatted} into Vault`;
    const subtitle = isStageCall
      ? 'Claimed incoming coins into staged_balances'
      : senderProfile
        ? `Vault Deposit • ${senderProfile.domain}`
        : 'Vault Deposit • staged_balances';
    return {
      protocol: 'iwallet',
      action: isStageCall ? 'stage_received_assets' : 'vault_deposit',
      category: 'receive',
      direction: 'IN',
      title,
      subtitle,
      amountFormatted: `+${amt.formatted}`,
      counterpartyAddress: sender,
      counterpartyHandle: senderProfile?.handle || null,
      counterpartyDomain: senderProfile?.domain || null,
      reference: coinType,
      summary: `[iwallet] ${title} — ${status}`,
      spokenBody: isStageCall
        ? `Staged ${amt.formatted} into your iWallet vault balance.`
        : `Deposited ${amt.formatted} into your iWallet vault.`,
    };
  }

  if (tunnelOpened) {
    const seedAmt = formatRawCoinAmount(tunnelOpened.data.sui_amount, '0x2::sui::SUI');
    const tokenCall = moveCalls.find((c) => c.module !== 'agent_tunnel' && c.module !== 'prototype');
    const symGuess = tokenCall ? tokenCall.module.toUpperCase() : 'MEMECOIN';
    const title = `Opened $${symGuess} Bonding Curve`;
    return {
      protocol: 'memcoin',
      action: 'open_tunnel',
      category: 'launchpad',
      direction: 'OUT',
      title,
      subtitle: `Seeded ${seedAmt.formatted} • BondingCurveTunnel`,
      amountFormatted: `-${seedAmt.formatted}`,
      counterpartyAddress: String(tunnelOpened.data.tunnel_id || '') || null,
      counterpartyHandle: null,
      counterpartyDomain: null,
      reference: String(tunnelOpened.data.tunnel_id || ''),
      summary: `[memcoin] ${title} (${seedAmt.formatted} seed) — ${status}`,
      spokenBody: `Launched bonding curve tunnel seeded with ${seedAmt.formatted}.`,
    };
  }

  if (tunnelTrade) {
    const side = String(tunnelTrade.data.side || 'TRADE').toLowerCase();
    const suiAmt = formatRawCoinAmount(tunnelTrade.data.sui_amount, '0x2::sui::SUI');
    const tokAmt = formatRawCoinAmount(tunnelTrade.data.token_amount, '0x2::token::TOKEN');
    const isSell = side === 'sell';
    const title = isSell
      ? `Sold Tokens → +${suiAmt.formatted}`
      : `Bought Curve Tokens (${suiAmt.formatted})`;
    return {
      protocol: 'memcoin',
      action: isSell ? 'sell_to_curve' : 'buy_from_curve',
      category: 'launchpad',
      direction: isSell ? 'IN' : 'OUT',
      title,
      subtitle: `${tokAmt.numericText} tokens • Constant-product x·y=k`,
      amountFormatted: isSell ? `+${suiAmt.formatted}` : `-${suiAmt.formatted}`,
      counterpartyAddress: String(tunnelTrade.data.tunnel_id || '') || null,
      counterpartyHandle: null,
      counterpartyDomain: null,
      reference: String(tunnelTrade.data.tunnel_id || ''),
      summary: `[memcoin] ${title} — ${status}`,
      spokenBody: isSell
        ? `Sold ${tokAmt.numericText} tokens back to the bonding curve for ${suiAmt.formatted}.`
        : `Bought ${tokAmt.numericText} tokens from the bonding curve for ${suiAmt.formatted}.`,
    };
  }

  if (tunnelClosed) {
    const settled = formatRawCoinAmount(tunnelClosed.data.sui_amount, '0x2::sui::SUI');
    return {
      protocol: 'memcoin',
      action: 'close_tunnel',
      category: 'launchpad',
      direction: 'IN',
      title: `Closed Bonding Curve (+${settled.formatted})`,
      subtitle: 'Tunnel settled & storage rebate reclaimed',
      amountFormatted: `+${settled.formatted}`,
      counterpartyAddress: String(tunnelClosed.data.tunnel_id || '') || null,
      counterpartyHandle: null,
      counterpartyDomain: null,
      reference: String(tunnelClosed.data.tunnel_id || ''),
      summary: `[memcoin] Closed BondingCurveTunnel (${settled.formatted} settled) — ${status}`,
      spokenBody: `Closed bonding curve tunnel and settled ${settled.formatted}.`,
    };
  }

  if (gradExec || gradInit) {
    const ev = (gradExec || gradInit)!;
    const action = gradExec ? 'execute_graduation' : 'initiate_graduation';
    const title = gradExec ? 'Graduated Curve to Cetus DEX' : 'Initiated Cetus Graduation';
    return {
      protocol: 'memcoin',
      action,
      category: 'launchpad',
      direction: 'SELF',
      title,
      subtitle: 'Cetus CLMM Liquidity Pool Graduation',
      amountFormatted: 'CETUS LP',
      counterpartyAddress: String(ev.data.vault_id || '') || null,
      counterpartyHandle: null,
      counterpartyDomain: null,
      reference: String(ev.data.vault_id || ''),
      summary: `[memcoin] ${title} — ${status}`,
      spokenBody: `${title} on Sui Testnet.`,
    };
  }

  if (coinPolicyUpd) {
    const coinType = String(coinPolicyUpd.data.coin_type || '0x2::sui::SUI');
    const cap = formatRawCoinAmount(coinPolicyUpd.data.budget_cap, coinType);
    const title = `Updated ${cap.symbol} Spending Cap`;
    return {
      protocol: 'iwallet',
      action: 'coin_policy_updated',
      category: 'policy',
      direction: 'SELF',
      title,
      subtitle: `Passkey Guardrail • Max ${cap.formatted}`,
      amountFormatted: `${cap.formatted} Cap`,
      counterpartyAddress: null,
      counterpartyHandle: null,
      counterpartyDomain: null,
      reference: coinType,
      summary: `[iwallet] ${title} (${cap.formatted}) — ${status}`,
      spokenBody: `Updated your ${cap.symbol} Passkey spending guardrail cap to ${cap.formatted}.`,
    };
  }

  if (policyUpd) {
    const cap = formatRawCoinAmount(policyUpd.data.budget_cap, '0x2::sui::SUI');
    const title = 'Updated SUI Spending Cap';
    return {
      protocol: 'iwallet',
      action: 'policy_updated',
      category: 'policy',
      direction: 'SELF',
      title,
      subtitle: `Passkey Guardrail • Max ${cap.formatted}`,
      amountFormatted: `${cap.formatted} Cap`,
      counterpartyAddress: null,
      counterpartyHandle: null,
      counterpartyDomain: null,
      reference: String(policyUpd.data.budget_cap || ''),
      summary: `[iwallet] ${title} (${cap.formatted}) — ${status}`,
      spokenBody: `Updated your SUI Passkey spending guardrail cap to ${cap.formatted}.`,
    };
  }

  if (created) {
    return {
      protocol: 'iwallet',
      action: 'create_identity',
      category: 'identity',
      direction: 'SELF',
      title: 'Created Agent iWallet Vault',
      subtitle: 'IIdentityV2 • Non-Custodial Passkey Owner',
      amountFormatted: 'Provisioned',
      counterpartyAddress: null,
      counterpartyHandle: null,
      counterpartyDomain: null,
      reference: String(created.data.id || ''),
      summary: `[iwallet] Created IIdentityV2 vault — ${status}`,
      spokenBody: 'Provisioned your non-custodial Agent iWallet zero-knowledge vault on Sui.',
    };
  }

  if (linked) {
    const protocol = String(linked.data.protocol || 'iwallet');
    const action = String(linked.data.action || 'linked_tx');
    const reference = String(linked.data.reference || '');
    const isSuins =
      protocol.toLowerCase().includes('suins') ||
      action.toLowerCase().includes('suins') ||
      reference.toLowerCase().endsWith('.sui');
    const category: HistoryRowCategory = isSuins
      ? 'identity'
      : protocol.toLowerCase() === 'memcoin'
        ? 'launchpad'
        : 'other';
    const prettyAction = action.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    const title = isSuins && reference
      ? `${prettyAction} (${reference})`
      : `${prettyAction}`;
    const subtitle = reference && !title.includes(reference)
      ? `${protocol} • ${reference}`
      : `${protocol} linked activity`;
    return {
      protocol,
      action,
      category,
      direction: 'SELF',
      title,
      subtitle,
      amountFormatted: isSuins ? 'SuiNS' : null,
      counterpartyAddress: null,
      counterpartyHandle: null,
      counterpartyDomain: isSuins && reference.endsWith('.sui') ? reference : null,
      reference,
      summary: `[${protocol}] ${action}${reference ? ` (${reference})` : ''} — ${status}`,
      spokenBody: isSuins && reference
        ? `Completed ${prettyAction.toLowerCase()} for ${reference}.`
        : `Completed ${prettyAction.toLowerCase()} on ${protocol}.`,
    };
  }

  // Check vault balance changes directly (e.g., incoming SUI/USDC transfers from Slush or another @username)
  const positiveVaultChange = vaultChanges.find((c) => !c.amount.startsWith('-'));
  if (positiveVaultChange) {
    const amt = formatRawCoinAmount(positiveVaultChange.amount, positiveVaultChange.coinType);
    const senderCandidate =
      externalChanges.find((c) => c.amount.startsWith('-'))?.owner || sender || null;
    const senderProfile = lookupDirectoryProfile(senderCandidate, directoryByAddress);
    const senderLabel = senderProfile?.handle || (senderCandidate ? shortAddrDisplay(senderCandidate) : '');
    const title = senderLabel
      ? `Received ${amt.formatted} ← ${senderLabel}`
      : `Received ${amt.formatted}`;
    const subtitle = senderProfile
      ? `Incoming Transfer • ${senderProfile.domain}`
      : `Incoming Transfer${senderCandidate ? ` • ${shortAddrDisplay(senderCandidate)}` : ''}`;
    return {
      protocol: 'external_transfer',
      action: 'transfer_to_vault',
      category: 'receive',
      direction: 'IN',
      title,
      subtitle,
      amountFormatted: `+${amt.formatted}`,
      counterpartyAddress: senderCandidate,
      counterpartyHandle: senderProfile?.handle || null,
      counterpartyDomain: senderProfile?.domain || null,
      reference: positiveVaultChange.coinType,
      summary: `[external_transfer] ${title} — ${status}`,
      spokenBody: `Received ${amt.formatted} into your iWallet from ${buildSpokenCounterpartyLabel(senderProfile, 'sender')}.`,
    };
  }

  const negativeVaultChange = vaultChanges.find((c) => c.amount.startsWith('-'));
  if (negativeVaultChange) {
    const amt = formatRawCoinAmount(negativeVaultChange.amount, negativeVaultChange.coinType);
    const cleanOut = amt.formatted.replace(/^-/, '');
    const recipCandidate =
      externalChanges.find((c) => !c.amount.startsWith('-'))?.owner || null;
    const recipProfile = lookupDirectoryProfile(recipCandidate, directoryByAddress);
    const recipLabel = recipProfile?.handle || (recipCandidate ? shortAddrDisplay(recipCandidate) : '');
    const title = recipLabel
      ? `Sent ${cleanOut} → ${recipLabel}`
      : `Vault Outflow (${cleanOut})`;
    return {
      protocol: 'iwallet',
      action: 'vault_outflow',
      category: 'send',
      direction: 'OUT',
      title,
      subtitle: recipProfile ? `Transfer • ${recipProfile.domain}` : 'On-Chain Vault Transfer',
      amountFormatted: `-${cleanOut}`,
      counterpartyAddress: recipCandidate,
      counterpartyHandle: recipProfile?.handle || null,
      counterpartyDomain: recipProfile?.domain || null,
      reference: negativeVaultChange.coinType,
      summary: `[iwallet] ${title} — ${status}`,
      spokenBody: `Transferred ${cleanOut} to ${buildSpokenCounterpartyLabel(recipProfile, 'recipient')}.`,
    };
  }

  const meaningfulCall = moveCalls.find((c) => c.module !== 'coin');
  if (meaningfulCall) {
    const modLower = meaningfulCall.module.toLowerCase();
    const fnLower = meaningfulCall.function.toLowerCase();
    const isLaunchpad =
      modLower.includes('tunnel') ||
      modLower.includes('graduation') ||
      modLower.includes('agent_policy');
    const isSuins = modLower.includes('suins') || modLower.includes('subdomain');
    const protocol = isLaunchpad
      ? 'memcoin'
      : isSuins
        ? 'suins'
        : modLower.includes('prototype')
          ? 'iwallet'
          : meaningfulCall.module;
    const category: HistoryRowCategory = isLaunchpad
      ? 'launchpad'
      : fnLower.includes('policy')
        ? 'policy'
        : isSuins || fnLower.includes('identity')
          ? 'identity'
          : fnLower.includes('receive') || fnLower.includes('deposit')
            ? 'receive'
            : fnLower.includes('withdraw')
              ? 'send'
              : 'other';
    const prettyFn = meaningfulCall.function
      .replace(/_v\d+$/i, '')
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
    return {
      protocol,
      action: meaningfulCall.function,
      category,
      direction: 'SELF',
      title: prettyFn,
      subtitle: `${meaningfulCall.module}::${meaningfulCall.function}`,
      amountFormatted: null,
      counterpartyAddress: null,
      counterpartyHandle: null,
      counterpartyDomain: null,
      reference: `${meaningfulCall.module}::${meaningfulCall.function}`,
      summary: `[${protocol}] ${meaningfulCall.module}::${meaningfulCall.function} — ${status}`,
      spokenBody: `Executed ${prettyFn.toLowerCase()} on ${protocol}.`,
    };
  }

  const firstChange = balanceChanges[0];
  if (firstChange) {
    const amt = formatRawCoinAmount(firstChange.amount, firstChange.coinType, { signed: true });
    return {
      protocol: 'external_transfer',
      action: 'transfer_to_vault',
      category: amt.isNegative ? 'send' : 'receive',
      direction: amt.isNegative ? 'OUT' : 'IN',
      title: `Transfer (${amt.formatted})`,
      subtitle: 'Sui Balance Update',
      amountFormatted: amt.formatted,
      counterpartyAddress: firstChange.owner || null,
      counterpartyHandle: firstChange.ownerHandle,
      counterpartyDomain: firstChange.ownerDomain,
      reference: firstChange.coinType,
      summary: `[external_transfer] Transfer (${amt.formatted}) — ${status}`,
      spokenBody: `Recorded transfer of ${amt.formatted.replace(/^[+-]/, '')}.`,
    };
  }

  return {
    protocol: 'sui',
    action: 'transaction',
    category: 'other',
    direction: 'INFO',
    title: 'Sui On-Chain Transaction',
    subtitle: 'Programmable Transaction',
    amountFormatted: null,
    counterpartyAddress: null,
    counterpartyHandle: null,
    counterpartyDomain: null,
    reference: '',
    summary: `[sui] Transaction — ${status}`,
    spokenBody: 'Executed a Sui on-chain transaction.',
  };
}

/**
 * Pure normalization & enrichment helper exported for deterministic unit testing and GraphQL assembly.
 */
export function normalizeHistoryNodes(params: {
  identityId: string;
  nodes: any[];
  directoryByAddress?: ReadonlyMap<string, HistoryDirectoryProfile>;
  protocol?: string;
  action?: string;
  rowOffset?: number;
}): OnChainHistoryEntry[] {
  const cleanId = params.identityId.trim();
  const byDigest = new Map<string, any>();
  for (const node of params.nodes) {
    const digest = String(node?.digest || '').trim();
    if (digest && !byDigest.has(digest)) {
      byDigest.set(digest, node);
    }
  }

  const sortedRaw = Array.from(byDigest.values()).sort((a, b) => {
    const ca =
      a?.effects?.checkpoint?.sequenceNumber != null
        ? Number(a.effects.checkpoint.sequenceNumber)
        : null;
    const cb =
      b?.effects?.checkpoint?.sequenceNumber != null
        ? Number(b.effects.checkpoint.sequenceNumber)
        : null;
    if (ca !== null && cb !== null && Number.isFinite(ca) && Number.isFinite(cb) && ca !== cb) {
      return cb - ca;
    }
    const ta = a?.effects?.timestamp ? Date.parse(String(a.effects.timestamp)) : 0;
    const tb = b?.effects?.timestamp ? Date.parse(String(b.effects.timestamp)) : 0;
    return tb - ta;
  });

  const mapped = sortedRaw.map((node) => {
    const digest = String(node?.digest || '');
    const status = String(node?.effects?.status || 'UNKNOWN');
    const timestamp = node?.effects?.timestamp ? String(node.effects.timestamp) : null;
    const checkpointNum =
      node?.effects?.checkpoint?.sequenceNumber != null
        ? Number(node.effects.checkpoint.sequenceNumber)
        : null;
    const sender = node?.sender?.address ? String(node.sender.address) : null;
    const senderProfile = lookupDirectoryProfile(sender, params.directoryByAddress);
    const events = parseEvents(node);
    const moveCalls = parseMoveCalls(node);
    const balanceChanges = parseBalanceChanges(node, params.directoryByAddress);
    const enriched = classifyAndEnrichHistoryEntry({
      identityId: cleanId,
      sender,
      events,
      moveCalls,
      balanceChanges,
      status,
      directoryByAddress: params.directoryByAddress,
    });

    return {
      digest,
      suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${digest}`,
      timestamp,
      checkpoint: checkpointNum !== null && Number.isFinite(checkpointNum) ? checkpointNum : null,
      status,
      sender,
      senderHandle: senderProfile?.handle || null,
      protocol: enriched.protocol,
      action: enriched.action,
      category: enriched.category,
      direction: enriched.direction,
      title: enriched.title,
      subtitle: enriched.subtitle,
      amountFormatted: enriched.amountFormatted,
      counterpartyAddress: enriched.counterpartyAddress,
      counterpartyHandle: enriched.counterpartyHandle,
      counterpartyDomain: enriched.counterpartyDomain,
      spokenBody: enriched.spokenBody,
      reference: enriched.reference,
      summary: enriched.summary,
      moveCalls,
      events,
      balanceChanges,
    };
  });

  const protocolFilter = params.protocol?.trim().toLowerCase();
  const actionFilter = params.action?.trim().toLowerCase();
  const includeInternalStaging = Boolean(actionFilter && actionFilter.includes('stage'));
  const filtered = mapped.filter((entry) => {
    // Hide pure internal vault auto-staging housekeeping txs (`vault::receive_coin` / `receive_coin_v2` /
    // `receive_funds` / `receive_funds_v2`) so users never see duplicate or leftover-change "Deposited into Vault" rows.
    if (!includeInternalStaging && entry.action === 'stage_received_assets') {
      const onlyInternalStageCalls =
        entry.moveCalls.length > 0 &&
        entry.moveCalls.every(
          (c) =>
            c.function === 'receive_coin' ||
            c.function === 'receive_coin_v2' ||
            c.function === 'receive_funds' ||
            c.function === 'receive_funds_v2'
        );
      if (onlyInternalStageCalls) return false;
    }
    if (protocolFilter && entry.protocol.toLowerCase() !== protocolFilter) return false;
    if (
      actionFilter &&
      !entry.action.toLowerCase().includes(actionFilter) &&
      !entry.title.toLowerCase().includes(actionFilter)
    ) {
      return false;
    }
    return true;
  });

  const baseOffset = Math.max(0, Number(params.rowOffset || 0));
  return filtered.map((entry, idx) => {
    const rowNumber = baseOffset + idx + 1;
    const when = formatSpokenTimestamp(entry.timestamp);
    const statusLabel = entry.status === 'SUCCESS' ? 'Confirmed' : entry.status;
    const spokenDetail = `Row ${rowNumber}${when ? `, ${statusLabel.toLowerCase()} on ${when}` : ` (${statusLabel.toLowerCase()})`}: ${entry.spokenBody}`;
    const { spokenBody: _omit, ...rest } = entry;
    return {
      rowNumber,
      ...rest,
      spokenDetail,
    };
  });
}

async function fetchPaginatedTransactions(
  query: string,
  identityId: string,
  targetLimit: number,
  fetchAll: boolean,
  initialCursor?: string | null
): Promise<{ nodes: any[]; hasMore: boolean; nextCursor: string | null }> {
  if (initialCursor === '__END__') {
    return { nodes: [], hasMore: false, nextCursor: '__END__' };
  }
  const collected: any[] = [];
  let cursor: string | null = initialCursor || null;
  let hasMore = false;

  while (collected.length < targetLimit) {
    const pageSize = Math.min(GRAPHQL_PAGE_SIZE, targetLimit - collected.length);
    const res = await fetch(SUI_TESTNET_GRAPHQL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query,
        variables: { id: identityId, first: pageSize, before: cursor },
      }),
    });

    if (!res.ok) {
      throw new Error(`Sui GraphQL request failed (${res.status} ${res.statusText})`);
    }

    const payload = (await res.json()) as {
      data?: {
        transactions?: {
          pageInfo?: { hasPreviousPage?: boolean; startCursor?: string | null };
          nodes?: any[];
        };
      };
      errors?: Array<{ message?: string }>;
    };
    if (payload.errors?.length) {
      throw new Error(
        `Sui GraphQL query error: ${payload.errors.map((e) => e.message).filter(Boolean).join('; ')}`
      );
    }

    const txConn = payload.data?.transactions;
    const pageNodes = Array.isArray(txConn?.nodes) ? txConn.nodes : [];
    collected.push(...pageNodes.slice().reverse());

    hasMore = Boolean(txConn?.pageInfo?.hasPreviousPage);
    cursor = txConn?.pageInfo?.startCursor || null;

    if (!hasMore || !cursor || pageNodes.length === 0) break;
    if (!fetchAll && collected.length >= targetLimit) break;
  }

  return {
    nodes: collected,
    hasMore,
    nextCursor: hasMore && cursor ? cursor : '__END__',
  };
}

async function loadDirectoryMapSafe(): Promise<Map<string, HistoryDirectoryProfile>> {
  const map = new Map<string, HistoryDirectoryProfile>();
  try {
    const { listOnChainPlatformUsers } = await import('../suins_match.js');
    const users = await listOnChainPlatformUsers();
    for (const u of users) {
      if (u.identityId) {
        map.set(u.identityId.trim().toLowerCase(), {
          address: u.identityId.trim().toLowerCase(),
          handle: u.handle,
          domain: u.domain,
          callName: u.callName,
        });
      }
    }
  } catch {
    // Non-fatal if platform directory is warming up or offline in unit tests
  }
  return map;
}

/**
 * Queries Sui Testnet GraphQL (`affectedObject` + `affectedAddress`) to retrieve every on-chain
 * transaction touching an `IIdentityV2` object, enriching amounts and `@username` handles for
 * scrollable UI rows and voice detail inspection.
 */
export async function fetchIWalletOnChainHistory(params: {
  identityId: string;
  limit?: number;
  fetchAll?: boolean;
  protocol?: string;
  action?: string;
  objCursor?: string | null;
  addrCursor?: string | null;
  rowOffset?: number;
  directoryByAddress?: ReadonlyMap<string, HistoryDirectoryProfile>;
}): Promise<OnChainHistoryResponse> {
  const cleanId = (params.identityId || '').trim();
  if (!/^0x[0-9a-fA-F]{16,}$/.test(cleanId)) {
    throw new Error(`Invalid IIdentityV2 object ID for on-chain history: "${params.identityId}"`);
  }

  const fetchAll = params.fetchAll !== undefined ? Boolean(params.fetchAll) : true;
  const targetLimit = fetchAll
    ? MAX_FETCH_ALL_TXS
    : Math.max(1, Math.min(250, Number(params.limit || 50)));

  const [objRes, addrRes, directoryMap] = await Promise.all([
    fetchPaginatedTransactions(
      ONCHAIN_HISTORY_OBJECT_QUERY,
      cleanId,
      targetLimit,
      fetchAll,
      params.objCursor
    ),
    fetchPaginatedTransactions(
      ONCHAIN_HISTORY_ADDRESS_QUERY,
      cleanId,
      targetLimit,
      fetchAll,
      params.addrCursor
    ).catch(() => ({ nodes: [], hasMore: false, nextCursor: '__END__' })),
    params.directoryByAddress
      ? Promise.resolve(params.directoryByAddress)
      : loadDirectoryMapSafe(),
  ]);

  const normalized = normalizeHistoryNodes({
    identityId: cleanId,
    nodes: [...objRes.nodes, ...addrRes.nodes],
    directoryByAddress: directoryMap,
    protocol: params.protocol,
    action: params.action,
    rowOffset: params.rowOffset,
  });

  const truncated = fetchAll ? normalized : normalized.slice(0, targetLimit);
  const hasMoreOnChain =
    objRes.hasMore || addrRes.hasMore || normalized.length > truncated.length;

  const subjectProfile = lookupDirectoryProfile(cleanId, directoryMap);

  return {
    identityId: cleanId,
    subjectHandle: subjectProfile?.handle || null,
    subjectSuinsName: subjectProfile?.domain || null,
    totalFetched: new Set(
      [...objRes.nodes, ...addrRes.nodes].map((n) => String(n?.digest || '').trim()).filter(Boolean)
    ).size,
    returnedCount: truncated.length,
    hasMoreOnChain,
    nextCursor:
      objRes.hasMore || addrRes.hasMore
        ? {
            objCursor: objRes.nextCursor,
            addrCursor: addrRes.nextCursor,
          }
        : null,
    transactions: truncated,
  };
}
