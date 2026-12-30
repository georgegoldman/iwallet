import { Inject, Injectable, Optional } from '@nestjs/common';
import type { AuthUser } from '../auth/user-context.js';
import {
  bindCardanoAccountForAuthenticatedUser,
  lookupCrossChainBindingForUser,
  resolveCrossChainRecipient,
} from '../cross-chain/cross-chain-directory.js';
import {
  buildPlatformFeeReceipt,
  computePlatformFeeBigInt,
  recordPlatformFeeEvent,
  resolveAssetNotionalUsd,
  type PlatformFeeReceipt,
} from '../fees/platform-fee.js';
import {
  getCardanoBlockfrostProjectId,
  getCardanoFeeTreasuryAddress,
  getCardanoKoiosBaseUrl,
} from '../utils/constants.js';
import {
  CARDANO_DEFAULT_COINS_PER_UTXO_BYTE,
  CARDANO_DEFAULT_MIN_FEE_A,
  CARDANO_DEFAULT_MIN_FEE_B,
  CARDANO_EXPLORER_BASE_URL,
  CARDANO_LOVELACE_DECIMALS,
  CARDANO_MIN_ADA_OUTPUT_LOVELACE,
  adaToLovelace,
  buildUnsignedCardanoAdaTransfer,
  computeCardanoTxHash,
  decodeCardanoAssetNameUtf8,
  hexToBytes,
  isValidCardanoMainnetAddress,
  lovelaceToAda,
  normalizeCardanoMainnetAddress,
  type CardanoUtxoAsset,
  type CardanoUtxoInput,
} from './cardano-primitives.js';

export interface CardanoTokenBalanceItem {
  symbol: string;
  name: string;
  decimals: number;
  isNative: boolean;
  policyId: string | null;
  assetNameHex: string | null;
  fingerprint: string | null;
  rawBalance: string;
  balance: number;
}

export interface CardanoPortfolioSnapshot {
  chain: 'cardano';
  network: 'mainnet';
  name: 'Cardano';
  nativeSymbol: 'ADA';
  explorerBaseUrl: string;
  address: string;
  rpcHealthy: boolean;
  provider: 'koios' | 'blockfrost';
  utxoCount: number;
  adaLovelace: string;
  adaBalance: number;
  balances: CardanoTokenBalanceItem[];
  error?: string;
}

export interface PreparedZeroDeployCardanoTransfer {
  chain: 'cardano';
  network: 'mainnet';
  deploymentMode: 'zero_deploy_mainnet';
  deploymentCostUsd: 0;
  fromAddress: string;
  recipientAddress: string;
  recipientDisplay: string;
  recipientHandle: string | null;
  asset: 'ADA';
  decimals: 6;
  grossAmount: number;
  netAmount: number;
  grossLovelace: string;
  netLovelace: string;
  networkFeeLovelace: string;
  networkFeeAda: number;
  changeLovelace: string;
  ttlSlot: number;
  unsignedTxHex: string;
  txHash: string;
  platformFee: PlatformFeeReceipt;
  onChainPlatformFeeIncluded: boolean;
  explorerBaseUrl: string;
}

export interface CardanoRailServiceDeps {
  fetchFn?: typeof fetch;
  resolveRecipientFn?: typeof resolveCrossChainRecipient;
  koiosBaseUrl?: string;
  blockfrostProjectId?: string;
}

const KNOWN_CARDANO_STABLE_DECIMALS: Record<string, number> = {
  USDM: 6,
  DJED: 6,
  USDA: 6,
  IUSD: 6,
  SHEN: 6,
  MIN: 6,
  IAG: 6,
  WMTX: 6,
  WMT: 6,
  AGIX: 8,
  SNEK: 0,
  HOSKY: 0,
};

@Injectable()
export class CardanoRailService {
  private readonly fetchImpl: typeof fetch;
  private readonly resolveRecipientImpl: typeof resolveCrossChainRecipient;
  private readonly koiosOverride?: string;
  private readonly blockfrostOverride?: string;

  constructor(@Optional() @Inject('CARDANO_RAIL_DEPS') deps?: CardanoRailServiceDeps) {
    this.fetchImpl = deps?.fetchFn ?? fetch;
    this.resolveRecipientImpl = deps?.resolveRecipientFn ?? resolveCrossChainRecipient;
    this.koiosOverride = deps?.koiosBaseUrl;
    this.blockfrostOverride = deps?.blockfrostProjectId;
  }

  private getKoiosBase(): string {
    return (this.koiosOverride || getCardanoKoiosBaseUrl()).replace(/\/+$/, '');
  }

  private getBlockfrostKey(): string {
    return (this.blockfrostOverride ?? getCardanoBlockfrostProjectId()).trim();
  }

  private async koiosPost<T = any>(path: string, body: unknown, timeoutMs = 8_500): Promise<T> {
    const url = `${this.getKoiosBase()}${path}`;
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Koios HTTP ${res.status} on ${path}: ${txt.slice(0, 180)}`);
    }
    return (await res.json()) as T;
  }

  private async koiosGet<T = any>(path: string, timeoutMs = 8_500): Promise<T> {
    const url = `${this.getKoiosBase()}${path}`;
    const res = await this.fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Koios HTTP ${res.status} on ${path}: ${txt.slice(0, 180)}`);
    }
    return (await res.json()) as T;
  }

  private async blockfrostGet<T = any>(path: string, timeoutMs = 8_500): Promise<T> {
    const key = this.getBlockfrostKey();
    if (!key) throw new Error('Blockfrost project ID is not configured.');
    const res = await this.fetchImpl(`https://cardano-mainnet.blockfrost.io/api/v0${path}`, {
      method: 'GET',
      headers: {
        project_id: key,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Blockfrost HTTP ${res.status} on ${path}: ${txt.slice(0, 180)}`);
    }
    return (await res.json()) as T;
  }

  getRailStatus() {
    const blockfrostConfigured = Boolean(this.getBlockfrostKey());
    return {
      ok: true,
      chain: 'cardano' as const,
      network: 'mainnet' as const,
      name: 'Cardano',
      nativeSymbol: 'ADA',
      decimals: CARDANO_LOVELACE_DECIMALS,
      deploymentMode: 'zero_deploy_mainnet' as const,
      deploymentCostUsd: 0,
      minUtxoAda: lovelaceToAda(CARDANO_MIN_ADA_OUTPUT_LOVELACE),
      nearIntentsBlockchain: 'cardano',
      nearIntentsAssetId: 'nep141:cardano.omft.near',
      explorerBaseUrl: CARDANO_EXPLORER_BASE_URL,
      provider: blockfrostConfigured ? 'blockfrost+koios' : 'koios',
      koiosBaseUrl: this.getKoiosBase(),
      blockfrostConfigured,
      feeTreasuryAddress: getCardanoFeeTreasuryAddress(),
      supportedCip30Wallets: ['eternl', 'lace', 'vespr', 'yoroi', 'nami', 'typhon', 'gerowallet', 'begin'],
    };
  }

  async bindCardanoAddressForUser(params: { user: AuthUser; cardanoAddress: string }) {
    const norm = normalizeCardanoMainnetAddress(params.cardanoAddress);
    if (!norm) {
      throw new Error(
        'cardanoAddress must be a valid Cardano Mainnet Shelley payment address (addr1…) or CIP-30 hex address.'
      );
    }
    const binding = await bindCardanoAccountForAuthenticatedUser({
      cardanoAddress: norm.address,
      user: {
        gmail: params.user.gmail,
        address: params.user.address,
        agentId: params.user.agentId,
        sub: params.user.sub,
      },
    });
    return {
      ok: true,
      chain: 'cardano' as const,
      network: 'mainnet' as const,
      deploymentMode: 'zero_deploy_mainnet' as const,
      deploymentCostUsd: 0,
      cardanoAddress: norm.address,
      handle: binding?.handle ? `@${binding.handle}` : null,
      domain: binding?.suins_name || null,
      binding,
    };
  }

  async getBoundCardanoAddressForUser(user: AuthUser): Promise<string | null> {
    const binding = await lookupCrossChainBindingForUser({
      chain: 'cardano',
      network: 'mainnet',
      keys: [user.gmail, user.agentId, user.address, user.sub],
    });
    const addr = binding?.vault_address || binding?.owner_address || null;
    return addr && isValidCardanoMainnetAddress(addr) ? addr.toLowerCase() : null;
  }

  async fetchUtxos(rawAddress: string): Promise<{
    utxos: CardanoUtxoInput[];
    provider: 'koios' | 'blockfrost';
  }> {
    const norm = normalizeCardanoMainnetAddress(rawAddress);
    if (!norm) {
      throw new Error(`Invalid Cardano Mainnet address: "${rawAddress}"`);
    }

    // 1. Prefer Koios (free public Mainnet REST, no API key required)
    try {
      const rows = await this.koiosPost<
        Array<{
          tx_hash?: string;
          tx_index?: number;
          value?: string;
          asset_list?: Array<{
            policy_id?: string;
            asset_name?: string;
            quantity?: string;
            decimals?: number;
          }>;
        }>
      >('/address_utxos', {
        _addresses: [norm.address],
        _extended: true,
      });

      const list = Array.isArray(rows) ? rows : [];
      const utxos: CardanoUtxoInput[] = list
        .filter((u) => typeof u.tx_hash === 'string' && /^[0-9a-fA-F]{64}$/.test(u.tx_hash))
        .map((u) => ({
          txHash: u.tx_hash!.toLowerCase(),
          txIndex: Number(u.tx_index ?? 0),
          lovelace: BigInt(String(u.value || '0')),
          assets: Array.isArray(u.asset_list)
            ? u.asset_list
                .filter((a) => a.policy_id && /^[0-9a-fA-F]{56}$/.test(a.policy_id))
                .map((a) => ({
                  policyId: a.policy_id!.toLowerCase(),
                  assetNameHex: String(a.asset_name || '').toLowerCase(),
                  quantity: BigInt(String(a.quantity || '0')),
                }))
            : [],
        }));
      return { utxos, provider: 'koios' };
    } catch (koiosErr) {
      if (!this.getBlockfrostKey()) {
        throw koiosErr;
      }
    }

    // 2. Blockfrost fallback when configured
    const bfRows = await this.blockfrostGet<
      Array<{
        tx_hash?: string;
        output_index?: number;
        amount?: Array<{ unit: string; quantity: string }>;
      }>
    >(`/addresses/${encodeURIComponent(norm.address)}/utxos?count=100`);

    const utxos: CardanoUtxoInput[] = (Array.isArray(bfRows) ? bfRows : [])
      .filter((u) => typeof u.tx_hash === 'string' && /^[0-9a-fA-F]{64}$/.test(u.tx_hash))
      .map((u) => {
        let lovelace = 0n;
        const assets: CardanoUtxoAsset[] = [];
        for (const amt of u.amount || []) {
          if (amt.unit === 'lovelace') {
            lovelace += BigInt(amt.quantity || '0');
          } else if (amt.unit.length >= 56) {
            assets.push({
              policyId: amt.unit.slice(0, 56).toLowerCase(),
              assetNameHex: amt.unit.slice(56).toLowerCase(),
              quantity: BigInt(amt.quantity || '0'),
            });
          }
        }
        return {
          txHash: u.tx_hash!.toLowerCase(),
          txIndex: Number(u.output_index ?? 0),
          lovelace,
          assets,
        };
      });

    return { utxos, provider: 'blockfrost' };
  }

  async getPortfolio(rawAddress: string): Promise<CardanoPortfolioSnapshot> {
    const norm = normalizeCardanoMainnetAddress(rawAddress);
    if (!norm) {
      throw new Error(`Invalid Cardano Mainnet address: "${rawAddress}"`);
    }

    try {
      const { utxos, provider } = await this.fetchUtxos(norm.address);
      let totalLovelace = 0n;
      const assetTotals = new Map<
        string,
        { policyId: string; assetNameHex: string; raw: bigint }
      >();

      for (const u of utxos) {
        totalLovelace += u.lovelace;
        for (const a of u.assets) {
          if (a.quantity <= 0n) continue;
          const key = `${a.policyId}:${a.assetNameHex}`;
          const prev = assetTotals.get(key);
          if (prev) {
            prev.raw += a.quantity;
          } else {
            assetTotals.set(key, {
              policyId: a.policyId,
              assetNameHex: a.assetNameHex,
              raw: a.quantity,
            });
          }
        }
      }

      const adaBalance = lovelaceToAda(totalLovelace);
      const balances: CardanoTokenBalanceItem[] = [
        {
          symbol: 'ADA',
          name: 'Cardano',
          decimals: CARDANO_LOVELACE_DECIMALS,
          isNative: true,
          policyId: null,
          assetNameHex: null,
          fingerprint: null,
          rawBalance: totalLovelace.toString(),
          balance: adaBalance,
        },
      ];

      // Include up to 24 non-zero Cardano Native Tokens (CNTs)
      const cntList = Array.from(assetTotals.values())
        .sort((a, b) => (b.raw > a.raw ? 1 : b.raw < a.raw ? -1 : 0))
        .slice(0, 24);
      for (const cnt of cntList) {
        const display = decodeCardanoAssetNameUtf8(cnt.assetNameHex) || cnt.policyId.slice(0, 8);
        const upper = display.toUpperCase();
        const decimals = KNOWN_CARDANO_STABLE_DECIMALS[upper] ?? 0;
        const divisor = 10 ** decimals;
        const human =
          decimals > 0
            ? Number((Number(cnt.raw) / divisor).toFixed(Math.min(6, decimals)))
            : Number(cnt.raw);
        balances.push({
          symbol: display.slice(0, 16),
          name: display,
          decimals,
          isNative: false,
          policyId: cnt.policyId,
          assetNameHex: cnt.assetNameHex,
          fingerprint: null,
          rawBalance: cnt.raw.toString(),
          balance: Number.isFinite(human) ? human : 0,
        });
      }

      return {
        chain: 'cardano',
        network: 'mainnet',
        name: 'Cardano',
        nativeSymbol: 'ADA',
        explorerBaseUrl: CARDANO_EXPLORER_BASE_URL,
        address: norm.address,
        rpcHealthy: true,
        provider,
        utxoCount: utxos.length,
        adaLovelace: totalLovelace.toString(),
        adaBalance,
        balances,
      };
    } catch (err) {
      return {
        chain: 'cardano',
        network: 'mainnet',
        name: 'Cardano',
        nativeSymbol: 'ADA',
        explorerBaseUrl: CARDANO_EXPLORER_BASE_URL,
        address: norm.address,
        rpcHealthy: false,
        provider: this.getBlockfrostKey() ? 'blockfrost' : 'koios',
        utxoCount: 0,
        adaLovelace: '0',
        adaBalance: 0,
        balances: [
          {
            symbol: 'ADA',
            name: 'Cardano',
            decimals: CARDANO_LOVELACE_DECIMALS,
            isNative: true,
            policyId: null,
            assetNameHex: null,
            fingerprint: null,
            rawBalance: '0',
            balance: 0,
          },
        ],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async fetchAdaBalanceLovelace(rawAddress: string): Promise<bigint | null> {
    const norm = normalizeCardanoMainnetAddress(rawAddress);
    if (!norm) return null;
    try {
      const rows = await this.koiosPost<Array<{ balance?: string }>>('/address_info', {
        _addresses: [norm.address],
      });
      if (Array.isArray(rows)) {
        if (rows.length === 0) return 0n;
        const raw = rows[0]?.balance;
        if (typeof raw === 'string' && /^\d+$/.test(raw)) {
          return BigInt(raw);
        }
      }
    } catch {
      // Fall through to UTxO sum or Blockfrost
    }

    try {
      const { utxos } = await this.fetchUtxos(norm.address);
      return utxos.reduce((acc, u) => acc + u.lovelace, 0n);
    } catch {
      return null;
    }
  }

  /**
   * Detects incoming direct Cardano Mainnet ADA transfers for auto-closing `/pay/@username`
   * invoices (queries recent Koios `/address_txs` + `/tx_info` for exact txHash, with
   * balance-delta fallback against invoice baseline).
   */
  async detectIncomingAdaTransfer(params: {
    recipientAddress: string;
    expectedAda: number;
    baselineLovelace: string | null;
    createdAfterMs?: number;
  }): Promise<{ txHash: string | null; paidAmount: number } | null> {
    const norm = normalizeCardanoMainnetAddress(params.recipientAddress);
    if (!norm) return null;

    const expectedLovelace = adaToLovelace(params.expectedAda);
    if (expectedLovelace <= 0n) return null;
    const minAcceptableLovelace = (expectedLovelace * 995n) / 1000n;
    const createdAfterSec = params.createdAfterMs
      ? Math.floor((params.createdAfterMs - 15_000) / 1000)
      : 0;

    // 1. Query recent incoming transactions to capture exact Cardano txHash
    try {
      const txList = await this.koiosPost<
        Array<{ tx_hash?: string; block_time?: number }>
      >('/address_txs', {
        _addresses: [norm.address],
      });
      const recentHashes = (Array.isArray(txList) ? txList : [])
        .filter((t) => {
          if (!t.tx_hash || !/^[0-9a-fA-F]{64}$/.test(t.tx_hash)) return false;
          if (createdAfterSec > 0 && typeof t.block_time === 'number' && t.block_time < createdAfterSec) {
            return false;
          }
          return true;
        })
        .slice(0, 10)
        .map((t) => t.tx_hash!.toLowerCase());

      if (recentHashes.length > 0) {
        const infos = await this.koiosPost<
          Array<{
            tx_hash?: string;
            tx_timestamp?: number;
            outputs?: Array<{
              payment_addr?: { bech32?: string };
              value?: string;
            }>;
          }>
        >('/tx_info', {
          _tx_hashes: recentHashes,
          _inputs: false,
          _metadata: false,
          _assets: false,
          _withdrawals: false,
          _certs: false,
          _scripts: false,
          _bytecode: false,
        });

        for (const info of Array.isArray(infos) ? infos : []) {
          if (
            createdAfterSec > 0 &&
            typeof info.tx_timestamp === 'number' &&
            info.tx_timestamp < createdAfterSec
          ) {
            continue;
          }
          let totalToRecipient = 0n;
          for (const out of info.outputs || []) {
            const outAddr = String(out.payment_addr?.bech32 || '').trim().toLowerCase();
            if (outAddr === norm.address) {
              totalToRecipient += BigInt(String(out.value || '0'));
            }
          }
          if (totalToRecipient >= minAcceptableLovelace && totalToRecipient > 0n) {
            return {
              txHash: info.tx_hash ? info.tx_hash.toLowerCase() : null,
              paidAmount: lovelaceToAda(totalToRecipient),
            };
          }
        }
      }
    } catch {
      // Fall through to balance-delta check
    }

    // 2. Balance-delta fallback against invoice baseline
    if (params.baselineLovelace !== null && /^\d+$/.test(params.baselineLovelace)) {
      const currentRaw = await this.fetchAdaBalanceLovelace(norm.address);
      if (currentRaw !== null) {
        const delta = currentRaw - BigInt(params.baselineLovelace);
        if (delta >= minAcceptableLovelace && delta > 0n) {
          return {
            txHash: null,
            paidAmount: lovelaceToAda(delta),
          };
        }
      }
    }

    return null;
  }

  private async fetchTipAndFeeParams(): Promise<{
    currentSlot: number;
    minFeeA: bigint;
    minFeeB: bigint;
    coinsPerUtxoByte: bigint;
  }> {
    let currentSlot = 0;
    let minFeeA = CARDANO_DEFAULT_MIN_FEE_A;
    let minFeeB = CARDANO_DEFAULT_MIN_FEE_B;
    let coinsPerUtxoByte = CARDANO_DEFAULT_COINS_PER_UTXO_BYTE;

    try {
      const [tipRows, paramRows] = await Promise.all([
        this.koiosGet<Array<{ abs_slot?: number; epoch_no?: number }>>('/tip'),
        this.koiosGet<
          Array<{
            min_fee_a?: number;
            min_fee_b?: number;
            coins_per_utxo_size?: number | string;
          }>
        >('/epoch_params?limit=1').catch(() => []),
      ]);
      const tip = Array.isArray(tipRows) ? tipRows[0] : null;
      if (tip && typeof tip.abs_slot === 'number' && tip.abs_slot > 0) {
        currentSlot = tip.abs_slot;
      }
      const p = Array.isArray(paramRows) ? paramRows[0] : null;
      if (p?.min_fee_a && p.min_fee_a > 0) minFeeA = BigInt(p.min_fee_a);
      if (p?.min_fee_b && p.min_fee_b > 0) minFeeB = BigInt(p.min_fee_b);
      if (p?.coins_per_utxo_size && Number(p.coins_per_utxo_size) > 0) {
        coinsPerUtxoByte = BigInt(p.coins_per_utxo_size);
      }
    } catch {
      if (this.getBlockfrostKey()) {
        const block = await this.blockfrostGet<{ slot?: number }>('/blocks/latest');
        if (block?.slot && block.slot > 0) currentSlot = block.slot;
      }
    }

    if (currentSlot <= 0) {
      // Shelley Mainnet slot formula fallback: slot 4492800 at 2020-07-29T21:44:51Z (1s/slot)
      const shelleyStartSec = 1_596_059_091;
      currentSlot = Math.max(4_492_800, 4_492_800 + Math.floor(Date.now() / 1000) - shelleyStartSec);
    }

    return { currentSlot, minFeeA, minFeeB, coinsPerUtxoByte };
  }

  /**
   * Prepares an unsigned $0-deployment Cardano Mainnet ADA transfer CBOR ready for CIP-30
   * browser wallet signing (`api.signTx`), with `@username` resolution & progressive fee quote.
   */
  async prepareZeroDeployTransfer(params: {
    fromAddress: string;
    recipient: string;
    amount: number;
    user?: AuthUser | null;
  }): Promise<PreparedZeroDeployCardanoTransfer> {
    const fromNorm = normalizeCardanoMainnetAddress(params.fromAddress);
    if (!fromNorm) {
      throw new Error('fromAddress must be a valid Cardano Mainnet addr1… or CIP-30 hex address.');
    }
    const grossAmount = Number(params.amount);
    if (!Number.isFinite(grossAmount) || grossAmount <= 0) {
      throw new Error('amount must be a positive number of ADA.');
    }
    const grossLovelace = adaToLovelace(grossAmount);
    if (grossLovelace < CARDANO_MIN_ADA_OUTPUT_LOVELACE) {
      throw new Error('Minimum Cardano ADA transfer is 1.00 ADA (Cardano min-UTxO protocol rule).');
    }

    // Resolve recipient (`@username`, `<handle>.iwallet.sui`, or direct `addr1…` / CIP-30 hex)
    let recipientAddress: string;
    let recipientDisplay: string;
    let recipientHandle: string | null = null;
    const directRecipient = normalizeCardanoMainnetAddress(params.recipient);
    if (directRecipient) {
      recipientAddress = directRecipient.address;
      recipientDisplay = `${recipientAddress.slice(0, 10)}…${recipientAddress.slice(-6)}`;
    } else {
      const resolved = await this.resolveRecipientImpl({
        rawRecipient: params.recipient,
        chain: 'cardano',
        network: 'mainnet',
        user: params.user ?? null,
      });
      if (resolved.status === 'resolved') {
        recipientAddress = resolved.targetAddress;
        recipientDisplay = resolved.displayLabel;
        recipientHandle = resolved.handle;
      } else if (resolved.status === 'raw_address') {
        recipientAddress = resolved.targetAddress;
        recipientDisplay = resolved.displayLabel;
      } else {
        throw new Error(resolved.message);
      }
    }

    // Compute progressive volume-tiered fee quote
    const notionalUsd = await resolveAssetNotionalUsd({
      symbol: 'ADA',
      amount: grossAmount,
    }).catch(() => null);
    const feeMath = computePlatformFeeBigInt(grossLovelace, {
      notionalUsd,
      service: 'transfer',
    });
    const treasuryAddr = getCardanoFeeTreasuryAddress();
    const canIncludeOnChainFee =
      Boolean(treasuryAddr) &&
      treasuryAddr !== fromNorm.address &&
      treasuryAddr !== recipientAddress &&
      feeMath.feeRaw >= CARDANO_MIN_ADA_OUTPUT_LOVELACE &&
      grossLovelace - feeMath.feeRaw >= CARDANO_MIN_ADA_OUTPUT_LOVELACE;

    const netLovelace = canIncludeOnChainFee ? grossLovelace - feeMath.feeRaw : grossLovelace;
    const feeReceipt = buildPlatformFeeReceipt({
      chain: 'cardano',
      environment: 'mainnet',
      service: 'transfer',
      asset: 'ADA',
      decimals: CARDANO_LOVELACE_DECIMALS,
      grossAmount,
      notionalUsd,
      treasuryAddress: treasuryAddr,
      collectedOnChain: canIncludeOnChainFee,
    });

    const [{ utxos }, { currentSlot, minFeeA, minFeeB, coinsPerUtxoByte }] = await Promise.all([
      this.fetchUtxos(fromNorm.address),
      this.fetchTipAndFeeParams(),
    ]);

    const ttlSlot = currentSlot + 7_200; // ~2 hours validity window
    const built = buildUnsignedCardanoAdaTransfer({
      utxos,
      changeAddress: fromNorm.address,
      recipientAddress,
      amountLovelace: netLovelace,
      ttlSlot,
      feeTreasuryAddress: canIncludeOnChainFee ? treasuryAddr : null,
      platformFeeLovelace: canIncludeOnChainFee ? feeMath.feeRaw : 0n,
      minFeeA,
      minFeeB,
      coinsPerUtxoByte,
    });

    return {
      chain: 'cardano',
      network: 'mainnet',
      deploymentMode: 'zero_deploy_mainnet',
      deploymentCostUsd: 0,
      fromAddress: fromNorm.address,
      recipientAddress,
      recipientDisplay,
      recipientHandle,
      asset: 'ADA',
      decimals: 6,
      grossAmount,
      netAmount: lovelaceToAda(netLovelace),
      grossLovelace: grossLovelace.toString(),
      netLovelace: netLovelace.toString(),
      networkFeeLovelace: built.feeLovelace.toString(),
      networkFeeAda: lovelaceToAda(built.feeLovelace),
      changeLovelace: built.changeLovelace.toString(),
      ttlSlot: built.ttlSlot,
      unsignedTxHex: built.unsignedTxHex,
      txHash: built.txHash,
      platformFee: feeReceipt,
      onChainPlatformFeeIncluded: canIncludeOnChainFee,
      explorerBaseUrl: CARDANO_EXPLORER_BASE_URL,
    };
  }

  /**
   * Broadcasts a client-signed Cardano CBOR transaction hex to Cardano Mainnet via
   * Koios `/submittx` (with optional Blockfrost `/tx/submit` fallback).
   */
  async broadcastSignedTransaction(params: {
    signedTxHex: string;
    platformFee?: PlatformFeeReceipt | null;
  }): Promise<{
    ok: true;
    chain: 'cardano';
    network: 'mainnet';
    txHash: string;
    explorerUrl: string;
    provider: 'koios' | 'blockfrost';
  }> {
    const cleanHex = String(params.signedTxHex || '')
      .trim()
      .replace(/^0x/i, '');
    if (!/^[0-9a-fA-F]{40,}$/.test(cleanHex) || cleanHex.length % 2 !== 0) {
      throw new Error('signedTxHex must be a valid hex-encoded Cardano CBOR transaction.');
    }

    const txBytes = hexToBytes(cleanHex);
    const localTxHash = computeCardanoTxHash(cleanHex);
    let submittedHash = localTxHash;
    let usedProvider: 'koios' | 'blockfrost' = 'koios';

    try {
      const res = await this.fetchImpl(`${this.getKoiosBase()}/submittx`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/cbor',
          Accept: 'application/json',
        },
        body: Buffer.from(txBytes),
        signal: AbortSignal.timeout(12_000),
      });
      const text = await res.text().catch(() => '');
      if (!res.ok) {
        throw new Error(`Koios /submittx HTTP ${res.status}: ${text.slice(0, 260)}`);
      }
      const trimmed = text.trim().replace(/^"|"$/g, '');
      if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
        submittedHash = trimmed.toLowerCase();
      }
      usedProvider = 'koios';
    } catch (koiosErr) {
      const bfKey = this.getBlockfrostKey();
      if (!bfKey) throw koiosErr;

      const res = await this.fetchImpl('https://cardano-mainnet.blockfrost.io/api/v0/tx/submit', {
        method: 'POST',
        headers: {
          project_id: bfKey,
          'Content-Type': 'application/cbor',
        },
        body: Buffer.from(txBytes),
        signal: AbortSignal.timeout(12_000),
      });
      const text = await res.text().catch(() => '');
      if (!res.ok) {
        throw new Error(`Blockfrost /tx/submit HTTP ${res.status}: ${text.slice(0, 260)}`);
      }
      const trimmed = text.trim().replace(/^"|"$/g, '');
      if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
        submittedHash = trimmed.toLowerCase();
      }
      usedProvider = 'blockfrost';
    }

    if (params.platformFee) {
      try {
        recordPlatformFeeEvent(params.platformFee, {
          txDigest: submittedHash,
          collectedOnChain: true,
        });
      } catch {
        // Non-fatal telemetry
      }
    }

    return {
      ok: true,
      chain: 'cardano',
      network: 'mainnet',
      txHash: submittedHash,
      explorerUrl: `${CARDANO_EXPLORER_BASE_URL}/transaction/${submittedHash}`,
      provider: usedProvider,
    };
  }
}
