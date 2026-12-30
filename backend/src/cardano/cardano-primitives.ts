import { blake2b } from '@noble/hashes/blake2.js';

export const CARDANO_LOVELACE_DECIMALS = 6;
export const LOVELACE_PER_ADA = 1_000_000n;
export const CARDANO_MIN_ADA_OUTPUT_LOVELACE = 1_000_000n;
export const CARDANO_DEFAULT_MIN_FEE_A = 44n;
export const CARDANO_DEFAULT_MIN_FEE_B = 155_381n;
export const CARDANO_DEFAULT_COINS_PER_UTXO_BYTE = 4_310n;
export const CARDANO_EXPLORER_BASE_URL = 'https://cardanoscan.io';

// ============================================================================
// BIP-173 Bech32 Codec for Cardano Shelley Mainnet Addresses (`addr1...`)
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
      if ((top >>> j) & 1) {
        chk ^= BECH32_GENERATORS[j]!;
      }
    }
  }
  return chk;
}

function bech32HrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < hrp.length; i += 1) {
    out.push(hrp.charCodeAt(i) >>> 5);
  }
  out.push(0);
  for (let i = 0; i < hrp.length; i += 1) {
    out.push(hrp.charCodeAt(i) & 31);
  }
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
    if (bits > 0) {
      out.push((acc << (toBits - bits)) & maxv);
    }
  } else if (bits >= fromBits || ((acc << (toBits - bits)) & maxv) !== 0) {
    return null;
  }
  return new Uint8Array(out);
}

export function bech32Encode(hrp: string, dataBytes: Uint8Array): string {
  const cleanHrp = hrp.toLowerCase();
  const words = convertBits(dataBytes, 8, 5, true);
  if (!words) throw new Error('Failed to convert bytes to 5-bit Bech32 words.');
  const values = [...bech32HrpExpand(cleanHrp), ...Array.from(words), 0, 0, 0, 0, 0, 0];
  const polymod = bech32Polymod(values) ^ 1;
  let out = `${cleanHrp}1`;
  for (let i = 0; i < words.length; i += 1) {
    out += BECH32_CHARSET[words[i]!]!;
  }
  for (let i = 0; i < 6; i += 1) {
    out += BECH32_CHARSET[(polymod >>> (5 * (5 - i))) & 31]!;
  }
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
  if (bech32Polymod([...bech32HrpExpand(hrp), ...words]) !== 1) {
    return null;
  }
  const payloadWords = words.slice(0, -6);
  const bytes = convertBits(payloadWords, 5, 8, false);
  if (!bytes) return null;
  return { hrp, bytes };
}

export function hexToBytes(rawHex: string): Uint8Array {
  const clean = String(rawHex || '')
    .trim()
    .replace(/^0x/i, '');
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error('Invalid hex byte string.');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function isValidCardanoMainnetPaymentBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 29 || bytes.length > 100) return false;
  const header = bytes[0]!;
  const addrType = header >>> 4;
  const networkId = header & 0x0f;
  // Network ID 1 = Cardano Mainnet
  if (networkId !== 1) return false;
  // Base payment+stake address (types 0..3): 1 header + 28 payment + 28 stake = 57 bytes
  if (addrType <= 3) return bytes.length === 57;
  // Pointer address (types 4..5): 1 header + 28 payment + >= 3 variable pointer bytes
  if (addrType === 4 || addrType === 5) return bytes.length >= 32;
  // Enterprise payment-only address (types 6..7): 1 header + 28 payment = 29 bytes
  if (addrType === 6 || addrType === 7) return bytes.length === 29;
  // Types 14..15 are stake/reward addresses (not payment addresses)
  return false;
}

/**
 * Validates a Cardano Mainnet Shelley payment address (`addr1...`) with full BIP-173 Bech32
 * checksum verification and CIP-19 header/network-id checks.
 */
export function isValidCardanoMainnetAddress(raw: string | null | undefined): boolean {
  const clean = String(raw || '').trim();
  if (!clean.toLowerCase().startsWith('addr1')) return false;
  const decoded = bech32Decode(clean);
  if (!decoded || decoded.hrp !== 'addr') return false;
  return isValidCardanoMainnetPaymentBytes(decoded.bytes);
}

/**
 * Normalizes either a Bech32 `addr1...` address OR a CIP-30 raw hex address (e.g. `01...` or `61...`)
 * into its canonical lowercase Bech32 `addr1...` string and raw address bytes.
 */
export function normalizeCardanoMainnetAddress(raw: string | null | undefined): {
  address: string;
  bytes: Uint8Array;
} | null {
  const clean = String(raw || '').trim();
  if (!clean) return null;

  if (clean.toLowerCase().startsWith('addr1')) {
    const decoded = bech32Decode(clean);
    if (!decoded || decoded.hrp !== 'addr') return null;
    if (!isValidCardanoMainnetPaymentBytes(decoded.bytes)) return null;
    return { address: clean.toLowerCase(), bytes: decoded.bytes };
  }

  // CIP-30 wallets (Eternl, Lace, Vespr, Yoroi, Nami) return hex-encoded address bytes
  const rawHex = clean.replace(/^0x/i, '');
  if (/^[0-9a-fA-F]{58,200}$/.test(rawHex) && rawHex.length % 2 === 0) {
    try {
      const bytes = hexToBytes(rawHex);
      if (!isValidCardanoMainnetPaymentBytes(bytes)) return null;
      return { address: bech32Encode('addr', bytes), bytes };
    } catch {
      return null;
    }
  }

  return null;
}

export function decodeCardanoAddressBytes(address: string): Uint8Array {
  const norm = normalizeCardanoMainnetAddress(address);
  if (!norm) {
    throw new Error(`Invalid Cardano Mainnet address: "${address}"`);
  }
  return norm.bytes;
}

export function adaToLovelace(amountAda: number): bigint {
  if (!Number.isFinite(amountAda) || amountAda <= 0) return 0n;
  const fixed = amountAda.toFixed(CARDANO_LOVELACE_DECIMALS);
  const [intPart = '0', fracPart = ''] = fixed.split('.');
  const padded = fracPart.padEnd(CARDANO_LOVELACE_DECIMALS, '0').slice(0, CARDANO_LOVELACE_DECIMALS);
  return BigInt(`${intPart}${padded}`);
}

export function lovelaceToAda(rawLovelace: bigint | string | number): number {
  const val = typeof rawLovelace === 'bigint' ? rawLovelace : BigInt(String(rawLovelace || '0'));
  if (val <= 0n) return 0;
  const whole = val / LOVELACE_PER_ADA;
  const frac = val % LOVELACE_PER_ADA;
  return Number(`${whole.toString()}.${frac.toString().padStart(6, '0')}`);
}

export function decodeCardanoAssetNameUtf8(hexName: string): string {
  const clean = String(hexName || '').trim();
  if (!clean || !/^[0-9a-fA-F]+$/.test(clean) || clean.length % 2 !== 0) {
    return clean;
  }
  try {
    const bytes = hexToBytes(clean);
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (/^[\x20-\x7E]{1,32}$/.test(decoded)) {
      return decoded;
    }
  } catch {
    // Non-UTF8 binary asset name (e.g. CIP-68 prefixed) — check stripped label
  }
  // CIP-68 asset names start with a 4-byte label prefix (e.g. 0014df10 for 333 FT / 000de140 for 222 NFT)
  if (clean.length > 8 && /^00(?:0643b0|0de140|14df10|1bc280)/i.test(clean)) {
    try {
      const stripped = hexToBytes(clean.slice(8));
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(stripped);
      if (/^[\x20-\x7E]{1,32}$/.test(decoded)) {
        return decoded;
      }
    } catch {
      // ignore
    }
  }
  return clean.slice(0, 12);
}

// ============================================================================
// Pure-TypeScript RFC 8949 Canonical CBOR Encoder & Slicer for Cardano TXs
// ============================================================================

function concatBytes(chunks: ReadonlyArray<Uint8Array>): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function encodeCborHead(major: number, value: bigint | number): Uint8Array {
  const n = typeof value === 'bigint' ? value : BigInt(value);
  if (n < 0n) throw new Error('CBOR head value must be non-negative.');
  const mt = major << 5;
  if (n < 24n) {
    return new Uint8Array([mt | Number(n)]);
  }
  if (n <= 0xffn) {
    return new Uint8Array([mt | 24, Number(n)]);
  }
  if (n <= 0xffffn) {
    return new Uint8Array([mt | 25, Number((n >> 8n) & 0xffn), Number(n & 0xffn)]);
  }
  if (n <= 0xffffffffn) {
    return new Uint8Array([
      mt | 26,
      Number((n >> 24n) & 0xffn),
      Number((n >> 16n) & 0xffn),
      Number((n >> 8n) & 0xffn),
      Number(n & 0xffn),
    ]);
  }
  return new Uint8Array([
    mt | 27,
    Number((n >> 56n) & 0xffn),
    Number((n >> 48n) & 0xffn),
    Number((n >> 40n) & 0xffn),
    Number((n >> 32n) & 0xffn),
    Number((n >> 24n) & 0xffn),
    Number((n >> 16n) & 0xffn),
    Number((n >> 8n) & 0xffn),
    Number(n & 0xffn),
  ]);
}

export function cborUint(n: bigint | number): Uint8Array {
  return encodeCborHead(0, n);
}

export function cborBytes(bytes: Uint8Array): Uint8Array {
  return concatBytes([encodeCborHead(2, bytes.length), bytes]);
}

export function cborArray(items: ReadonlyArray<Uint8Array>): Uint8Array {
  return concatBytes([encodeCborHead(4, items.length), ...items]);
}

export function cborMap(entries: ReadonlyArray<[Uint8Array, Uint8Array]>): Uint8Array {
  const flat: Uint8Array[] = [encodeCborHead(5, entries.length)];
  for (const [k, v] of entries) {
    flat.push(k, v);
  }
  return concatBytes(flat);
}

export const CBOR_TRUE = new Uint8Array([0xf5]);
export const CBOR_NULL = new Uint8Array([0xf6]);
export const CBOR_EMPTY_MAP = new Uint8Array([0xa0]);

/** Skips a single CBOR item starting at `offset` and returns the ending byte index. */
function skipCborItem(buf: Uint8Array, offset: number): number {
  if (offset >= buf.length) throw new Error('Unexpected end of CBOR buffer.');
  const initial = buf[offset]!;
  const major = initial >>> 5;
  const ai = initial & 0x1f;
  let pos = offset + 1;

  const readArg = (): bigint => {
    if (ai < 24) return BigInt(ai);
    if (ai === 24) {
      if (pos + 1 > buf.length) throw new Error('Truncated CBOR uint8');
      return BigInt(buf[pos++]!);
    }
    if (ai === 25) {
      if (pos + 2 > buf.length) throw new Error('Truncated CBOR uint16');
      const v = (buf[pos]! << 8) | buf[pos + 1]!;
      pos += 2;
      return BigInt(v);
    }
    if (ai === 26) {
      if (pos + 4 > buf.length) throw new Error('Truncated CBOR uint32');
      const v =
        ((buf[pos]! << 24) >>> 0) +
        (buf[pos + 1]! << 16) +
        (buf[pos + 2]! << 8) +
        buf[pos + 3]!;
      pos += 4;
      return BigInt(v);
    }
    if (ai === 27) {
      if (pos + 8 > buf.length) throw new Error('Truncated CBOR uint64');
      let v = 0n;
      for (let i = 0; i < 8; i += 1) {
        v = (v << 8n) | BigInt(buf[pos++]!);
      }
      return v;
    }
    throw new Error(`Unsupported CBOR additional info: ${ai}`);
  };

  if (major === 0 || major === 1) {
    readArg();
    return pos;
  }
  if (major === 2 || major === 3) {
    if (ai === 31) {
      while (pos < buf.length && buf[pos] !== 0xff) {
        pos = skipCborItem(buf, pos);
      }
      if (pos >= buf.length) throw new Error('Unterminated indefinite CBOR byte/text string');
      return pos + 1;
    }
    const len = Number(readArg());
    if (pos + len > buf.length) throw new Error('Truncated CBOR byte/text string');
    return pos + len;
  }
  if (major === 4) {
    if (ai === 31) {
      while (pos < buf.length && buf[pos] !== 0xff) {
        pos = skipCborItem(buf, pos);
      }
      if (pos >= buf.length) throw new Error('Unterminated indefinite CBOR array');
      return pos + 1;
    }
    const count = Number(readArg());
    for (let i = 0; i < count; i += 1) {
      pos = skipCborItem(buf, pos);
    }
    return pos;
  }
  if (major === 5) {
    if (ai === 31) {
      while (pos < buf.length && buf[pos] !== 0xff) {
        pos = skipCborItem(buf, pos);
        pos = skipCborItem(buf, pos);
      }
      if (pos >= buf.length) throw new Error('Unterminated indefinite CBOR map');
      return pos + 1;
    }
    const pairs = Number(readArg());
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
  // Major 7: simple values / floats
  if (ai < 24) return pos;
  if (ai === 24) return pos + 1;
  if (ai === 25) return pos + 2;
  if (ai === 26) return pos + 4;
  if (ai === 27) return pos + 8;
  throw new Error(`Unsupported CBOR simple value: ${ai}`);
}

/**
 * Computes the canonical Cardano transaction ID (`blake2b-256(tx_body)` as 64-char hex)
 * directly from a full Cardano transaction CBOR (signed or unsigned).
 */
export function computeCardanoTxHash(txHex: string): string {
  const bytes = hexToBytes(txHex);
  if (bytes.length < 4 || (bytes[0]! >>> 5) !== 4) {
    throw new Error('Expected a CBOR array representing a Cardano transaction.');
  }
  const count = bytes[0]! & 0x1f;
  if (count < 2 || count > 4) {
    throw new Error('Unexpected Cardano transaction CBOR tuple length.');
  }
  const bodyStart = 1;
  const bodyEnd = skipCborItem(bytes, bodyStart);
  const txBodyBytes = bytes.subarray(bodyStart, bodyEnd);
  return bytesToHex(blake2b(txBodyBytes, { dkLen: 32 }));
}

/**
 * Combines an unsigned Cardano transaction CBOR (`[tx_body, {}, true, null]`) with the
 * CIP-30 `api.signTx()` witness-set CBOR while preserving `tx_body` byte-for-byte so the
 * Ed25519 signatures remain 100% valid on Cardano Mainnet.
 */
export function assembleSignedCardanoTxHex(
  unsignedTxHex: string,
  witnessSetHex: string
): { signedTxHex: string; txHash: string } {
  const txBytes = hexToBytes(unsignedTxHex);
  const witnessBytes = hexToBytes(witnessSetHex);
  if (txBytes.length < 4 || txBytes[0] !== 0x84) {
    throw new Error('Expected a 4-element Cardano transaction CBOR array.');
  }
  if (witnessBytes.length === 0 || (witnessBytes[0]! >>> 5) !== 5) {
    throw new Error('Expected a CBOR map for the CIP-30 witness set.');
  }

  const bodyStart = 1;
  const bodyEnd = skipCborItem(txBytes, bodyStart);
  const witnessEnd = skipCborItem(txBytes, bodyEnd);
  const txBodySlice = txBytes.subarray(bodyStart, bodyEnd);
  const trailingSlice = txBytes.subarray(witnessEnd);

  const assembled = concatBytes([
    new Uint8Array([0x84]),
    txBodySlice,
    witnessBytes,
    trailingSlice,
  ]);
  const txHash = bytesToHex(blake2b(txBodySlice, { dkLen: 32 }));
  return {
    signedTxHex: bytesToHex(assembled),
    txHash,
  };
}

// ============================================================================
// Pure-TypeScript Cardano UTxO Coin Selection & Unsigned Transaction Builder
// ============================================================================

export interface CardanoUtxoAsset {
  policyId: string; // 56 hex chars (28 bytes)
  assetNameHex: string; // 0..64 hex chars
  quantity: bigint;
}

export interface CardanoUtxoInput {
  txHash: string; // 64 hex chars (32 bytes)
  txIndex: number;
  lovelace: bigint;
  assets: CardanoUtxoAsset[];
}

export interface CardanoTxOutputSpec {
  address: string;
  lovelace: bigint;
  assets?: CardanoUtxoAsset[];
}

export interface BuiltUnsignedCardanoTx {
  unsignedTxHex: string;
  txHash: string;
  feeLovelace: bigint;
  ttlSlot: number;
  selectedInputs: CardanoUtxoInput[];
  outputs: CardanoTxOutputSpec[];
  changeLovelace: bigint;
}

function encodeCardanoMultiAssetMap(assets: ReadonlyArray<CardanoUtxoAsset>): Uint8Array {
  const byPolicy = new Map<string, Map<string, bigint>>();
  for (const a of assets) {
    if (a.quantity <= 0n) continue;
    const pol = a.policyId.toLowerCase();
    const name = a.assetNameHex.toLowerCase();
    let policyMap = byPolicy.get(pol);
    if (!policyMap) {
      policyMap = new Map<string, bigint>();
      byPolicy.set(pol, policyMap);
    }
    policyMap.set(name, (policyMap.get(name) ?? 0n) + a.quantity);
  }

  const sortedPolicies = Array.from(byPolicy.keys()).sort();
  const policyEntries: Array<[Uint8Array, Uint8Array]> = sortedPolicies.map((pol) => {
    const inner = byPolicy.get(pol)!;
    const sortedNames = Array.from(inner.keys()).sort((a, b) =>
      a.length !== b.length ? a.length - b.length : a.localeCompare(b)
    );
    const assetEntries: Array<[Uint8Array, Uint8Array]> = sortedNames.map((nameHex) => [
      cborBytes(nameHex ? hexToBytes(nameHex) : new Uint8Array(0)),
      cborUint(inner.get(nameHex)!),
    ]);
    return [cborBytes(hexToBytes(pol)), cborMap(assetEntries)];
  });

  return cborMap(policyEntries);
}

function encodeCardanoOutput(out: CardanoTxOutputSpec): Uint8Array {
  const addrBytes = decodeCardanoAddressBytes(out.address);
  const nonZeroAssets = (out.assets || []).filter((a) => a.quantity > 0n);
  const valueCbor =
    nonZeroAssets.length > 0
      ? cborArray([cborUint(out.lovelace), encodeCardanoMultiAssetMap(nonZeroAssets)])
      : cborUint(out.lovelace);
  return cborArray([cborBytes(addrBytes), valueCbor]);
}

export function computeMinUtxoLovelace(
  output: CardanoTxOutputSpec,
  coinsPerUtxoByte = CARDANO_DEFAULT_COINS_PER_UTXO_BYTE
): bigint {
  const sample = encodeCardanoOutput({
    ...output,
    lovelace: output.lovelace > CARDANO_MIN_ADA_OUTPUT_LOVELACE
      ? output.lovelace
      : CARDANO_MIN_ADA_OUTPUT_LOVELACE,
  });
  const cip55Min = BigInt(160 + sample.length) * coinsPerUtxoByte;
  return cip55Min > CARDANO_MIN_ADA_OUTPUT_LOVELACE ? cip55Min : CARDANO_MIN_ADA_OUTPUT_LOVELACE;
}

function aggregateCarriedAssets(inputs: ReadonlyArray<CardanoUtxoInput>): CardanoUtxoAsset[] {
  const map = new Map<string, CardanoUtxoAsset>();
  for (const inp of inputs) {
    for (const a of inp.assets) {
      if (a.quantity <= 0n) continue;
      const key = `${a.policyId.toLowerCase()}:${a.assetNameHex.toLowerCase()}`;
      const prev = map.get(key);
      if (prev) {
        prev.quantity += a.quantity;
      } else {
        map.set(key, {
          policyId: a.policyId.toLowerCase(),
          assetNameHex: a.assetNameHex.toLowerCase(),
          quantity: a.quantity,
        });
      }
    }
  }
  return Array.from(map.values());
}

function encodeUnsignedTransaction(params: {
  inputs: ReadonlyArray<CardanoUtxoInput>;
  outputs: ReadonlyArray<CardanoTxOutputSpec>;
  feeLovelace: bigint;
  ttlSlot: number;
}): { txBytes: Uint8Array; txBodyBytes: Uint8Array } {
  // Canonical input ordering by (txHash, txIndex)
  const sortedInputs = [...params.inputs].sort((a, b) => {
    const cmp = a.txHash.toLowerCase().localeCompare(b.txHash.toLowerCase());
    return cmp !== 0 ? cmp : a.txIndex - b.txIndex;
  });

  const inputsCbor = cborArray(
    sortedInputs.map((inp) => cborArray([cborBytes(hexToBytes(inp.txHash)), cborUint(inp.txIndex)]))
  );
  const outputsCbor = cborArray(params.outputs.map(encodeCardanoOutput));
  const bodyEntries: Array<[Uint8Array, Uint8Array]> = [
    [cborUint(0), inputsCbor],
    [cborUint(1), outputsCbor],
    [cborUint(2), cborUint(params.feeLovelace)],
    [cborUint(3), cborUint(params.ttlSlot)],
  ];
  const txBodyBytes = cborMap(bodyEntries);
  const txBytes = cborArray([txBodyBytes, CBOR_EMPTY_MAP, CBOR_TRUE, CBOR_NULL]);
  return { txBytes, txBodyBytes };
}

/**
 * Selects UTxOs (preferring ADA-only UTxOs first to keep change minimal) and builds an exact,
 * spec-compliant unsigned Cardano Mainnet transaction CBOR with converged linear fee + CIP-55 minUTxO.
 */
export function buildUnsignedCardanoAdaTransfer(params: {
  utxos: ReadonlyArray<CardanoUtxoInput>;
  changeAddress: string;
  recipientAddress: string;
  amountLovelace: bigint;
  ttlSlot: number;
  feeTreasuryAddress?: string | null;
  platformFeeLovelace?: bigint;
  minFeeA?: bigint;
  minFeeB?: bigint;
  coinsPerUtxoByte?: bigint;
}): BuiltUnsignedCardanoTx {
  const minFeeA = params.minFeeA ?? CARDANO_DEFAULT_MIN_FEE_A;
  const minFeeB = params.minFeeB ?? CARDANO_DEFAULT_MIN_FEE_B;
  const coinsPerUtxoByte = params.coinsPerUtxoByte ?? CARDANO_DEFAULT_COINS_PER_UTXO_BYTE;

  const recipientNorm = normalizeCardanoMainnetAddress(params.recipientAddress);
  const changeNorm = normalizeCardanoMainnetAddress(params.changeAddress);
  if (!recipientNorm) {
    throw new Error('Recipient must be a valid Cardano Mainnet addr1... address.');
  }
  if (!changeNorm) {
    throw new Error('Sender/change address must be a valid Cardano Mainnet addr1... address.');
  }

  const recipientMin = computeMinUtxoLovelace(
    { address: recipientNorm.address, lovelace: params.amountLovelace },
    coinsPerUtxoByte
  );
  if (params.amountLovelace < recipientMin) {
    throw new Error(
      `Cardano minimum output is ${lovelaceToAda(recipientMin).toFixed(2)} ADA (${recipientMin.toString()} lovelace).`
    );
  }

  const baseOutputs: CardanoTxOutputSpec[] = [
    { address: recipientNorm.address, lovelace: params.amountLovelace },
  ];

  // Include atomic platform fee output only when treasury is configured & meets Cardano's min-UTxO floor
  const treasuryNorm = params.feeTreasuryAddress
    ? normalizeCardanoMainnetAddress(params.feeTreasuryAddress)
    : null;
  const requestedPlatformFee = params.platformFeeLovelace ?? 0n;
  if (
    treasuryNorm &&
    treasuryNorm.address !== changeNorm.address &&
    treasuryNorm.address !== recipientNorm.address &&
    requestedPlatformFee >= CARDANO_MIN_ADA_OUTPUT_LOVELACE
  ) {
    baseOutputs.push({
      address: treasuryNorm.address,
      lovelace: requestedPlatformFee,
    });
  }

  const totalTargetOut = baseOutputs.reduce((acc, o) => acc + o.lovelace, 0n);

  // Order UTxOs: ADA-only descending first, then multi-asset descending
  const adaOnly = params.utxos
    .filter((u) => u.lovelace > 0n && u.assets.length === 0)
    .sort((a, b) => (b.lovelace > a.lovelace ? 1 : b.lovelace < a.lovelace ? -1 : 0));
  const withAssets = params.utxos
    .filter((u) => u.lovelace > 0n && u.assets.length > 0)
    .sort((a, b) => (b.lovelace > a.lovelace ? 1 : b.lovelace < a.lovelace ? -1 : 0));
  const ordered = [...adaOnly, ...withAssets];

  if (ordered.length === 0) {
    throw new Error('No spendable Cardano UTxOs found in this wallet.');
  }

  const selected: CardanoUtxoInput[] = [];
  let totalIn = 0n;
  // ~108 bytes per Ed25519 VKey witness + 12 bytes safety margin
  const witnessOverheadBytes = 120n;

  for (const utxo of ordered) {
    selected.push(utxo);
    totalIn += utxo.lovelace;

    const carriedAssets = aggregateCarriedAssets(selected);
    const minChangeForAssets =
      carriedAssets.length > 0
        ? computeMinUtxoLovelace(
            {
              address: changeNorm.address,
              lovelace: CARDANO_MIN_ADA_OUTPUT_LOVELACE,
              assets: carriedAssets,
            },
            coinsPerUtxoByte
          )
        : CARDANO_MIN_ADA_OUTPUT_LOVELACE;

    // Converge fee over 4 passes
    let fee = 200_000n;
    let finalOutputs: CardanoTxOutputSpec[] = [...baseOutputs];
    let changeLovelace = 0n;
    let feasible = false;

    for (let pass = 0; pass < 4; pass += 1) {
      const remainder = totalIn - totalTargetOut - fee;
      if (remainder < 0n) {
        feasible = false;
        break;
      }

      if (carriedAssets.length > 0) {
        if (remainder < minChangeForAssets) {
          feasible = false;
          break;
        }
        changeLovelace = remainder;
        finalOutputs = [
          ...baseOutputs,
          { address: changeNorm.address, lovelace: changeLovelace, assets: carriedAssets },
        ];
      } else if (remainder >= minChangeForAssets) {
        changeLovelace = remainder;
        finalOutputs = [...baseOutputs, { address: changeNorm.address, lovelace: changeLovelace }];
      } else {
        // Fold tiny <1 ADA dust remainder cleanly into fee so Cardano node accepts tx without dust UTxO
        changeLovelace = 0n;
        fee += remainder;
        finalOutputs = [...baseOutputs];
      }

      const { txBytes } = encodeUnsignedTransaction({
        inputs: selected,
        outputs: finalOutputs,
        feeLovelace: fee,
        ttlSlot: params.ttlSlot,
      });
      const requiredFee = minFeeA * (BigInt(txBytes.length) + witnessOverheadBytes) + minFeeB;
      if (fee >= requiredFee) {
        feasible = true;
        break;
      }
      fee = requiredFee + 2_000n;
    }

    if (feasible) {
      const { txBytes, txBodyBytes } = encodeUnsignedTransaction({
        inputs: selected,
        outputs: finalOutputs,
        feeLovelace: fee,
        ttlSlot: params.ttlSlot,
      });
      return {
        unsignedTxHex: bytesToHex(txBytes),
        txHash: bytesToHex(blake2b(txBodyBytes, { dkLen: 32 })),
        feeLovelace: fee,
        ttlSlot: params.ttlSlot,
        selectedInputs: selected,
        outputs: finalOutputs,
        changeLovelace,
      };
    }
  }

  const availAda = lovelaceToAda(totalIn);
  const neededAda = lovelaceToAda(totalTargetOut + 200_000n);
  throw new Error(
    `Insufficient Cardano ADA balance. Available: ${availAda.toFixed(4)} ADA; need at least ~${neededAda.toFixed(4)} ADA (including network fee & min-UTxO).`
  );
}
