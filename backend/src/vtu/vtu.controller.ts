import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '../auth/auth.guard.js';
import { getAuthPrincipalKey, requireUser } from '../auth/user-context.js';
import { vtuNgServiceSingleton, type VtuMeterType } from './vtu-ng.service.js';

@Controller('api/vtu')
export class VtuController {
  @Public()
  @Get('status')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
  getStatus() {
    return vtuNgServiceSingleton.getConfigSummary();
  }

  @Public()
  @Get('catalog')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
  async getCatalog(
    @Query('category') categoryRaw?: string,
    @Query('provider') provider?: string,
    @Query('q') search?: string
  ) {
    const cat =
      categoryRaw === 'cable' ||
      categoryRaw === 'epin' ||
      categoryRaw === 'electricity' ||
      categoryRaw === 'betting'
        ? categoryRaw
        : 'data';
    return vtuNgServiceSingleton.listCatalog({
      category: cat,
      provider,
      search,
    });
  }

  @Post('verify')
  @HttpCode(200)
  async verifyCustomer(
    @Body()
    body: {
      category?: 'electricity' | 'cable' | 'betting';
      provider?: string;
      customerId?: string;
      meterType?: VtuMeterType;
    }
  ) {
    requireUser();
    if (!body?.category || !body?.provider || !body?.customerId) {
      throw new BadRequestException('category, provider, and customerId are required.');
    }
    try {
      const verified = await vtuNgServiceSingleton.verifyCustomer({
        category: body.category,
        provider: body.provider,
        customerId: body.customerId,
        meterType: body.meterType,
      });
      return { ok: true, verified };
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Get('orders')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
  listOrders(@Query('limit') limitRaw?: string) {
    const user = requireUser();
    const limit = limitRaw && Number.isFinite(Number(limitRaw)) ? Number(limitRaw) : 20;
    const orders = vtuNgServiceSingleton.listUserOrders(getAuthPrincipalKey(user), limit);
    return { ok: true, orders };
  }

  @Public()
  @Post('webhook')
  @HttpCode(200)
  async handleWebhook(
    @Req() req: Request,
    @Body() body: Record<string, any>,
    @Headers('x-vtu-signature-256') sig256?: string,
    @Headers('x-vtu-signature') sigLegacy?: string
  ) {
    const rawBody =
      (req as any).rawBody instanceof Buffer || typeof (req as any).rawBody === 'string'
        ? (req as any).rawBody
        : JSON.stringify(body || {});
    try {
      return await vtuNgServiceSingleton.handleWebhookEvent({
        rawBody,
        payload: body || {},
        signatureHeader: sig256 || sigLegacy || null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'INVALID_VTU_WEBHOOK_SIGNATURE') {
        throw new UnauthorizedException('Invalid VTU.ng HMAC-SHA256 webhook signature.');
      }
      throw new BadRequestException(msg);
    }
  }
}
