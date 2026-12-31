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
import { requireUser } from '../auth/user-context.js';
import { lookupCrossChainBindingForUser } from '../cross-chain/cross-chain-directory.js';
import {
  resolveBoundStellarDeviceOwnerForUser,
  resolveBoundStellarOwnerForUser,
} from '../stellar/stellar-vault.service.js';
import {
  LinqOnrampService,
  LinqValidationError,
  computeLinqPlatformFeeQuote,
  deriveLinqCustomerRef,
  type LinqOnrampAsset,
  type LinqWebhookPayload,
} from './linq-onramp.service.js';
import {
  LinqOfframpService,
  type LinqOfframpChain,
  type LinqOfframpCoin,
} from './linq-offramp.service.js';
import {
  extractLinqClientAuditFromRequest,
  getLinqKycCustomerByRef,
  type LinqKycCustomerRow,
} from './linq-compliance-db.js';
import { readEnvBool } from '../utils/constants.js';

function toPublicKycProfile(row: LinqKycCustomerRow | null) {
  if (!row) return null;
  return {
    firstName: row.first_name || '',
    lastName: row.last_name || '',
    fullName: row.full_name || [row.first_name, row.last_name].filter(Boolean).join(' '),
    email: row.email || null,
    phone: row.phone || null,
    ninMasked: row.nin_masked || null,
    kycProvider: row.kyc_provider || 'linq_smile_id',
    verifiedAt: row.verified_at || row.updated_at || null,
  };
}

function mapLinqError(err: unknown): never {
  if (err instanceof HttpException) throw err;
  if (err instanceof LinqValidationError) {
    throw new HttpException({ ok: false, code: err.code, error: err.message }, err.statusCode);
  }
  const msg = err instanceof Error ? err.message : String(err || 'Linq Naira operation failed.');
  throw new HttpException({ ok: false, error: msg }, 502);
}

@Controller('api/naira')
export class NairaController {
  constructor(
    private readonly linq: LinqOnrampService,
    private readonly offramp: LinqOfframpService
  ) {}

  /** Public list of Nigerian commercial & fintech banks with CBN codes for Naira offramp payouts. */
  @Public()
  @Get('banks')
  getNigerianBanks() {
    return {
      ok: true,
      banks: this.offramp.listNigerianBanks(),
    };
  }

  /** Live offramp estimate (NGN -> Sui USDC, Stellar USDC, or native Stellar XLM + progressive fee). */
  @Get('offramp/quote')
  async getOfframpQuote(
    @Query('chain') chain = 'sui',
    @Query('coin') coin = 'usdc',
    @Query('amountNgn') amountNgnRaw = '5000'
  ) {
    try {
      const quote = await this.offramp.getOfframpQuote({
        chain,
        coin,
        amountNGN: Number(amountNgnRaw || 0),
      });
      return { ok: true, configured: this.offramp.isConfigured(), quote };
    } catch (err) {
      return mapLinqError(err);
    }
  }

  /** Creates a Linq B2B Offramp order (`POST /b2b/offramp`) paying out NGN to a Nigerian bank account. */
  @Post('offramp')
  @HttpCode(200)
  async createOfframp(@Req() req: Request, @Body() body: Record<string, any>) {
    const u = requireUser();
    const clientAudit = extractLinqClientAuditFromRequest(req);
    try {
      const chain = String(body?.chain || 'sui').trim().toLowerCase() as LinqOfframpChain;
      const coin = String(body?.coin || (chain === 'sui' ? 'usdc' : 'usdc')).trim().toLowerCase() as LinqOfframpCoin;
      const customerRef =
        typeof body?.customerRef === 'string' && body.customerRef.trim()
          ? body.customerRef.trim()
          : deriveLinqCustomerRef(u.gmail || u.sub);

      if (typeof body?.nin === 'string' && body.nin.trim()) {
        await this.linq.ensureCustomerWithNin({
          customerRef,
          firstName: String(body?.firstName || '').trim(),
          lastName: String(body?.lastName || '').trim(),
          email: String(body?.email || u.gmail || '').trim().toLowerCase(),
          phone: typeof body?.phone === 'string' ? body.phone.trim() : undefined,
          nin: body.nin.trim(),
          ownerGmail: u.gmail || null,
          ownerAddress: u.address || null,
          ownerIdentityId: u.agentId || null,
          sourceFlow: 'naira_offramp',
          ipAddress: clientAudit.ipAddress,
          userAgent: clientAudit.userAgent,
        });
      } else if (this.linq.isConfigured()) {
        const [st, dbKyc] = await Promise.all([
          this.linq.getB2BCustomerStatus(customerRef).catch(() => null),
          getLinqKycCustomerByRef(customerRef).catch(() => null),
        ]);
        if (!st?.verified && !dbKyc?.verified) {
          throw new LinqValidationError(
            'kyc_required',
            'Complete your one-time Identity & KYC verification in Settings before cashing out to a ₦ Nigerian bank account.',
            428
          );
        }
      }

      let refundAddress =
        typeof body?.refundAddress === 'string' ? body.refundAddress.trim() : '';
      if (!refundAddress) {
        if (chain === 'sui') {
          refundAddress = String(u.agentId || u.address || '').trim();
        } else {
          const keys = [u.gmail, u.address, u.agentId, u.sub].filter(
            (k): k is string => Boolean(k && k.trim())
          );
          const binding =
            keys.length > 0
              ? await lookupCrossChainBindingForUser({ chain: 'stellar', keys }).catch(() => null)
              : null;
          refundAddress = String(
            binding?.owner_address ||
              (keys.length > 0 ? resolveBoundStellarDeviceOwnerForUser(keys) : null) ||
              (keys.length > 0 ? resolveBoundStellarOwnerForUser(keys) : null) ||
              ''
          ).trim();
        }
      }

      const order = await this.offramp.createB2BOfframpOrder({
        customerRef,
        amountNGN: Number(body?.amountNGN ?? body?.amountNgn ?? body?.amount ?? 0),
        chain,
        coin,
        bankAccount: String(body?.bankAccount || body?.accountNumber || '').trim(),
        bankCode: String(body?.bankCode || '').trim(),
        bankName: String(body?.bankName || '').trim(),
        accountName: typeof body?.accountName === 'string' ? body.accountName.trim() : undefined,
        refundAddress,
        currency: 'NGN',
        idempotencyKey:
          typeof body?.idempotencyKey === 'string' ? body.idempotencyKey.trim() : undefined,
        ownerGmail: u.gmail || null,
        ownerName: u.name || null,
        ownerAddress: u.address || null,
        ownerIdentityId: u.agentId || null,
        sourceFlow: 'naira_offramp',
        ipAddress: clientAudit.ipAddress,
        userAgent: clientAudit.userAgent,
      });
      return { ok: true, order };
    } catch (err) {
      return mapLinqError(err);
    }
  }

  /** Attaches an on-chain deposit txHash to an active Linq offramp order once sent from the user vault. */
  @Post('offramp/:orderId/tx')
  @HttpCode(200)
  async attachOfframpTx(
    @Param('orderId') orderId: string,
    @Body() body: Record<string, any>
  ) {
    requireUser();
    try {
      const txHash = String(body?.txHash || body?.digest || '').trim();
      const order = await this.offramp.recordOfframpDepositTx(orderId, txHash);
      return { ok: true, order };
    } catch (err) {
      return mapLinqError(err);
    }
  }

  /** Polls Linq `GET /b2b/status?id=...` for an active offramp payout order. */
  @Get('offramp/status')
  async getOfframpStatus(@Query('orderId') orderId = '', @Query('id') idAlt = '') {
    requireUser();
    try {
      const status = await this.offramp.getB2BOfframpStatus(orderId || idAlt);
      return { ok: true, ...status };
    } catch (err) {
      return mapLinqError(err);
    }
  }

  /** Lists the signed-in user's recent Linq Naira offramp (cash-out) orders. */
  @Get('offramp/orders')
  async listOfframpOrders(@Query('customerRef') customerRefOverride = '') {
    const u = requireUser();
    try {
      const customerRef =
        customerRefOverride.trim() || deriveLinqCustomerRef(u.gmail || u.sub);
      const orders = await this.offramp.listOrdersForCustomer(customerRef);
      return { ok: true, configured: this.offramp.isConfigured(), customerRef, orders };
    } catch (err) {
      return mapLinqError(err);
    }
  }

  /** Live NGN quote for `sui` (USDC on Sui), `stellar` (USDC on Stellar), or `xlm` (native XLM). */
  @Get('rate')
  async getRate(@Query('asset') asset = 'sui', @Query('amount') amountRaw?: string) {
    try {
      const quote = await this.linq.getOnrampRate(asset);
      const parsedAmount = amountRaw !== undefined ? Number(amountRaw) : NaN;
      const platformFee =
        Number.isFinite(parsedAmount) && parsedAmount > 0
          ? computeLinqPlatformFeeQuote({
              asset: quote.asset,
              amountStableCoin: parsedAmount,
              baseRateNgn: quote.rateNgnPerAsset,
              ngnPerUsd: quote.ngnPerUsd,
              xlmUsdPrice: quote.xlmUsdPrice,
              applySpreadToRate: readEnvBool('LINQ_APPLY_PLATFORM_FEE_SPREAD', true),
            })
          : undefined;
      return {
        ok: true,
        configured: true,
        quote: {
          ...quote,
          rate: quote.rateNgnPerAsset,
          ...(platformFee ? { platformFee } : {}),
        },
      };
    } catch (err) {
      return mapLinqError(err);
    }
  }

  /** Checks whether the signed-in user has completed one-time Linq NIN KYC verification. */
  @Get('customer/status')
  async getCustomerStatus() {
    const u = requireUser();
    try {
      const customerRef = deriveLinqCustomerRef(u.gmail || u.sub);
      const dbKyc = await getLinqKycCustomerByRef(customerRef).catch(() => null);
      if (!this.linq.isConfigured()) {
        return {
          ok: true,
          configured: false,
          customerRef,
          exists: Boolean(dbKyc),
          verified: Boolean(dbKyc?.verified),
          status: dbKyc?.verified ? 'verified' : 'not_configured',
          kycProfile: toPublicKycProfile(dbKyc),
        };
      }
      const st = await this.linq.getB2BCustomerStatus(customerRef);
      const verified = Boolean(st.verified || dbKyc?.verified);
      return {
        ok: true,
        configured: true,
        ...st,
        verified,
        status: verified ? 'verified' : st.status,
        kycProfile: toPublicKycProfile(dbKyc),
      };
    } catch (err) {
      return mapLinqError(err);
    }
  }

  /** One-time Linq B2B customer creation + 11-digit Nigerian NIN verification. */
  @Post('customer/kyc')
  @HttpCode(200)
  async verifyCustomerNin(@Req() req: Request, @Body() body: Record<string, any>) {
    const u = requireUser();
    const clientAudit = extractLinqClientAuditFromRequest(req);
    try {
      const customerRef = deriveLinqCustomerRef(u.gmail || u.sub);
      const email = String(body?.email || u.gmail || '').trim().toLowerCase();
      const result = await this.linq.ensureCustomerWithNin({
        customerRef,
        firstName: String(body?.firstName || '').trim(),
        lastName: String(body?.lastName || '').trim(),
        email,
        phone: typeof body?.phone === 'string' ? body.phone.trim() : undefined,
        nin: String(body?.nin || '').trim(),
        ownerGmail: u.gmail || null,
        ownerAddress: u.address || null,
        ownerIdentityId: u.agentId || null,
        sourceFlow: 'naira_kyc',
        ipAddress: clientAudit.ipAddress,
        userAgent: clientAudit.userAgent,
      });
      const dbKyc = await getLinqKycCustomerByRef(customerRef).catch(() => null);
      return { ok: true, ...result, kycProfile: toPublicKycProfile(dbKyc) };
    } catch (err) {
      return mapLinqError(err);
    }
  }

  /** Creates a Linq B2B Naira onramp virtual-account order for the authenticated user. */
  @Post('onramp')
  @HttpCode(200)
  async createOnramp(@Req() req: Request, @Body() body: Record<string, any>) {
    const u = requireUser();
    const clientAudit = extractLinqClientAuditFromRequest(req);
    try {
      const asset = String(body?.asset || 'sui').trim().toLowerCase() as LinqOnrampAsset;
      const explicitCustomerRef =
        typeof body?.customerRef === 'string' && body.customerRef.trim()
          ? body.customerRef.trim()
          : deriveLinqCustomerRef(u.gmail || u.sub);
      const walletAddress =
        typeof body?.walletAddress === 'string' && body.walletAddress.trim()
          ? body.walletAddress.trim()
          : asset === 'sui'
            ? u.agentId || u.address || ''
            : '';

      if (typeof body?.nin === 'string' && body.nin.trim()) {
        await this.linq.ensureCustomerWithNin({
          customerRef: explicitCustomerRef,
          firstName: String(body?.firstName || '').trim(),
          lastName: String(body?.lastName || '').trim(),
          email: String(body?.email || u.gmail || '').trim().toLowerCase(),
          phone: typeof body?.phone === 'string' ? body.phone.trim() : undefined,
          nin: body.nin.trim(),
          ownerGmail: u.gmail || null,
          ownerAddress: u.address || null,
          ownerIdentityId: u.agentId || null,
          sourceFlow: 'naira_onramp',
          ipAddress: clientAudit.ipAddress,
          userAgent: clientAudit.userAgent,
        });
      } else if (this.linq.isConfigured()) {
        const [st, dbKyc] = await Promise.all([
          this.linq.getB2BCustomerStatus(explicitCustomerRef).catch(() => null),
          getLinqKycCustomerByRef(explicitCustomerRef).catch(() => null),
        ]);
        if (!st?.verified && !dbKyc?.verified) {
          throw new LinqValidationError(
            'kyc_required',
            'Complete your one-time Identity & KYC verification in Settings before depositing via ₦ Naira bank transfer.',
            428
          );
        }
      }

      const order = await this.linq.createB2BOnrampOrder({
        customerRef: explicitCustomerRef,
        asset,
        amountStableCoin: Number(body?.amountStableCoin ?? body?.amount ?? 0),
        walletAddress,
        currency: 'NGN',
        ownerGmail: u.gmail || null,
        ownerAddress: u.address || null,
        ownerIdentityId: u.agentId || null,
        sourceFlow: 'naira_onramp',
        ipAddress: clientAudit.ipAddress,
        userAgent: clientAudit.userAgent,
      });
      return { ok: true, order };
    } catch (err) {
      return mapLinqError(err);
    }
  }

  /** Polls Linq `GET /b2b/onramp/status?customerRef=...&orderId=...` for the caller's order. */
  @Get('onramp/status')
  async getOnrampStatus(
    @Query('orderId') orderId = '',
    @Query('customerRef') customerRefOverride = ''
  ) {
    const u = requireUser();
    try {
      const customerRef =
        customerRefOverride.trim() || deriveLinqCustomerRef(u.gmail || u.sub);
      const status = await this.linq.getB2BOnrampStatus({
        customerRef,
        orderId,
      });
      return { ok: true, ...status };
    } catch (err) {
      return mapLinqError(err);
    }
  }

  /** Lists the caller's recent Linq Naira onramp orders. */
  @Get('orders')
  async listOrders(@Query('customerRef') customerRefOverride = '') {
    const u = requireUser();
    try {
      const customerRef =
        customerRefOverride.trim() || deriveLinqCustomerRef(u.gmail || u.sub);
      const orders = await this.linq.listOrdersForCustomer(customerRef);
      return { ok: true, configured: this.linq.isConfigured(), customerRef, orders };
    } catch (err) {
      return mapLinqError(err);
    }
  }

  /** Signed Linq webhook receiver for `order.completed` and `order.failed`. */
  @Public()
  @Post('webhooks/linq')
  @HttpCode(200)
  async webhook(@Req() req: Request, @Body() body: LinqWebhookPayload) {
    try {
      const rawBody =
        typeof (req as any).rawBody === 'string'
          ? (req as any).rawBody
          : Buffer.isBuffer((req as any).rawBody)
            ? (req as any).rawBody.toString('utf8')
            : JSON.stringify(body ?? {});
      const sigHeader =
        (typeof req.headers['x-linq-signature'] === 'string' && req.headers['x-linq-signature']) ||
        (typeof req.headers['x-webhook-signature'] === 'string' &&
          req.headers['x-webhook-signature']) ||
        (typeof req.headers['x-signature'] === 'string' && req.headers['x-signature']) ||
        undefined;
      const onrampResult = await this.linq.handleWebhook({
        rawBody,
        signatureHeader: sigHeader,
        payload: body,
      });
      await this.offramp.handleOfframpWebhookPayload(body as Record<string, any>).catch(() => false);
      return onrampResult;
    } catch (err) {
      return mapLinqError(err);
    }
  }
}
