import crypto from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
  buildAuthorizationEntryPreimage,
  hash as stellarSha256,
  nativeToScVal,
  rpc as sorobanRpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import {
  getStellarEnvironmentConfig,
  getStellarExplorerBaseUrl,
  getStellarPasskeyWasmHash,
  getStellarRelayerSecretKey,
  isValidStellarAccountId,
  isValidStellarContractId,
  normalizeStellarNetwork,
  type StellarNetworkId,
} from '../utils/constants.js';
import {
  STELLAR_STROOPS_PER_XLM,
  deriveStellarVaultContractId,
} from './stellar-vault.service.js';
import {
  getHealthySorobanServer,
  withSorobanRpcFailover,
} from './soroban-rpc-pool.js';

export type StellarPasskeyActionName =
  | 'create_vault'
  | 'update_vault_policy'
  | 'set_token_policy'
  | 'set_paused'
  | 'rotate_identity'
  | 'owner_withdraw'
  | 'propose_owner'
  | 'accept_owner'
  | 'cancel_owner_transfer'
  | 'add_passkey'
  | 'remove_passkey'
  | 'set_recovery_signer';

const ALLOWED_PASSKEY_VAULT_ACTIONS = new Set<StellarPasskeyActionName>([
  'update_vault_policy',
  'set_token_policy',
  'set_paused',
  'rotate_identity',
  'owner_withdraw',
  'propose_owner',
  'accept_owner',
  'cancel_owner_transfer',
]);

const ALLOWED_PASSKEY_SELF_ACTIONS = new Set<StellarPasskeyActionName>([
  'add_passkey',
  'remove_passkey',
  'set_recovery_signer',
]);

/**
 * Deterministically predicts the Soroban `C...` Contract ID created via
 * `Operation.createCustomContract({ address: deployer, wasmHash, salt })`.
 */
export function deriveStellarPasskeyAccountId(
  deployerAddress: string,
  salt32: Buffer,
  networkPassphrase: string
): string {
  if (salt32.length !== 32) {
    throw new Error('Passkey deployment salt must be exactly 32 bytes.');
  }
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: stellarSha256(Buffer.from(networkPassphrase, 'utf8')),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: Address.fromString(deployerAddress).toScAddress(),
          salt: salt32,
        })
      ),
    })
  );
  return StrKey.encodeContract(stellarSha256(preimage.toXDR()));
}

/**
 * Extracts `SorobanAddressCredentials` from a `SorobanAuthorizationEntry` across both
 * Protocol <=24 (`sorobanCredentialsAddress` / `creds.address`) and Protocol >=25 CAP-71
 * (`sorobanCredentialsAddressV2` / `creds.addressV2` and `sorobanCredentialsAddressWithDelegates`).
 */
export function extractSorobanAddressCredentials(entry: any): any | null {
  const creds = typeof entry?.credentials === 'function' ? entry.credentials() : entry?.credentials;
  if (!creds) return null;
  if (creds.type === 'sorobanCredentialsAddress') {
    return typeof creds.address === 'function' ? creds.address() : creds.address ?? null;
  }
  if (creds.type === 'sorobanCredentialsAddressV2') {
    return typeof creds.addressV2 === 'function' ? creds.addressV2() : creds.addressV2 ?? null;
  }
  if (creds.type === 'sorobanCredentialsAddressWithDelegates') {
    return creds.addressWithDelegates?.addressCredentials ?? null;
  }
  if (typeof creds.switch === 'function') {
    const sw = creds.switch();
    const swName = typeof sw?.name === 'string' ? sw.name : '';
    if (
      sw === xdr.SorobanCredentialsType.sorobanCredentialsAddress ||
      swName === 'sorobanCredentialsAddress'
    ) {
      return typeof creds.address === 'function' ? creds.address() : creds.address ?? null;
    }
    if (swName === 'sorobanCredentialsAddressV2') {
      return typeof creds.addressV2 === 'function' ? creds.addressV2() : creds.addressV2 ?? null;
    }
  }
  return null;
}

/**
 * Computes the exact 32-byte Soroban authorization digest (`signature_payload: Hash<32>`)
 * passed by the Soroban host into `CustomAccountInterface::__check_auth`.
 */
export function computeSorobanAuthSignaturePayload(params: {
  networkPassphrase: string;
  nonce: bigint | xdr.Int64;
  signatureExpirationLedger: number;
  invocation: xdr.SorobanAuthorizedInvocation;
}): Buffer {
  const nonceVal =
    typeof params.nonce === 'bigint' ? xdr.Int64.fromString(params.nonce.toString()) : params.nonce;
  const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: stellarSha256(Buffer.from(params.networkPassphrase, 'utf8')),
      nonce: nonceVal,
      signatureExpirationLedger: params.signatureExpirationLedger,
      invocation: params.invocation,
    })
  );
  return Buffer.from(stellarSha256(preimage.toXDR()));
}

/**
 * Encodes `AccountSignature` matching `stellar-protocol/contracts/passkey-account/src/lib.rs`:
 * - `AccountSignature::WebAuthn(WebAuthnSignature)` (fields strictly sorted alphabetically)
 * - `AccountSignature::RecoveryEd25519(Ed25519Signature)` (fields strictly sorted alphabetically)
 */
export function encodePasskeyAccountSignatureScVal(
  params:
    | {
        kind: 'webauthn';
        credentialIdHex: string;
        authenticatorDataHex: string;
        clientDataJsonHex: string;
        signature64Hex: string;
      }
    | {
        kind: 'recovery_ed25519';
        publicKeyHex: string;
        signature64Hex: string;
      }
): xdr.ScVal {
  if (params.kind === 'webauthn') {
    const credBuf = Buffer.from(params.credentialIdHex.replace(/^0x/i, ''), 'hex');
    const authBuf = Buffer.from(params.authenticatorDataHex.replace(/^0x/i, ''), 'hex');
    const cdjBuf = Buffer.from(params.clientDataJsonHex.replace(/^0x/i, ''), 'hex');
    const sigBuf = Buffer.from(params.signature64Hex.replace(/^0x/i, ''), 'hex');
    if (credBuf.length === 0 || credBuf.length > 256) {
      throw new Error('Invalid WebAuthn credentialIdHex length.');
    }
    if (authBuf.length < 37) {
      throw new Error('WebAuthn authenticatorData must be at least 37 bytes.');
    }
    if (cdjBuf.length === 0 || cdjBuf.length > 1024) {
      throw new Error('Invalid WebAuthn clientDataJsonHex length.');
    }
    if (sigBuf.length !== 64) {
      throw new Error('WebAuthn ECDSA P-256 signature must be exactly 64 bytes (r || s, low-S).');
    }
    return xdr.ScVal.scvVec([
      xdr.ScVal.scvSymbol('WebAuthn'),
      xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('authenticator_data'),
          val: xdr.ScVal.scvBytes(authBuf),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('client_data_json'),
          val: xdr.ScVal.scvBytes(cdjBuf),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('credential_id'),
          val: xdr.ScVal.scvBytes(credBuf),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('signature'),
          val: xdr.ScVal.scvBytes(sigBuf),
        }),
      ]),
    ]);
  }

  const pkBuf = Buffer.from(params.publicKeyHex.replace(/^0x/i, ''), 'hex');
  const sigBuf = Buffer.from(params.signature64Hex.replace(/^0x/i, ''), 'hex');
  if (pkBuf.length !== 32) {
    throw new Error('Recovery Ed25519 public key must be exactly 32 bytes.');
  }
  if (sigBuf.length !== 64) {
    throw new Error('Recovery Ed25519 signature must be exactly 64 bytes.');
  }
  return xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol('RecoveryEd25519'),
    xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('public_key'),
        val: xdr.ScVal.scvBytes(pkBuf),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('signature'),
        val: xdr.ScVal.scvBytes(sigBuf),
      }),
    ]),
  ]);
}

function encodeOptionBytesN32(rawHexOrAccount?: string | null): xdr.ScVal {
  const clean = String(rawHexOrAccount || '').trim();
  if (!clean) return xdr.ScVal.scvVoid();
  let pkBuf: Buffer;
  if (isValidStellarAccountId(clean)) {
    pkBuf = Buffer.from(StrKey.decodeEd25519PublicKey(clean));
  } else {
    pkBuf = Buffer.from(clean.replace(/^0x/i, ''), 'hex');
  }
  if (pkBuf.length !== 32) {
    throw new Error('recoveryEd25519 must be a valid Stellar G... account or 32-byte hex pubkey.');
  }
  return xdr.ScVal.scvBytes(pkBuf);
}

function parseUncompressedP256Hex(rawHex: string): Buffer {
  const buf = Buffer.from(String(rawHex || '').replace(/^0x/i, '').trim(), 'hex');
  if (buf.length !== 65 || buf[0] !== 0x04) {
    throw new Error(
      'publicKeySec1Hex must be a 65-byte uncompressed SEC1 P-256 public key (starting with 04).'
    );
  }
  return buf;
}

function uiToBaseUnits(uiAmount: number, decimals: number): bigint {
  if (!Number.isFinite(uiAmount) || uiAmount < 0) {
    throw new Error('Amount must be a finite non-negative number.');
  }
  const factor = Math.pow(10, decimals);
  return BigInt(Math.round(uiAmount * factor));
}

@Injectable()
export class StellarPasskeyService {
  private getTicketSecret(): string {
    return (
      process.env.SESSION_SECRET ||
      process.env.GOOGLE_CLIENT_SECRET ||
      getStellarRelayerSecretKey('mainnet') ||
      getStellarRelayerSecretKey('testnet') ||
      'iwallet-stellar-passkey-ticket-secret'
    );
  }

  private signTicket(payload: Record<string, unknown>): string {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.getTicketSecret())
      .update(encoded)
      .digest('base64url');
    return `${encoded}.${sig}`;
  }

  private verifyTicket(ticket: string): Record<string, any> {
    const parts = String(ticket || '').split('.');
    if (parts.length !== 2) throw new Error('Invalid Stellar Passkey auth ticket format.');
    const [encoded, sig] = parts;
    const expected = crypto
      .createHmac('sha256', this.getTicketSecret())
      .update(encoded!)
      .digest('base64url');
    const a = Buffer.from(sig || '');
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new Error('Stellar Passkey auth ticket signature is invalid.');
    }
    const parsed = JSON.parse(Buffer.from(encoded!, 'base64url').toString('utf8'));
    if (!parsed?.exp || Date.now() > Number(parsed.exp)) {
      throw new Error('Stellar Passkey auth ticket expired. Retry the confirmation.');
    }
    return parsed;
  }

  private getRelayerKeypair(network: StellarNetworkId): Keypair {
    const secret = getStellarRelayerSecretKey(network);
    if (!secret) {
      throw new Error(`Stellar ${network} relayer secret key is not configured.`);
    }
    return Keypair.fromSecret(secret);
  }

  private createRpcServer(network: StellarNetworkId): sorobanRpc.Server {
    return getHealthySorobanServer(network);
  }

  private async waitForTx(
    server: sorobanRpc.Server,
    hash: string,
    maxPolls = 25
  ): Promise<sorobanRpc.Api.GetSuccessfulTransactionResponse> {
    for (let i = 0; i < maxPolls; i++) {
      const res = await server.getTransaction(hash);
      if (res.status === sorobanRpc.Api.GetTransactionStatus.SUCCESS) {
        return res;
      }
      if (res.status === sorobanRpc.Api.GetTransactionStatus.FAILED) {
        throw new Error(`Stellar transaction ${hash} failed on-chain.`);
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    throw new Error(`Timed out waiting for Stellar transaction ${hash} to finalize.`);
  }

  /**
   * Reads on-chain Passkey Smart-Account signers & backup recovery status via read-only simulation.
   */
  async getPasskeyAccountStatus(passkeyAccountId: string, rawNetwork?: string) {
    const network = normalizeStellarNetwork(rawNetwork);
    if (!isValidStellarContractId(passkeyAccountId)) {
      throw new Error('passkeyAccountId must be a valid Stellar contract ID (C...).');
    }
    const cfg = getStellarEnvironmentConfig(network);
    const dummySource = new Account(
      'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
      '0'
    );
    const contract = new Contract(passkeyAccountId);

    const simulateRead = async (fnName: string): Promise<any | null> => {
      const tx = new TransactionBuilder(dummySource, {
        fee: BASE_FEE,
        networkPassphrase: cfg.networkPassphrase,
      })
        .addOperation(contract.call(fnName))
        .setTimeout(30)
        .build();
      const sim = await withSorobanRpcFailover(network, (rpcServer) =>
        rpcServer.simulateTransaction(tx)
      );
      if (sorobanRpc.Api.isSimulationError(sim) || !sim.result?.retval) {
        return null;
      }
      return scValToNative(sim.result.retval);
    };

    const [idsRaw, recoveryRaw] = await Promise.all([
      simulateRead('list_passkey_ids').catch(() => null),
      simulateRead('get_recovery_signer').catch(() => null),
    ]);

    const exists = Array.isArray(idsRaw);
    const credentialIdsHex: string[] = exists
      ? idsRaw.map((item: any) =>
          Buffer.isBuffer(item)
            ? item.toString('hex')
            : item instanceof Uint8Array
              ? Buffer.from(item).toString('hex')
              : String(item || '')
        )
      : [];

    const recoveryPublicKeyHex =
      recoveryRaw && (Buffer.isBuffer(recoveryRaw) || recoveryRaw instanceof Uint8Array)
        ? Buffer.from(recoveryRaw).toString('hex')
        : null;
    const recoveryAccountId =
      recoveryPublicKeyHex && recoveryPublicKeyHex.length === 64
        ? StrKey.encodeEd25519PublicKey(Buffer.from(recoveryPublicKeyHex, 'hex'))
        : null;

    const predictedVaultContractId = cfg.factoryContractId
      ? deriveStellarVaultContractId(cfg.factoryContractId, passkeyAccountId, cfg.networkPassphrase)
      : null;

    return {
      ok: true,
      exists,
      network,
      passkeyWasmHash: getStellarPasskeyWasmHash(network),
      passkeyAccountId,
      predictedVaultContractId,
      passkeyCount: credentialIdsHex.length,
      credentialIdsHex,
      recoveryPublicKeyHex,
      recoveryAccountId,
      explorerUrl: `${getStellarExplorerBaseUrl(network)}/contract/${passkeyAccountId}`,
    };
  }

  /**
   * Deploys a non-custodial WebAuthn P-256 Passkey Smart-Account (`C...`) on Soroban
   * sponsored 100% by the Stellar Relayer (0 gas for the user).
   */
  async deployPasskeyAccount(params: {
    credentialIdHex: string;
    publicKeySec1Hex: string;
    recoveryEd25519?: string | null;
    saltSeed: string;
    network?: string;
  }) {
    const network = normalizeStellarNetwork(params.network);
    const cfg = getStellarEnvironmentConfig(network);
    const passkeyWasmHash = getStellarPasskeyWasmHash(network);
    if (!passkeyWasmHash) {
      throw new Error(
        `STELLAR_PASSKEY_WASM_HASH_${cfg.envSuffix} is not configured yet. Upload iwallet_stellar_passkey_account.wasm first.`
      );
    }

    const credBuf = Buffer.from(params.credentialIdHex.replace(/^0x/i, '').trim(), 'hex');
    if (credBuf.length === 0 || credBuf.length > 256) {
      throw new Error('credentialIdHex must be 1..256 bytes.');
    }
    const pubkeyBuf = parseUncompressedP256Hex(params.publicKeySec1Hex);
    const recoveryScVal = encodeOptionBytesN32(params.recoveryEd25519);

    const relayer = this.getRelayerKeypair(network);
    const salt = Buffer.from(
      stellarSha256(
        Buffer.from(`IWALLET_STELLAR_PASSKEY_V1:${params.saltSeed.trim().toLowerCase()}`, 'utf8')
      )
    );
    const passkeyAccountId = deriveStellarPasskeyAccountId(
      relayer.publicKey(),
      salt,
      cfg.networkPassphrase
    );
    const predictedVaultContractId = cfg.factoryContractId
      ? deriveStellarVaultContractId(cfg.factoryContractId, passkeyAccountId, cfg.networkPassphrase)
      : null;

    // Idempotent check: return existing deployed account cleanly
    const existing = await this.getPasskeyAccountStatus(passkeyAccountId, network).catch(
      () => null
    );
    if (existing?.exists) {
      return {
        ok: true,
        alreadyExists: true,
        network,
        passkeyAccountId,
        predictedVaultContractId,
        txHash: null,
        explorerUrl: existing.explorerUrl,
      };
    }

    const server = this.createRpcServer(network);
    const relayerAccount = await server.getAccount(relayer.publicKey());

    const tx = new TransactionBuilder(relayerAccount, {
      fee: '100000',
      networkPassphrase: cfg.networkPassphrase,
    })
      .addOperation(
        Operation.createCustomContract({
          address: Address.fromString(relayer.publicKey()),
          wasmHash: Buffer.from(passkeyWasmHash, 'hex'),
          salt,
          constructorArgs: [
            xdr.ScVal.scvBytes(credBuf),
            xdr.ScVal.scvBytes(pubkeyBuf),
            recoveryScVal,
          ],
        })
      )
      .setTimeout(60)
      .build();

    const prepared = await server.prepareTransaction(tx);
    prepared.sign(relayer);

    const sent = await server.sendTransaction(prepared);
    if (sent.status === 'ERROR') {
      throw new Error(
        `Passkey Smart-Account deployment rejected by Soroban: ${JSON.stringify(sent.errorResult || sent)}`
      );
    }
    await this.waitForTx(server, sent.hash);

    return {
      ok: true,
      alreadyExists: false,
      network,
      passkeyAccountId,
      predictedVaultContractId,
      txHash: sent.hash,
      explorerUrl: `${getStellarExplorerBaseUrl(network)}/contract/${passkeyAccountId}`,
      txExplorerUrl: `${getStellarExplorerBaseUrl(network)}/tx/${sent.hash}`,
    };
  }

  /**
   * Prepares any allowlisted Passkey-guarded Soroban invocation on `IWalletStellarVault`,
   * `IWalletStellarFactory`, or `IWalletPasskeyAccount` itself, computing the exact 32-byte
   * Soroban `signature_payload` challenge for hardware WebAuthn P-256 (or Recovery Ed25519) signing.
   */
  async preparePasskeyAuthorizedAction(params: {
    principalKey: string;
    passkeyAccountId: string;
    action: StellarPasskeyActionName;
    vaultContractId?: string;
    payload?: Record<string, any>;
    network?: string;
  }) {
    const network = normalizeStellarNetwork(params.network);
    const cfg = getStellarEnvironmentConfig(network);
    if (!isValidStellarContractId(params.passkeyAccountId)) {
      throw new Error('passkeyAccountId must be a valid Stellar contract ID (C...).');
    }

    const action = params.action;
    const p = params.payload || {};
    let targetContractId = '';
    let argsScVal: xdr.ScVal[] = [];

    if (action === 'create_vault') {
      if (!cfg.factoryContractId) {
        throw new Error(`Stellar factory contract is not configured for ${network}.`);
      }
      const idHashBuf = Buffer.from(String(p.identityHashHex || '').replace(/^0x/i, ''), 'hex');
      if (idHashBuf.length !== 32) {
        throw new Error('identityHashHex must be 32 bytes.');
      }
      const maxTxStroops = BigInt(
        Math.round(Number(p.maxTxXlm ?? 5) * STELLAR_STROOPS_PER_XLM)
      );
      const dailyCapStroops = BigInt(
        Math.round(Number(p.dailyCapXlm ?? 20) * STELLAR_STROOPS_PER_XLM)
      );
      targetContractId = cfg.factoryContractId;
      argsScVal = [
        Address.fromString(params.passkeyAccountId).toScVal(),
        xdr.ScVal.scvBytes(idHashBuf),
        nativeToScVal(maxTxStroops, { type: 'i128' }),
        nativeToScVal(dailyCapStroops, { type: 'i128' }),
      ];
    } else if (ALLOWED_PASSKEY_VAULT_ACTIONS.has(action)) {
      targetContractId =
        params.vaultContractId && isValidStellarContractId(params.vaultContractId)
          ? params.vaultContractId
          : cfg.factoryContractId
            ? deriveStellarVaultContractId(
                cfg.factoryContractId,
                params.passkeyAccountId,
                cfg.networkPassphrase
              )
            : '';
      if (!isValidStellarContractId(targetContractId)) {
        throw new Error('Valid vaultContractId (C...) is required for vault guardrail actions.');
      }

      if (action === 'update_vault_policy') {
        const maxTxStroops = BigInt(
          Math.round(Number(p.maxTxXlm ?? 5) * STELLAR_STROOPS_PER_XLM)
        );
        const dailyCapStroops = BigInt(
          Math.round(Number(p.dailyCapXlm ?? 20) * STELLAR_STROOPS_PER_XLM)
        );
        argsScVal = [
          nativeToScVal(maxTxStroops, { type: 'i128' }),
          nativeToScVal(dailyCapStroops, { type: 'i128' }),
          xdr.ScVal.scvBool(Boolean(p.paused)),
        ];
      } else if (action === 'set_token_policy') {
        const tokenContractId = String(p.tokenContractId || '').trim();
        if (!isValidStellarContractId(tokenContractId)) {
          throw new Error('tokenContractId must be a valid Stellar contract ID (C...).');
        }
        const decimals = Number.isInteger(p.decimals) ? Number(p.decimals) : 7;
        const maxTxRaw = uiToBaseUnits(Number(p.maxTxUi ?? 5), decimals);
        const dailyCapRaw = uiToBaseUnits(Number(p.dailyCapUi ?? 25), decimals);
        argsScVal = [
          Address.fromString(tokenContractId).toScVal(),
          nativeToScVal(maxTxRaw, { type: 'i128' }),
          nativeToScVal(dailyCapRaw, { type: 'i128' }),
          xdr.ScVal.scvBool(Boolean(p.paused)),
        ];
      } else if (action === 'set_paused') {
        argsScVal = [xdr.ScVal.scvBool(Boolean(p.paused))];
      } else if (action === 'rotate_identity') {
        const newHashBuf = Buffer.from(
          String(p.newIdentityHashHex || '').replace(/^0x/i, ''),
          'hex'
        );
        if (newHashBuf.length !== 32) {
          throw new Error('newIdentityHashHex must be 32 bytes.');
        }
        argsScVal = [xdr.ScVal.scvBytes(newHashBuf)];
      } else if (action === 'owner_withdraw') {
        const tokenContractId = String(p.tokenContractId || '').trim();
        const recipientAddress = String(p.recipientAddress || '').trim();
        const amountBase = BigInt(String(p.amountBaseUnits || '0'));
        if (!isValidStellarContractId(tokenContractId)) {
          throw new Error('tokenContractId must be a valid Stellar contract ID (C...).');
        }
        if (
          !isValidStellarAccountId(recipientAddress) &&
          !isValidStellarContractId(recipientAddress)
        ) {
          throw new Error('recipientAddress must be a valid Stellar G... or C... address.');
        }
        if (amountBase <= 0n) {
          throw new Error('amountBaseUnits must be positive.');
        }
        argsScVal = [
          Address.fromString(tokenContractId).toScVal(),
          Address.fromString(recipientAddress).toScVal(),
          nativeToScVal(amountBase, { type: 'i128' }),
        ];
      } else if (action === 'propose_owner') {
        const newOwner = String(p.newOwnerAddress || '').trim();
        if (!isValidStellarAccountId(newOwner) && !isValidStellarContractId(newOwner)) {
          throw new Error('newOwnerAddress must be a valid Stellar G... or C... address.');
        }
        argsScVal = [Address.fromString(newOwner).toScVal()];
      } else if (action === 'accept_owner' || action === 'cancel_owner_transfer') {
        argsScVal = [];
      }
    } else if (ALLOWED_PASSKEY_SELF_ACTIONS.has(action)) {
      targetContractId = params.passkeyAccountId;
      if (action === 'add_passkey') {
        const credBuf = Buffer.from(String(p.credentialIdHex || '').replace(/^0x/i, ''), 'hex');
        const pkBuf = parseUncompressedP256Hex(String(p.publicKeySec1Hex || ''));
        if (credBuf.length === 0 || credBuf.length > 256) {
          throw new Error('credentialIdHex must be 1..256 bytes.');
        }
        argsScVal = [xdr.ScVal.scvBytes(credBuf), xdr.ScVal.scvBytes(pkBuf)];
      } else if (action === 'remove_passkey') {
        const credBuf = Buffer.from(String(p.credentialIdHex || '').replace(/^0x/i, ''), 'hex');
        if (credBuf.length === 0 || credBuf.length > 256) {
          throw new Error('credentialIdHex must be 1..256 bytes.');
        }
        argsScVal = [xdr.ScVal.scvBytes(credBuf)];
      } else if (action === 'set_recovery_signer') {
        argsScVal = [encodeOptionBytesN32(p.recoveryEd25519 ?? null)];
      }
    } else {
      throw new Error(`Unsupported Stellar Passkey action: "${String(action)}".`);
    }

    const server = this.createRpcServer(network);
    const relayer = this.getRelayerKeypair(network);
    const relayerAccount = await server.getAccount(relayer.publicKey());

    const contract = new Contract(targetContractId);
    const baseTx = new TransactionBuilder(relayerAccount, {
      fee: '100000',
      networkPassphrase: cfg.networkPassphrase,
    })
      .addOperation(contract.call(action, ...argsScVal))
      .setTimeout(120)
      .build();

    const sim = await server.simulateTransaction(baseTx);
    if (sorobanRpc.Api.isSimulationError(sim)) {
      throw new Error(`Soroban simulation failed for ${action}: ${sim.error}`);
    }

    const authEntries = sim.result?.auth || [];
    const expectedScAddrXdr = Address.fromString(params.passkeyAccountId).toScAddress().toXDR('base64');
    const targetIdx = authEntries.findIndex((entry: any) => {
      const addrCreds = extractSorobanAddressCredentials(entry);
      if (!addrCreds) return false;
      const scAddr = typeof addrCreds.address === 'function' ? addrCreds.address() : addrCreds.address;
      if (!scAddr) return false;
      const encoded =
        typeof scAddr.toXDR === 'function'
          ? scAddr.toXDR('base64')
          : typeof scAddr.toXdr === 'function'
            ? scAddr.toXdr('base64')
            : '';
      return encoded === expectedScAddrXdr;
    });

    if (targetIdx < 0) {
      throw new Error(
        `Simulation for ${action} did not require authorization from Passkey Smart-Account ${params.passkeyAccountId}. Verify this Passkey Account owns the target contract.`
      );
    }

    const authEntry: any = authEntries[targetIdx]!;
    const addrCreds = extractSorobanAddressCredentials(authEntry);
    if (!addrCreds) {
      throw new Error(`Could not extract Soroban address credentials for ${action}.`);
    }
    // Generate positive 63-bit random Soroban auth nonce + ~10m expiration window
    const nonceBuf = crypto.randomBytes(8);
    nonceBuf[0] = nonceBuf[0]! & 0x7f;
    const nonceBigInt = nonceBuf.readBigInt64BE(0);
    const nonceInt64 = xdr.Int64.fromString(nonceBigInt.toString());
    const signatureExpirationLedger = sim.latestLedger + 120;

    if (typeof addrCreds.nonce === 'function') {
      addrCreds.nonce(nonceInt64);
      addrCreds.signatureExpirationLedger(signatureExpirationLedger);
    } else {
      addrCreds.nonce = typeof addrCreds.nonce === 'bigint' ? nonceBigInt : nonceInt64;
      addrCreds.signatureExpirationLedger = signatureExpirationLedger;
    }

    // Use stellar-sdk's CAP-71-aware preimage builder so both V1 (sorobanCredentialsAddress)
    // and Protocol >=25 V2 (sorobanCredentialsAddressV2 -> WithAddress) hash identically to the Soroban host.
    let signaturePayload: Buffer;
    try {
      const preimage = buildAuthorizationEntryPreimage(
        authEntry,
        signatureExpirationLedger,
        cfg.networkPassphrase
      );
      const rawPreimage =
        typeof (preimage as any).toXDR === 'function'
          ? (preimage as any).toXDR()
          : (preimage as any).toXdr();
      signaturePayload = Buffer.from(stellarSha256(rawPreimage));
    } catch {
      const rootInvocation =
        typeof authEntry.rootInvocation === 'function'
          ? authEntry.rootInvocation()
          : authEntry.rootInvocation;
      signaturePayload = computeSorobanAuthSignaturePayload({
        networkPassphrase: cfg.networkPassphrase,
        nonce: nonceInt64,
        signatureExpirationLedger,
        invocation: rootInvocation,
      });
    }

    const exp = Date.now() + 4 * 60_000;
    const authTicket = this.signTicket({
      purpose: 'stellar_passkey_tx',
      principalKey: params.principalKey,
      network,
      passkeyAccountId: params.passkeyAccountId,
      targetContractId,
      action,
      argsScValXdr: argsScVal.map((v) => v.toXDR('base64')),
      authEntryXdr: authEntry.toXDR('base64'),
      signaturePayloadHex: signaturePayload.toString('hex'),
      signatureExpirationLedger,
      exp,
    });

    return {
      ok: true,
      authTicket,
      network,
      passkeyAccountId: params.passkeyAccountId,
      targetContractId,
      action,
      signaturePayloadHex: signaturePayload.toString('hex'),
      challengeBase64Url: signaturePayload.toString('base64url'),
      signatureExpirationLedger,
      expiresAt: new Date(exp).toISOString(),
    };
  }

  /**
   * Attaches the user's hardware WebAuthn P-256 (or scoped Recovery Ed25519) signature onto the
   * prepared Soroban auth entry, re-simulates to run `__check_auth` & assemble exact footprint/fees,
   * signs with the Stellar Relayer (0 gas for user), and submits on-chain.
   */
  async submitPasskeyAuthorizedAction(params: {
    principalKey: string;
    authTicket: string;
    signatureType: 'webauthn' | 'recovery_ed25519';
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
  }) {
    const ticket = this.verifyTicket(params.authTicket);
    if (ticket.purpose !== 'stellar_passkey_tx' || ticket.principalKey !== params.principalKey) {
      throw new Error('Stellar Passkey auth ticket does not belong to your authenticated session.');
    }

    const network = normalizeStellarNetwork(ticket.network);
    const cfg = getStellarEnvironmentConfig(network);
    const sigScVal =
      params.signatureType === 'recovery_ed25519'
        ? (() => {
            if (!params.recoveryEd25519) {
              throw new Error('recoveryEd25519 signature object is required.');
            }
            return encodePasskeyAccountSignatureScVal({
              kind: 'recovery_ed25519',
              publicKeyHex: params.recoveryEd25519.publicKeyHex,
              signature64Hex: params.recoveryEd25519.signature64Hex,
            });
          })()
        : (() => {
            if (!params.webauthn) {
              throw new Error('webauthn signature object is required.');
            }
            return encodePasskeyAccountSignatureScVal({
              kind: 'webauthn',
              credentialIdHex: params.webauthn.credentialIdHex,
              authenticatorDataHex: params.webauthn.authenticatorDataHex,
              clientDataJsonHex: params.webauthn.clientDataJsonHex,
              signature64Hex: params.webauthn.signature64Hex,
            });
          })();

    const authEntry: any = xdr.SorobanAuthorizationEntry.fromXDR(
      String(ticket.authEntryXdr),
      'base64'
    );
    const addrCreds = extractSorobanAddressCredentials(authEntry);
    if (!addrCreds) {
      throw new Error(`Could not extract Soroban address credentials when submitting ${ticket.action}.`);
    }
    if (typeof addrCreds.signature === 'function') {
      addrCreds.signature(sigScVal);
    } else {
      addrCreds.signature = sigScVal;
    }

    const argsScVal = (Array.isArray(ticket.argsScValXdr) ? ticket.argsScValXdr : []).map(
      (b64: string) => xdr.ScVal.fromXDR(b64, 'base64')
    );

    const server = this.createRpcServer(network);
    const relayer = this.getRelayerKeypair(network);
    const relayerAccount = await server.getAccount(relayer.publicKey());

    const invokeOp = Operation.invokeContractFunction({
      contract: String(ticket.targetContractId),
      function: String(ticket.action),
      args: argsScVal,
      auth: [authEntry],
    });

    const tx = new TransactionBuilder(relayerAccount, {
      fee: '100000',
      networkPassphrase: cfg.networkPassphrase,
    })
      .addOperation(invokeOp)
      .setTimeout(90)
      .build();

    // Re-simulate with the real signed SorobanAuthorizationEntry so the Soroban VM executes
    // IWalletPasskeyAccount::__check_auth (verifying secp256r1 / ed25519) and sizes exact footprint!
    const sim = await server.simulateTransaction(tx);
    if (sorobanRpc.Api.isSimulationError(sim)) {
      throw new Error(
        `On-chain Passkey __check_auth verification failed for ${ticket.action}: ${sim.error}`
      );
    }

    const assembled = sorobanRpc.assembleTransaction(tx, sim).build();
    assembled.sign(relayer);

    const sent = await server.sendTransaction(assembled);
    if (sent.status === 'ERROR') {
      throw new Error(
        `Soroban transaction rejected after Passkey verification: ${JSON.stringify(sent.errorResult || sent)}`
      );
    }
    await this.waitForTx(server, sent.hash);

    return {
      ok: true,
      network,
      action: String(ticket.action),
      passkeyAccountId: String(ticket.passkeyAccountId),
      targetContractId: String(ticket.targetContractId),
      txHash: sent.hash,
      explorerUrl: `${getStellarExplorerBaseUrl(network)}/tx/${sent.hash}`,
    };
  }
}
