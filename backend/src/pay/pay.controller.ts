import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '../auth/auth.guard.js';
import { currentUser, getAuthPrincipalKey, requireUser } from '../auth/user-context.js';
import {
  LinqOnrampService,
  LinqValidationError,
  deriveLinqCustomerRef,
  type LinqOnrampAsset,
} from '../naira/linq-onramp.service.js';
import { LinqOfframpService } from '../naira/linq-offramp.service.js';
import { billsServiceSingleton } from '../bills/bills.service.js';
import { extractLinqClientAuditFromRequest } from '../naira/linq-compliance-db.js';
import { getUserRecordByAddressOrEmail } from '../user_data.js';
import {
  PayInvoiceService,
  PayValidationError,
  normalizePayUsername,
  type PaymentRailKind,
} from './pay-invoice.service.js';

function mapPayError(err: unknown): never {
  if (err instanceof HttpException) throw err;
  if (err instanceof PayValidationError) {
    throw new HttpException({ ok: false, code: err.code, error: err.message }, err.statusCode);
  }
  if (err instanceof LinqValidationError) {
    throw new HttpException({ ok: false, code: err.code, error: err.message }, err.statusCode);
  }
  const msg = err instanceof Error ? err.message : String(err || 'Payment request failed.');
  throw new HttpException({ ok: false, error: msg }, 502);
}

@Controller('api/pay')
export class PayController {
  constructor(
    private readonly pay: PayInvoiceService,
    private readonly linq: LinqOnrampService,
    private readonly linqOfframp: LinqOfframpService
  ) {}

  /** Public live NGN/USD & multi-chain crypto spot rates for sender-currency conversion. */
  @Public()
  @Get('rates')
  async getPublicRates() {
    try {
      const rates = await this.pay.getPublicPayRates();
      return { ok: true, ...rates };
    } catch (err) {
      return mapPayError(err);
    }
  }

  /** Public `@username` payment profile lookup for `iwallet.finance/pay/@username`. */
  @Public()
  @Get('profile/:username')
  async getPublicProfile(@Param('username') username: string) {
    try {
      const profile = await this.pay.resolvePublicProfile(username);
      if (!profile) {
        throw new PayValidationError(
          'recipient_not_found',
          `No verified iWallet user found for @${normalizePayUsername(username) || username}.`,
          404
        );
      }
      return { ok: true, profile };
    } catch (err) {
      return mapPayError(err);
    }
  }

  /**
   * Public or authenticated invoice creation.
   * External clients can lock in an auto-closing checkout invoice on `/pay/@username`,
   * and signed-in recipients can mint fixed-amount shareable invoices for clients.
   */
  @Public()
  @Post('invoices')
  @HttpCode(200)
  async createInvoice(@Body() body: Record<string, any>) {
    try {
      const caller = currentUser();
      const invoice = await this.pay.createInvoice({
        recipientUsername: String(body?.recipientUsername || body?.username || body?.handle || ''),
        amount: Number(body?.amount ?? 0),
        inputCurrency:
          typeof body?.inputCurrency === 'string' ? body.inputCurrency : undefined,
        inputChain:
          typeof body?.inputChain === 'string' ? body.inputChain : undefined,
        inputAssetId:
          typeof body?.inputAssetId === 'string' ? body.inputAssetId : undefined,
        asset: typeof body?.asset === 'string' ? body.asset : undefined,
        settlementChain:
          typeof body?.settlementChain === 'string'
            ? body.settlementChain
            : typeof body?.chain === 'string'
              ? body.chain
              : undefined,
        selectedRail:
          typeof body?.selectedRail === 'string'
            ? (body.selectedRail as PaymentRailKind)
            : undefined,
        title: typeof body?.title === 'string' ? body.title : undefined,
        memo: typeof body?.memo === 'string' ? body.memo : undefined,
        payerName: typeof body?.payerName === 'string' ? body.payerName : undefined,
        expiresInMinutes:
          body?.expiresInMinutes !== undefined ? Number(body.expiresInMinutes) : undefined,
        createdByPrincipal: caller ? getAuthPrincipalKey(caller) : null,
      });
      return {
        ok: true,
        invoice,
        invoiceUrlPath: `/pay/@${invoice.recipientUsername}/${invoice.id}`,
      };
    } catch (err) {
      return mapPayError(err);
    }
  }

  /** Public invoice fetch (optionally running a live settlement check when `refresh=1`). */
  @Public()
  @Get('invoices/:id')
  async getInvoice(@Param('id') id: string, @Query('refresh') refresh?: string) {
    try {
      if (refresh === '1' || refresh === 'true') {
        const res = await this.pay.checkAndAutoCloseInvoice(id);
        return { ok: true, ...res };
      }
      const invoice = await this.pay.getInvoice(id);
      if (!invoice) {
        throw new PayValidationError('invoice_not_found', 'Invoice not found.', 404);
      }
      return { ok: true, invoice, justClosed: false };
    } catch (err) {
      return mapPayError(err);
    }
  }

  /** Live polling endpoint that checks Sui/Stellar/Naira/NEAR Intents and auto-closes paid invoices. */
  @Public()
  @Get('invoices/:id/status')
  async pollInvoiceStatus(@Param('id') id: string) {
    try {
      const res = await this.pay.checkAndAutoCloseInvoice(id);
      return { ok: true, ...res };
    } catch (err) {
      return mapPayError(err);
    }
  }

  /** Switches an open invoice's settlement network (e.g. Sui ↔ Stellar) and updates baseline monitoring. */
  @Public()
  @Post('invoices/:id/rail')
  @HttpCode(200)
  async switchInvoiceRail(@Param('id') id: string, @Body() body: Record<string, any>) {
    try {
      const invoice = await this.pay.switchInvoiceRail(id, {
        settlementChain: String(body?.settlementChain || body?.chain || ''),
        asset: typeof body?.asset === 'string' ? body.asset : undefined,
      });
      return { ok: true, invoice };
    } catch (err) {
      return mapPayError(err);
    }
  }

  /** Attaches a live Linq B2B Naira virtual-account checkout to an open invoice. */
  @Public()
  @Post('invoices/:id/naira')
  @HttpCode(200)
  async attachNaira(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: Record<string, any>
  ) {
    try {
      const clientAudit = extractLinqClientAuditFromRequest(req);
      const rawAsset = typeof body?.asset === 'string' ? body.asset.trim().toLowerCase() : '';
      const asset =
        rawAsset === 'sui' || rawAsset === 'stellar' || rawAsset === 'xlm'
          ? (rawAsset as LinqOnrampAsset)
          : undefined;
      const invoice = await this.pay.attachNairaCheckout(id, {
        asset,
        customerRef: typeof body?.customerRef === 'string' ? body.customerRef : undefined,
        firstName: typeof body?.firstName === 'string' ? body.firstName : undefined,
        lastName: typeof body?.lastName === 'string' ? body.lastName : undefined,
        email: typeof body?.email === 'string' ? body.email : undefined,
        phone: typeof body?.phone === 'string' ? body.phone : undefined,
        nin: typeof body?.nin === 'string' ? body.nin : undefined,
        ipAddress: clientAudit.ipAddress,
        userAgent: clientAudit.userAgent,
      });
      return { ok: true, invoice };
    } catch (err) {
      return mapPayError(err);
    }
  }

  /** Attaches a live NEAR Intents 1-click cross-chain deposit checkout to an open invoice. */
  @Public()
  @Post('invoices/:id/cross-chain')
  @HttpCode(200)
  async attachCrossChain(@Param('id') id: string, @Body() body: Record<string, any>) {
    try {
      const invoice = await this.pay.attachCrossChainCheckout(id, {
        originAsset: String(body?.originAsset || ''),
        originChain: typeof body?.originChain === 'string' ? body.originChain : undefined,
        refundAddress: typeof body?.refundAddress === 'string' ? body.refundAddress : undefined,
      });
      return { ok: true, invoice };
    } catch (err) {
      return mapPayError(err);
    }
  }

  /** Lists recent (<72h) payment-received & settled Naira deposit notifications for the signed-in user. */
  @Get('notifications')
  async listPaymentNotifications() {
    const u = requireUser();
    try {
      const rec =
        (u.gmail ? await getUserRecordByAddressOrEmail(u.gmail).catch(() => null) : null) ||
        (u.address ? await getUserRecordByAddressOrEmail(u.address).catch(() => null) : null) ||
        (u.agentId ? await getUserRecordByAddressOrEmail(u.agentId).catch(() => null) : null);
      const username = normalizePayUsername(
        rec?.iwallet_suins_name || rec?.iwallet_agent_name || ''
      );
      const customerRef = u.gmail || u.sub ? deriveLinqCustomerRef(u.gmail || u.sub) : '';

      const [payNotices, nairaNotices, offrampNotices, billNotices] = await Promise.all([
        username ? this.pay.listRecentPaymentNotifications(username) : Promise.resolve([]),
        customerRef ? this.linq.listRecentNotificationsForCustomer(customerRef) : Promise.resolve([]),
        customerRef
          ? this.linqOfframp.listRecentNotificationsForCustomer(customerRef)
          : Promise.resolve([]),
        billsServiceSingleton
          ? billsServiceSingleton.listRecentNotificationsForUser(u).catch(() => [])
          : Promise.resolve([]),
      ]);

      const merged = [...payNotices, ...nairaNotices, ...offrampNotices, ...billNotices].sort(
        (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
      );
      return { ok: true, notifications: merged.slice(0, 30) };
    } catch (err) {
      return mapPayError(err);
    }
  }

  /** Lists the signed-in user's canonical `/pay/@username` link and recent invoices. */
  @Get('my-invoices')
  async listMyInvoices() {
    const u = requireUser();
    try {
      const rec =
        (u.gmail ? await getUserRecordByAddressOrEmail(u.gmail).catch(() => null) : null) ||
        (u.address ? await getUserRecordByAddressOrEmail(u.address).catch(() => null) : null) ||
        (u.agentId ? await getUserRecordByAddressOrEmail(u.agentId).catch(() => null) : null);
      const rawHandle = rec?.iwallet_suins_name || rec?.iwallet_agent_name || '';
      const username = normalizePayUsername(rawHandle);
      const invoices = username ? await this.pay.listInvoicesForRecipient(username) : [];
      return {
        ok: true,
        username: username || null,
        handle: username ? `@${username}` : null,
        payUrlPath: username ? `/pay/@${username}` : null,
        invoices,
      };
    } catch (err) {
      return mapPayError(err);
    }
  }

  /** Cancels an open invoice owned by the signed-in user. */
  @Post('invoices/:id/cancel')
  @HttpCode(200)
  async cancelInvoice(@Param('id') id: string) {
    const u = requireUser();
    try {
      const rec =
        (u.gmail ? await getUserRecordByAddressOrEmail(u.gmail).catch(() => null) : null) ||
        (u.address ? await getUserRecordByAddressOrEmail(u.address).catch(() => null) : null) ||
        (u.agentId ? await getUserRecordByAddressOrEmail(u.agentId).catch(() => null) : null);
      const username = normalizePayUsername(rec?.iwallet_suins_name || rec?.iwallet_agent_name || '');
      const invoice = await this.pay.cancelInvoice(id, {
        principal: getAuthPrincipalKey(u),
        username: username || null,
      });
      return { ok: true, invoice };
    } catch (err) {
      return mapPayError(err);
    }
  }
}
