import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { Public } from '../auth/auth.guard.js';
import { currentUser, requireUser } from '../auth/user-context.js';
import { resolveCrossChainRecipient } from '../cross-chain/cross-chain-directory.js';
import {
  EVM_CHAIN_IDS,
  isValidEvmAddress,
  normalizeEvmChainId,
  type EvmChainId,
} from './evm-chains.js';
import { EvmRailService } from './evm-rail.service.js';

@Controller('api/evm')
export class EvmController {
  constructor(private readonly evm: EvmRailService) {}

  /** Public $0-deployment Mainnet rail status across Polygon, Base, BNB Chain & Arbitrum. */
  @Public()
  @Get('status')
  getStatus() {
    return this.evm.getRailStatus();
  }

  /** Live Mainnet portfolio balances across Polygon, Base, BNB Chain & Arbitrum ($0 deployment). */
  @Public()
  @Get('portfolio/:address')
  async getPortfolio(
    @Param('address') address: string,
    @Query('chains') chainsRaw?: string
  ) {
    if (!isValidEvmAddress(address)) {
      throw new BadRequestException('address must be a valid 20-byte 0x EVM address.');
    }
    const parsedChains = chainsRaw
      ? chainsRaw
          .split(',')
          .map((c) => normalizeEvmChainId(c))
          .filter((c): c is EvmChainId => Boolean(c))
      : [...EVM_CHAIN_IDS];
    return this.evm.getMultiChainPortfolio(
      address,
      parsedChains.length > 0 ? parsedChains : EVM_CHAIN_IDS
    );
  }

  /** Returns the signed-in user's unified $0-deploy EVM address & live balances across all 4 chains. */
  @Get('my-account')
  async getMyAccount() {
    const user = requireUser();
    const bound = await this.evm.getBoundEvmAddressForUser(user);
    if (!bound) {
      return {
        ok: true,
        bound: false,
        deploymentMode: 'zero_deploy_mainnet',
        deploymentCostUsd: 0,
        address: null,
        chains: [],
      };
    }
    const portfolio = await this.evm.getMultiChainPortfolio(bound);
    return {
      ...portfolio,
      bound: true,
    };
  }

  /** Binds ONE non-custodial 20-byte EVM address across Polygon, Base, BNB & Arbitrum ($0 cost). */
  @Post('bind')
  @HttpCode(200)
  async bindAccount(
    @Body() body: { evmAddress?: string; smartAccountAddress?: string | null }
  ) {
    const user = requireUser();
    if (!body?.evmAddress || !isValidEvmAddress(body.evmAddress)) {
      throw new BadRequestException('evmAddress must be a valid 20-byte 0x EVM address.');
    }
    return this.evm.bindEvmAddressForUser({
      user,
      evmAddress: body.evmAddress,
      smartAccountAddress: body.smartAccountAddress ?? null,
    });
  }

  /** Resolves `@username` or raw `0x...` address on Polygon, Base, BNB Chain, or Arbitrum. */
  @Public()
  @Post('resolve-recipient')
  @HttpCode(200)
  async resolveRecipient(@Body() body: { recipient?: string; chain?: string }) {
    const chain = normalizeEvmChainId(body?.chain || 'base');
    if (!chain) {
      throw new BadRequestException('chain must be one of polygon, base, bnb, arbitrum.');
    }
    const res = await resolveCrossChainRecipient({
      rawRecipient: String(body?.recipient || ''),
      chain,
      network: 'mainnet',
      user: currentUser(),
    });
    return { ok: res.status === 'resolved' || res.status === 'raw_address', resolution: res };
  }

  /** Builds an unsigned $0-deploy Mainnet transfer (native or ERC-20) + progressive fee quote. */
  @Public()
  @Post('prepare-transfer')
  @HttpCode(200)
  async prepareTransfer(
    @Body()
    body: {
      chain: string;
      fromAddress: string;
      recipient: string;
      asset: string;
      amount: number;
    }
  ) {
    try {
      const prepared = await this.evm.prepareZeroDeployTransfer({
        chain: String(body?.chain || 'base'),
        fromAddress: String(body?.fromAddress || ''),
        recipient: String(body?.recipient || ''),
        asset: String(body?.asset || 'USDC'),
        amount: Number(body?.amount ?? 0),
        user: currentUser(),
      });
      return { ok: true, ...prepared };
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  /** Broadcasts a client-signed raw EVM transaction on Polygon, Base, BNB Chain, or Arbitrum. */
  @Public()
  @Post('broadcast')
  @HttpCode(200)
  async broadcast(
    @Body() body: { chain: string; signedTxHex: string; platformFee?: any }
  ) {
    try {
      return await this.evm.broadcastSignedTransaction({
        chain: String(body?.chain || ''),
        signedTxHex: String(body?.signedTxHex || ''),
        platformFee: body?.platformFee ?? null,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }
}
