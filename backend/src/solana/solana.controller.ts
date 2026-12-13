import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from '@solana/web3.js';
import { Public } from '../auth/auth.guard.js';
import { CoinGeckoAnalystService } from './coingecko-analyst.service.js';
import { SolanaAgentService } from './solana-agent.service.js';
import { SolanaGuardService, type GuardPolicy } from './solana-guard.service.js';
import {
  SolanaVaultService,
  bindSolanaOwnerForUser,
  deriveSolanaVaultPdas,
} from './solana-vault.service.js';

function assertValidSolanaAddress(value: string | undefined, fieldName: string): string {
  const clean = String(value || '').trim();
  if (!clean || clean.startsWith('0x') || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(clean)) {
    throw new BadRequestException(`${fieldName} must be a valid base58 Solana address (not a 0x address)`);
  }
  try {
    return new PublicKey(clean).toBase58();
  } catch {
    throw new BadRequestException(`${fieldName} is not a valid Solana public key`);
  }
}

@Public()
@Controller('api/solana')
export class SolanaController {
  constructor(
    private readonly coingecko: CoinGeckoAnalystService,
    private readonly guard: SolanaGuardService,
    private readonly vault: SolanaVaultService,
    private readonly agent: SolanaAgentService
  ) {}

  @Get('status')
  async getStatus() {
    return this.vault.getRailStatus();
  }

  @Get('vault/:owner')
  async getVault(@Param('owner') owner: string) {
    const cleanOwner = assertValidSolanaAddress(owner, 'owner');
    return this.vault.getVaultByOwner(cleanOwner);
  }

  @Post('vault/build-init')
  async buildInitVault(
    @Body()
    body: {
      ownerAddress: string;
      identityHashHex: string;
      maxTxSol: number;
      dailyCapSol: number;
      initialDepositSol?: number;
      sponsored?: boolean;
    }
  ) {
    if (!body?.ownerAddress || !body?.identityHashHex) {
      throw new BadRequestException('ownerAddress and identityHashHex are required');
    }
    return this.vault.buildInitVaultTransaction({
      ownerAddress: body.ownerAddress,
      identityHashHex: body.identityHashHex,
      maxTxSol: Number(body.maxTxSol || 0.02),
      dailyCapSol: Number(body.dailyCapSol || 0.1),
      initialDepositSol: body.initialDepositSol !== undefined ? Number(body.initialDepositSol) : undefined,
      sponsored: body.sponsored !== false,
    });
  }

  @Post('vault/build-policy')
  async buildUpdatePolicy(
    @Body()
    body: {
      ownerAddress: string;
      maxTxSol: number;
      dailyCapSol: number;
      paused: boolean;
      sponsored?: boolean;
    }
  ) {
    if (!body?.ownerAddress) throw new BadRequestException('ownerAddress is required');
    return this.vault.buildUpdatePolicyTransaction({
      ownerAddress: body.ownerAddress,
      maxTxSol: Number(body.maxTxSol),
      dailyCapSol: Number(body.dailyCapSol),
      paused: Boolean(body.paused),
      sponsored: body.sponsored !== false,
    });
  }

  @Post('vault/build-owner-withdraw')
  async buildOwnerWithdraw(
    @Body()
    body: {
      ownerAddress: string;
      recipientAddress: string;
      amountSol: number;
      sponsored?: boolean;
    }
  ) {
    if (!body?.ownerAddress || !body?.recipientAddress) {
      throw new BadRequestException('ownerAddress and recipientAddress are required');
    }
    return this.vault.buildOwnerWithdrawTransaction({
      ownerAddress: body.ownerAddress,
      recipientAddress: body.recipientAddress,
      amountSol: Number(body.amountSol),
      sponsored: body.sponsored !== false,
    });
  }

  @Post('vault/bind-session')
  async bindSessionOwner(
    @Body() body: { ownerAddress: string; userKeys?: string[] }
  ) {
    const cleanOwner = String(body?.ownerAddress || '').trim();
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(cleanOwner)) {
      throw new BadRequestException('Valid base58 ownerAddress is required');
    }
    bindSolanaOwnerForUser(Array.isArray(body?.userKeys) ? body.userKeys : [], cleanOwner);
    return { ok: true, ownerAddress: cleanOwner };
  }

  @Post('vault/relay-sponsored')
  async relaySponsoredOwnerTx(@Body() body: { transactionBase64: string }) {
    if (!body?.transactionBase64) {
      throw new BadRequestException('transactionBase64 is required');
    }
    return this.vault.relaySponsoredOwnerTransaction(body.transactionBase64);
  }

  @Post('vault/execute-zk-withdraw')
  async executeZkWithdraw(
    @Body()
    body: {
      ownerAddress: string;
      recipientAddress: string;
      amountLamports: string;
      nonceHex: string;
      proofAHex: string;
      proofBHex: string;
      proofCHex: string;
      targetTokenGuard?: string;
    }
  ) {
    if (
      !body?.ownerAddress ||
      !body?.recipientAddress ||
      !body?.amountLamports ||
      !body?.nonceHex ||
      !body?.proofAHex ||
      !body?.proofBHex ||
      !body?.proofCHex
    ) {
      throw new BadRequestException(
        'ownerAddress, recipientAddress, amountLamports, nonceHex, proofAHex, proofBHex, and proofCHex are required'
      );
    }

    // Optional CoinGecko pre-flight token guard check before relaying proof on-chain
    if (body.targetTokenGuard) {
      const dd = await this.guard.runTokenDueDiligence(body.targetTokenGuard);
      if (dd.verdict === 'BLOCK') {
        throw new BadRequestException({
          error: 'COINGECKO_GUARD_BLOCKED',
          verdict: dd.verdict,
          flags: dd.flags,
          summary: dd.summary,
          citations: dd.citations,
        });
      }
    }

    return this.vault.relayWithdrawWithProof({
      ownerAddress: body.ownerAddress,
      recipientAddress: body.recipientAddress,
      amountLamports: BigInt(body.amountLamports),
      nonceHex: body.nonceHex,
      proofAHex: body.proofAHex,
      proofBHex: body.proofBHex,
      proofCHex: body.proofCHex,
    });
  }

  @Post('coingecko/due-diligence')
  async dueDiligence(@Body() body: { token: string; policy?: Partial<GuardPolicy> }) {
    const token = String(body?.token || '').trim();
    if (!token) throw new BadRequestException('token symbol or Solana mint is required');
    try {
      return await this.guard.runTokenDueDiligence(token, body.policy);
    } catch (err: any) {
      throw new BadRequestException(err?.message || `Could not audit Solana token "${token}"`);
    }
  }

  @Post('coingecko/price-check')
  async priceCheck(
    @Body()
    body: {
      inputToken: string;
      outputToken: string;
      amountIn: number;
      quotedOutputAmount?: number;
      simulatedBadQuotePct?: number;
      policy?: Partial<GuardPolicy>;
    }
  ) {
    const inputToken = String(body?.inputToken || '').trim();
    const outputToken = String(body?.outputToken || '').trim();
    const amountIn = Number(body?.amountIn);
    if (!inputToken || !outputToken || !Number.isFinite(amountIn) || amountIn <= 0) {
      throw new BadRequestException('inputToken, outputToken, and positive amountIn are required');
    }
    try {
      return await this.guard.checkAgentTradePriceSanity({
        ...body,
        inputToken,
        outputToken,
        amountIn,
      });
    } catch (err: any) {
      throw new BadRequestException(err?.message || 'Price-sanity check failed');
    }
  }

  @Post('coingecko/why-moved')
  async whyMoved(@Body() body: { token: string }) {
    const token = String(body?.token || '').trim();
    if (!token) throw new BadRequestException('token is required');
    try {
      return await this.guard.explainTokenMove(token);
    } catch (err: any) {
      throw new BadRequestException(err?.message || `Could not explain move for "${token}"`);
    }
  }

  @Get('coingecko/pool-scout')
  async poolScout(
    @Query('minReserveUsd') minReserveUsd?: string,
    @Query('minVolume24hUsd') minVolume24hUsd?: string,
    @Query('onlyNew') onlyNew?: string
  ) {
    return this.guard.scoutNewSolanaPools({
      minReserveUsd: minReserveUsd ? Number(minReserveUsd) : undefined,
      minVolume24hUsd: minVolume24hUsd ? Number(minVolume24hUsd) : undefined,
      onlyNew: onlyNew === 'true' || onlyNew === '1',
    });
  }

  @Get('treasury/:address')
  async auditTreasury(
    @Param('address') address: string,
    @Query('cluster') cluster?: string
  ) {
    const cleanAddr = assertValidSolanaAddress(address, 'address');
    const resolvedCluster =
      cluster === 'mainnet-beta' ? 'mainnet-beta' : this.vault.getCluster();
    return this.guard.auditSolanaTreasury(cleanAddr, resolvedCluster);
  }

  @Post('agent/chat')
  async chat(
    @Body()
    body: {
      message: string;
      ownerAddress?: string;
      history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    }
  ) {
    if (!body?.message?.trim()) {
      throw new BadRequestException('message is required');
    }
    return this.agent.runTurn({
      message: body.message.trim(),
      ownerAddress: body.ownerAddress?.trim() || undefined,
      history: body.history,
    });
  }

  /**
   * Solana Actions / Blinks spec endpoint: allows funding any iWallet Solana ZK Vault
   * Treasury PDA directly from any Blink-compatible wallet or client, with live CoinGecko
   * USD valuation displayed in the action metadata.
   */
  @Get('actions/fund-vault')
  @Header('X-Action-Version', '2.1.3')
  @Header('X-Blockchain-Ids', 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1')
  async getFundVaultBlink(@Query('owner') owner?: string) {
    const programId = this.vault.getProgramId();
    const solPrice = await this.coingecko
      .getSimplePrices(['solana'], ['usd'])
      .then((r) => Number(r.data?.solana?.usd ?? 0))
      .catch(() => 0);
    const validOwner = owner ? assertValidSolanaAddress(owner, 'owner') : null;
    const treasuryAddr =
      programId && validOwner
        ? deriveSolanaVaultPdas(programId, new PublicKey(validOwner)).treasuryPda.toBase58()
        : null;

    return {
      type: 'action',
      icon: 'https://iwalletfi.vercel.app/favicon.ico',
      title: 'Fund iWallet Solana ZK Vault',
      description: `Deposit Devnet SOL into a non-custodial BN254 Groth16 spend-policy Treasury PDA${
        treasuryAddr ? ` (${treasuryAddr.slice(0, 8)}...)` : ''
      }. Live SOL price via CoinGecko API: $${solPrice ? solPrice.toFixed(2) : 'N/A'}.`,
      label: 'Deposit 0.1 SOL',
      links: {
        actions: [
          {
            label: `Deposit 0.1 SOL (~$${(0.1 * solPrice).toFixed(2)})`,
            href: `/api/solana/actions/fund-vault?owner=${encodeURIComponent(owner || '')}&amount=0.1`,
          },
          {
            label: `Deposit 0.25 SOL (~$${(0.25 * solPrice).toFixed(2)})`,
            href: `/api/solana/actions/fund-vault?owner=${encodeURIComponent(owner || '')}&amount=0.25`,
          },
        ],
      },
    };
  }

  @Post('actions/fund-vault')
  @Header('X-Action-Version', '2.1.3')
  @Header('X-Blockchain-Ids', 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1')
  async postFundVaultBlink(
    @Query('owner') owner: string,
    @Query('amount') amountStr: string,
    @Body() body: { account: string }
  ) {
    const programId = this.vault.getProgramId();
    if (!programId) throw new BadRequestException('SOLANA_VAULT_PROGRAM_ID not configured');
    if (!owner || !body?.account) {
      throw new BadRequestException('owner query param and body.account are required');
    }
    const amountSol = Math.max(0.001, Number(amountStr || 0.1));
    const payer = new PublicKey(body.account);
    const { treasuryPda } = deriveSolanaVaultPdas(programId, new PublicKey(owner));

    const connection = this.vault.getConnection();
    const { blockhash } = await connection.getLatestBlockhash('confirmed');
    const tx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: payer,
        toPubkey: treasuryPda,
        lamports: Math.round(amountSol * LAMPORTS_PER_SOL),
      })
    );
    tx.recentBlockhash = blockhash;
    tx.feePayer = payer;

    return {
      transaction: tx.serialize({ requireAllSignatures: false }).toString('base64'),
      message: `Deposit ${amountSol} SOL into iWallet ZK Vault Treasury ${treasuryPda.toBase58()}`,
    };
  }
}
