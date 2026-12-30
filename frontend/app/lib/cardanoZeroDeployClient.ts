import { blake2b } from '@noble/hashes/blake2.js';
import { backendFetch } from './backendFetch';
import { getBackendBaseUrl } from './googleAuth';

export const CARDANO_EXPLORER_BASE_URL = 'https://cardanoscan.io';

// ============================================================================
// Pure-TypeScript BIP-173 Bech32 & CIP-19 Cardano Mainnet Address Helpers
// ============================================================================

const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32_CHARSET_REV = new Int8Array(128).fill(-1);
for (let i = 0; i < BECH32_CHARSET.length; i += 1) {
  BECH32_CHARSET_REV[BECH32_CHARSET.charCodeAt(i)] = i;
}
const BECH32_GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function bech32Polymod(values: number[]): number {
  let chk = 1;
  for (let i = 0; i < values.length; i += 1) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ values[i]!;
    for (let j = 0; j < 5; j += 1) {
      if ((top >>> j) & 1) chk ^= BECH32_GENERATORS[j]!;
    }
  }
  return chk;
}

function bech32HrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < hrp.length; i += 1) out.push(hrp.charCodeAt(i) >>> 5);
  out.push(0);
  for (let i = 0; i < hrp.length; i += 1) out.push(hrp.charCodeAt(i) & 31);
  return out;
}

function convertBits(
  data: Uint8Array | number[],
  fromBits: number,
  toBits: number,
  pad: boolean
): Uint8Array | null {
  let acc = 0;
  let bits = 0;
  const maxv = (1 << toBits) - 1;
  const out: number[] = [];
  for (let i = 0; i < data.length; i += 1) {
    const v = data[i]!;
    if (v < 0 || v >>> fromBits !== 0) return null;
    acc = (acc << fromBits) | v;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      out.push((acc >>> bits) & maxv);
    }
  }
  if (pad) {
    if (bits > 0) out.push((acc << (toBits - bits)) & maxv);
  } else if (bits >= fromBits || ((acc << (toBits - bits)) & maxv) !== 0) {
    return null;
  }
  return new Uint8Array(out);
}

export function bech32Encode(hrp: string, dataBytes: Uint8Array): string {
  const cleanHrp = hrp.toLowerCase();
  const words = convertBits(dataBytes, 8, 5, true);
  if (!words) throw new Error('Failed to encode Bech32 words.');
  const values = [...bech32HrpExpand(cleanHrp), ...Array.from(words), 0, 0, 0, 0, 0, 0];
  const polymod = bech32Polymod(values) ^ 1;
  let out = `${cleanHrp}1`;
  for (let i = 0; i < words.length; i += 1) out += BECH32_CHARSET[words[i]!]!;
  for (let i = 0; i < 6; i += 1) out += BECH32_CHARSET[(polymod >>> (5 * (5 - i))) & 31]!;
  return out;
}

export function bech32Decode(raw: string): { hrp: string; bytes: Uint8Array } | null {
  const str = String(raw || '').trim();
  if (str.length < 8 || str.length > 200) return null;
  let hasLower = false;
  let hasUpper = false;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 33 || code > 126) return null;
    if (code >= 97 && code <= 122) hasLower = true;
    if (code >= 65 && code <= 90) hasUpper = true;
  }
  if (hasLower && hasUpper) return null;
  const lower = str.toLowerCase();
  const sepIdx = lower.lastIndexOf('1');
  if (sepIdx < 1 || sepIdx + 7 > lower.length) return null;
  const hrp = lower.slice(0, sepIdx);
  const dataPart = lower.slice(sepIdx + 1);
  const words: number[] = [];
  for (let i = 0; i < dataPart.length; i += 1) {
    const code = dataPart.charCodeAt(i);
    const val = code < 128 ? BECH32_CHARSET_REV[code]! : -1;
    if (val === -1) return null;
    words.push(val);
  }
  if (bech32Polymod([...bech32HrpExpand(hrp), ...words]) !== 1) return null;
  const bytes = convertBits(words.slice(0, -6), 5, 8, false);
  if (!bytes) return null;
  return { hrp, bytes };
}

function hexToBytes(rawHex: string): Uint8Array {
  const clean = String(rawHex || '')
    .trim()
    .replace(/^0x/i, '');
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error('Invalid hex string');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function isMainnetPaymentBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 29 || bytes.length > 100) return false;
  const header = bytes[0]!;
  const addrType = header >>> 4;
  const networkId = header & 0x0f;
  if (networkId !== 1) return false;
  if (addrType <= 3) return bytes.length === 57;
  if (addrType === 4 || addrType === 5) return bytes.length >= 32;
  if (addrType === 6 || addrType === 7) return bytes.length === 29;
  return false;
}

export function isValidCardanoMainnetAddress(raw: string | null | undefined): boolean {
  const clean = String(raw || '').trim();
  if (!clean.toLowerCase().startsWith('addr1')) return false;
  const decoded = bech32Decode(clean);
  return Boolean(decoded && decoded.hrp === 'addr' && isMainnetPaymentBytes(decoded.bytes));
}

export function normalizeCardanoMainnetAddress(raw: string | null | undefined): string | null {
  const clean = String(raw || '').trim();
  if (!clean) return null;
  if (clean.toLowerCase().startsWith('addr1')) {
    return isValidCardanoMainnetAddress(clean) ? clean.toLowerCase() : null;
  }
  const rawHex = clean.replace(/^0x/i, '');
  if (/^[0-9a-fA-F]{58,200}$/.test(rawHex) && rawHex.length % 2 === 0) {
    try {
      const bytes = hexToBytes(rawHex);
      if (!isMainnetPaymentBytes(bytes)) return null;
      return bech32Encode('addr', bytes);
    } catch {
      return null;
    }
  }
  return null;
}

// ============================================================================
// Client-Side CBOR Witness Assembler (Preserves `tx_body` Byte-for-Byte)
// ============================================================================

function skipCborItem(buf: Uint8Array, offset: number): number {
  if (offset >= buf.length) throw new Error('Unexpected end of CBOR buffer');
  const initial = buf[offset]!;
  const major = initial >>> 5;
  const ai = initial & 0x1f;
  let pos = offset + 1;

  const readArg = (): number => {
    if (ai < 24) return ai;
    if (ai === 24) return buf[pos++]!;
    if (ai === 25) {
      const v = (buf[pos]! << 8) | buf[pos + 1]!;
      pos += 2;
      return v;
    }
    if (ai === 26) {
      const v =
        ((buf[pos]! << 24) >>> 0) +
        (buf[pos + 1]! << 16) +
        (buf[pos + 2]! << 8) +
        buf[pos + 3]!;
      pos += 4;
      return v;
    }
    if (ai === 27) {
      let v = 0n;
      for (let i = 0; i < 8; i += 1) v = (v << 8n) | BigInt(buf[pos++]!);
      return Number(v);
    }
    throw new Error(`Unsupported CBOR additional info: ${ai}`);
  };

  if (major === 0 || major === 1) {
    readArg();
    return pos;
  }
  if (major === 2 || major === 3) {
    if (ai === 31) {
      while (pos < buf.length && buf[pos] !== 0xff) pos = skipCborItem(buf, pos);
      return pos + 1;
    }
    return pos + readArg();
  }
  if (major === 4) {
    if (ai === 31) {
      while (pos < buf.length && buf[pos] !== 0xff) pos = skipCborItem(buf, pos);
      return pos + 1;
    }
    const count = readArg();
    for (let i = 0; i < count; i += 1) pos = skipCborItem(buf, pos);
    return pos;
  }
  if (major === 5) {
    if (ai === 31) {
      while (pos < buf.length && buf[pos] !== 0xff) {
        pos = skipCborItem(buf, pos);
        pos = skipCborItem(buf, pos);
      }
      return pos + 1;
    }
    const pairs = readArg();
    for (let i = 0; i < pairs; i += 1) {
      pos = skipCborItem(buf, pos);
      pos = skipCborItem(buf, pos);
    }
    return pos;
  }
  if (major === 6) {
    readArg();
    return skipCborItem(buf, pos);
  }
  if (ai < 24) return pos;
  if (ai === 24) return pos + 1;
  if (ai === 25) return pos + 2;
  if (ai === 26) return pos + 4;
  if (ai === 27) return pos + 8;
  throw new Error(`Unsupported CBOR simple value: ${ai}`);
}

export function assembleSignedCardanoTxHex(
  unsignedTxHex: string,
  witnessSetHex: string
): { signedTxHex: string; txHash: string } {
  const txBytes = hexToBytes(unsignedTxHex);
  const witnessBytes = hexToBytes(witnessSetHex);
  if (txBytes.length < 4 || txBytes[0] !== 0x84) {
    throw new Error('Expected a 4-element Cardano CBOR transaction array.');
  }
  if (witnessBytes.length === 0 || (witnessBytes[0]! >>> 5) !== 5) {
    throw new Error('Expected a CBOR witness-set map from CIP-30 wallet.');
  }
  const bodyStart = 1;
  const bodyEnd = skipCborItem(txBytes, bodyStart);
  const witnessEnd = skipCborItem(txBytes, bodyEnd);
  const txBody = txBytes.subarray(bodyStart, bodyEnd);
  const trailing = txBytes.subarray(witnessEnd);

  const out = new Uint8Array(1 + txBody.length + witnessBytes.length + trailing.length);
  out[0] = 0x84;
  out.set(txBody, 1);
  out.set(witnessBytes, 1 + txBody.length);
  out.set(trailing, 1 + txBody.length + witnessBytes.length);

  return {
    signedTxHex: bytesToHex(out),
    txHash: bytesToHex(blake2b(txBody, { dkLen: 32 })),
  };
}

// ============================================================================
// CIP-30 Browser Wallet Discovery, Connect & Non-Custodial Sign/Submit
// ============================================================================

export interface InstalledCardanoWalletInfo {
  key: string;
  name: string;
  icon?: string;
}

const KNOWN_CIP30_WALLETS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'lace', label: 'Lace' },
  { key: 'eternl', label: 'Eternl' },
  { key: 'vespr', label: 'VESPR' },
  { key: 'yoroi', label: 'Yoroi' },
  { key: 'nami', label: 'Nami' },
  { key: 'typhoncip30', label: 'Typhon' },
  { key: 'gerowallet', label: 'GeroWallet' },
  { key: 'begin', label: 'Begin' },
  { key: 'nufi', label: 'NuFi' },
  { key: 'flint', label: 'Flint' },
];

export function detectInstalledCardanoWallets(): InstalledCardanoWalletInfo[] {
  if (typeof window === 'undefined') return [];
  const cardanoObj = (window as unknown as { cardano?: Record<string, any> }).cardano;
  if (!cardanoObj || typeof cardanoObj !== 'object') return [];

  const found: InstalledCardanoWalletInfo[] = [];
  const seen = new Set<string>();

  for (const w of KNOWN_CIP30_WALLETS) {
    const provider = cardanoObj[w.key];
    if (provider && typeof provider.enable === 'function') {
      seen.add(w.key);
      found.push({
        key: w.key,
        name: typeof provider.name === 'string' && provider.name.trim() ? provider.name : w.label,
        icon: typeof provider.icon === 'string' ? provider.icon : undefined,
      });
    }
  }

  for (const [k, provider] of Object.entries(cardanoObj)) {
    if (seen.has(k)) continue;
    if (provider && typeof provider === 'object' && typeof provider.enable === 'function') {
      found.push({
        key: k,
        name: typeof provider.name === 'string' && provider.name.trim() ? provider.name : k,
        icon: typeof provider.icon === 'string' ? provider.icon : undefined,
      });
    }
  }

  return found;
}

export async function connectCardanoCip30Wallet(walletKey?: string): Promise<{
  walletKey: string;
  walletName: string;
  address: string;
  api: any;
}> {
  const wallets = detectInstalledCardanoWallets();
  if (wallets.length === 0) {
    throw new Error(
      'No Cardano CIP-30 browser wallet detected (install Lace, Eternl, VESPR, or Yoroi), or paste your addr1… address below.'
    );
  }
  const chosen = walletKey
    ? wallets.find((w) => w.key === walletKey) || wallets[0]!
    : wallets[0]!;
  const cardanoObj = (window as unknown as { cardano?: Record<string, any> }).cardano;
  const provider = cardanoObj?.[chosen.key];
  if (!provider || typeof provider.enable !== 'function') {
    throw new Error(`Cardano wallet "${chosen.name}" is unavailable.`);
  }

  const api = await provider.enable();
  if (typeof api.getNetworkId === 'function') {
    const netId = await api.getNetworkId();
    if (netId !== 1) {
      throw new Error(
        `${chosen.name} is currently switched to Cardano Testnet. Switch ${chosen.name} to Cardano Mainnet and try again.`
      );
    }
  }

  const candidates: string[] = [];
  if (typeof api.getUsedAddresses === 'function') {
    const used = await api.getUsedAddresses().catch(() => []);
    if (Array.isArray(used)) candidates.push(...used);
  }
  if (typeof api.getChangeAddress === 'function') {
    const ch = await api.getChangeAddress().catch(() => null);
    if (typeof ch === 'string') candidates.push(ch);
  }
  if (typeof api.getUnusedAddresses === 'function') {
    const unused = await api.getUnusedAddresses().catch(() => []);
    if (Array.isArray(unused)) candidates.push(...unused);
  }

  for (const raw of candidates) {
    const addr = normalizeCardanoMainnetAddress(raw);
    if (addr) {
      return {
        walletKey: chosen.key,
        walletName: chosen.name,
        address: addr,
        api,
      };
    }
  }

  throw new Error(`${chosen.name} did not return a valid Cardano Mainnet payment address.`);
}

// ============================================================================
// Backend API Clients (`/api/cardano/*`)
// ============================================================================

export interface CardanoBalanceItemClient {
  symbol: string;
  name: string;
  decimals: number;
  isNative: boolean;
  policyId: string | null;
  assetNameHex: string | null;
  rawBalance: string;
  balance: number;
}

export interface CardanoPortfolioClient {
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
  balances: CardanoBalanceItemClient[];
  error?: string;
}

export interface PreparedZeroDeployCardanoTransferClient {
  ok: true;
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
  networkFeeAda: number;
  unsignedTxHex: string;
  txHash: string;
  platformFee: any;
  onChainPlatformFeeIncluded: boolean;
  explorerBaseUrl: string;
}

export async function fetchZeroDeployCardanoStatus() {
  const res = await fetch(`${getBackendBaseUrl()}/api/cardano/status`, { cache: 'no-store' });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message || json?.error || 'Failed to load Cardano status');
  return json;
}

export async function fetchMyZeroDeployCardanoAccount() {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/cardano/my-account`, {
    cache: 'no-store',
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message || json?.error || 'Failed to load Cardano account');
  return json as {
    ok: boolean;
    bound: boolean;
    chain: 'cardano';
    network: 'mainnet';
    deploymentMode: 'zero_deploy_mainnet';
    deploymentCostUsd: 0;
    address: string | null;
    portfolio: CardanoPortfolioClient | null;
  };
}

export async function bindZeroDeployCardanoAccount(cardanoAddress: string) {
  const normalized = normalizeCardanoMainnetAddress(cardanoAddress);
  if (!normalized) {
    throw new Error('Enter a valid Cardano Mainnet address (starts with addr1…).');
  }
  const res = await backendFetch(`${getBackendBaseUrl()}/api/cardano/bind`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cardanoAddress: normalized }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message || json?.error || 'Failed to bind Cardano address');
  return json;
}

export async function fetchZeroDeployCardanoPortfolio(cardanoAddress: string) {
  const normalized = normalizeCardanoMainnetAddress(cardanoAddress);
  if (!normalized) throw new Error('Invalid Cardano Mainnet address.');
  const res = await fetch(
    `${getBackendBaseUrl()}/api/cardano/portfolio/${encodeURIComponent(normalized)}`,
    { cache: 'no-store' }
  );
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message || json?.error || 'Failed to load Cardano balances');
  return json as CardanoPortfolioClient;
}

export async function prepareZeroDeployCardanoTransfer(params: {
  fromAddress: string;
  recipient: string;
  amount: number;
}): Promise<PreparedZeroDeployCardanoTransferClient> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/cardano/prepare-transfer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message || json?.error || 'Failed to prepare Cardano transfer');
  return json as PreparedZeroDeployCardanoTransferClient;
}

export async function broadcastZeroDeployCardanoTx(params: {
  signedTxHex: string;
  platformFee?: any;
}): Promise<{ ok: true; txHash: string; explorerUrl: string }> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/cardano/broadcast`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message || json?.error || 'Failed to broadcast Cardano tx');
  return json;
}

/**
 * Signs a prepared unsigned Cardano Mainnet CBOR tx non-custodially via CIP-30 (`api.signTx`)
 * and submits it directly through the wallet (with backend Koios/Blockfrost broadcast fallback).
 */
export async function signAndSendPreparedCardanoTransfer(
  prepared: PreparedZeroDeployCardanoTransferClient,
  walletKey?: string
): Promise<{ txHash: string; explorerUrl: string }> {
  const { api } = await connectCardanoCip30Wallet(walletKey);
  const witnessSetHex = (await api.signTx(prepared.unsignedTxHex, true)) as string;
  if (!witnessSetHex || typeof witnessSetHex !== 'string') {
    throw new Error('Wallet did not return a signature witness set.');
  }
  const { signedTxHex, txHash } = assembleSignedCardanoTxHex(
    prepared.unsignedTxHex,
    witnessSetHex
  );

  // Prefer direct CIP-30 submission, falling back cleanly to backend Koios/Blockfrost broadcast
  if (typeof api.submitTx === 'function') {
    try {
      const submitted = await api.submitTx(signedTxHex);
      const finalHash =
        typeof submitted === 'string' && /^[0-9a-fA-F]{64}$/.test(submitted.trim())
          ? submitted.trim().toLowerCase()
          : txHash;
      return {
        txHash: finalHash,
        explorerUrl: `${prepared.explorerBaseUrl || CARDANO_EXPLORER_BASE_URL}/transaction/${finalHash}`,
      };
    } catch {
      // Fall back to backend Koios/Blockfrost submit
    }
  }

  const broadcasted = await broadcastZeroDeployCardanoTx({
    signedTxHex,
    platformFee: prepared.platformFee ?? null,
  });
  return {
    txHash: broadcasted.txHash || txHash,
    explorerUrl:
      broadcasted.explorerUrl ||
      `${prepared.explorerBaseUrl || CARDANO_EXPLORER_BASE_URL}/transaction/${txHash}`,
  };
}
