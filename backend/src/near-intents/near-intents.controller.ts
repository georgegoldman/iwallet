import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpException,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '../auth/auth.guard.js';
import { getAuthPrincipalKey, requireUser } from '../auth/user-context.js';
import { NearIntentsService } from './near-intents.service.js';

const niRateBuckets = new Map<string, { n: number; reset: number }>();

function rateLimit(req: Request, principal: string, maxPerMinute: number) {
  const ip =
    (typeof req.headers['x-forwarded-for'] === 'string'
      ? req.headers['x-forwarded-for'].split(',')[0]?.trim()
      : '') ||
    req.ip ||
    'unknown';
  const key = `${principal || ip}|${req.path}`;
  const now = Date.now();
  const b = niRateBuckets.get(key);
  if (!b || b.reset < now) niRateBuckets.set(key, { n: 1, reset: now + 60_000 });
  else if (++b.n > maxPerMinute) {
    throw new HttpException(
      { ok: false, error: 'Too many cross-chain swap requests, please wait a moment.' },
      429
    );
  }
  if (niRateBuckets.size > 4000) niRateBuckets.clear();
}

@Controller('api/near-intents')
export class NearIntentsController {
  constructor(private readonly nearIntents: NearIntentsService) {}

  @Public()
  @Get('tokens')
  async getTokens(@Query('chain') chain?: string, @Query('q') q?: string) {
    try {
      const tokens = await this.nearIntents.getTokens({ chain, query: q });
      return { ok: true, count: tokens.length, tokens };
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Public()
  @Get('unified-tokens')
  async getUnifiedTokens(@Query('chain') chain?: string, @Query('q') q?: string) {
    try {
      const tokens = await this.nearIntents.getUnifiedTokens({ chain, query: q });
      return { ok: true, count: tokens.length, tokens };
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('unified-quote')
  async requestUnifiedQuote(
    @Req() req: Request,
    @Body()
    body: {
      originAsset: string;
      originChain?: string;
      destinationAsset: string;
      destinationChain?: string;
      amount: string | number;
      swapType?: 'EXACT_INPUT' | 'EXACT_OUTPUT';
      slippageBps?: number;
      dry?: boolean;
      recipient?: string;
      refundTo?: string;
      stellarOwnerAddress?: string;
      solanaOwnerAddress?: string;
    }
  ) {
    const user = requireUser();
    const principal = getAuthPrincipalKey(user);
    rateLimit(req, principal, body?.dry === false ? 12 : 40);
    if (!body?.originAsset || !body?.destinationAsset || body?.amount === undefined) {
      throw new BadRequestException('originAsset, destinationAsset, and amount are required.');
    }
    try {
      return await this.nearIntents.quoteOrPrepareUnifiedSwap({
        originAsset: body.originAsset,
        originChain: body.originChain,
        destinationAsset: body.destinationAsset,
        destinationChain: body.destinationChain,
        amount: body.amount,
        swapType: body.swapType,
        slippageBps: body.slippageBps,
        dry: body.dry !== false,
        recipient: body.recipient,
        refundTo: body.refundTo,
        principalKey: principal,
        user,
        suiVaultId: user.agentId || null,
        stellarOwnerAddress: body.stellarOwnerAddress || null,
        solanaOwnerAddress: body.solanaOwnerAddress || null,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('quote')
  async requestQuote(
    @Req() req: Request,
    @Body()
    body: {
      originAsset: string;
      originChain?: string;
      destinationAsset: string;
      destinationChain?: string;
      amount: string | number;
      swapType?: 'EXACT_INPUT' | 'EXACT_OUTPUT';
      slippageBps?: number;
      dry?: boolean;
      recipient?: string;
      refundTo?: string;
      stellarOwnerAddress?: string;
      solanaOwnerAddress?: string;
    }
  ) {
    const user = requireUser();
    const principal = getAuthPrincipalKey(user);
    rateLimit(req, principal, body?.dry === false ? 12 : 40);
    if (!body?.originAsset || !body?.destinationAsset || body?.amount === undefined) {
      throw new BadRequestException('originAsset, destinationAsset, and amount are required.');
    }
    try {
      return await this.nearIntents.requestQuote({
        originAsset: body.originAsset,
        originChain: body.originChain,
        destinationAsset: body.destinationAsset,
        destinationChain: body.destinationChain,
        amount: body.amount,
        swapType: body.swapType,
        slippageBps: body.slippageBps,
        dry: body.dry !== false,
        recipient: body.recipient,
        refundTo: body.refundTo,
        principalKey: principal,
        user,
        suiVaultId: user.agentId || null,
        stellarOwnerAddress: body.stellarOwnerAddress || null,
        solanaOwnerAddress: body.solanaOwnerAddress || null,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('deposit/submit')
  async submitDeposit(
    @Req() req: Request,
    @Body() body: { depositAddress: string; txHash: string; memo?: string }
  ) {
    const user = requireUser();
    rateLimit(req, getAuthPrincipalKey(user), 20);
    if (!body?.depositAddress || !body?.txHash) {
      throw new BadRequestException('depositAddress and txHash are required.');
    }
    try {
      return await this.nearIntents.submitDepositTx({
        depositAddress: body.depositAddress,
        txHash: body.txHash,
        memo: body.memo,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Get('status')
  async getStatus(
    @Req() req: Request,
    @Query('depositAddress') depositAddress?: string,
    @Query('depositMemo') depositMemo?: string
  ) {
    const user = requireUser();
    rateLimit(req, getAuthPrincipalKey(user), 60);
    if (!depositAddress) {
      throw new BadRequestException('depositAddress query parameter is required.');
    }
    try {
      return await this.nearIntents.getSwapStatus({
        depositAddress,
        depositMemo: depositMemo || null,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Get('history')
  async getHistory(@Query('limit') limit?: string) {
    const user = requireUser();
    const principal = getAuthPrincipalKey(user);
    const swaps = await this.nearIntents.listUserSwaps(principal, Number(limit || 20));
    return { ok: true, swaps };
  }

  @Post('stellar/build-deposit')
  async buildStellarDeposit(
    @Req() req: Request,
    @Body() body: { depositAddress: string; ownerAddress: string }
  ) {
    const user = requireUser();
    const principal = getAuthPrincipalKey(user);
    rateLimit(req, principal, 15);
    if (!body?.depositAddress || !body?.ownerAddress) {
      throw new BadRequestException('depositAddress and ownerAddress are required.');
    }
    try {
      return await this.nearIntents.buildStellarDepositTx({
        depositAddress: body.depositAddress,
        ownerAddress: body.ownerAddress,
        principalKey: principal,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('stellar/relay-deposit')
  async relayStellarDeposit(
    @Req() req: Request,
    @Body() body: { depositAddress: string; signedTransactionXdr: string }
  ) {
    const user = requireUser();
    const principal = getAuthPrincipalKey(user);
    rateLimit(req, principal, 12);
    if (!body?.depositAddress || !body?.signedTransactionXdr) {
      throw new BadRequestException('depositAddress and signedTransactionXdr are required.');
    }
    try {
      return await this.nearIntents.relayStellarDepositTx({
        depositAddress: body.depositAddress,
        signedTransactionXdr: body.signedTransactionXdr,
        principalKey: principal,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }
}
