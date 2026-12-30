/**
 * Standard professional printable & downloadable receipt generator for iWallet payments
 * (₦ Naira Bank Transfers via Linq, Direct On-Chain Sui/Stellar/Solana/EVM/Cardano, and NEAR Intents).
 */

export interface ProfessionalReceiptData {
  receiptNumber: string;
  invoiceCode?: string | null;
  status: 'PAID' | 'CONFIRMING' | 'AWAITING PAYMENT' | 'COMPLETED' | 'SUCCESS' | string;
  title: string;
  settledAtIso: string;
  createdAtIso?: string | null;

  // Parties
  recipientHandle?: string | null;
  recipientDomain?: string | null;
  recipientAddress?: string | null;
  payerName?: string | null;
  payerBankName?: string | null;
  virtualAccountNumber?: string | null;
  virtualAccountName?: string | null;

  // Settlement & amounts
  settledAmount: number | string;
  settledAsset: string;
  settlementChain?: string | null;
  settlementNetwork?: string | null;
  paymentRailLabel: string;

  // Fiat / FX / Progressive fee breakdown (optional for direct crypto)
  fiatCurrency?: string | null;
  fiatTotalPaid?: number | null;
  fxRateNgn?: number | null;
  baseValueNgn?: number | null;
  bankRailFeeNgn?: number | null;
  iwalletFeeNgn?: number | null;
  iwalletFeeRatePct?: number | null;
  iwalletFeeTier?: string | null;

  // Verification & notes
  memo?: string | null;
  txHash?: string | null;
  explorerUrl?: string | null;
  receiptPageUrl?: string | null;
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatNgn(val: number): string {
  return `₦${val.toLocaleString('en-NG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatDatePair(iso?: string | null): { local: string; utc: string } {
  const ms = iso ? Date.parse(iso) : NaN;
  const d = Number.isFinite(ms) ? new Date(ms) : new Date();
  return {
    local: d.toLocaleString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
    utc: d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC',
  };
}

export function buildProfessionalReceiptHtml(data: ProfessionalReceiptData): string {
  const settledDates = formatDatePair(data.settledAtIso);
  const statusUpper = String(data.status || 'PAID').toUpperCase();
  const isSuccess =
    statusUpper === 'PAID' || statusUpper === 'COMPLETED' || statusUpper === 'SUCCESS';
  const badgeBg = isSuccess ? '#ecfdf3' : '#fff7ed';
  const badgeBorder = isSuccess ? '#abefc6' : '#fed7aa';
  const badgeColor = isSuccess ? '#067647' : '#b54708';

  const hasFiat =
    typeof data.fiatTotalPaid === 'number' &&
    Number.isFinite(data.fiatTotalPaid) &&
    data.fiatTotalPaid > 0;

  const baseNgn =
    typeof data.baseValueNgn === 'number' && Number.isFinite(data.baseValueNgn)
      ? data.baseValueNgn
      : hasFiat &&
          typeof data.fxRateNgn === 'number' &&
          Number.isFinite(data.fxRateNgn) &&
          Number(data.settledAmount) > 0
        ? Number((Number(data.settledAmount) * data.fxRateNgn).toFixed(2))
        : null;

  const iwalletFeeNgn =
    typeof data.iwalletFeeNgn === 'number' && Number.isFinite(data.iwalletFeeNgn)
      ? Math.max(0, data.iwalletFeeNgn)
      : 0;
  const bankRailFeeNgn =
    typeof data.bankRailFeeNgn === 'number' && Number.isFinite(data.bankRailFeeNgn)
      ? Math.max(0, data.bankRailFeeNgn)
      : hasFiat && baseNgn !== null
        ? Math.max(0, Number((data.fiatTotalPaid! - baseNgn - iwalletFeeNgn).toFixed(2)))
        : 0;

  const feeTierLabel =
    data.iwalletFeeRatePct && data.iwalletFeeRatePct > 0
      ? `iWallet Service Fee (${Number(data.iwalletFeeRatePct.toFixed(4))}%${data.iwalletFeeTier ? ` · ${data.iwalletFeeTier} tier` : ''})`
      : 'iWallet Service Fee';

  const lineItemsHtml = hasFiat
    ? `
      <tr>
        <td>
          <strong>Digital Asset Settlement</strong>
          <div class="sub">${escapeHtml(data.settledAmount)} ${escapeHtml(data.settledAsset)}${data.settlementChain ? ` on ${escapeHtml(data.settlementChain.toUpperCase())}` : ''}${data.fxRateNgn ? ` @ ₦${data.fxRateNgn.toLocaleString('en-NG')}/${escapeHtml(data.settledAsset)}` : ''}</div>
        </td>
        <td class="num">${baseNgn !== null ? escapeHtml(formatNgn(baseNgn)) : escapeHtml(formatNgn(data.fiatTotalPaid!))}</td>
      </tr>
      ${
        bankRailFeeNgn > 0
          ? `<tr>
              <td>
                <strong>Bank Transfer &amp; Liquidity Rail Fee</strong>
                <div class="sub">${escapeHtml(data.payerBankName || 'Linq / Partner Bank Rail')}</div>
              </td>
              <td class="num">${escapeHtml(formatNgn(bankRailFeeNgn))}</td>
            </tr>`
          : ''
      }
      <tr>
        <td>
          <strong>${escapeHtml(feeTierLabel)}</strong>
          <div class="sub">Progressive volume-tiered schedule (0.10% → 0.01%)</div>
        </td>
        <td class="num">${escapeHtml(formatNgn(iwalletFeeNgn))}</td>
      </tr>
      <tr class="total-row">
        <td><strong>Total Paid (NGN)</strong></td>
        <td class="num"><strong>${escapeHtml(formatNgn(data.fiatTotalPaid!))}</strong></td>
      </tr>
      <tr class="net-row">
        <td><strong>Net Settled On-Chain</strong></td>
        <td class="num"><strong>${escapeHtml(data.settledAmount)} ${escapeHtml(data.settledAsset)}</strong></td>
      </tr>
    `
    : `
      <tr>
        <td>
          <strong>${escapeHtml(data.title || 'On-Chain Settlement')}</strong>
          <div class="sub">${escapeHtml(data.paymentRailLabel)}${data.settlementNetwork ? ` · ${escapeHtml(data.settlementNetwork)}` : ''}</div>
        </td>
        <td class="num">${escapeHtml(data.settledAmount)} ${escapeHtml(data.settledAsset)}</td>
      </tr>
      <tr class="total-row">
        <td><strong>Total Settled On-Chain</strong></td>
        <td class="num"><strong>${escapeHtml(data.settledAmount)} ${escapeHtml(data.settledAsset)}</strong></td>
      </tr>
    `;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>iWallet Receipt — ${escapeHtml(data.receiptNumber)}</title>
<style>
  @page {
    size: A4 portrait;
    margin: 14mm;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: #f5f5f7;
    color: #111827;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", Roboto, sans-serif;
    -webkit-font-smoothing: antialiased;
    font-variant-numeric: tabular-nums;
  }
  .sheet {
    max-width: 720px;
    margin: 24px auto;
    background: #ffffff;
    border: 1px solid #e5e7eb;
    border-radius: 16px;
    padding: 36px 40px;
    box-shadow: 0 12px 32px rgba(15, 23, 42, 0.06);
  }
  .top {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 16px;
    padding-bottom: 22px;
    border-bottom: 1px solid #e5e7eb;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .brand-mark {
    width: 34px;
    height: 34px;
    border-radius: 10px;
    background: #fb3401;
    color: #ffffff;
    font-weight: 800;
    font-size: 16px;
    letter-spacing: -0.04em;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .brand-name {
    font-size: 18px;
    font-weight: 700;
    letter-spacing: -0.025em;
    color: #0f172a;
  }
  .brand-tag {
    font-size: 11.5px;
    color: #6b7280;
    margin-top: 1px;
  }
  .doc-meta {
    text-align: right;
  }
  .doc-label {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #6b7280;
  }
  .doc-num {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 14px;
    font-weight: 700;
    color: #111827;
    margin-top: 3px;
  }
  .status-pill {
    display: inline-block;
    margin-top: 7px;
    padding: 4px 10px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.04em;
    background: ${badgeBg};
    border: 1px solid ${badgeBorder};
    color: ${badgeColor};
  }
  .hero {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 16px;
    padding: 22px 0;
    border-bottom: 1px solid #e5e7eb;
  }
  .hero-label {
    font-size: 12px;
    color: #6b7280;
    margin-bottom: 4px;
  }
  .hero-amount {
    font-size: 30px;
    font-weight: 750;
    letter-spacing: -0.03em;
    color: #0f172a;
    line-height: 1.1;
  }
  .hero-sub {
    font-size: 12.5px;
    color: #4b5563;
    margin-top: 5px;
  }
  .hero-dates {
    text-align: right;
    font-size: 12px;
    color: #4b5563;
    line-height: 1.5;
  }
  .parties {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px;
    padding: 20px 0;
    border-bottom: 1px solid #e5e7eb;
  }
  .party-box {
    background: #f9fafb;
    border: 1px solid #e5e7eb;
    border-radius: 10px;
    padding: 13px 15px;
  }
  .party-head {
    font-size: 10.5px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: #6b7280;
    margin-bottom: 6px;
  }
  .party-main {
    font-size: 14px;
    font-weight: 650;
    color: #111827;
  }
  .party-sub {
    font-size: 12px;
    color: #4b5563;
    margin-top: 3px;
    word-break: break-all;
  }
  .mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11.5px;
  }
  .section-title {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: #6b7280;
    margin: 20px 0 10px;
  }
  table.items {
    width: 100%;
    border-collapse: collapse;
    border: 1px solid #e5e7eb;
    border-radius: 10px;
    overflow: hidden;
  }
  table.items td {
    padding: 11px 14px;
    font-size: 13px;
    border-bottom: 1px solid #e5e7eb;
    vertical-align: top;
  }
  table.items tr:last-child td {
    border-bottom: none;
  }
  table.items td.num {
    text-align: right;
    white-space: nowrap;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-weight: 600;
  }
  table.items .sub {
    font-size: 11.5px;
    color: #6b7280;
    margin-top: 2px;
  }
  table.items tr.total-row td {
    background: #f9fafb;
    font-size: 13.5px;
  }
  table.items tr.net-row td {
    background: #ecfdf3;
    color: #065f46;
    font-size: 13.5px;
  }
  .verify-grid {
    border: 1px solid #e5e7eb;
    border-radius: 10px;
    background: #f9fafb;
    padding: 12px 15px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    font-size: 12px;
  }
  .verify-row {
    display: flex;
    justify-content: space-between;
    gap: 14px;
    align-items: baseline;
  }
  .verify-key {
    color: #6b7280;
    white-space: nowrap;
  }
  .verify-val {
    color: #111827;
    font-weight: 600;
    text-align: right;
    word-break: break-all;
  }
  .verify-val a {
    color: #d42b00;
    text-decoration: none;
  }
  .footer {
    margin-top: 24px;
    padding-top: 14px;
    border-top: 1px solid #e5e7eb;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    font-size: 11px;
    color: #6b7280;
  }
  @media print {
    html, body {
      background: #ffffff !important;
    }
    .sheet {
      margin: 0 !important;
      padding: 0 !important;
      border: none !important;
      box-shadow: none !important;
      max-width: none !important;
    }
  }
</style>
</head>
<body>
  <div class="sheet">
    <div class="top">
      <div class="brand">
        <div class="brand-mark">iw</div>
        <div>
          <div class="brand-name">iWallet</div>
          <div class="brand-tag">Non-Custodial Multi-Chain Settlement</div>
        </div>
      </div>
      <div class="doc-meta">
        <div class="doc-label">Official Payment Receipt</div>
        <div class="doc-num">${escapeHtml(data.receiptNumber)}</div>
        <div class="status-pill">${isSuccess ? '✓ ' : ''}${escapeHtml(statusUpper)}</div>
      </div>
    </div>

    <div class="hero">
      <div>
        <div class="hero-label">${escapeHtml(data.title || 'Settled Payment')}</div>
        <div class="hero-amount">${escapeHtml(data.settledAmount)} ${escapeHtml(data.settledAsset)}</div>
        ${
          hasFiat
            ? `<div class="hero-sub">Funded via ${escapeHtml(formatNgn(data.fiatTotalPaid!))} · ${escapeHtml(data.paymentRailLabel)}</div>`
            : `<div class="hero-sub">${escapeHtml(data.paymentRailLabel)}</div>`
        }
      </div>
      <div class="hero-dates">
        <div><strong>Settled:</strong> ${escapeHtml(settledDates.local)}</div>
        <div class="mono">${escapeHtml(settledDates.utc)}</div>
      </div>
    </div>

    <div class="parties">
      <div class="party-box">
        <div class="party-head">Paid By / Source</div>
        <div class="party-main">${escapeHtml(data.payerName || data.payerBankName || 'External Wallet / Bank')}</div>
        ${
          data.payerBankName
            ? `<div class="party-sub">${escapeHtml(data.payerBankName)}${data.virtualAccountNumber ? ` · NUBAN ${escapeHtml(data.virtualAccountNumber)}` : ''}</div>`
            : ''
        }
        ${
          data.virtualAccountName
            ? `<div class="party-sub">Account: ${escapeHtml(data.virtualAccountName)}</div>`
            : ''
        }
        ${data.memo ? `<div class="party-sub">Memo: ${escapeHtml(data.memo)}</div>` : ''}
      </div>
      <div class="party-box">
        <div class="party-head">Recipient / Beneficiary</div>
        <div class="party-main">${escapeHtml(data.recipientHandle || 'iWallet Vault')}</div>
        ${data.recipientDomain ? `<div class="party-sub">${escapeHtml(data.recipientDomain)}</div>` : ''}
        ${
          data.recipientAddress
            ? `<div class="party-sub mono">${escapeHtml(data.recipientAddress)}</div>`
            : ''
        }
      </div>
    </div>

    <div class="section-title">Settlement &amp; Fee Breakdown</div>
    <table class="items">
      <tbody>
        ${lineItemsHtml}
      </tbody>
    </table>

    <div class="section-title">On-Chain Verification</div>
    <div class="verify-grid">
      <div class="verify-row">
        <span class="verify-key">Payment Rail</span>
        <span class="verify-val">${escapeHtml(data.paymentRailLabel)}</span>
      </div>
      ${
        data.settlementChain
          ? `<div class="verify-row">
              <span class="verify-key">Settlement Network</span>
              <span class="verify-val">${escapeHtml(data.settlementChain.toUpperCase())}${data.settlementNetwork ? ` (${escapeHtml(data.settlementNetwork)})` : ''}</span>
            </div>`
          : ''
      }
      ${
        data.invoiceCode
          ? `<div class="verify-row">
              <span class="verify-key">Reference Code</span>
              <span class="verify-val mono">${escapeHtml(data.invoiceCode)}</span>
            </div>`
          : ''
      }
      ${
        data.txHash
          ? `<div class="verify-row">
              <span class="verify-key">Transaction Hash</span>
              <span class="verify-val mono">${escapeHtml(data.txHash)}</span>
            </div>`
          : ''
      }
      ${
        data.explorerUrl
          ? `<div class="verify-row">
              <span class="verify-key">Block Explorer</span>
              <span class="verify-val mono"><a href="${escapeHtml(data.explorerUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(data.explorerUrl)}</a></span>
            </div>`
          : ''
      }
    </div>

    <div class="footer">
      <span>Verified non-custodial settlement generated by iWallet (iwallet.finance)</span>
      <span class="mono">${escapeHtml(data.receiptNumber)}</span>
    </div>
  </div>
</body>
</html>`;
}

/**
 * Prints or saves a professional standard PDF receipt using an isolated print frame
 * (works without browser popup blockers and guarantees clean A4/Letter output).
 */
export function printProfessionalReceipt(data: ProfessionalReceiptData): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const html = buildProfessionalReceiptHtml(data);

  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.opacity = '0';
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument || iframe.contentWindow?.document;
  if (!doc || !iframe.contentWindow) {
    document.body.removeChild(iframe);
    window.print();
    return;
  }

  doc.open();
  doc.write(html);
  doc.close();

  const cleanup = () => {
    window.setTimeout(() => {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    }, 1000);
  };

  window.setTimeout(() => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      cleanup();
    }
  }, 120);
}

/** Downloads a self-contained official HTML receipt file (can be opened or archived anywhere). */
export function downloadProfessionalReceipt(data: ProfessionalReceiptData): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const html = buildProfessionalReceiptHtml(data);
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const safeCode = String(data.receiptNumber || 'receipt').replace(/[^a-zA-Z0-9_-]+/g, '-');
  const a = document.createElement('a');
  a.href = url;
  a.download = `iWallet-Receipt-${safeCode}.html`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}
