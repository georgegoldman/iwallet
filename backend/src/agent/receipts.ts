import { SUI_EXPLORER_BASE_URL } from '../utils/constants.js';

export interface ToolExecutionStep {
  tool: string;
  args: Record<string, unknown>;
  result: string;
}

export interface NftPreviewItem {
  id: string;
  name: string;
  imageUrl: string;
  edition?: number;
  suiscanUrl?: string;
  priceSui?: number | null;
}

export interface ExecutionReceipt {
  type:
    | 'LAUNCH'
    | 'BUY'
    | 'SELL'
    | 'SWAP'
    | 'LIMIT_ORDER'
    | 'CANCEL_ORDER'
    | 'CLOSE'
    | 'GRADUATE'
    | 'POLICY'
    | 'VALIDATION'
    | 'TRANSFER'
    | 'RECEIVE'
    | 'NFT'
    | 'OTHER';
  title: string;
  subtitle: string;
  status: 'CONFIRMED' | 'FAILED';
  timestamp: string;
  summarySteps: string[];
  metrics: Array<{ label: string; value: string }>;
  transactions: Array<{ label: string; digest: string; suiscanUrl: string }>;
  objects: Array<{ label: string; id: string; suiscanUrl?: string }>;
  previewImageUrls?: string[];
  previewItems?: NftPreviewItem[];
}

/**
 * Truncates standalone long 0x... hex addresses (e.g. 66-char Sui object/account IDs)
 * in chat prose to `0x6592…c12e` while leaving URLs (`/object/0x...`) intact.
 */
export function truncateHexAddressesInText(text: string): string {
  return text
    .replace(
      /(?<![/a-zA-Z0-9])0x([a-fA-F0-9]{4})[a-fA-F0-9]{8,}([a-fA-F0-9]{4})(?:::\w+::(\w+))?/g,
      (_full, prefix: string, suffix: string, tokenSym?: string) =>
        tokenSym ? `${tokenSym} (0x${prefix}…${suffix})` : `0x${prefix}…${suffix}`
    );
}

/**
 * Strips long 0x... addresses, truncated 0x1234…abcd tokens, base58 digests, and URLs
 * so voice/TTS never reads out gibberish hashes.
 */
export function sanitizeForSpeech(text: string): string {
  return text
    .replace(
      /^(?:EXCEEDS_POLICY_BUDGET|POLICY_EXPIRED|INSUFFICIENT_IWALLET_BALANCE|SPLIT_BAG_BALANCE|VALIDATION_ERROR|SUBDOMAIN_NOT_FOUND|EXTERNAL_SUINS_NOT_FOUND|INVALID_RECIPIENT_ADDRESS|RECIPIENT_REQUIRED):\s*/i,
      ''
    )
    .replace(/\[([^\]\n]+)\]\(https?:\/\/[^\s)]+\)/gi, '$1')
    .replace(/https?:\/\/(?:suiscan\.xyz|suivision\.xyz)\S*/gi, 'on Suiscan')
    .replace(/https?:\/\/explorer\.solana\.com\S*/gi, 'on Solana Explorer')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(
      /\b(?:your\s+)?(?:iwallet|vault|deposit)\s+address\s+is\s*:?\s*0x[a-fA-F0-9]{4}(?:[a-fA-F0-9]{4,}|…[a-fA-F0-9]{4})\.?/gi,
      ''
    )
    .replace(/0x[a-fA-F0-9]{4}…[a-fA-F0-9]{4}/g, '')
    .replace(/0x[a-fA-F0-9]{8,}(?:::\w+::\w+)?/g, '')
    .replace(/\b[1-9A-HJ-NP-Za-km-z]{42,45}\b/g, '')
    .replace(/\b(?:[A-Z]-){2,}[A-Z]\b/g, (match) => match.split('-').join(', '))
    .replace(/[*_`#[\]()]/g, '')
    .replace(/:\s*\./g, '.')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Automatically builds a structured, human-readable On-Chain Execution Receipt from a tool step
 */
export function buildReceiptFromStep(step: ToolExecutionStep): ExecutionReceipt | null {
  let parsed: Record<string, any> | null = null;
  try {
    parsed = JSON.parse(step.result);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;

  const now = new Date().toISOString();
  const args = step.args || {};

  if (
    (step.tool === 'vtu_buy_airtime' ||
      step.tool === 'vtu_buy_data' ||
      step.tool === 'vtu_pay_utility_bill') &&
    parsed.ok === true &&
    parsed.order
  ) {
    const o = parsed.order as Record<string, any>;
    const amtNgn = Number(o.amountNgn || 0);
    const feeNgn = Number(o.platformFeeNgn || 0);
    const totalNgn = Number(o.totalNgn || amtNgn);
    const eqUsd = Number(o.equivalentUsd || 0);
    const cat = String(o.category || 'bill').toUpperCase();
    const prov = String(o.provider || 'Bill Pay');
    const beneficiary = String(o.beneficiary || '');
    const tokenStr = o.token ? String(o.token) : null;
    const pins: Array<{ pin: string; serial?: string }> = Array.isArray(o.pins) ? o.pins : [];

    return {
      type: 'TRANSFER',
      title: `${prov} ${cat === 'AIRTIME' ? 'Airtime' : cat === 'DATA' ? 'Data' : cat === 'ELECTRICITY' ? 'Electricity' : cat === 'CABLE' ? 'Cable TV' : cat === 'BETTING' ? 'Betting' : 'ePIN'} — ₦${amtNgn.toLocaleString('en-NG')}`,
      subtitle: `${o.customerName ? `${String(o.customerName)} · ` : ''}${beneficiary}${o.planName ? ` · ${String(o.planName)}` : ''}`,
      status: String(o.status || '').toLowerCase() === 'failed' ? 'FAILED' : 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        String(o.message || `${prov} bill payment completed.`),
        ...(tokenStr ? [`Prepaid Electricity Token: ${tokenStr}${o.units ? ` (${o.units} units)` : ''}`] : []),
        ...(pins.length > 0 ? [`Issued ePIN(s): ${pins.map((p) => p.pin).join(', ')}`] : []),
      ],
      metrics: [
        { label: 'Service', value: `${prov} ${cat}` },
        { label: 'Beneficiary', value: beneficiary },
        ...(o.customerName ? [{ label: 'Verified Customer', value: String(o.customerName) }] : []),
        ...(o.planName ? [{ label: 'Plan / Bouquet', value: String(o.planName) }] : []),
        { label: 'Bill Amount', value: `₦${amtNgn.toLocaleString('en-NG')}` },
        ...(feeNgn > 0
          ? [
              {
                label: `iWallet Fee (${Number(o.platformFeePct || 0)}%)`,
                value: `₦${feeNgn.toLocaleString('en-NG')}`,
              },
            ]
          : []),
        { label: 'Total (USD Eq.)', value: `₦${totalNgn.toLocaleString('en-NG')} (≈ $${eqUsd.toFixed(2)})` },
        ...(tokenStr ? [{ label: 'Electricity Token', value: tokenStr }] : []),
        ...(o.units ? [{ label: 'Units', value: String(o.units) }] : []),
        ...(pins.length > 0 ? [{ label: 'ePIN(s)', value: pins.map((p) => p.pin).join(', ') }] : []),
        { label: 'Status', value: String(o.status || 'completed').toUpperCase() },
      ],
      transactions: [],
      objects: o.orderId ? [{ label: 'Payment Reference', id: String(o.orderId) }] : [],
    };
  }

  if (step.tool === 'place_polymarket_bet' && parsed.ok === true && parsed.polymarketBet) {
    const bet = parsed.polymarketBet as Record<string, any>;
    return {
      type: 'BUY',
      title: `Bet Placed · ${String(bet.outcome || 'YES')} @ ${Number(bet.priceCents || 50)}¢`,
      subtitle: `${String(bet.question || 'Live Market')} · Paid from ${String(bet.fundingChain || 'sui').toUpperCase()} Vault`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Gross stake $${Number(bet.grossStakeUsd || 0).toFixed(2)} paid from your ${String(bet.fundingChain || 'sui').toUpperCase()} vault (${String(bet.fundingAsset || 'USDC')}).`,
        `iWallet fee (${Number(bet.platformFeePct || 0)}% = $${Number(bet.platformFeeUsd || 0).toFixed(2)}) collected; $${Number(bet.netStakeUsd || 0).toFixed(2)} net stake placed (~${Number(bet.estimatedShares || 0).toFixed(2)} shares, max payout $${Number(bet.maxPayoutUsd || 0).toFixed(2)}).`,
      ],
      metrics: [
        { label: 'Venue', value: 'Polymarket' },
        { label: 'Category', value: String(bet.category || 'Live Bet') },
        { label: 'Side', value: `${String(bet.outcome || 'YES')} @ ${Number(bet.priceCents || 50)}¢ (${Number(bet.payoutMultiplier || 2)}x)` },
        { label: 'Total Stake', value: `$${Number(bet.grossStakeUsd || 0).toFixed(2)}` },
        {
          label: `iWallet Fee (${Number(bet.platformFeePct || 0)}%)`,
          value: `$${Number(bet.platformFeeUsd || 0).toFixed(2)}`,
        },
        { label: 'Net Stake', value: `$${Number(bet.netStakeUsd || 0).toFixed(2)}` },
        { label: 'Est. Shares', value: `${Number(bet.estimatedShares || 0).toFixed(2)} shares` },
        { label: 'Max Payout', value: `$${Number(bet.maxPayoutUsd || 0).toFixed(2)}` },
      ],
      transactions: [],
      objects: bet.betId ? [{ label: 'Bet Ticket ID', id: String(bet.betId) }] : [],
    };
  }

  if (step.tool === 'naira_onramp_create' && parsed.ok === true && parsed.accountNumber) {
    const amtNgn = Number(parsed.amountNgn || 0);
    const amtCrypto = Number(parsed.amountCrypto || 0);
    const sym = String(parsed.receiveSymbol || 'USDC');
    const chain = String(parsed.destinationChain || 'sui').toUpperCase();
    const bankName = String(parsed.bankName || 'Partner Bank');
    const acctNo = String(parsed.accountNumber || '');
    const acctName = String(parsed.accountName || 'Linq Onramp Payment');
    const expIso = String(parsed.expiresAt || '');
    const expLabel =
      expIso && Number.isFinite(Date.parse(expIso))
        ? `${new Date(expIso).toLocaleTimeString('en-NG', {
            hour: 'numeric',
            minute: '2-digit',
            timeZone: 'Africa/Lagos',
          })} WAT`
        : 'Limited window';
    const progFee = parsed.platformFee as
      | { ratePct?: number; tierId?: string; feeNgn?: number }
      | null
      | undefined;
    const bankRailFeeNgn = Number(parsed.bankRailFeeNgn || 0);

    const recipientLabel = parsed.recipientHandle ? String(parsed.recipientHandle) : null;
    return {
      type: recipientLabel ? 'TRANSFER' : 'RECEIVE',
      title: recipientLabel
        ? `₦ Naira Payment to ${recipientLabel} — ₦${amtNgn.toLocaleString('en-NG', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}`
        : `₦ Naira Bank Transfer — ₦${amtNgn.toLocaleString('en-NG', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}`,
      subtitle: `${bankName} · ${acctNo} → ${amtCrypto} ${sym} (${chain}${recipientLabel ? ` · ${recipientLabel}` : ''})`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Transfer exactly ₦${amtNgn.toLocaleString('en-NG', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })} to ${bankName} (${acctNo}, ${acctName}).`,
        recipientLabel
          ? `Delivers ${amtCrypto} ${sym} directly into ${recipientLabel}'s ${chain} vault once bank transfer confirms.`
          : `Delivers ${amtCrypto} ${sym} directly into your ${chain} vault once bank transfer confirms.`,
      ],
      metrics: [
        ...(recipientLabel ? [{ label: 'Recipient', value: recipientLabel }] : []),
        {
          label: 'Transfer Exact Amount',
          value: `₦${amtNgn.toLocaleString('en-NG', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}`,
        },
        { label: 'Bank Name', value: bankName },
        { label: 'Virtual Account (NUBAN)', value: acctNo },
        { label: 'Account Name', value: acctName },
        { label: 'Delivers', value: `${amtCrypto} ${sym} (${chain})` },
        { label: 'Expires', value: expLabel },
        ...(parsed.rateNgn
          ? [{ label: 'Rate', value: `₦${Number(parsed.rateNgn).toLocaleString('en-NG')}` }]
          : []),
        ...(bankRailFeeNgn > 0
          ? [
              {
                label: 'Bank Rail Fee',
                value: `₦${bankRailFeeNgn.toLocaleString('en-NG', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}`,
              },
            ]
          : []),
        ...(progFee && Number(progFee.feeNgn || 0) > 0
          ? [
              {
                label: `iWallet Fee (${progFee.ratePct}% · ${progFee.tierId || 'retail'})`,
                value: `₦${Number(progFee.feeNgn).toLocaleString('en-NG', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}`,
              },
            ]
          : []),
      ],
      transactions: [],
      objects: parsed.orderId
        ? [{ label: 'Linq Order ID', id: String(parsed.orderId) }]
        : [],
    };
  }

  if (step.tool === 'naira_offramp_create' && parsed.ok === true && parsed.walletAddress) {
    const amtNgn = Number(parsed.amountNGN || 0);
    const amtCrypto = Number(parsed.amountStableCoin || 0);
    const sym = String(parsed.symbol || (parsed.coin === 'xlm' ? 'XLM' : 'USDC'));
    const chain = String(parsed.chain || 'sui').toUpperCase();
    const bankName = String(parsed.bankName || 'Nigerian Bank');
    const bankAcct = String(parsed.bankAccount || '');
    const acctName = String(parsed.accountName || '');
    const depositAddr = String(parsed.walletAddress || '');
    const progFee = parsed.platformFee as
      | { ratePct?: number; tierId?: string; feeNgn?: number }
      | null
      | undefined;

    const autoFundingMode = String(parsed.autoFundingMode || '');
    const fundingLabel =
      autoFundingMode === 'near_intents_aggregate'
        ? 'Auto-Aggregating Sui + Stellar (NEAR Intents)'
        : autoFundingMode === 'sui_zk_proof'
          ? 'Auto-Pulled from Sui Vault (0 Gas ZK)'
          : autoFundingMode === 'stellar_zk_proof'
            ? 'Auto-Pulled from Stellar Vault (0 Gas ZK)'
            : autoFundingMode === 'passkey_direct_send'
              ? 'Passkey Vault Release Ready'
              : autoFundingMode === 'sent_on_chain'
                ? 'Sent On-Chain from Vault'
                : `${chain} Vault`;

    const summaryStep1 =
      autoFundingMode === 'near_intents_aggregate'
        ? `Aggregating your Sui & Stellar balances via NEAR Intents to deliver ${amtCrypto} ${sym} automatically.`
        : autoFundingMode === 'sui_zk_proof' ||
            autoFundingMode === 'stellar_zk_proof' ||
            autoFundingMode === 'sent_on_chain'
          ? `Automatically pulling ${amtCrypto} ${sym} from your ${chain} vault to Linq — no manual transfer required.`
          : autoFundingMode === 'passkey_direct_send'
            ? `Tap "Authorize with Passkey" on screen to release ${amtCrypto} ${sym} from your ${chain} vault.`
            : `Funding ${amtCrypto} ${sym} on ${chain} to ${depositAddr}.`;

    return {
      type: 'TRANSFER',
      title: `₦ Naira Bank Cash Out — ₦${amtNgn.toLocaleString('en-NG', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`,
      subtitle: `${amtCrypto} ${sym} (${chain}) → ${bankName} · ${bankAcct}`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        summaryStep1,
        `Linq pays ₦${amtNgn.toLocaleString('en-NG', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })} directly to ${bankName} (${bankAcct}${acctName ? `, ${acctName}` : ''}).`,
      ],
      metrics: [
        {
          label: 'Bank Payout Amount',
          value: `₦${amtNgn.toLocaleString('en-NG', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}`,
        },
        { label: 'Bank Name', value: bankName },
        { label: 'NUBAN Account', value: bankAcct },
        ...(acctName ? [{ label: 'Account Name', value: acctName }] : []),
        { label: 'Vault Funding', value: `${amtCrypto} ${sym} · ${fundingLabel}` },
        { label: 'Linq Deposit Address', value: depositAddr },
        ...(parsed.rate
          ? [{ label: 'Locked Rate', value: `₦${Number(parsed.rate).toLocaleString('en-NG')}/${sym}` }]
          : []),
        ...(progFee && Number(progFee.feeNgn || 0) > 0
          ? [
              {
                label: `iWallet Fee (${progFee.ratePct}% · ${progFee.tierId || 'retail'})`,
                value: `₦${Number(progFee.feeNgn).toLocaleString('en-NG', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}`,
              },
            ]
          : []),
      ],
      transactions: [],
      objects: parsed.orderId
        ? [{ label: 'Linq Offramp Order ID', id: String(parsed.orderId) }]
        : [],
    };
  }

  if (
    step.tool === 'stellar_get_zk_vault' &&
    typeof parsed.vaultContractId === 'string' &&
    parsed.vaultContractId.trim()
  ) {
    const v = (parsed.vault && typeof parsed.vault === 'object' ? parsed.vault : {}) as Record<string, any>;
    const balXlm =
      typeof v.nativeBalanceXlm === 'number' ? `${v.nativeBalanceXlm.toFixed(4)} XLM` : '0.0000 XLM';
    const balUsd =
      typeof v.nativeValueUsd === 'number'
        ? `$${v.nativeValueUsd.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
        : '—';
    const netLabel = parsed.network === 'mainnet' ? 'Mainnet' : 'Testnet';
    return {
      type: 'POLICY',
      title: `Stellar Soroban BN254 Groth16 ZK Vault (${netLabel})`,
      subtitle: `Native Protocol 25+ BN254 Verifier • ${v.paused ? 'PAUSED' : parsed.exists ? 'ACTIVE' : 'NOT DEPLOYED'} • ${v.txCount ?? 0} ZK Proofs Verified`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Isolated Vault Balance: ${balXlm} (${balUsd} via CoinGecko API)`,
        `On-Chain Limits: ${v.maxTxXlm ?? '—'} XLM/tx • ${v.remainingDailyXlm ?? '—'} / ${v.dailyCapXlm ?? '—'} XLM daily cap remaining`,
      ],
      metrics: [
        { label: 'Vault XLM', value: balXlm },
        { label: 'USD Value', value: balUsd },
        { label: 'Per-Tx Cap', value: `${v.maxTxXlm ?? '—'} XLM` },
        { label: 'ZK Proofs', value: String(v.txCount ?? 0) },
      ],
      transactions: [],
      objects: [
        ...(parsed.vaultContractId && parsed.explorerVaultUrl
          ? [
              {
                label: 'Stellar ZK Vault Contract',
                id: String(parsed.vaultContractId),
                suiscanUrl: String(parsed.explorerVaultUrl),
              },
            ]
          : []),
      ],
    };
  }

  if (
    step.tool === 'stellar_testnet_faucet' &&
    parsed.ok &&
    typeof parsed.txHash === 'string' &&
    parsed.txHash.trim()
  ) {
    return {
      type: 'TRANSFER',
      title: `Stellar Testnet Vault Funded (+${parsed.amountXlm ?? 25} XLM)`,
      subtitle: 'Friendbot-Funded Relayer -> Isolated Soroban ZK Vault',
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Funded +${parsed.amountXlm ?? 25} Testnet XLM directly into ${String(parsed.vaultContractId || '').slice(0, 8)}…`,
      ],
      metrics: [
        { label: 'Amount', value: `${parsed.amountXlm ?? 25} XLM` },
        { label: 'Network', value: 'Stellar Testnet' },
      ],
      transactions: [
        {
          label: 'Stellar Testnet Faucet Tx',
          digest: String(parsed.txHash),
          suiscanUrl: String(parsed.explorerUrl || ''),
        },
      ],
      objects: [],
    };
  }

  if (step.tool === 'execute_bulk_transfer' && parsed.digest) {
    const items: Array<Record<string, any>> = Array.isArray(parsed.items) ? parsed.items : [];
    const recipientCount = Number(parsed.recipientCount || items.length || 1);
    const totalFormatted = String(parsed.totalFormatted || 'Bulk Payout');
    const trustedCount = Number(parsed.trustedCount || 0);
    const cmdCount =
      typeof parsed.ptbCommandCount === 'number' && parsed.ptbCommandCount > 0
        ? parsed.ptbCommandCount
        : null;
    const maxCmds =
      typeof parsed.ptbMaxCommands === 'number' && parsed.ptbMaxCommands > 0
        ? parsed.ptbMaxCommands
        : 1024;
    return {
      type: 'TRANSFER',
      title: `Bulk Payout Receipt — ${totalFormatted} → ${recipientCount} Recipient${recipientCount === 1 ? '' : 's'}`,
      subtitle: `1 Atomic Sui PTB • Gas-Station Sponsored • Groth16 ZK Verified`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps:
        items.length > 0
          ? [
              ...items.slice(0, 25).map((item, idx) => {
                const label = item.recipientDomain || item.recipientDisplay || item.shortAddress || 'recipient';
                const trustTag = item.isTrustedAllowlisted ? ' • Trusted Allowlist' : '';
                const noteTag = item.note ? ` (${item.note})` : '';
                return `${idx + 1}. ${item.amountFormatted || `${item.amount} ${item.asset}`} → ${label}${noteTag}${trustTag}`;
              }),
              ...(items.length > 25
                ? [`…and ${items.length - 25} additional recipients settled in the same atomic PTB`]
                : []),
            ]
          : Array.isArray(parsed.legsSummary)
            ? parsed.legsSummary.map((s: unknown) => String(s))
            : [`Settled ${recipientCount} transfers atomically in 1 Sui PTB`],
      metrics: [
        { label: 'Recipients', value: String(recipientCount) },
        { label: 'Total Paid', value: totalFormatted },
        ...(trustedCount > 0
          ? [{ label: 'Trusted Cap-Exempt', value: `${trustedCount}/${recipientCount} ✓` }]
          : []),
        ...(cmdCount ? [{ label: 'PTB Commands', value: `${cmdCount} / ${maxCmds.toLocaleString()}` }] : []),
        { label: 'Settlement', value: '1 Atomic Sui PTB ✓' },
      ],
      transactions: [
        {
          label: 'Atomic Bulk Payout Tx',
          digest: String(parsed.digest),
          suiscanUrl:
            typeof parsed.suiscanUrl === 'string'
              ? parsed.suiscanUrl
              : `${SUI_EXPLORER_BASE_URL}/tx/${parsed.digest}`,
        },
      ],
      objects: items.slice(0, 12).map((item) => ({
        label: `${item.recipientDomain || item.recipientDisplay || item.shortAddress} (${item.amountFormatted || item.asset})`,
        id: String(item.recipientAddress || ''),
        suiscanUrl: item.recipientAddress
          ? `${SUI_EXPLORER_BASE_URL}/account/${item.recipientAddress}`
          : undefined,
      })),
    };
  }

  if ((step.tool === 'atomic_ptb_bundle' || step.tool === 'execute_atomic_ptb') && parsed.digest) {
    const legsSummary: string[] = Array.isArray(parsed.legsSummary)
      ? parsed.legsSummary.map((s: unknown) => String(s))
      : Array.isArray(args.legsSummary)
        ? args.legsSummary.map((s: unknown) => String(s))
        : [];
    const rawLegs: Array<Record<string, any>> = Array.isArray(parsed.legs)
      ? parsed.legs
      : Array.isArray(args.legs)
        ? (args.legs as Array<Record<string, any>>)
        : [];
    const allTransferLegs =
      rawLegs.length > 0 && rawLegs.every((l) => l && l.kind === 'transfer');
    const isBulkTransfer = Boolean(parsed.isBulk || args.isBulkTransfer || (allTransferLegs && rawLegs.length >= 2));
    const legCount = legsSummary.length || rawLegs.length || 1;
    const cmdCount =
      typeof parsed.ptbCommandCount === 'number' && parsed.ptbCommandCount > 0
        ? parsed.ptbCommandCount
        : null;
    const maxCmds =
      typeof parsed.ptbMaxCommands === 'number' && parsed.ptbMaxCommands > 0
        ? parsed.ptbMaxCommands
        : 1024;
    return {
      type: isBulkTransfer ? 'TRANSFER' : 'SWAP',
      title: isBulkTransfer
        ? `Bulk Payout Receipt (${legCount} Recipients${cmdCount ? ` · ${cmdCount} Move Calls` : ''})`
        : `Atomic Sui PTB (${legCount} ${legCount === 1 ? 'Action' : 'Actions'}${cmdCount ? ` · ${cmdCount} Move Calls` : ''})`,
      subtitle:
        typeof parsed.summary === 'string' && parsed.summary.trim()
          ? parsed.summary
          : isBulkTransfer
            ? `Settled ${legCount} transfers atomically in 1 Sui PTB`
            : `Executed ${legCount} actions atomically in 1 Sui PTB`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps:
        legsSummary.length > 0
          ? legsSummary
          : [`Executed ${legCount} actions atomically via Groth16 ZK proofs in 1 Sui PTB`],
      metrics: [
        { label: isBulkTransfer ? 'Recipients' : 'Atomic Legs', value: String(legCount) },
        ...(cmdCount ? [{ label: 'PTB Commands', value: `${cmdCount} / ${maxCmds.toLocaleString()}` }] : []),
        { label: 'Settlement', value: '1 Atomic Sui PTB ✓' },
        ...(parsed.dryRunChecked ? [{ label: 'Pre-flight', value: 'Dry-run verified ✓' }] : []),
      ],
      transactions: [
        {
          label: isBulkTransfer ? 'Atomic Bulk Payout Tx' : 'Atomic Sui PTB',
          digest: String(parsed.digest),
          suiscanUrl:
            typeof parsed.suiscanUrl === 'string'
              ? parsed.suiscanUrl
              : `${SUI_EXPLORER_BASE_URL}/tx/${parsed.digest}`,
        },
      ],
      objects: isBulkTransfer
        ? rawLegs
            .filter((l) => typeof l.recipientAddress === 'string' && l.recipientAddress.startsWith('0x'))
            .slice(0, 12)
            .map((l) => ({
              label: String(l.recipientSuinsName || `${String(l.recipientAddress).slice(0, 6)}…${String(l.recipientAddress).slice(-4)}`),
              id: String(l.recipientAddress),
              suiscanUrl: `${SUI_EXPLORER_BASE_URL}/account/${l.recipientAddress}`,
            }))
        : [],
    };
  }

  if (step.tool === 'launch_and_tunnel' && (parsed.publishDigest || parsed.tunnelDigest)) {
    const symbol = String(
      args.tokenSymbol || (parsed.coinType ? String(parsed.coinType).split('::').pop() : 'TOKEN')
    ).toUpperCase();
    const name = String(args.tokenName || `${symbol} Token`);
    const seedSui = Number(args.fundingAmountSui || 0.1);
    return {
      type: 'LAUNCH',
      title: `Token Launch & Bonding Curve Receipt — $${symbol}`,
      subtitle: `${name} deployed & live on Sui Testnet`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Compiled dynamic Move coin module ($${symbol}) & verified OTW bytecode`,
        `Published coin on Sui Testnet & burned UpgradeCap to 0x0 (un-ruggable)`,
        `Atomically validated ${seedSui} SUI spend against on-chain AgentPolicy Seal`,
        `Opened BondingCurveTunnel (x·y=k) & permanently locked TreasuryCap`,
        `Saved Tunnel ID, CoinType & initial reserve telemetry to SQLite`,
      ],
      metrics: [
        { label: 'Token', value: `$${symbol} (${name})` },
        { label: 'Initial Seed', value: `${seedSui} SUI` },
        { label: 'Curve Supply', value: '1,000,000' },
        { label: 'Guardrail', value: 'Seal Verified ✓' },
      ],
      transactions: [
        ...(parsed.publishDigest
          ? [
              {
                label: 'Publish Coin Tx',
                digest: String(parsed.publishDigest),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${parsed.publishDigest}`,
              },
            ]
          : []),
        ...(parsed.tunnelDigest
          ? [
              {
                label: 'Open Tunnel Tx',
                digest: String(parsed.tunnelDigest),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${parsed.tunnelDigest}`,
              },
            ]
          : []),
      ],
      objects: [
        ...(parsed.tunnelObjectId
          ? [
              {
                label: 'BondingCurveTunnel ID',
                id: String(parsed.tunnelObjectId),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${parsed.tunnelObjectId}`,
              },
            ]
          : []),
        ...(parsed.coinType
          ? [
              {
                label: 'Coin Type',
                id: String(parsed.coinType),
              },
            ]
          : []),
        ...(parsed.treasuryCapId
          ? [
              {
                label: 'TreasuryCap (Locked)',
                id: String(parsed.treasuryCapId),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${parsed.treasuryCapId}`,
              },
            ]
          : []),
        ...(parsed.policyObjectId
          ? [
              {
                label: 'AgentPolicy Seal',
                id: String(parsed.policyObjectId),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${parsed.policyObjectId}`,
              },
            ]
          : []),
      ],
    };
  }

  if (step.tool === 'buy_from_curve' && parsed.digest) {
    const symbol = String(
      args.tokenSymbol || (parsed.coinType ? String(parsed.coinType).split('::').pop() : 'TOKEN')
    ).toUpperCase();
    const suiSpent = (
      Number(parsed.suiSpentMist || args.suiAmountMist || 50_000_000) / 1_000_000_000
    ).toFixed(4);
    return {
      type: 'BUY',
      title: `Bonding Curve Buy Receipt — $${symbol}`,
      subtitle: `Constant-product (x·y=k) swap executed on Sui Testnet`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Validated ${suiSpent} SUI spend against on-chain AgentPolicy Seal`,
        `Executed buy_from_curve on BondingCurveTunnel`,
        `Transferred bought $${symbol} Coin object to wallet & indexed trade in SQLite`,
      ],
      metrics: [
        { label: 'Action', value: `BUY $${symbol}` },
        { label: 'SUI Spent', value: `${suiSpent} SUI` },
        { label: 'Pricing', value: 'x · y = k Curve' },
      ],
      transactions: [
        {
          label: 'Curve Buy Tx',
          digest: String(parsed.digest),
          suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${parsed.digest}`,
        },
      ],
      objects: [
        ...(parsed.tunnelObjectId
          ? [
              {
                label: 'BondingCurveTunnel ID',
                id: String(parsed.tunnelObjectId),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${parsed.tunnelObjectId}`,
              },
            ]
          : []),
        ...(parsed.boughtTokenCoinId
          ? [
              {
                label: `Bought $${symbol} Coin ID`,
                id: String(parsed.boughtTokenCoinId),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${parsed.boughtTokenCoinId}`,
              },
            ]
          : []),
      ],
    };
  }

  if (step.tool === 'sell_to_curve' && parsed.digest) {
    const symbol = String(
      args.tokenSymbol || (parsed.coinType ? String(parsed.coinType).split('::').pop() : 'TOKEN')
    ).toUpperCase();
    return {
      type: 'SELL',
      title: `Bonding Curve Sell Receipt — $${symbol}`,
      subtitle: `Tokens sold back to BondingCurveTunnel for SUI`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Returned $${symbol} Coin object into BondingCurveTunnel reserves`,
        `Calculated SUI payout via constant-product curve (x·y=k)`,
        `Transferred SUI payout to wallet & updated SQLite telemetry`,
      ],
      metrics: [
        { label: 'Action', value: `SELL $${symbol}` },
        { label: 'Settlement', value: 'Instant SUI Payout' },
      ],
      transactions: [
        {
          label: 'Curve Sell Tx',
          digest: String(parsed.digest),
          suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${parsed.digest}`,
        },
      ],
      objects: [
        ...(parsed.tunnelObjectId
          ? [
              {
                label: 'BondingCurveTunnel ID',
                id: String(parsed.tunnelObjectId),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${parsed.tunnelObjectId}`,
              },
            ]
          : []),
      ],
    };
  }

  if (
    (step.tool === 'execute_spot_swap' ||
      step.tool === 'spot_aggregator_swap' ||
      step.tool === 'swap_on_cetus' ||
      step.tool === 'swap_on_aftermath' ||
      step.tool === 'swap_on_7k' ||
      step.tool === 'swap_on_bluefin') &&
    parsed.digest
  ) {
    const net =
      parsed.network === 'mainnet' ||
      String(process.env.SUI_NETWORK || 'testnet').trim().toLowerCase() === 'mainnet'
        ? 'mainnet'
        : 'testnet';
    const fromAsset = String(parsed.fromAsset || args.fromAsset || 'SUI').toUpperCase();
    const toAsset = String(parsed.toAsset || args.toAsset || 'USDC').toUpperCase();
    const inputAmt = parsed.inputAmount ?? args.amount ?? '';
    const estOut = parsed.estimatedOutput ?? '';
    const protocolKey = String(parsed.executedProtocol || parsed.quotedBestProtocol || 'cetus_aggregator');
    const protocolNameMap: Record<string, string> = {
      cetus_aggregator: 'Cetus Aggregator',
      aftermath_router: 'Aftermath Router',
      sevenk_aggregator: '7K Aggregator',
      bluefin_spot: 'Bluefin Spot',
      deepbook_v3: 'DeepBook V3',
      blended: 'Blended Multi-Venue Split',
      flowx: 'FlowX',
    };
    const venueLabel = protocolNameMap[protocolKey] || protocolKey;
    const isBlended =
      protocolKey === 'blended' && Array.isArray(parsed.blendedLegs) && parsed.blendedLegs.length > 0;
    const blendedSplitText = isBlended
      ? parsed.blendedLegs
          .map(
            (l: any) =>
              `${l.weightPct}% ${protocolNameMap[String(l.protocol)] || String(l.protocol)}`
          )
          .join(' + ')
      : null;
    const subProtocolsText =
      Array.isArray(parsed.subProtocols) && parsed.subProtocols.length > 0
        ? parsed.subProtocols.join(', ')
        : null;
    const improvementBps =
      typeof parsed.blendedImprovementBps === 'number' && parsed.blendedImprovementBps > 0
        ? `+${parsed.blendedImprovementBps} bps vs single venue`
        : null;
    const suiscanUrl =
      typeof parsed.suiscanUrl === 'string' && parsed.suiscanUrl.startsWith('http')
        ? parsed.suiscanUrl
        : `https://suiscan.xyz/${net}/tx/${parsed.digest}`;

    return {
      type: 'SWAP',
      title: `${venueLabel} Swap Receipt — ${fromAsset} → ${toAsset}`,
      subtitle: isBlended
        ? `Atomic single-PTB blended split settled back into IIdentityV2`
        : `Atomic ZK-verified spot swap settled back into IIdentityV2`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Pulled ${inputAmt} ${fromAsset} from Agent iWallet via BN254 Groth16 ZK Proof`,
        blendedSplitText
          ? `Executed atomic blended split (${blendedSplitText})${improvementBps ? ` — ${improvementBps}` : ''}`
          : `Executed spot swap via ${venueLabel}${subProtocolsText ? ` (${subProtocolsText})` : ''}`,
        `Settled proceeds (${estOut ? `~${estOut} ${toAsset}` : toAsset}) directly back into IIdentityV2`,
      ],
      metrics: [
        { label: 'Pair', value: `${fromAsset} → ${toAsset}` },
        { label: 'Venue', value: blendedSplitText || venueLabel },
        ...(estOut ? [{ label: 'Est. Output', value: `~${estOut} ${toAsset}` }] : []),
        ...(typeof parsed.priceImpactBps === 'number' && parsed.priceImpactBps > 0
          ? [{ label: 'Price Impact', value: `${(parsed.priceImpactBps / 100).toFixed(2)}%` }]
          : []),
        ...(typeof parsed.venuesCompared === 'number' && parsed.venuesCompared > 1
          ? [{ label: 'Venues Raced', value: `${parsed.venuesCompared}` }]
          : []),
        ...(improvementBps ? [{ label: 'Blended Gain', value: improvementBps }] : []),
      ],
      transactions: [
        {
          label: isBlended ? 'Blended Spot Swap Tx' : `${venueLabel} Swap Tx`,
          digest: String(parsed.digest),
          suiscanUrl,
        },
      ],
      objects: [
        ...(parsed.identityId
          ? [
              {
                label: 'Vault on Suiscan',
                id: String(parsed.identityId),
                suiscanUrl: `https://suiscan.xyz/${net}/account/${parsed.identityId}`,
              },
            ]
          : []),
      ],
    };
  }

  if (
    (step.tool === 'swap_on_deepbook' ||
      step.tool === 'deepbook_swap' ||
      (step.tool === 'swap_coin' && parsed.poolKey)) &&
    parsed.digest
  ) {
    const fromAsset = String(parsed.fromAsset || args.fromAsset || 'SUI').toUpperCase();
    const toAsset = String(parsed.toAsset || args.toAsset || 'DBUSDC').toUpperCase();
    const inputAmt = parsed.inputAmount ?? args.amount ?? '';
    const estOut = parsed.estimatedOutput ?? '';
    const poolKey = String(parsed.poolKey || `${fromAsset}_${toAsset}`);
    return {
      type: 'SWAP',
      title: `DeepBook V3 Swap Receipt — ${fromAsset} → ${toAsset}`,
      subtitle: `Atomic ZK-verified CLOB execution settled back into IIdentityV2`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Pulled ${inputAmt} ${fromAsset} from Agent iWallet via BN254 Groth16 ZK Proof`,
        `Executed ${parsed.executionMode || 'DeepBook V3'} swap on pool ${poolKey}`,
        `Settled proceeds (${estOut ? `~${estOut} ${toAsset}` : toAsset}) directly back into IIdentityV2`,
      ],
      metrics: [
        { label: 'Pair', value: `${fromAsset} → ${toAsset}` },
        { label: 'Pool', value: poolKey },
        ...(estOut ? [{ label: 'Est. Output', value: `~${estOut} ${toAsset}` }] : []),
        ...(parsed.executionMode
          ? [{ label: 'Route', value: String(parsed.executionMode) }]
          : []),
      ],
      transactions: [
        {
          label: 'DeepBook Swap Tx',
          digest: String(parsed.digest),
          suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${parsed.digest}`,
        },
      ],
      objects: [
        ...(parsed.identityId
          ? [
              {
                label: 'Vault on Suiscan',
                id: String(parsed.identityId),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/account/${parsed.identityId}`,
              },
            ]
          : []),
        ...(parsed.poolAddress
          ? [
              {
                label: `DeepBook Pool (${poolKey})`,
                id: String(parsed.poolAddress),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${parsed.poolAddress}`,
              },
            ]
          : []),
        ...(parsed.balanceManagerId
          ? [
              {
                label: 'Vault BalanceManager ID',
                id: String(parsed.balanceManagerId),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${parsed.balanceManagerId}`,
              },
            ]
          : []),
      ],
    };
  }

  if (
    (step.tool === 'place_deepbook_limit_order' || step.tool === 'deepbook_limit_order') &&
    parsed.digest
  ) {
    const poolKey = String(parsed.poolKey || 'DEEPBOOK');
    const side = String(parsed.side || 'BUY').toUpperCase();
    return {
      type: 'LIMIT_ORDER',
      title: `DeepBook Limit Order — ${side} ${poolKey}`,
      subtitle: `${parsed.quantity ?? ''} units @ ${parsed.price ?? ''} via BalanceManager`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Funded BalanceManager collateral from IIdentityV2 via Groth16 ZK Proof`,
        `Placed ${side} ${parsed.orderType || 'NO_RESTRICTION'} limit order on ${poolKey}`,
      ],
      metrics: [
        { label: 'Pool', value: poolKey },
        { label: 'Side', value: side },
        { label: 'Price', value: String(parsed.price ?? '—') },
        { label: 'Quantity', value: String(parsed.quantity ?? '—') },
        ...(parsed.orderId ? [{ label: 'Order ID', value: String(parsed.orderId) }] : []),
      ],
      transactions: [
        {
          label: 'Limit Order Tx',
          digest: String(parsed.digest),
          suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${parsed.digest}`,
        },
      ],
      objects: [
        ...(parsed.balanceManagerId
          ? [
              {
                label: 'Vault BalanceManager ID',
                id: String(parsed.balanceManagerId),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${parsed.balanceManagerId}`,
              },
            ]
          : []),
      ],
    };
  }

  if (step.tool === 'cancel_deepbook_orders' && parsed.digest) {
    const poolKey = String(parsed.poolKey || 'DEEPBOOK');
    return {
      type: 'CANCEL_ORDER',
      title: `DeepBook Cancel Orders — ${poolKey}`,
      subtitle: `Canceled open order(s) and settled BalanceManager funds`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Canceled ${Array.isArray(parsed.canceledOrderIds) ? parsed.canceledOrderIds.length : 'all'} open order(s) in ${poolKey}`,
        ...(parsed.settledToVault
          ? ['Withdrew settled base & quote balances back into IIdentityV2']
          : []),
      ],
      metrics: [
        { label: 'Pool', value: poolKey },
        {
          label: 'Canceled',
          value: Array.isArray(parsed.canceledOrderIds)
            ? parsed.canceledOrderIds.join(', ')
            : 'ALL OPEN',
        },
      ],
      transactions: [
        {
          label: 'Cancel Orders Tx',
          digest: String(parsed.digest),
          suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${parsed.digest}`,
        },
      ],
      objects: [
        ...(parsed.balanceManagerId
          ? [
              {
                label: 'Vault BalanceManager ID',
                id: String(parsed.balanceManagerId),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${parsed.balanceManagerId}`,
              },
            ]
          : []),
      ],
    };
  }

  if (step.tool === 'withdraw_deepbook_manager' && parsed.digest) {
    return {
      type: 'RECEIVE',
      title: 'DeepBook BalanceManager Settlement',
      subtitle: 'Withdrew settled funds from BalanceManager back to Agent iWallet',
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        'Settled completed DeepBook V3 pool balances into BalanceManager',
        'Swept available Coin<T> balances directly back into IIdentityV2 staged_balances',
      ],
      metrics: [
        {
          label: 'Assets Swept',
          value: Array.isArray(parsed.withdrawnAssets)
            ? parsed.withdrawnAssets.join(', ')
            : 'ALL',
        },
      ],
      transactions: [
        {
          label: 'BalanceManager Withdraw Tx',
          digest: String(parsed.digest),
          suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${parsed.digest}`,
        },
      ],
      objects: [
        ...(parsed.balanceManagerId
          ? [
              {
                label: 'Vault BalanceManager ID',
                id: String(parsed.balanceManagerId),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${parsed.balanceManagerId}`,
              },
            ]
          : []),
      ],
    };
  }

  if (step.tool === 'close_tunnel' && (parsed.closeDigest || parsed.digest)) {
    const digest = String(parsed.closeDigest || parsed.digest);
    const symbol = String(
      args.tokenSymbol || (parsed.coinType ? String(parsed.coinType).split('::').pop() : 'TOKEN')
    ).toUpperCase();
    return {
      type: 'CLOSE',
      title: `Tunnel Settlement & Closure Receipt — $${symbol}`,
      subtitle: `State channel closed & storage rebate reclaimed`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Unpacked shared BondingCurveTunnel by value on-chain`,
        `Settled remaining SUI & $${symbol} token balances to wallet`,
        `Deleted tunnel object & reclaimed Sui storage rebate`,
      ],
      metrics: [
        { label: 'Token', value: `$${symbol}` },
        { label: 'Tunnel Status', value: 'CLOSED & SETTLED' },
      ],
      transactions: [
        {
          label: 'Close Tunnel Tx',
          digest,
          suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${digest}`,
        },
      ],
      objects: [
        ...(parsed.tunnelObjectId
          ? [
              {
                label: 'Closed Tunnel ID',
                id: String(parsed.tunnelObjectId),
              },
            ]
          : []),
      ],
    };
  }

  if (step.tool === 'create_risk_policy' && parsed.digest) {
    const capSui = (
      Number(parsed.maxExposureMist || args.maxExposureMist || 500_000_000) / 1_000_000_000
    ).toFixed(2);
    return {
      type: 'POLICY',
      title: `On-Chain Risk Policy (User Seal) Receipt`,
      subtitle: `Agent spending guardrail minted & shared on Sui Testnet`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Minted new AgentPolicy guardrail bound to agent Ed25519 public key`,
        `Capped maximum cumulative SUI exposure at ${capSui} SUI`,
        `Shared AgentPolicy object on-chain & synced Policy ID to SQLite`,
      ],
      metrics: [
        { label: 'Max Risk Cap', value: `${capSui} SUI` },
        { label: 'Enforcement', value: 'Move VM Atomic Abort' },
      ],
      transactions: [
        {
          label: 'Create Policy Tx',
          digest: String(parsed.digest),
          suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${parsed.digest}`,
        },
      ],
      objects: [
        ...(parsed.policyObjectId
          ? [
              {
                label: 'AgentPolicy Object ID',
                id: String(parsed.policyObjectId),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${parsed.policyObjectId}`,
              },
            ]
          : []),
      ],
    };
  }

  if (
    (step.tool === 'graduate_tunnel_to_vault' ||
      step.tool === 'initiate_graduation' ||
      step.tool === 'execute_graduation') &&
    parsed.digest
  ) {
    const symbol = String(
      args.tokenSymbol || (parsed.coinType ? String(parsed.coinType).split('::').pop() : 'TOKEN')
    ).toUpperCase();
    return {
      type: 'GRADUATE',
      title: `Cetus DEX Graduation Receipt — $${symbol}`,
      subtitle: `Bonding curve graduated to Cetus CLMM liquidity pool`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Unpacked graduated BondingCurveTunnel reserves`,
        `Spawned Cetus CLMM Pool & locked liquidity in GraduationVault`,
        `Updated SQLite graduation status`,
      ],
      metrics: [
        { label: 'Token', value: `$${symbol}` },
        { label: 'DEX Target', value: 'Cetus CLMM' },
      ],
      transactions: [
        {
          label: 'Graduation Tx',
          digest: String(parsed.digest),
          suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${parsed.digest}`,
        },
      ],
      objects: [
        ...(parsed.graduationVaultId
          ? [
              {
                label: 'GraduationVault ID',
                id: String(parsed.graduationVaultId),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${parsed.graduationVaultId}`,
              },
            ]
          : []),
        ...(parsed.cetusPoolId
          ? [
              {
                label: 'Cetus CLMM Pool ID',
                id: String(parsed.cetusPoolId),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${parsed.cetusPoolId}`,
              },
            ]
          : []),
      ],
    };
  }

  if ((step.tool === 'send_asset' || step.tool === 'transfer_coin') && parsed.digest) {
    const assetSym = String(parsed.assetSymbol || args.asset || 'SUI').toUpperCase();
    const amtFmt = String(parsed.amountFormatted || `${args.amount || ''} ${assetSym}`);
    const recip = String(parsed.recipientAddress || args.recipientAddress || '');
    const recipSuins = String(
      parsed.recipientSuinsName || args.recipientSuinsName || ''
    ).trim();
    const isPlatformDomain = Boolean(
      recipSuins && recipSuins.toLowerCase().endsWith('.iwallet.sui')
    );
    const isExternal =
      typeof parsed.isExternal === 'boolean'
        ? parsed.isExternal
        : Boolean(recipSuins ? !isPlatformDomain : true);
    const destTypeLabel = recipSuins
      ? isPlatformDomain
        ? 'On-Platform iWallet'
        : 'External SuiNS Wallet'
      : isExternal
        ? 'External Sui Wallet'
        : 'On-Platform iWallet';
    const recipLabel = recipSuins
      ? isPlatformDomain
        ? `@${recipSuins.split('.')[0]} (${recipSuins})`
        : recipSuins
      : '';
    const identityId = String(parsed.identityId || parsed.senderAddress || '');
    return {
      type: 'TRANSFER',
      title: `iWallet ZK-SNARK Transfer Receipt — ${amtFmt}`,
      subtitle: recipSuins
        ? `Groth16 Proof Verified (withdraw_with_proof_v2) → ${recipSuins} (${recip.slice(0, 8)}…${recip.slice(-4)})`
        : `Groth16 Proof Verified (withdraw_with_proof_v2) → ${recip.slice(0, 8)}…${recip.slice(-4)}`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Computed Poseidon identity witness & Keccak256 intent commitment (nonce #${parsed.nonceUsed ?? 0})`,
        `Generated 128-byte BN254 Groth16 Zero-Knowledge Proof over iwallet.wasm & iwallet_final.zkey`,
        `Verified ZK proof & active_policy allowlist on-chain via prototype::withdraw_with_proof_v2<${assetSym}>`,
        `Delivered ${amtFmt} from IIdentityV2 Vault to ${recipSuins || recip} (${destTypeLabel}) & logged transfer`,
      ],
      metrics: [
        { label: 'Direction', value: isExternal ? 'EXTERNAL SEND ↗' : 'ZK WITHDRAW ↗' },
        { label: 'Destination Type', value: destTypeLabel },
        { label: 'Asset', value: `$${assetSym}` },
        { label: 'Amount', value: amtFmt },
        ...(recipSuins
          ? [{ label: 'Recipient', value: recipSuins }]
          : recip
            ? [{ label: 'Recipient', value: `${recip.slice(0, 6)}…${recip.slice(-4)}` }]
            : []),
        { label: 'ZK Proof', value: 'BN254 Groth16 ✓' },
      ],
      transactions: [
        {
          label: 'iWallet ZK Withdraw Tx',
          digest: String(parsed.digest),
          suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${parsed.digest}`,
        },
      ],
      objects: [
        ...(identityId
          ? [
              {
                label: `iWallet IIdentityV2 Vault (${parsed.agent || parsed.agentName || 'iWallet'})`,
                id: identityId,
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${identityId}`,
              },
            ]
          : []),
        ...(recip
          ? [
              {
                label: recipLabel ? `Recipient Wallet (${recipLabel})` : 'Recipient Wallet',
                id: recip,
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/account/${recip}`,
              },
            ]
          : []),
        ...(parsed.identityHashHex
          ? [
              {
                label: 'Poseidon Identity Commitment (LE)',
                id: String(parsed.identityHashHex),
              },
            ]
          : []),
        ...(parsed.intentHashHex
          ? [
              {
                label: 'Intent Hash Commitment (LE)',
                id: String(parsed.intentHashHex),
              },
            ]
          : []),
      ],
    };
  }

  if (step.tool === 'stage_received_assets' && Array.isArray(parsed.stagedCoins)) {
    const stagedList = parsed.stagedCoins as Array<Record<string, any>>;
    const nonePending = parsed.status === 'no_pending_coins' || stagedList.length === 0;
    const txDigest = parsed.digest ? String(parsed.digest) : '';
    if (nonePending || !txDigest) {
      return null;
    }
    const moveCallLabel = parsed.action === 'receive_funds_v2' ? 'receive_funds_v2' : 'receive_coin_v2';
    return {
      type: 'RECEIVE',
      title: nonePending ? `iWallet Stage Check — Already Staged` : `iWallet Vault Stage Receipt`,
      subtitle: nonePending
        ? String(parsed.message || 'All vault balances are already staged in staged_balances')
        : `Claimed ${stagedList.length} incoming asset(s) into IIdentityV2 staged_balances`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: nonePending
        ? [
            `Scanned Transfer-to-Object coins & Sui Address Balances on IIdentityV2 Vault`,
            `No pending un-staged deposits found — assets are already ready in staged_balances`,
          ]
        : [
            `Scanned Transfer-to-Object Coin<T> objects & Sui Address Balances on IIdentityV2 Vault`,
            `Executed prototype::${moveCallLabel}<T> to stage incoming funds into staged_balances`,
            ...stagedList.map((c) => `Staged ${c.amountFormatted || `${c.balanceRaw} ${c.symbol || ''}`} ✓`),
          ],
      metrics: [
        { label: 'Assets Staged', value: `${stagedList.length}` },
        { label: 'Move Call', value: nonePending ? 'No Pending Coins' : `${moveCallLabel} ✓` },
      ],
      transactions: txDigest
        ? [
            {
              label: `Stage ${stagedList.map((c) => c.amountFormatted || c.symbol).join(', ')}`,
              digest: txDigest,
              suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${txDigest}`,
            },
          ]
        : [],
      objects: [
        ...(parsed.identityId
          ? [
              {
                label: 'iWallet IIdentityV2 Vault',
                id: String(parsed.identityId),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${parsed.identityId}`,
              },
            ]
          : []),
      ],
    };
  }

  // Balance / wallet asset lookups reply cleanly in conversational text without a bulky ReceiptCard
  if (step.tool === 'get_agent_wallet_assets') {
    return null;
  }

  if (step.tool === 'register_iwallet_suins' && parsed.identityId) {
    const suinsName = String(parsed.suinsName || '');
    const suinsSubname = String(parsed.suinsSubname || '');
    const identityId = String(parsed.identityId || parsed.iwalletAddress || '');
    return {
      type: 'RECEIVE',
      title: `iWallet SuiNS Connection Receipt — ${suinsName}`,
      subtitle: `${suinsName} → ${identityId}`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        `Registered & linked SuiNS domain "${suinsName}"${suinsSubname && suinsSubname !== suinsName ? ` and subname "${suinsSubname}"` : ''} on Sui Testnet`,
        `Bound SuiNS targetAddress directly to your iWallet IIdentityV2 shared object (${identityId})`,
        `You can now fund your iWallet simply by sending SUI, USDC, or any token to "${suinsName}"`,
      ],
      metrics: [
        { label: 'SuiNS Domain', value: suinsName },
        ...(suinsSubname && suinsSubname !== suinsName
          ? [{ label: 'SuiNS Subname', value: suinsSubname }]
          : []),
        { label: 'Target Vault', value: 'IIdentityV2 ✓' },
      ],
      transactions: parsed.digest
        ? [
            {
              label: 'SuiNS Register & Link Tx',
              digest: String(parsed.digest),
              suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${parsed.digest}`,
            },
          ]
        : [],
      objects: [
        {
          label: 'Connected SuiNS Domain (Fund iWallet via SuiNS)',
          id: suinsName,
          suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${identityId}`,
        },
        ...(suinsSubname && suinsSubname !== suinsName
          ? [
              {
                label: 'Connected SuiNS Subname',
                id: suinsSubname,
              },
            ]
          : []),
        {
          label: `Target iWallet IIdentityV2 Shared Object (${parsed.agentName})`,
          id: identityId,
          suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${identityId}`,
        },
        ...(parsed.nftId
          ? [
              {
                label: 'SuinsRegistration NFT Object ID',
                id: String(parsed.nftId),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${parsed.nftId}`,
              },
            ]
          : []),
      ],
    };
  }

  // Informational SuiNS lookups & ambient deposit prompts reply conversationally without a bulky ReceiptCard
  if (step.tool === 'resolve_suins_name' || step.tool === 'request_deposit_to_iwallet') {
    return null;
  }

  if (step.tool === 'create_agent_iwallet' && parsed.identityId) {
    const capSui = (Number(parsed.budgetCapMist || 500_000_000) / 1_000_000_000).toFixed(2);
    return {
      type: 'POLICY',
      title: `Unique Bot iWallet IIdentityV2 Receipt — ${parsed.suinsName || parsed.agentName}`,
      subtitle: `Dedicated Groth16 ZK Vault & SuiNS (${parsed.suinsName || parsed.agentName}) provisioned on Sui Testnet`,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        parsed.custodyMode === 'agent-seal'
          ? `Threshold-encrypted Poseidon spend credential via Mysten Seal (autonomous MCP proving)`
          : parsed.custodyMode === 'user-machine'
          ? `Poseidon spend secret generated on user machine; public identity_hash verified on-chain`
          : `Generated unique Poseidon witness w = Poseidon(zk_secret, salt) & identity_hash = Poseidon(w)`,
        parsed.custodyMode === 'agent-seal'
          ? `Passkey owner retains exclusive guardrail control (spending caps, allowlist, sweeps)`
          : parsed.custodyMode === 'user-machine'
          ? `Zero secrets or ciphertexts stored on backend server / DB`
          : `Encrypted bot credentials cleanly with user-local custody`,
        `Minted & shared dedicated IIdentityV2 vault via prototype::create_iidentity_for_owner_v2`,
        ...(parsed.suinsName
          ? [
              `Connected SuiNS domain "${parsed.suinsName}" pointing targetAddress → ${parsed.identityId}`,
            ]
          : []),
        `Attached ${capSui} SUI spending policy & allowlist on-chain`,
      ],
      metrics: [
        { label: 'Bot Account', value: String(parsed.agentName) },
        ...(parsed.suinsName ? [{ label: 'SuiNS Name', value: String(parsed.suinsName) }] : []),
        { label: 'Policy Cap', value: `${capSui} SUI` },
        { label: 'ZK Identity', value: 'Unique Poseidon ✓' },
      ],
      transactions: [
        ...(parsed.createDigest
          ? [
              {
                label: 'Create IIdentityV2 Tx',
                digest: String(parsed.createDigest),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${parsed.createDigest}`,
              },
            ]
          : []),
        ...(parsed.policyDigest
          ? [
              {
                label: 'Set Policy V2 Tx',
                digest: String(parsed.policyDigest),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${parsed.policyDigest}`,
              },
            ]
          : []),
        ...(parsed.suinsDigest
          ? [
              {
                label: 'Connect SuiNS Tx',
                digest: String(parsed.suinsDigest),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${parsed.suinsDigest}`,
              },
            ]
          : []),
      ],
      objects: [
        ...(parsed.suinsName
          ? [
              {
                label: 'Connected iWallet SuiNS Domain',
                id: String(parsed.suinsName),
              },
            ]
          : []),
        {
          label: `Bot IIdentityV2 Vault (${parsed.agentName})`,
          id: String(parsed.identityId),
          suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${parsed.identityId}`,
        },
        ...(parsed.identityHashHex
          ? [
              {
                label: 'Poseidon Identity Commitment (LE)',
                id: String(parsed.identityHashHex),
              },
            ]
          : []),
        ...(parsed.userAddress
          ? [
              {
                label: 'Owner User Wallet',
                id: String(parsed.userAddress),
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/account/${parsed.userAddress}`,
              },
            ]
          : []),
      ],
    };
  }

  if (
    (step.tool === 'launch_nft_collection' ||
      step.tool === 'mint_nft' ||
      step.tool === 'update_nft_collection' ||
      step.tool === 'reveal_nft_collection' ||
      step.tool === 'lock_or_place_nft_in_kiosk' ||
      step.tool === 'manipulate_nft' ||
      step.tool === 'execute_nft_action' ||
      step.tool === 'list_nft_in_kiosk' ||
      step.tool === 'delist_nft_from_kiosk' ||
      step.tool === 'purchase_kiosk_nft' ||
      step.tool === 'withdraw_kiosk_profits' ||
      step.tool === 'transfer_nft' ||
      step.tool === 'burn_nft') &&
    parsed.digest
  ) {
    const suiscanBase =
      String(process.env.SUI_NETWORK || 'testnet').trim().toLowerCase() === 'mainnet'
        ? 'https://suiscan.xyz/mainnet'
        : SUI_EXPLORER_BASE_URL;
    const digest = String(parsed.digest);
    const txUrl = String(parsed.suiscanUrl || `${suiscanBase}/tx/${digest}`);
    const nftObj =
      parsed.nft ||
      parsed.genesisNft ||
      (Array.isArray(parsed.nfts) ? parsed.nfts[0] : null);
    const collObj = parsed.collection || null;
    const nftId = String(parsed.nftId || nftObj?.nft_id || '');
    const collId = String(collObj?.collection_id || collObj?.collectionId || nftObj?.collection_id || '');
    const nftType = String(
      parsed.nftType || collObj?.nft_type || collObj?.nftType || nftObj?.nft_type || ''
    ).trim();
    const collectionSuiscanUrl = String(
      parsed.collectionSuiscanUrl ||
        collObj?.collectionSuiscanUrl ||
        (nftType ? `${suiscanBase}/collection/${encodeURIComponent(nftType)}` : '')
    ).trim();
    const kioskId = String(parsed.kioskId || parsed.buyerKioskId || nftObj?.kiosk_id || '');
    const nftName = String(nftObj?.name || args.name || args.nftRef || 'Sui NFT');
    const collName = String(collObj?.name || args.name || args.collectionRef || 'NFT Collection');

    const objects: Array<{ label: string; id: string; suiscanUrl?: string }> = [];
    if (collectionSuiscanUrl) {
      objects.push({
        label: 'NFT Collection (Suiscan)',
        id: nftType || collName,
        suiscanUrl: collectionSuiscanUrl,
      });
    }
    if (nftId) {
      objects.push({
        label: step.tool === 'launch_nft_collection' ? 'Genesis Edition #1 (Suiscan)' : 'NFT on Suiscan',
        id: nftId,
        suiscanUrl: `${suiscanBase}/object/${nftId}`,
      });
    }
    if (collId) {
      objects.push({
        label: 'Collection Registry Object',
        id: collId,
        suiscanUrl: `${suiscanBase}/object/${collId}`,
      });
    }
    if (kioskId) {
      objects.push({
        label: 'Sui Kiosk',
        id: kioskId,
        suiscanUrl: `${suiscanBase}/object/${kioskId}`,
      });
    }
    if (parsed.purchaseCapId) {
      objects.push({
        label: 'Exclusive PurchaseCap',
        id: String(parsed.purchaseCapId),
        suiscanUrl: `${suiscanBase}/object/${parsed.purchaseCapId}`,
      });
    }

    const netLabel =
      String(process.env.SUI_NETWORK || 'testnet').trim().toLowerCase() === 'mainnet'
        ? 'Sui Mainnet'
        : 'Sui Testnet';
    const receiptTitleMap: Record<string, { title: string; subtitle: string; type: ExecutionReceipt['type'] }> = {
      launch_nft_collection: {
        title: `NFT Collection Launched — ${collName}`,
        subtitle: parsed.genesisNft
          ? `Display V2 + Genesis Edition #1 minted on ${netLabel} (live on Suiscan Collections & New NFTs)`
          : `Display V2 + TransferPolicy Royalty active on ${netLabel}`,
        type: 'LAUNCH',
      },
      mint_nft: {
        title: `NFT Minted — ${nftName}${parsed.mintedCount > 1 ? ` (×${parsed.mintedCount})` : ''}`,
        subtitle: [
          parsed.mintedPhase?.name ? `${parsed.mintedPhase.name} Phase` : null,
          parsed.blindUnrevealed ? 'Mystery Unrevealed Edition' : null,
          `Minted on ${netLabel} (${String(parsed.custodyState || 'WALLET')})`,
        ]
          .filter(Boolean)
          .join(' · '),
        type: 'NFT',
      },
      update_nft_collection: {
        title: `Collection Updated — ${collName}`,
        subtitle: `Updated on-chain collection settings on ${netLabel}`,
        type: 'NFT',
      },
      reveal_nft_collection: {
        title: `Collection Revealed — ${String(parsed.collectionName || collName)}`,
        subtitle: `Unveiled ${Number(parsed.revealedCount ?? 0)} mystery edition${Number(parsed.revealedCount ?? 0) === 1 ? '' : 's'} on ${netLabel}`,
        type: 'NFT',
      },
      lock_or_place_nft_in_kiosk: {
        title: `Sui Kiosk Custody — ${nftName}`,
        subtitle: `Status: ${String(parsed.status || 'updated').toUpperCase()} in personal Sui Kiosk`,
        type: 'NFT',
      },
      manipulate_nft: {
        title: `NFT Manipulated — ${nftName}`,
        subtitle: parsed.inKiosk
          ? `Mutated in-place inside Sui Kiosk via kiosk::borrow_mut`
          : `Updated on-chain NFT metadata / traits`,
        type: 'NFT',
      },
      execute_nft_action: {
        title: `NFT Contract Action — ${String(parsed.action || args.action || 'action')}`,
        subtitle: `${nftName}: ${String(parsed.summary || 'Executed on-chain')}`,
        type: 'NFT',
      },
      list_nft_in_kiosk: {
        title: `NFT Listed in Kiosk — ${nftName}`,
        subtitle: parsed.exclusiveBuyer
          ? `Exclusive PurchaseCap offer for ${parsed.exclusiveBuyer} at ${parsed.priceSui} SUI`
          : `Live on platform Kiosk marketplace at ${parsed.priceSui} SUI`,
        type: 'NFT',
      },
      delist_nft_from_kiosk: {
        title: `NFT Delisted — ${nftName}`,
        subtitle: `Removed listing from personal Sui Kiosk`,
        type: 'NFT',
      },
      purchase_kiosk_nft: {
        title: `Kiosk NFT Purchased — ${nftName}`,
        subtitle: `Paid ${parsed.priceSui} SUI + ${parsed.royaltySui ?? 0} SUI creator royalty via Groth16 ZK`,
        type: 'BUY',
      },
      withdraw_kiosk_profits: {
        title: `Kiosk & Royalty Profits Withdrawn`,
        subtitle: `Deposited ${parsed.withdrawnSui} SUI directly into your IIdentityV2 vault`,
        type: 'RECEIVE',
      },
      transfer_nft: {
        title: `NFT Transferred — ${nftName}`,
        subtitle: `Sent to ${parsed.recipientLabel || parsed.recipientAddress}`,
        type: 'TRANSFER',
      },
      burn_nft: {
        title: `NFT Burned — ${nftName}`,
        subtitle: `Permanently destroyed on-chain & storage rebate reclaimed`,
        type: 'NFT',
      },
    };

    const meta = receiptTitleMap[step.tool] || {
      title: `NFT Kiosk Receipt — ${nftName}`,
      subtitle: 'Confirmed on Sui Testnet',
      type: 'NFT' as const,
    };

    const metrics: Array<{ label: string; value: string }> = [];
    if (collObj?.symbol) metrics.push({ label: 'Collection', value: `${collName} ($${collObj.symbol})` });
    if (parsed.custodyState || nftObj?.custody_state) {
      metrics.push({ label: 'Custody', value: String(parsed.custodyState || nftObj?.custody_state) });
    }
    if (parsed.priceSui !== undefined) metrics.push({ label: 'Price', value: `${parsed.priceSui} SUI` });
    if (parsed.royaltySui !== undefined && Number(parsed.royaltySui) > 0) {
      metrics.push({ label: 'Royalty', value: `${parsed.royaltySui} SUI` });
    }
    if (parsed.withdrawnSui !== undefined) {
      metrics.push({ label: 'Withdrawn', value: `${parsed.withdrawnSui} SUI` });
    }
    if (collObj?.royalty_bps !== undefined) {
      metrics.push({ label: 'Royalty Rate', value: `${(Number(collObj.royalty_bps) / 100).toFixed(2)}%` });
    }
    if (Array.isArray(parsed.changes) && parsed.changes.length > 0) {
      metrics.push({ label: 'Changes', value: `${parsed.changes.length} on-chain op(s)` });
    }
    if (parsed.vaultGasShareSui !== undefined && Number(parsed.vaultGasShareSui) > 0) {
      metrics.push({
        label: 'Network fee from your iWallet',
        value: `${Number(parsed.vaultGasShareSui).toFixed(3)} SUI`,
      });
      if (parsed.sponsoredGasSui !== undefined && Number(parsed.sponsoredGasSui) > 0) {
        metrics.push({
          label: 'Sponsored by iWallet',
          value: `${Number(parsed.sponsoredGasSui).toFixed(2)} SUI`,
        });
      }
    }

    const summarySteps: string[] =
      Array.isArray(parsed.changes) && parsed.changes.length > 0
        ? parsed.changes.map((c: unknown) => `On-chain: ${String(c)}`)
        : Array.isArray(parsed.sources) && parsed.sources.length > 0
          ? parsed.sources.map((s: unknown) => `Withdrew ${String(s)} -> IIdentityV2 vault`)
          : [meta.subtitle];

    const previewImageUrls: string[] = [];
    const previewItems: NftPreviewItem[] = [];
    const previewSourceList = Array.isArray(parsed.nfts)
      ? parsed.nfts
      : Array.isArray(parsed.revealedNfts)
        ? parsed.revealedNfts
        : [];
    if (previewSourceList.length > 0) {
      for (const item of previewSourceList) {
        const u = String(item?.image_url || item?.imageUrl || '').trim();
        if (u && /^https?:\/\//i.test(u)) {
          if (!previewImageUrls.includes(u)) previewImageUrls.push(u);
          const id = String(item?.nft_id || item?.nftId || '').trim();
          previewItems.push({
            id: id || `ed-${previewItems.length + 1}`,
            name: String(item?.name || nftName),
            imageUrl: u,
            ...(typeof item?.edition === 'number' ? { edition: item.edition } : {}),
            ...(id ? { suiscanUrl: `${suiscanBase}/object/${id}` } : {}),
          });
        }
      }
    }
    const singlePreview = String(
      nftObj?.image_url || nftObj?.imageUrl || collObj?.image_url || collObj?.imageUrl || ''
    ).trim();
    if (singlePreview && /^https?:\/\//i.test(singlePreview)) {
      if (!previewImageUrls.includes(singlePreview)) {
        previewImageUrls.push(singlePreview);
      }
      if (previewItems.length === 0) {
        const targetId = nftId || collId;
        previewItems.push({
          id: targetId || 'preview-1',
          name: nftObj?.name ? String(nftObj.name) : collName,
          imageUrl: singlePreview,
          ...(typeof nftObj?.edition === 'number' ? { edition: nftObj.edition } : {}),
          ...(targetId ? { suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${targetId}` } : {}),
        });
      }
    }

    return {
      type: meta.type,
      title: meta.title,
      subtitle: meta.subtitle,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps,
      metrics,
      transactions: [{ label: `${step.tool.replace(/_/g, ' ')} Tx`, digest, suiscanUrl: txUrl }],
      objects,
      ...(previewImageUrls.length > 0 ? { previewImageUrls: previewImageUrls.slice(0, 12) } : {}),
      ...(previewItems.length > 0 ? { previewItems: previewItems.slice(0, 12) } : {}),
    };
  }

  if (step.tool === 'manage_my_kiosk' || step.tool === 'browse_nft_marketplace') {
    const rawItems: any[] =
      step.tool === 'manage_my_kiosk'
        ? Array.isArray(parsed.nfts)
          ? parsed.nfts
          : []
        : Array.isArray(parsed.listings)
          ? parsed.listings
          : [];
    const previewItems: NftPreviewItem[] = [];
    const previewImageUrls: string[] = [];
    let latestDigest = '';
    for (const item of rawItems) {
      const u = String(item?.image_url || item?.imageUrl || '').trim();
      if (!u || !/^https?:\/\//i.test(u)) continue;
      if (!previewImageUrls.includes(u)) previewImageUrls.push(u);
      const id = String(item?.nft_id || item?.nftId || '').trim();
      if (!latestDigest && typeof item?.last_tx_digest === 'string' && item.last_tx_digest.trim()) {
        latestDigest = item.last_tx_digest.trim();
      }
      previewItems.push({
        id: id || `nft-${previewItems.length + 1}`,
        name: String(item?.name || 'Sui NFT'),
        imageUrl: u,
        ...(typeof item?.edition === 'number' ? { edition: item.edition } : {}),
        ...(id ? { suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${id}` } : {}),
        ...(typeof item?.listedPriceSui === 'number'
          ? { priceSui: item.listedPriceSui }
          : typeof item?.priceSui === 'number'
            ? { priceSui: item.priceSui }
            : {}),
      });
    }
    if (previewItems.length > 0) {
      const kioskId = String(parsed.kiosk?.kioskId || '').trim();
      return {
        type: 'NFT',
        title:
          step.tool === 'manage_my_kiosk'
            ? `Your NFT Gallery (${rawItems.length})`
            : `Marketplace Listings (${rawItems.length})`,
        subtitle:
          step.tool === 'manage_my_kiosk'
            ? `${rawItems.length} NFT${rawItems.length === 1 ? '' : 's'} in your collection`
            : 'Live listings on Sui Testnet',
        status: 'CONFIRMED',
        timestamp: now,
        summarySteps: [`Loaded ${rawItems.length} NFT${rawItems.length === 1 ? '' : 's'}`],
        metrics: [
          { label: 'Items', value: String(rawItems.length) },
          ...(typeof parsed.counts?.collections === 'number'
            ? [{ label: 'Collections', value: String(parsed.counts.collections) }]
            : []),
        ],
        transactions: latestDigest
          ? [
              {
                label: 'Latest Mint Tx',
                digest: latestDigest,
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${latestDigest}`,
              },
            ]
          : [],
        objects: kioskId
          ? [
              {
                label: 'Your Sui Kiosk',
                id: kioskId,
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${kioskId}`,
              },
            ]
          : [],
        previewImageUrls: previewImageUrls.slice(0, 12),
        previewItems: previewItems.slice(0, 12),
      };
    }
  }

  if (
    (step.tool === 'create_prediction_market' ||
      step.tool === 'buy_outcome_shares' ||
      step.tool === 'redeem_winnings') &&
    parsed.digest
  ) {
    const digest = String(parsed.digest);
    const txUrl = String(parsed.suiscanUrl || `${SUI_EXPLORER_BASE_URL}/tx/${digest}`);
    const title =
      step.tool === 'create_prediction_market'
        ? `Prediction Market Created`
        : step.tool === 'buy_outcome_shares'
          ? `Prediction Shares Bought — ${String(parsed.outcomeLabel || args.outcome || '')}`
          : `Prediction Winnings Redeemed`;
    const subtitle =
      step.tool === 'buy_outcome_shares'
        ? `Staked ${parsed.stakeSui} SUI on "${String(parsed.question || args.marketRef || 'Sui Market')}"`
        : String(parsed.market?.question || parsed.question || 'Settled on Sui Testnet');
    const objects: Array<{ label: string; id: string; suiscanUrl?: string }> = [];
    if (parsed.marketId || parsed.market?.marketId) {
      const mid = String(parsed.marketId || parsed.market.marketId);
      objects.push({ label: 'PredictionMarket', id: mid, suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${mid}` });
    }
    if (parsed.positionId || parsed.position?.position_id) {
      const pid = String(parsed.positionId || parsed.position.position_id);
      objects.push({ label: 'OutcomePosition', id: pid, suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${pid}` });
    }
    return {
      type:
        step.tool === 'create_prediction_market'
          ? 'LAUNCH'
          : step.tool === 'redeem_winnings'
            ? 'RECEIVE'
            : 'BUY',
      title,
      subtitle,
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [subtitle],
      metrics: [
        ...(parsed.stakeSui !== undefined ? [{ label: 'Stake', value: `${parsed.stakeSui} SUI` }] : []),
        ...(parsed.estimatedShares !== undefined
          ? [{ label: 'Shares', value: String(parsed.estimatedShares) }]
          : []),
      ],
      transactions: [{ label: `${step.tool.replace(/_/g, ' ')} Tx`, digest, suiscanUrl: txUrl }],
      objects,
    };
  }

  if (
    (step.tool === 'create_scheduled_obligation' || step.tool === 'manage_scheduled_obligation') &&
    parsed.ok === true
  ) {
    const ob = parsed.obligation as Record<string, any> | undefined;
    const action =
      step.tool === 'create_scheduled_obligation'
        ? 'scheduled'
        : String(parsed.action || 'updated');
    const title = String(ob?.title || parsed.title || 'Scheduled Payment');
    const amountStr =
      Number(ob?.totalAmount || 0) > 0 && ob?.asset ? `${ob.totalAmount} ${ob.asset}` : null;
    const recipientsList: string[] = Array.isArray(ob?.recipients)
      ? ob.recipients.map((r: any) => String(r?.target || '')).filter(Boolean)
      : [];
    const recipientStr =
      recipientsList.length === 1
        ? recipientsList[0]!
        : recipientsList.length > 1
          ? `${recipientsList.length} recipients (${recipientsList.slice(0, 3).join(', ')})`
          : ob?.kind === 'to_get'
            ? 'Self Reserve (To-Get)'
            : ob?.kind === 'reminder'
              ? 'Transaction Reminder'
              : null;
    const actionPromptStr =
      typeof ob?.actionPrompt === 'string' && ob.actionPrompt.trim() ? ob.actionPrompt.trim() : null;
    const triggerLabel =
      ob?.triggerType === 'on_incoming_funds'
        ? Number(ob?.totalAmount || 0) > 0 && ob?.executionMode === 'auto_draft'
          ? 'Auto-draft on incoming funds'
          : 'Remind on incoming funds'
        : ob?.cadence
          ? `${String(ob.cadence).charAt(0).toUpperCase()}${String(ob.cadence).slice(1)}`
          : 'Scheduled';
    const nextDueLabel =
      ob?.nextDueAt && Number.isFinite(Date.parse(String(ob.nextDueAt)))
        ? new Date(Date.parse(String(ob.nextDueAt))).toUTCString().replace(':00 GMT', ' UTC')
        : ob?.triggerType === 'on_incoming_funds'
          ? 'Triggers when funds land'
          : null;
    const actionTitleMap: Record<string, string> = {
      scheduled: ob?.kind === 'reminder' ? `Reminder Set — ${title}` : `Scheduled — ${title}`,
      paused: `Schedule Paused — ${title}`,
      resumed: `Schedule Resumed — ${title}`,
      updated: `Schedule Updated — ${title}`,
      drafted: `Funds Drafted — ${title}`,
      settled: `Completed — ${title}`,
      updated_expiry: `Expiry Updated — ${title}`,
      deleted: `Schedule Cancelled — ${title}`,
    };
    const subtitleParts = [
      amountStr,
      recipientStr ? (recipientsList.length > 0 ? `→ ${recipientStr}` : recipientStr) : null,
      triggerLabel,
    ].filter(Boolean);
    return {
      type: 'TRANSFER',
      title: actionTitleMap[action] || `Scheduled Payment — ${title}`,
      subtitle: subtitleParts.join(' · ') || 'Saved in Schedules & Reminders',
      status: 'CONFIRMED',
      timestamp: now,
      summarySteps: [
        String(
          parsed.summary ||
            (action === 'deleted'
              ? `Removed "${title}" from your scheduled payments & reminders.`
              : `Updated "${title}" (${ob?.status || action}) in Schedules & Reminders.`)
        ),
      ],
      metrics: [
        ...(amountStr ? [{ label: 'Amount', value: amountStr }] : []),
        ...(recipientsList.length > 0 && recipientStr ? [{ label: 'Recipient', value: recipientStr }] : []),
        ...(actionPromptStr ? [{ label: 'Transaction Action', value: actionPromptStr }] : []),
        { label: 'Cadence / Trigger', value: triggerLabel },
        ...(nextDueLabel ? [{ label: 'Reminder / Run Time', value: nextDueLabel }] : []),
        ...(ob?.expiresAt
          ? [{ label: 'Expires', value: String(ob.expiresAt).slice(0, 10) }]
          : []),
        ...(ob?.status
          ? [{ label: 'Status', value: String(ob.status).toUpperCase() }]
          : []),
      ],
      transactions: [],
      objects: [],
    };
  }

  // On-chain history & personal memory tools reply cleanly in conversational text without a ReceiptCard
  if (
    step.tool === 'get_iwallet_onchain_history' ||
    step.tool === 'remember_user_fact' ||
    step.tool === 'recall_agent_memory' ||
    step.tool === 'forget_user_memory'
  ) {
    return null;
  }

  return null;
}
