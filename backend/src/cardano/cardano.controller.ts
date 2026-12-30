import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
} from '@nestjs/common';
import { Public } from '../auth/auth.guard.js';
import { currentUser, requireUser } from '../auth/user-context.js';
import { resolveCrossChainRecipient } from '../cross-chain/cross-chain-directory.js';
import { normalizeCardanoMainnetAddress } from './cardano-primitives.js';
import { CardanoRailService } from './cardano-rail.service.js';

@Controller('api/cardano')
export class CardanoController {
  constructor(private readonly cardano: CardanoRailService) {}

  /** Public $0-deployment Cardano Mainnet rail status (Koios/Blockfrost + CIP-30 + NEAR Intents). */
  @Public()
  @Get('status')
  getStatus() {
    return this.cardano.getRailStatus();
  }

  /** Live Cardano Mainnet ADA + Native Token balances for any Bech32 `addr1...` or CIP-30 hex address. */
  @Public()
  @Get('portfolio/:address')
  async getPortfolio(@Param('address') address: string) {
    const norm = normalizeCardanoMainnetAddress(address);
    if (!norm) {
      throw new BadRequestException(
        'address must be a valid Cardano Mainnet addr1… or CIP-30 hex address.'
      );
    }
    const portfolio = await this.cardano.getPortfolio(norm.address);
    return {
      ok: true,
      deploymentMode: 'zero_deploy_mainnet',
      deploymentCostUsd: 0,
      ...portfolio,
    };
  }

  /** Returns the signed-in user's bound Cardano Mainnet address & live ADA/CNT balances. */
  @Get('my-account')
  async getMyAccount() {
    const user = requireUser();
    const bound = await this.cardano.getBoundCardanoAddressForUser(user);
    if (!bound) {
      return {
        ok: true,
        bound: false,
        chain: 'cardano',
        network: 'mainnet',
        deploymentMode: 'zero_deploy_mainnet',
        deploymentCostUsd: 0,
        address: null,
        portfolio: null,
      };
    }
    const portfolio = await this.cardano.getPortfolio(bound);
    return {
      ok: true,
      bound: true,
      chain: 'cardano',
      network: 'mainnet',
      deploymentMode: 'zero_deploy_mainnet',
      deploymentCostUsd: 0,
      address: bound,
      portfolio,
    };
  }

  /** Binds a non-custodial Cardano Mainnet `addr1…` (or CIP-30 hex) address to `@username` ($0 cost). */
  @Post('bind')
  @HttpCode(200)
  async bindAccount(@Body() body: { cardanoAddress?: string }) {
    const user = requireUser();
    const raw = String(body?.cardanoAddress || '').trim();
    if (!normalizeCardanoMainnetAddress(raw)) {
      throw new BadRequestException(
        'cardanoAddress must be a valid Cardano Mainnet addr1… payment address.'
      );
    }
    try {
      return await this.cardano.bindCardanoAddressForUser({
        user,
        cardanoAddress: raw,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  /** Resolves `@username` or raw `addr1…` address on Cardano Mainnet. */
  @Public()
  @Post('resolve-recipient')
  @HttpCode(200)
  async resolveRecipient(@Body() body: { recipient?: string }) {
    const res = await resolveCrossChainRecipient({
      rawRecipient: String(body?.recipient || ''),
      chain: 'cardano',
      network: 'mainnet',
      user: currentUser(),
    });
    return { ok: res.status === 'resolved' || res.status === 'raw_address', resolution: res };
  }

  /** Builds an unsigned $0-deploy Cardano Mainnet ADA transfer CBOR ready for CIP-30 signing. */
  @Public()
  @Post('prepare-transfer')
  @HttpCode(200)
  async prepareTransfer(
    @Body()
    body: {
      fromAddress: string;
      recipient: string;
      amount: number;
    }
  ) {
    try {
      const prepared = await this.cardano.prepareZeroDeployTransfer({
        fromAddress: String(body?.fromAddress || ''),
        recipient: String(body?.recipient || ''),
        amount: Number(body?.amount ?? 0),
        user: currentUser(),
      });
      return { ok: true, ...prepared };
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  /** Broadcasts a CIP-30 signed Cardano Mainnet transaction CBOR hex. */
  @Public()
  @Post('broadcast')
  @HttpCode(200)
  async broadcast(@Body() body: { signedTxHex: string; platformFee?: any }) {
    try {
      return await this.cardano.broadcastSignedTransaction({
        signedTxHex: String(body?.signedTxHex || ''),
        platformFee: body?.platformFee ?? null,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }
}
