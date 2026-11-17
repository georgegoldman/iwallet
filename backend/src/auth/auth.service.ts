import crypto from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { SignJWT, jwtVerify } from 'jose';
import {
  getLatestIWalletAgentForUser,
  getProtocolObjectId,
  saveProtocolObjectId,
} from '../db.js';
import { getUserRecordByAddressOrEmail } from '../user_data.js';
import {
  fetchOnChainIWalletForAddress,
  getAgentCustodyMode,
  isVerifiedPasskeyBinding,
  verifyAgentAuthProof,
} from '../iwallet_zk.js';
import { gasStationAddress } from '../gas-station/gas-station.service.js';
import { verifyGoogleIdToken } from './google-jwt.js';
import type { AuthUser } from './user-context.js';

const ISSUER = 'iwallet-backend';
const AUDIENCE = 'iwallet-api';
const USER_SESSION_SECONDS = 30 * 24 * 60 * 60; // 30 days
const AGENT_SESSION_SECONDS = 30 * 60;
const CHALLENGE_SECONDS = 5 * 60;

interface Challenge {
  kind: 'agent';
  subject: string; // agent id (lowercase)
  expiresAt: number;
}

export interface Session {
  token: string;
  expiresAt: string;
  user: {
    address: string;
    gmail: string;
    name?: string;
    picture?: string;
    kind: 'user' | 'agent';
    method: string;
    agentId?: string;
    agentName?: string;
  };
}

/**
 * Identity & sessions. Two ways to prove who you are, exchanged for a signed backend session
 * token that every protected route checks:
 *   1. Google OAuth ID token            -> human user (off-chain Google auth; Passkey address owns IIdentityV2)
 *   2. Groth16 proof over a challenge   -> iWallet AGENT, verified against its on-chain IIdentityV2
 */
@Injectable()
export class AuthService {
  private secretPromise: Promise<Uint8Array> | null = null;
  private readonly challenges = new Map<string, Challenge>();

  private async getSecret(): Promise<Uint8Array> {
    if (!this.secretPromise) {
      this.secretPromise = (async () => {
        const configured = (process.env.SESSION_SECRET || '').trim();
        if (configured.length >= 32) {
          return new TextEncoder().encode(configured);
        }
        try {
          const persisted = (await getProtocolObjectId('backend_jwt_session_secret', '')).trim();
          if (persisted.length >= 32) {
            return new TextEncoder().encode(persisted);
          }
          const generated = crypto.randomBytes(48).toString('hex');
          await saveProtocolObjectId(
            'backend_jwt_session_secret',
            generated,
            'Persisted HMAC secret for 30-day backend session JWTs'
          );
          return new TextEncoder().encode(generated);
        } catch {
          console.warn(
            '[auth] SESSION_SECRET is missing and DB secret lookup failed: using ephemeral secret.'
          );
          return new TextEncoder().encode(crypto.randomBytes(48).toString('hex'));
        }
      })();
    }
    return this.secretPromise;
  }

  // ---------------------------------------------------------------- sessions

  async issueSessionForUser(user: AuthUser, seconds: number = USER_SESSION_SECONDS): Promise<Session> {
    const secret = await this.getSecret();
    const kind = user.kind || 'user';
    const token = await new SignJWT({
      kind,
      address: user.address || '',
      gmail: user.gmail || '',
      method: user.method || 'google',
      ...(user.name ? { name: user.name } : {}),
      ...(user.picture ? { picture: user.picture } : {}),
      ...(user.agentId ? { agentId: user.agentId, agentName: user.agentName || '' } : {}),
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setSubject(user.sub)
      .setIssuedAt()
      .setExpirationTime(`${seconds}s`)
      .sign(secret);
    return {
      token,
      expiresAt: new Date(Date.now() + seconds * 1000).toISOString(),
      user: {
        address: user.address || '',
        gmail: user.gmail || '',
        name: user.name,
        picture: user.picture,
        kind,
        method: user.method || 'google',
        agentId: user.agentId,
        agentName: user.agentName,
      },
    };
  }

  /** Verifies a backend session token and returns the principal. Throws if invalid/expired. */
  async verifySession(token: string): Promise<AuthUser> {
    const secret = await this.getSecret();
    const { payload } = await jwtVerify(token, secret, { issuer: ISSUER, audience: AUDIENCE });
    const kind = payload.kind === 'agent' ? 'agent' : 'user';
    const address = String(payload.address || '').trim().toLowerCase();
    const gmail = String(payload.gmail || '').trim().toLowerCase();
    const agentId = payload.agentId ? String(payload.agentId).trim().toLowerCase() : undefined;

    if (kind === 'agent') {
      if (!agentId || !agentId.startsWith('0x')) throw new Error('Malformed agent session');
    } else {
      if (!gmail || !gmail.includes('@')) throw new Error('Malformed user session');
    }

    return {
      sub: String(payload.sub || gmail || agentId || ''),
      address: address.startsWith('0x') ? address : '',
      gmail,
      name: typeof payload.name === 'string' && payload.name ? payload.name : undefined,
      picture: typeof payload.picture === 'string' && payload.picture ? payload.picture : undefined,
      kind,
      method: kind === 'agent' ? 'agent-zk' : 'google',
      agentId,
      agentName: payload.agentName ? String(payload.agentName) : undefined,
    };
  }

  // ------------------------------------------------------- 1. Google OAuth

  async loginWithGoogle(idToken: string): Promise<Session> {
    const cleanToken = (idToken || '').trim();
    if (!cleanToken) {
      throw new UnauthorizedException({
        ok: false,
        error: 'A cryptographically signed Google OAuth id_token is required.',
      });
    }
    const verified = await verifyGoogleIdToken(cleanToken);
    const resolved = await this.resolveUserByGmail(verified.email);
    return this.issueSessionForUser(
      {
        gmail: verified.email,
        sub: verified.sub,
        name: verified.name,
        picture: verified.picture,
        address: resolved.address,
        agentId: resolved.agentId,
        agentName: resolved.agentName,
        kind: 'user',
        method: 'google',
      },
      USER_SESSION_SECONDS
    );
  }

  /**
   * Maps a verified Google OAuth email to its Passkey owner address (`0x...`) and
   * on-chain verified Agent (`IIdentityV2`) on Sui Testnet, if already onboarded.
   */
  async resolveUserByGmail(
    gmail: string
  ): Promise<{ address: string; agentId?: string; agentName?: string }> {
    const cleanGmail = gmail.trim().toLowerCase();
    const [latestAgent, userRecord] = await Promise.all([
      getLatestIWalletAgentForUser(cleanGmail),
      getUserRecordByAddressOrEmail(cleanGmail),
    ]);

    let prefs: Record<string, any> = {};
    if (userRecord?.preferences_json) {
      try {
        prefs = JSON.parse(userRecord.preferences_json);
      } catch {
        prefs = {};
      }
    }

    const candidateIds = Array.from(
      new Set(
        [
          latestAgent?.identity_id,
          userRecord?.iwallet_identity_id,
        ].filter((id): id is string => Boolean(id && id.trim().startsWith('0x')))
      )
    );

    for (const candidateId of candidateIds) {
      const onChain = await fetchOnChainIWalletForAddress(candidateId).catch(() => null);
      if (onChain && onChain.identityId) {
        const verifiedId = onChain.identityId.toLowerCase();
        const onChainOwner = (onChain.owner || '').trim().toLowerCase();
        const custodyMode = getAgentCustodyMode(onChain.storedAgent);
        const passkeyOk =
          onChainOwner !== gasStationAddress.toLowerCase() &&
          isVerifiedPasskeyBinding({
            passkeyAddress: onChainOwner,
            passkeyPublicKey: prefs.passkeyPublicKey,
            passkeyCredentialId: prefs.passkeyCredentialId,
          });
        if (!passkeyOk || custodyMode !== 'user-machine') {
          continue;
        }
        return {
          address: onChainOwner,
          agentId: verifiedId,
          agentName: onChain.name,
        };
      }
    }

    return {
      address: '',
    };
  }

  // ------------------------------------------------ 2. Agent Groth16 ZK Auth

  private newNonce(): string {
    return crypto.randomBytes(32).toString('hex');
  }

  private sweep() {
    const now = Date.now();
    for (const [k, c] of this.challenges) if (c.expiresAt < now) this.challenges.delete(k);
    if (this.challenges.size > 5000) this.challenges.clear();
  }

  createAgentChallenge(agentId: string) {
    const id = String(agentId || '').trim().toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(id)) {
      throw new UnauthorizedException({
        ok: false,
        error: 'agentId must be a 0x... IIdentityV2 object id',
      });
    }
    this.sweep();
    const nonce = this.newNonce();
    const expires = new Date(Date.now() + CHALLENGE_SECONDS * 1000);
    this.challenges.set(nonce, { kind: 'agent', subject: id, expiresAt: expires.getTime() });
    return {
      nonce,
      expiresAt: expires.toISOString(),
      circuit: { publicSignals: ['identity_hash', 'intent_hash'], amount: '0', recipient: id },
    };
  }

  private redeem(nonce: string, kind: Challenge['kind'], subject: string): Challenge {
    const c = this.challenges.get(nonce);
    this.challenges.delete(nonce);
    if (!c || c.kind !== kind || c.subject !== subject.toLowerCase() || c.expiresAt < Date.now()) {
      throw new Error('Challenge is invalid, already used or expired. Request a new one.');
    }
    return c;
  }

  async loginWithAgentProof(
    agentId: string,
    nonce: string,
    proof: unknown,
    publicSignals: unknown
  ): Promise<Session> {
    const id = String(agentId || '').trim().toLowerCase();
    this.redeem(String(nonce || ''), 'agent', id);
    const agent = await verifyAgentAuthProof({
      agentId: id,
      nonceHex: String(nonce),
      proof,
      publicSignals,
    });
    return this.issueSessionForUser(
      {
        gmail: '',
        sub: agent.agentId,
        address: agent.ownerAddress,
        kind: 'agent',
        agentId: agent.agentId,
        agentName: agent.agentName,
        method: 'agent-zk',
      },
      AGENT_SESSION_SECONDS
    );
  }
}
