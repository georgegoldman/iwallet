import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpException,
  Param,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '../auth/auth.guard.js';
import { getAuthPrincipalKey, requireUser } from '../auth/user-context.js';
import {
  getStellarEnvironmentConfig,
  getStellarNetwork,
  isValidStellarAccountId,
  isValidStellarContractId,
  normalizeStellarNetwork,
} from '../utils/constants.js';
import {
  StellarVaultService,
  bindStellarDeviceOwnerForUser,
  bindStellarOwnerForUser,
  deriveStellarVaultContractId,
  resolveBoundStellarOwnerForUser,
} from './stellar-vault.service.js';
import {
  StellarPasskeyService,
  type StellarPasskeyActionName,
} from './stellar-passkey.service.js';
import {
  bindStellarVaultForAuthenticatedUser,
  lookupCrossChainBindingForUser,
} from '../cross-chain/cross-chain-directory.js';
import {
  StellarAlertBriefService,
  type StellarPoolScoutRules,
} from './stellar-alert-brief.service.js';

const rateBuckets = new Map<string, { n: number; reset: number }>();

function stellarRateLimit(req: Request, principal: string, maxPerMinute: number) {
  const ip =
    (typeof req.headers['x-forwarded-for'] === 'string'
      ? req.headers['x-forwarded-for'].split(',')[0]?.trim()
      : '') ||
    req.ip ||
    'unknown';
  const key = `${principal || ip}|${req.path}`;
  const now = Date.now();
  const b = rateBuckets.get(key);
  if (!b || b.reset < now) rateBuckets.set(key, { n: 1, reset: now + 60_000 });
  else if (++b.n > maxPerMinute) {
    throw new HttpException(
      { ok: false, error: 'Too many Stellar requests, please wait a moment.' },
      429
    );
  }
  if (rateBuckets.size > 5000) rateBuckets.clear();
}

function assertValidStellarAccount(value: string | undefined, fieldName: string): string {
  const clean = String(value || '').trim();
  if (!isValidStellarAccountId(clean)) {
    throw new BadRequestException(`${fieldName} must be a valid Stellar public key (G...)`);
  }
  return clean;
}

function assertValidStellarAddress(value: string | undefined, fieldName: string): string {
  const clean = String(value || '').trim();
  if (!isValidStellarAccountId(clean) && !isValidStellarContractId(clean)) {
    throw new BadRequestException(
      `${fieldName} must be a valid Stellar account (G...) or contract (C...) address`
    );
  }
  return clean;
}

/**
 * Authenticated Stellar Soroban API controller.
 * Read-only discovery/market/feed routes are `@Public()`; all vault mutations, fee-bump sponsorship,
 * account activation, ZK withdrawal submission, session binding, and alert configuration routes
 * require a verified iWallet session (`AuthGuard`) and per-principal rate limiting.
 */
@Controller('api/stellar')
export class StellarController {
  constructor(
    private readonly vault: StellarVaultService,
    private readonly passkey: StellarPasskeyService,
    private readonly alerts: StellarAlertBriefService
  ) {}

  @Public()
  @Get('status')
  async getStatus(
    @Query('network') network?: string,
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    return this.vault.getRailStatus(network || networkHeader);
  }

  @Post('vault/bind-session')
  async bindSession(
    @Req() req: Request,
    @Body()
    body: {
      ownerAddress: string;
      deviceOwnerAddress?: string;
      network?: string;
      forceReplace?: boolean;
    },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const user = requireUser();
    const principal = getAuthPrincipalKey(user);
    stellarRateLimit(req, principal, 30);
    const cleanOwner = assertValidStellarAddress(body?.ownerAddress, 'ownerAddress');
    const resolvedNetwork = normalizeStellarNetwork(
      body?.network || networkHeader,
      getStellarNetwork()
    );
    // Strictly bind ONLY the authenticated caller's own keys — never trust arbitrary client userKeys.
    const ownKeys = [user.gmail, user.address, user.agentId, user.sub, principal].filter(Boolean);
    const cleanDeviceG = String(body?.deviceOwnerAddress || '').trim();

    // Cross-origin / multi-device safety guard:
    // Never silently overwrite an existing canonical Stellar vault binding with a fresh
    // unactivated/unfunded random key generated on another browser origin (e.g. localhost vs production).
    // Note: recipients can receive XLM/USDC SAC tokens to their pre-computed C... vault address
    // BEFORE deploying the contract, so we preserve the existing binding whenever the incoming
    // key is not itself active/funded on-chain (unless `forceReplace: true`).
    if (!body?.forceReplace) {
      const existing = await lookupCrossChainBindingForUser({
        chain: 'stellar',
        network: resolvedNetwork,
        keys: ownKeys,
      }).catch(() => null);
      if (existing?.owner_address && existing.owner_address !== cleanOwner) {
        const [existingVault, existingHorizon, incomingVault, incomingHorizon] = await Promise.all([
          this.vault.getVaultByOwner(existing.owner_address, resolvedNetwork).catch(() => null),
          isValidStellarAccountId(existing.owner_address)
            ? this.vault
                .getAccountHorizonStatus(existing.owner_address, resolvedNetwork)
                .catch(() => null)
            : Promise.resolve(null),
          this.vault.getVaultByOwner(cleanOwner, resolvedNetwork).catch(() => null),
          isValidStellarAccountId(cleanOwner)
            ? this.vault.getAccountHorizonStatus(cleanOwner, resolvedNetwork).catch(() => null)
            : Promise.resolve(null),
        ]);
        const existingHasFunds = Boolean(
          existingVault?.tokens?.some((t) => Number(t.amount || 0) > 0)
        );
        const incomingHasFunds = Boolean(
          incomingVault?.tokens?.some((t) => Number(t.amount || 0) > 0)
        );
        const existingActive = Boolean(
          existingVault?.exists || existingHorizon?.exists || existingHasFunds
        );
        const incomingActive = Boolean(
          incomingVault?.exists || incomingHorizon?.exists || incomingHasFunds
        );
        if (existingActive || !incomingActive) {
          bindStellarOwnerForUser(ownKeys, existing.owner_address);
          if (isValidStellarAccountId(existing.owner_address)) {
            bindStellarDeviceOwnerForUser(ownKeys, existing.owner_address);
          }
          return {
            ok: true,
            preservedExistingBinding: true,
            needsKeyImport: true,
            ownerAddress: existing.owner_address,
            vaultAddress: existing.vault_address,
            localDeviceOwnerAddress: cleanOwner,
            network: existing.network,
          };
        }
      }
    }

    bindStellarOwnerForUser(ownKeys, cleanOwner);
    if (cleanDeviceG && isValidStellarAccountId(cleanDeviceG)) {
      bindStellarDeviceOwnerForUser(ownKeys, cleanDeviceG);
    }
    const binding = await bindStellarVaultForAuthenticatedUser({
      ownerAddress: cleanOwner,
      network: resolvedNetwork,
      user,
    }).catch(() => null);
    return {
      ok: true,
      preservedExistingBinding: false,
      needsKeyImport: false,
      ownerAddress: cleanOwner,
      ...(cleanDeviceG && isValidStellarAccountId(cleanDeviceG)
        ? { deviceOwnerAddress: cleanDeviceG }
        : {}),
      vaultAddress: binding?.vault_address || null,
      network: binding?.network || null,
    };
  }

  @Get('account-status/:owner')
  async getAccountStatus(
    @Param('owner') owner: string,
    @Query('network') network?: string,
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    requireUser();
    const cleanOwner = assertValidStellarAccount(owner, 'owner');
    return this.vault.getAccountHorizonStatus(cleanOwner, network || networkHeader);
  }

  @Get('vault/:owner')
  async getVault(
    @Param('owner') owner: string,
    @Query('network') network?: string,
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    requireUser();
    const cleanOwner = assertValidStellarAddress(owner, 'owner');
    try {
      return await this.vault.getVaultByOwner(cleanOwner, network || networkHeader);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new ServiceUnavailableException(
        `Stellar vault lookup temporarily unavailable: ${msg}`
      );
    }
  }

  @Post('vault/build-init')
  async buildInitVault(
    @Req() req: Request,
    @Body()
    body: {
      ownerAddress: string;
      identityHashHex: string;
      maxTxXlm?: number;
      dailyCapXlm?: number;
      network?: string;
    },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const user = requireUser();
    const principal = getAuthPrincipalKey(user);
    stellarRateLimit(req, principal, 6);
    const ownerAddress = assertValidStellarAccount(body?.ownerAddress, 'ownerAddress');
    if (!body?.identityHashHex) {
      throw new BadRequestException('identityHashHex is required');
    }
    try {
      void bindStellarVaultForAuthenticatedUser({
        ownerAddress,
        network: body.network || networkHeader,
        user,
      }).catch(() => {});
      return await this.vault.buildInitVaultTransaction({
        ownerAddress,
        identityHashHex: body.identityHashHex,
        maxTxXlm: Number(body.maxTxXlm ?? 5),
        dailyCapXlm: Number(body.dailyCapXlm ?? 20),
        network: body.network || networkHeader,
        callerPrincipalKey: principal,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('vault/ensure-bridge-hopper')
  async ensureBridgeHopper(
    @Req() req: Request,
    @Body()
    body: {
      deviceOwnerG: string;
      vaultOwnerAddress?: string;
      network?: string;
    },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const user = requireUser();
    const principal = getAuthPrincipalKey(user);
    stellarRateLimit(req, principal, 6);
    const deviceOwnerG = assertValidStellarAccount(body?.deviceOwnerG, 'deviceOwnerG');
    const vaultOwnerAddress = body?.vaultOwnerAddress
      ? assertValidStellarAddress(body.vaultOwnerAddress, 'vaultOwnerAddress')
      : deviceOwnerG;
    try {
      return await this.vault.ensureBridgeHopperAccountOnLedger({
        deviceOwnerG,
        vaultOwnerAddress,
        network: body?.network || networkHeader,
        callerPrincipalKey: principal,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('vault/build-policy')
  async buildPolicy(
    @Req() req: Request,
    @Body()
    body: {
      ownerAddress: string;
      maxTxXlm: number;
      dailyCapXlm: number;
      paused?: boolean;
      network?: string;
    },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const user = requireUser();
    stellarRateLimit(req, getAuthPrincipalKey(user), 15);
    const ownerAddress = assertValidStellarAccount(body?.ownerAddress, 'ownerAddress');
    try {
      return await this.vault.buildUpdateVaultPolicyTransaction({
        ownerAddress,
        maxTxXlm: Number(body.maxTxXlm ?? 5),
        dailyCapXlm: Number(body.dailyCapXlm ?? 20),
        paused: Boolean(body.paused),
        network: body.network || networkHeader,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('vault/build-token-policy')
  async buildTokenPolicy(
    @Req() req: Request,
    @Body()
    body: {
      ownerAddress: string;
      tokenContractId: string;
      decimals?: number;
      maxTxUi: number;
      dailyCapUi: number;
      paused?: boolean;
      network?: string;
    },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const user = requireUser();
    stellarRateLimit(req, getAuthPrincipalKey(user), 15);
    const ownerAddress = assertValidStellarAccount(body?.ownerAddress, 'ownerAddress');
    const tokenContractId = String(body?.tokenContractId || '').trim();
    if (!isValidStellarContractId(tokenContractId)) {
      throw new BadRequestException('tokenContractId must be a valid Stellar contract ID (C...)');
    }
    try {
      return await this.vault.buildSetTokenPolicyTransaction({
        ownerAddress,
        tokenContractId,
        decimals: Number.isInteger(body.decimals) ? Number(body.decimals) : 7,
        maxTxUi: Number(body.maxTxUi ?? 5),
        dailyCapUi: Number(body.dailyCapUi ?? 25),
        paused: Boolean(body.paused),
        network: body.network || networkHeader,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('vault/build-owner-withdraw')
  async buildOwnerWithdraw(
    @Req() req: Request,
    @Body()
    body: {
      ownerAddress: string;
      tokenContractId: string;
      recipientAddress: string;
      amountBaseUnits: string;
      network?: string;
    },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const user = requireUser();
    stellarRateLimit(req, getAuthPrincipalKey(user), 15);
    const ownerAddress = assertValidStellarAccount(body?.ownerAddress, 'ownerAddress');
    const recipientAddress = assertValidStellarAddress(body?.recipientAddress, 'recipientAddress');
    const tokenContractId = String(body?.tokenContractId || '').trim();
    if (!isValidStellarContractId(tokenContractId)) {
      throw new BadRequestException('tokenContractId must be a valid Stellar contract ID (C...)');
    }
    let amountBaseUnits: bigint;
    try {
      amountBaseUnits = BigInt(body?.amountBaseUnits || '0');
    } catch {
      throw new BadRequestException('amountBaseUnits must be an integer string');
    }
    if (amountBaseUnits <= 0n) {
      throw new BadRequestException('amountBaseUnits must be positive');
    }
    try {
      return await this.vault.buildOwnerWithdrawTransaction({
        ownerAddress,
        tokenContractId,
        recipientAddress,
        amountBaseUnits,
        network: body.network || networkHeader,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('vault/build-deposit')
  async buildDepositToVault(
    @Req() req: Request,
    @Body()
    body: {
      ownerAddress: string;
      vaultOwnerAddress?: string;
      tokenContractId: string;
      amountBaseUnits: string;
      network?: string;
    },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const user = requireUser();
    const principal = getAuthPrincipalKey(user);
    stellarRateLimit(req, principal, 15);
    const ownerAddress = assertValidStellarAccount(body?.ownerAddress, 'ownerAddress');
    const vaultOwnerAddress = body?.vaultOwnerAddress
      ? assertValidStellarAddress(body.vaultOwnerAddress, 'vaultOwnerAddress')
      : ownerAddress;
    const tokenContractId = String(body?.tokenContractId || '').trim();
    if (!isValidStellarContractId(tokenContractId)) {
      throw new BadRequestException('tokenContractId must be a valid Stellar contract ID (C...)');
    }
    let amountBaseUnits: bigint;
    try {
      amountBaseUnits = BigInt(body?.amountBaseUnits || '0');
    } catch {
      throw new BadRequestException('amountBaseUnits must be an integer string');
    }
    if (amountBaseUnits <= 0n) {
      throw new BadRequestException('amountBaseUnits must be positive');
    }
    try {
      return await this.vault.buildDepositToVaultTransaction({
        ownerAddress,
        vaultOwnerAddress,
        tokenContractId,
        amountBaseUnits,
        network: body.network || networkHeader,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('vault/build-usdc-trustline')
  async buildUsdcTrustline(
    @Req() req: Request,
    @Body() body: { ownerAddress: string; network?: string },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const user = requireUser();
    stellarRateLimit(req, getAuthPrincipalKey(user), 12);
    const ownerAddress = assertValidStellarAccount(body?.ownerAddress, 'ownerAddress');
    try {
      return await this.vault.buildAddUsdcTrustlineTransaction({
        ownerAddress,
        network: body?.network || networkHeader,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('vault/relay-usdc-trustline')
  async relayUsdcTrustline(
    @Req() req: Request,
    @Body() body: { signedTransactionXdr: string; network?: string },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const user = requireUser();
    stellarRateLimit(req, getAuthPrincipalKey(user), 12);
    if (!body?.signedTransactionXdr) {
      throw new BadRequestException('signedTransactionXdr is required');
    }
    try {
      return await this.vault.relayClassicAddUsdcTrustlineTx({
        signedTransactionXdr: body.signedTransactionXdr,
        network: body?.network || networkHeader,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('vault/build-convert-xlm-to-usdc')
  async buildConvertXlmToUsdc(
    @Req() req: Request,
    @Body()
    body: {
      ownerAddress: string;
      destinationAmountUsdc: number;
      maxSendXlm?: number;
      network?: string;
    },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const user = requireUser();
    stellarRateLimit(req, getAuthPrincipalKey(user), 12);
    const ownerAddress = assertValidStellarAccount(body?.ownerAddress, 'ownerAddress');
    const destinationAmountUsdc = Number(body?.destinationAmountUsdc);
    if (!Number.isFinite(destinationAmountUsdc) || destinationAmountUsdc <= 0) {
      throw new BadRequestException('destinationAmountUsdc must be positive');
    }
    try {
      return await this.vault.buildConvertXlmToUsdcTransaction({
        ownerAddress,
        destinationAmountUsdc,
        maxSendXlm: body?.maxSendXlm ?? null,
        network: body?.network || networkHeader,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('vault/relay-convert-xlm-to-usdc')
  async relayConvertXlmToUsdc(
    @Req() req: Request,
    @Body() body: { signedTransactionXdr: string; network?: string },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const user = requireUser();
    stellarRateLimit(req, getAuthPrincipalKey(user), 12);
    if (!body?.signedTransactionXdr) {
      throw new BadRequestException('signedTransactionXdr is required');
    }
    try {
      return await this.vault.relayClassicXlmToUsdcConvertTx({
        signedTransactionXdr: body.signedTransactionXdr,
        network: body?.network || networkHeader,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('vault/build-sdex-swap')
  async buildSdexSwap(
    @Req() req: Request,
    @Body()
    body: {
      ownerAddress: string;
      fromSymbol: 'XLM' | 'USDC';
      toSymbol: 'XLM' | 'USDC';
      amountUi: number;
      slippageBps?: number;
      network?: string;
    },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const user = requireUser();
    stellarRateLimit(req, getAuthPrincipalKey(user), 12);
    const ownerAddress = assertValidStellarAccount(body?.ownerAddress, 'ownerAddress');
    const amountUi = Number(body?.amountUi);
    if (!Number.isFinite(amountUi) || amountUi <= 0) {
      throw new BadRequestException('amountUi must be positive');
    }
    try {
      return await this.vault.buildStellarSdexSwapTransaction({
        ownerAddress,
        fromSymbol: body.fromSymbol,
        toSymbol: body.toSymbol,
        amountUi,
        slippageBps: body.slippageBps,
        network: body?.network || networkHeader,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('vault/relay-sdex-swap')
  async relaySdexSwap(
    @Req() req: Request,
    @Body() body: { signedTransactionXdr: string; network?: string },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const user = requireUser();
    stellarRateLimit(req, getAuthPrincipalKey(user), 12);
    if (!body?.signedTransactionXdr) {
      throw new BadRequestException('signedTransactionXdr is required');
    }
    try {
      return await this.vault.relayClassicSdexSelfSwapTx({
        signedTransactionXdr: body.signedTransactionXdr,
        network: body?.network || networkHeader,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('vault/relay-fee-bump')
  async relayFeeBump(
    @Req() req: Request,
    @Body()
    body: {
      signedTransactionXdr: string;
      fundStarterDeposit?: boolean;
      vaultOwnerAddress?: string;
      network?: string;
    },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const user = requireUser();
    const principal = getAuthPrincipalKey(user);
    stellarRateLimit(req, principal, 15);
    if (!body?.signedTransactionXdr) {
      throw new BadRequestException('signedTransactionXdr is required');
    }
    try {
      const resolvedNet = this.vault.getNetwork(body.network || networkHeader);
      const envCfg = getStellarEnvironmentConfig(resolvedNet);
      const allowedDepositVaultIds: string[] = [];
      if (envCfg.factoryContractId && envCfg.networkPassphrase) {
        const ownKeys = [user.gmail, user.address, user.agentId, user.sub, principal].filter(Boolean);
        const boundOwner = resolveBoundStellarOwnerForUser(ownKeys);
        if (boundOwner && (isValidStellarAccountId(boundOwner) || isValidStellarContractId(boundOwner))) {
          allowedDepositVaultIds.push(
            deriveStellarVaultContractId(envCfg.factoryContractId, boundOwner, envCfg.networkPassphrase)
          );
        }
        const d1 = await lookupCrossChainBindingForUser({
          chain: 'stellar',
          network: resolvedNet,
          keys: ownKeys,
        }).catch(() => null);
        if (d1?.vault_address && isValidStellarContractId(d1.vault_address)) {
          allowedDepositVaultIds.push(d1.vault_address);
        }
      }
      return await this.vault.relayFeeBumpTransaction({
        signedTransactionXdr: body.signedTransactionXdr,
        fundStarterDeposit: body.fundStarterDeposit,
        allowedDepositVaultIds,
        network: resolvedNet,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('vault/execute-zk-withdraw')
  async executeZkWithdraw(
    @Req() req: Request,
    @Body()
    body: {
      ownerAddress: string;
      tokenContractId?: string;
      recipientAddress: string;
      amountBaseUnits: string;
      decimals?: number;
      symbol?: string;
      nonceHex: string;
      validUntil?: number | string | null;
      proofAHex: string;
      proofBHex: string;
      proofCHex: string;
      network?: string;
    },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const user = requireUser();
    stellarRateLimit(req, getAuthPrincipalKey(user), 20);
    const ownerAddress = assertValidStellarAddress(body?.ownerAddress, 'ownerAddress');
    const recipientAddress = assertValidStellarAddress(body?.recipientAddress, 'recipientAddress');
    let amountBaseUnits: bigint;
    try {
      amountBaseUnits = BigInt(body?.amountBaseUnits || '0');
    } catch {
      throw new BadRequestException('amountBaseUnits must be an integer string');
    }
    if (amountBaseUnits <= 0n) {
      throw new BadRequestException('amountBaseUnits must be positive');
    }
    if (!body?.nonceHex || !body?.proofAHex || !body?.proofBHex || !body?.proofCHex) {
      throw new BadRequestException('nonceHex, proofAHex, proofBHex, and proofCHex are required');
    }
    try {
      return await this.vault.executeZkWithdraw({
        ownerAddress,
        tokenContractId: body.tokenContractId,
        recipientAddress,
        amountBaseUnits,
        decimals: body.decimals,
        symbol: body.symbol,
        nonceHex: body.nonceHex,
        validUntil: body.validUntil,
        proofAHex: body.proofAHex,
        proofBHex: body.proofBHex,
        proofCHex: body.proofCHex,
        network: body.network || networkHeader,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Get('vault/:owner/history')
  async getVaultHistory(
    @Param('owner') owner: string,
    @Query('network') network?: string,
    @Query('limit') limit?: string,
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    requireUser();
    const cleanOwner = assertValidStellarAddress(owner, 'owner');
    return this.vault.getVaultHistory(cleanOwner, network || networkHeader, Number(limit || 10));
  }

  @Public()
  @Get('market')
  async getMarket(@Query('token') token?: string) {
    return this.vault.getStellarMarketOverview(token || 'XLM');
  }

  @Public()
  @Get('alerts/feed')
  getAlertsFeed() {
    const config = this.alerts.getPublicConfig();
    return {
      ok: true,
      chain: 'stellar',
      feed: this.alerts.getFeed(),
      config,
      latestScoutReport: this.alerts.getLatestScoutReport(),
      watchers: {
        poolScoutEnabled: config.dailyBriefEnabled,
        spikeMonitorEnabled: config.spikeMonitorEnabled,
        treasuryWatcherEnabled: config.treasuryWatcherEnabled,
        anyActive:
          config.dailyBriefEnabled ||
          config.spikeMonitorEnabled ||
          config.treasuryWatcherEnabled,
      },
    };
  }

  @Public()
  @Get('watchers/status')
  getWatchersStatus() {
    const config = this.alerts.getPublicConfig();
    return {
      ok: true,
      chain: 'stellar',
      poolScoutEnabled: config.dailyBriefEnabled,
      spikeMonitorEnabled: config.spikeMonitorEnabled,
      treasuryWatcherEnabled: config.treasuryWatcherEnabled,
      watchlistTokens: config.watchlistTokens,
      hasDiscordWebhook: config.hasDiscordWebhook,
      hasTelegramConfig: config.hasTelegramConfig,
      anyActive:
        config.dailyBriefEnabled ||
        config.spikeMonitorEnabled ||
        config.treasuryWatcherEnabled,
    };
  }

  @Post('watchers/toggle')
  toggleWatchers(
    @Req() req: Request,
    @Body()
    body: {
      enabled?: boolean;
      poolScoutEnabled?: boolean;
      spikeMonitorEnabled?: boolean;
      treasuryWatcherEnabled?: boolean;
    }
  ) {
    const user = requireUser();
    stellarRateLimit(req, getAuthPrincipalKey(user), 30);
    const hasGlobal = typeof body?.enabled === 'boolean';
    const nextPool =
      typeof body?.poolScoutEnabled === 'boolean'
        ? body.poolScoutEnabled
        : hasGlobal
          ? body.enabled
          : undefined;
    const nextSpike =
      typeof body?.spikeMonitorEnabled === 'boolean'
        ? body.spikeMonitorEnabled
        : hasGlobal
          ? body.enabled
          : undefined;
    const nextTreasury =
      typeof body?.treasuryWatcherEnabled === 'boolean'
        ? body.treasuryWatcherEnabled
        : hasGlobal
          ? body.enabled
          : undefined;

    this.alerts.updateConfig({
      ...(nextPool !== undefined ? { dailyBriefEnabled: nextPool } : {}),
      ...(nextSpike !== undefined ? { spikeMonitorEnabled: nextSpike } : {}),
      ...(nextTreasury !== undefined ? { treasuryWatcherEnabled: nextTreasury } : {}),
    });
    return this.getWatchersStatus();
  }

  @Post('watchers/watchlist/add')
  addWatchlistTokens(
    @Req() req: Request,
    @Body() body: { tokens?: string[]; token?: string }
  ) {
    const user = requireUser();
    stellarRateLimit(req, getAuthPrincipalKey(user), 30);
    const list = [
      ...(Array.isArray(body?.tokens) ? body.tokens : []),
      ...(typeof body?.token === 'string' && body.token.trim() ? [body.token] : []),
    ];
    if (list.length === 0) {
      throw new BadRequestException(
        'Provide at least one Stellar token symbol (e.g. XLM, AQUA, SHX) or C... SAC contract.'
      );
    }
    return this.alerts.addWatchlistItems(list);
  }

  @Post('watchers/watchlist/remove')
  removeWatchlistTokens(
    @Req() req: Request,
    @Body() body: { tokens?: string[]; token?: string }
  ) {
    const user = requireUser();
    stellarRateLimit(req, getAuthPrincipalKey(user), 30);
    const list = [
      ...(Array.isArray(body?.tokens) ? body.tokens : []),
      ...(typeof body?.token === 'string' && body.token.trim() ? [body.token] : []),
    ];
    if (list.length === 0) {
      throw new BadRequestException('Provide at least one Stellar token symbol to remove.');
    }
    return this.alerts.removeWatchlistItems(list);
  }

  @Post('scout/config')
  updateScoutConfig(
    @Req() req: Request,
    @Body()
    body: {
      rules?: Partial<StellarPoolScoutRules>;
      watchlistTokens?: string[];
      spikeAlertThresholdPct?: number;
      dailyBriefEnabled?: boolean;
      dailyBriefIntervalMinutes?: number;
      spikeMonitorEnabled?: boolean;
      spikeCheckIntervalMinutes?: number;
      treasuryWatcherEnabled?: boolean;
      discordWebhookUrl?: string;
      clearDiscordWebhook?: boolean;
      telegramBotToken?: string;
      telegramChatId?: string;
      clearTelegramConfig?: boolean;
    }
  ) {
    const user = requireUser();
    stellarRateLimit(req, getAuthPrincipalKey(user), 20);
    return {
      ok: true,
      chain: 'stellar',
      config: this.alerts.updateConfig(body || {}),
    };
  }

  @Post('scout/run')
  async runScoutNow(
    @Req() req: Request,
    @Body() body?: { rules?: Partial<StellarPoolScoutRules> }
  ) {
    const user = requireUser();
    stellarRateLimit(req, getAuthPrincipalKey(user), 10);
    return this.alerts.runDailyBriefNow('stellar_manual', body?.rules);
  }

  @Post('vault/faucet')
  async testnetFaucet(
    @Req() req: Request,
    @Body() body: { ownerAddress: string; amountXlm?: number; network?: string },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const user = requireUser();
    stellarRateLimit(req, getAuthPrincipalKey(user), 5);
    const reqNet = String(body?.network || networkHeader || 'testnet').toLowerCase();
    if (reqNet !== 'testnet') {
      throw new BadRequestException('Testnet XLM faucet is only available on Stellar Testnet.');
    }
    const ownerAddress = assertValidStellarAccount(body?.ownerAddress, 'ownerAddress');
    try {
      return await this.vault.fundTestnetVaultFaucet({
        ownerAddress,
        amountXlm: body?.amountXlm,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  // --------------------------------------------------------------------------
  // On-Chain Soroban WebAuthn P-256 (CAP-0051) Passkey Smart-Account Guardrails
  // --------------------------------------------------------------------------

  @Get('passkey/:accountId')
  async getPasskeyAccount(
    @Param('accountId') accountId: string,
    @Query('network') network?: string,
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    requireUser();
    const cleanId = String(accountId || '').trim();
    if (!isValidStellarContractId(cleanId)) {
      throw new BadRequestException('accountId must be a valid Stellar contract ID (C...)');
    }
    try {
      return await this.passkey.getPasskeyAccountStatus(cleanId, network || networkHeader);
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('passkey/deploy')
  async deployPasskeyAccount(
    @Req() req: Request,
    @Body()
    body: {
      credentialIdHex: string;
      publicKeySec1Hex: string;
      recoveryEd25519?: string | null;
      network?: string;
    },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const user = requireUser();
    const principal = getAuthPrincipalKey(user);
    stellarRateLimit(req, principal, 8);
    if (!body?.credentialIdHex || !body?.publicKeySec1Hex) {
      throw new BadRequestException('credentialIdHex and publicKeySec1Hex are required.');
    }
    try {
      const saltSeed = `${user.gmail || principal}:${body.credentialIdHex.slice(0, 24)}`;
      const res = await this.passkey.deployPasskeyAccount({
        credentialIdHex: body.credentialIdHex,
        publicKeySec1Hex: body.publicKeySec1Hex,
        recoveryEd25519: body.recoveryEd25519 ?? null,
        saltSeed,
        network: body.network || networkHeader,
      });
      if (res.passkeyAccountId) {
        const ownKeys = [user.gmail, user.address, user.agentId, principal].filter(Boolean);
        bindStellarOwnerForUser(ownKeys, res.passkeyAccountId);
        void bindStellarVaultForAuthenticatedUser({
          ownerAddress: res.passkeyAccountId,
          network: body.network || networkHeader,
          user,
        }).catch(() => {});
      }
      return res;
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('passkey/prepare-action')
  async preparePasskeyAction(
    @Req() req: Request,
    @Body()
    body: {
      passkeyAccountId: string;
      action: StellarPasskeyActionName;
      vaultContractId?: string;
      payload?: Record<string, any>;
      network?: string;
    },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const user = requireUser();
    const principal = getAuthPrincipalKey(user);
    stellarRateLimit(req, principal, 20);
    if (!body?.passkeyAccountId || !isValidStellarContractId(body.passkeyAccountId)) {
      throw new BadRequestException('passkeyAccountId must be a valid Stellar contract ID (C...)');
    }
    if (!body?.action) {
      throw new BadRequestException('action is required');
    }
    try {
      return await this.passkey.preparePasskeyAuthorizedAction({
        principalKey: principal,
        passkeyAccountId: body.passkeyAccountId.trim(),
        action: body.action,
        vaultContractId: body.vaultContractId?.trim(),
        payload: body.payload || {},
        network: body.network || networkHeader,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('passkey/submit-action')
  async submitPasskeyAction(
    @Req() req: Request,
    @Body()
    body: {
      authTicket: string;
      signatureType?: 'webauthn' | 'recovery_ed25519';
      webauthn?: {
        credentialIdHex: string;
        authenticatorDataHex: string;
        clientDataJsonHex: string;
        signature64Hex: string;
      };
      recoveryEd25519?: {
        publicKeyHex: string;
        signature64Hex: string;
      };
    }
  ) {
    const user = requireUser();
    const principal = getAuthPrincipalKey(user);
    stellarRateLimit(req, principal, 20);
    if (!body?.authTicket) {
      throw new BadRequestException('authTicket is required');
    }
    try {
      return await this.passkey.submitPasskeyAuthorizedAction({
        principalKey: principal,
        authTicket: body.authTicket,
        signatureType: body.signatureType === 'recovery_ed25519' ? 'recovery_ed25519' : 'webauthn',
        webauthn: body.webauthn,
        recoveryEd25519: body.recoveryEd25519,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }
}
