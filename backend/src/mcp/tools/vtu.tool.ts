import { z } from 'zod';
import { getAuthPrincipalKey, type AuthUser } from '../../auth/user-context.js';
import {
  VtuNgService,
  vtuNgServiceSingleton,
  type VtuBillOrderRecord,
} from '../../vtu/vtu-ng.service.js';
import { asError, asText, defineTool, type McpToolDefinition } from './types.js';

function formatOrderGuidedReply(order: VtuBillOrderRecord): string {
  const naira = `₦${order.amountNgn.toLocaleString('en-NG')}`;
  const feeNote =
    order.platformFeeNgn > 0
      ? ` (total ₦${order.totalNgn.toLocaleString('en-NG')} ≈ $${order.equivalentUsd.toFixed(2)} incl. ${order.platformFeePct}% fee)`
      : ` (≈ $${order.equivalentUsd.toFixed(2)})`;
  const ref = order.orderId;

  if (order.category === 'electricity') {
    const cust = order.customerName ? ` for ${order.customerName}` : '';
    const tokenLine = order.token
      ? ` Prepaid token: ${order.token}${order.units ? ` (${order.units} units)` : ''}.`
      : order.status === 'pending'
        ? ' Token is processing — check status in a moment with your reference.'
        : '';
    return `Paid ${naira} ${order.provider} ${order.meterType || 'prepaid'} electricity${cust} (${order.beneficiary})${feeNote}.${tokenLine} Ref: ${ref}.`;
  }
  if (order.category === 'cable') {
    const cust = order.customerName ? ` for ${order.customerName}` : '';
    return `Renewed ${order.planName || order.provider}${cust} (${order.beneficiary}) — ${naira}${feeNote}. Ref: ${ref}.`;
  }
  if (order.category === 'betting') {
    const cust = order.customerName ? ` (${order.customerName})` : '';
    return `Funded ${naira} into ${order.provider} account ${order.beneficiary}${cust}${feeNote}. Ref: ${ref}.`;
  }
  if (order.category === 'epin') {
    const pinStr = order.pins?.length
      ? ` PIN(s): ${order.pins.map((p) => (p.serial ? `${p.pin} (S/N ${p.serial})` : p.pin)).join(', ')}.`
      : '';
    return `Issued ${order.quantity || 1} ${order.provider} ePIN(s) — ${naira}${feeNote}.${pinStr} Ref: ${ref}.`;
  }
  if (order.category === 'data') {
    return `Delivered ${order.planName || order.planCode} (${order.provider}) to ${order.beneficiary} — ${naira}${feeNote}. Ref: ${ref}.`;
  }
  return `Sent ${naira} ${order.provider} airtime to ${order.beneficiary}${feeNote}. Ref: ${ref}.`;
}

export async function executeVtuListCatalog(
  args: {
    category: 'data' | 'cable' | 'epin' | 'electricity' | 'betting';
    provider?: string;
    search?: string;
  },
  svc: VtuNgService = vtuNgServiceSingleton
) {
  try {
    const res = await svc.listCatalog(args);
    const topItems =
      res.plans.length > 0
        ? res.plans
            .slice(0, 8)
            .map((p) => `${p.name} (₦${p.priceNgn.toLocaleString('en-NG')}, code: ${p.code})`)
            .join(', ')
        : (res.providers || []).map((p) => p.name).join(', ');
    return asText({
      ...res,
      guidedReply:
        res.plans.length > 0
          ? `${res.provider.toUpperCase()} ${res.category} plans: ${topItems}.`
          : res.providers?.length
            ? `Supported ${res.category} providers: ${topItems}.`
            : `No live ${res.provider.toUpperCase()} ${res.category} plans are available right now — please try again shortly.`,
    });
  } catch (err) {
    return asError('Error fetching bill catalog', err);
  }
}

export async function executeVtuVerifyCustomer(
  args: {
    category: 'electricity' | 'cable' | 'betting';
    provider: string;
    customerId: string;
    meterType?: 'prepaid' | 'postpaid';
  },
  svc: VtuNgService = vtuNgServiceSingleton
) {
  try {
    const verified = await svc.verifyCustomer(args);
    const extra = [
      verified.address ? `Address: ${verified.address}` : '',
      verified.minimumAmountNgn ? `Min: ₦${verified.minimumAmountNgn.toLocaleString('en-NG')}` : '',
      verified.currentBouquet ? `Current: ${verified.currentBouquet}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    return asText({
      ok: true,
      verified,
      guidedReply: `Verified ${verified.provider.toUpperCase()} ${verified.meterType ? `${verified.meterType} ` : ''}account ${verified.customerId}: ${verified.customerName}${extra ? ` (${extra})` : ''}. Ready to pay whenever you say the amount or package.`,
    });
  } catch (err) {
    return asError('Error verifying customer account', err);
  }
}

export async function executeVtuBuyAirtime(
  args: { phone: string; amountNgn: number; network?: string },
  user: AuthUser,
  svc: VtuNgService = vtuNgServiceSingleton
) {
  try {
    const order = await svc.purchaseAirtime({
      user,
      phone: args.phone,
      amountNgn: args.amountNgn,
      network: args.network,
    });
    return asText({
      ok: true,
      order,
      guidedReply: formatOrderGuidedReply(order),
    });
  } catch (err) {
    return asError('Error purchasing airtime', err);
  }
}

export async function executeVtuBuyData(
  args: { phone: string; network?: string; planCode?: string; planQuery?: string },
  user: AuthUser,
  svc: VtuNgService = vtuNgServiceSingleton
) {
  try {
    const order = await svc.purchaseData({
      user,
      phone: args.phone,
      network: args.network,
      planCode: args.planCode,
      planQuery: args.planQuery,
    });
    return asText({
      ok: true,
      order,
      guidedReply: formatOrderGuidedReply(order),
    });
  } catch (err) {
    return asError('Error purchasing data bundle', err);
  }
}

export async function executeVtuPayUtilityBill(
  args: {
    category: 'electricity' | 'cable' | 'betting' | 'epin';
    provider: string;
    customerId?: string;
    meterType?: 'prepaid' | 'postpaid';
    amountNgn?: number;
    packageCode?: string;
    packageQuery?: string;
    quantity?: number;
    denomination?: number;
    phone?: string;
  },
  user: AuthUser,
  svc: VtuNgService = vtuNgServiceSingleton
) {
  try {
    let order: VtuBillOrderRecord;
    if (args.category === 'electricity') {
      if (!args.customerId || !args.amountNgn) {
        throw new Error('Electricity payment requires meter number (customerId) and amountNgn.');
      }
      order = await svc.purchaseElectricity({
        user,
        disco: args.provider,
        meterNumber: args.customerId,
        meterType: args.meterType || 'prepaid',
        amountNgn: args.amountNgn,
        phone: args.phone,
      });
    } else if (args.category === 'cable') {
      if (!args.customerId || (!args.packageCode && !args.packageQuery)) {
        throw new Error('Cable TV subscription requires smartcard/IUC number and packageCode or packageQuery.');
      }
      order = await svc.purchaseCableTv({
        user,
        provider: args.provider,
        smartcardNumber: args.customerId,
        packageCode: args.packageCode,
        packageQuery: args.packageQuery,
        phone: args.phone,
      });
    } else if (args.category === 'betting') {
      if (!args.customerId || !args.amountNgn) {
        throw new Error('Betting wallet funding requires customerId and amountNgn.');
      }
      order = await svc.fundBettingWallet({
        user,
        provider: args.provider,
        customerId: args.customerId,
        amountNgn: args.amountNgn,
        phone: args.phone,
      });
    } else {
      order = await svc.purchaseEpins({
        user,
        service: args.provider,
        quantity: args.quantity || 1,
        denomination: args.denomination,
        phone: args.phone,
      });
    }

    return asText({
      ok: true,
      order,
      guidedReply: formatOrderGuidedReply(order),
    });
  } catch (err) {
    return asError('Error executing utility bill payment', err);
  }
}

export async function executeVtuTransactionStatus(
  args: { reference?: string },
  user: AuthUser,
  svc: VtuNgService = vtuNgServiceSingleton
) {
  try {
    if (args.reference && args.reference.trim()) {
      const res = await svc.requeryTransaction(args.reference);
      const tokenNote = res.token
        ? ` Token: ${res.token}${res.units ? ` (${res.units} units)` : ''}.`
        : '';
      const pinNote = res.pins?.length
        ? ` PIN(s): ${res.pins.map((p) => p.pin).join(', ')}.`
        : '';
      const displayRef = res.order?.orderId || res.reference;
      return asText({
        ...res,
        guidedReply: `Bill payment ${displayRef} is ${res.status.toUpperCase()}.${tokenNote}${pinNote}`,
      });
    }
    const orders = svc.listUserOrders(getAuthPrincipalKey(user), 10);
    if (orders.length === 0) {
      return asText({
        ok: true,
        orders: [],
        guidedReply: 'You have no bill payment orders yet.',
      });
    }
    const latest = orders[0]!;
    return asText({
      ok: true,
      orders,
      guidedReply: `Latest bill payment: ${latest.provider} ${latest.category} ₦${latest.amountNgn.toLocaleString('en-NG')} to ${latest.beneficiary} (${latest.status.toUpperCase()}, ref ${latest.orderId})${latest.token ? ` · Token: ${latest.token}` : ''}.`,
    });
  } catch (err) {
    return asError('Error checking bill payment status', err);
  }
}

export async function executeVtuWalletBalance(svc: VtuNgService = vtuNgServiceSingleton) {
  try {
    const res = await svc.getWalletBalance();
    return asText({
      ...res,
      guidedReply: `Bill payment float balance is ₦${res.balanceNgn.toLocaleString('en-NG', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}.`,
    });
  } catch (err) {
    return asError('Error checking bill payment float balance', err);
  }
}

export const VTU_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'vtu_list_catalog',
    title: 'List Data Plans, Cable Bouquets, DisCos & ePINs',
    agent: 'billpay',
    risk: 'R',
    readOnly: true,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description:
      'Fetches cached catalog of Nigerian mobile data plans (MTN/Airtel/Glo/9mobile), Cable TV bouquets (DStv/GOtv/StarTimes/Showmax), Electricity DisCos, Betting providers, or ePINs (WAEC/NECO/JAMB). Always check before guessing plan codes.',
    schema: {
      category: z.enum(['data', 'cable', 'epin', 'electricity', 'betting']).default('data'),
      provider: z.string().optional().describe('Network or provider (e.g. mtn, airtel, glo, 9mobile, dstv, gotv)'),
      search: z.string().optional().describe('Optional filter like "1gb", "sme", "compact"'),
    },
    handler: (args) => executeVtuListCatalog(args),
  }),

  defineTool({
    name: 'vtu_verify_customer',
    title: 'Verify Electricity Meter, Cable Smartcard/IUC, or Betting Account',
    agent: 'billpay',
    risk: 'R',
    readOnly: true,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description:
      'Verifies a Nigerian electricity meter number (prepaid/postpaid), Cable TV smartcard/IUC, or Betting user ID and returns the registered customer name, address, and minimum amount before payment.',
    schema: {
      category: z.enum(['electricity', 'cable', 'betting']),
      provider: z.string().min(1).describe('DisCo (ikedc, ekedc, aedc, ibedc, eedc, phed, etc.), Cable (dstv, gotv, startimes), or Betting (bet9ja, sportybet, 1xbet)'),
      customerId: z.string().min(3).describe('Meter number, smartcard/IUC number, or betting account ID'),
      meterType: z.enum(['prepaid', 'postpaid']).optional().describe('Meter type for electricity (default prepaid)'),
    },
    handler: (args) => executeVtuVerifyCustomer(args),
  }),

  defineTool({
    name: 'vtu_buy_airtime',
    title: 'Buy Nigerian Airtime Top-Up',
    agent: 'billpay',
    risk: 'F',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description:
      'Purchases instant Nigerian airtime (MTN, Airtel, Glo, 9mobile) with permanent Idempotency-Key protection. Network is auto-detected from standard Nigerian phone prefixes if omitted.',
    schema: {
      phone: z.string().min(10).describe('Nigerian phone number (e.g. 08031234567 or +2348031234567)'),
      amountNgn: z.number().min(50).max(500_000).describe('Airtime amount in Nigerian Naira (₦50 - ₦500,000)'),
      network: z.string().optional().describe('Optional carrier: mtn, airtel, glo, or 9mobile (auto-inferred from phone prefix if omitted)'),
    },
    handler: (args, user) => executeVtuBuyAirtime(args, user),
  }),

  defineTool({
    name: 'vtu_buy_data',
    title: 'Buy Nigerian Mobile Data Bundle',
    agent: 'billpay',
    risk: 'F',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description:
      'Purchases a Nigerian mobile data bundle (SME, Corporate Gifting, or Direct). Resolves exact catalog plan_code from planCode or natural planQuery (e.g. "1gb sme", "2gb monthly").',
    schema: {
      phone: z.string().min(10).describe('Nigerian phone number (e.g. 08031234567)'),
      network: z.string().optional().describe('Optional carrier: mtn, airtel, glo, 9mobile (auto-inferred from prefix if omitted)'),
      planCode: z.string().optional().describe('Exact data plan_code from vtu_list_catalog'),
      planQuery: z.string().optional().describe('Natural data bundle request like "1gb", "2gb sme", "500mb"'),
    },
    handler: (args, user) => executeVtuBuyData(args, user),
  }),

  defineTool({
    name: 'vtu_pay_utility_bill',
    title: 'Pay Electricity, Cable TV, Betting Wallet, or Exam ePIN',
    agent: 'billpay',
    risk: 'F',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description:
      'Executes idempotent Nigerian utility bill payments: Electricity (verifies meter first & returns 20-digit prepaid token), Cable TV (verifies smartcard/IUC & renews DStv/GOtv/StarTimes), Betting wallet funding (verifies user ID), or ePINs (WAEC/NECO/JAMB/recharge pins).',
    schema: {
      category: z.enum(['electricity', 'cable', 'betting', 'epin']),
      provider: z.string().min(1).describe('DisCo (ikedc, ekedc, aedc...), Cable (dstv, gotv, startimes), Betting (bet9ja, sportybet, 1xbet...), or ePIN (waec, neco, jamb)'),
      customerId: z.string().optional().describe('Meter number, smartcard/IUC number, or betting user ID'),
      meterType: z.enum(['prepaid', 'postpaid']).optional().describe('Electricity meter type (default prepaid)'),
      amountNgn: z.number().min(100).max(1_000_000).optional().describe('Payment amount in NGN (electricity / betting)'),
      packageCode: z.string().optional().describe('Exact cable TV package_code (e.g. dstv-compact, gotv-jolli)'),
      packageQuery: z.string().optional().describe('Natural cable TV bouquet name (e.g. "dstv compact", "gotv jolli")'),
      quantity: z.number().int().min(1).max(20).optional().describe('Number of ePINs (1-20)'),
      denomination: z.number().optional().describe('Recharge card ePIN denomination in NGN'),
      phone: z.string().optional().describe('Optional customer phone number for SMS receipt'),
    },
    handler: (args, user) => executeVtuPayUtilityBill(args, user),
  }),

  defineTool({
    name: 'vtu_transaction_status',
    title: 'Check Bill Payment Status, Token, or Order History',
    agent: 'billpay',
    risk: 'R',
    readOnly: true,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description:
      'Queries live status for a bill payment reference (including sensitive 20-digit prepaid electricity tokens and ePINs) or lists the user’s recent bill payment receipts.',
    schema: {
      reference: z.string().optional().describe('Bill payment reference or order ID (omit to list recent orders)'),
    },
    handler: (args, user) => executeVtuTransactionStatus(args, user),
  }),

  defineTool({
    name: 'vtu_wallet_balance',
    title: 'Check Bill Payment Float Balance',
    agent: 'billpay',
    risk: 'R',
    readOnly: true,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description: 'Reads live NGN bill payment float balance.',
    schema: {},
    handler: () => executeVtuWalletBalance(),
  }),
];
