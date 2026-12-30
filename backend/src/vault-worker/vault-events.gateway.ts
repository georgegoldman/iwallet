import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { WebSocketServer, WebSocket } from 'ws';
import { AuthService, extractRequestSessionToken } from '../auth/auth.service.js';
import type { AuthUser } from '../auth/user-context.js';
import { getIWalletAgentsForUser } from '../db.js';
import { getUserRecordByAddressOrEmail } from '../user_data.js';
import {
  fetchOnChainIWalletForAddress,
  getOwnedIWalletAgentsForUser,
  readPublicVaultBalanceSnapshot,
  type PublicVaultBalanceSnapshot,
} from '../iwallet_zk.js';
import {
  VaultEventListenerService,
  type VaultSystemEvent,
} from './vault-event-listener.service.js';

export interface VaultEventsGatewayDeps {
  resolveUserVaultIdsFn?: (user: AuthUser) => Promise<string[]>;
  verifyUserOwnsVaultFn?: (user: AuthUser, identityId: string) => Promise<boolean>;
  readSnapshotFn?: (identityId: string) => Promise<PublicVaultBalanceSnapshot | null>;
}

export interface SystemAlertWsPayload {
  id: string;
  chain?: 'sui' | 'solana' | 'stellar';
  source:
    | 'solana_bg_cron'
    | 'solana_ai_agent'
    | 'solana_manual'
    | 'sui_bg_cron'
    | 'sui_ai_agent'
    | 'sui_manual'
    | 'stellar_bg_cron'
    | 'stellar_ai_agent'
    | 'stellar_manual'
    | 'system_bg';
  kind: 'daily_brief' | 'spike_alert' | 'treasury_alert' | 'system_notice';
  severity: 'info' | 'warning' | 'high';
  title: string;
  summary: string;
  body: string;
  createdAt: string;
  symbol?: string;
  change24hPct?: number | null;
  passedCount?: number;
  rejectedCount?: number;
  rejectedReasons?: Array<{
    name: string;
    poolUrl: string;
    code: string;
    reason: string;
  }>;
  primaryUrl?: string | null;
  deliveries?: {
    discord?: { attempted: boolean; ok: boolean; error?: string };
    telegram?: { attempted: boolean; ok: boolean; error?: string };
    wsClients?: number;
  };
}

interface ConnectedVaultClient {
  ws: WebSocket;
  user: AuthUser;
  authorizedVaultIds: Set<string>;
  accountGmails: Set<string>;
  accountAddresses: Set<string>;
}

function normalizeVaultKey(raw?: string | null): string {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  if (s.startsWith('0x')) {
    return `0x${s.slice(2).padStart(64, '0')}`;
  }
  return s;
}

@Injectable()
export class VaultEventsGateway implements OnModuleDestroy {
  private wss: WebSocketServer | null = null;
  private readonly clients = new Set<ConnectedVaultClient>();
  private unsubscribeListener: (() => void) | null = null;
  private deps: VaultEventsGatewayDeps = {};

  constructor(
    private readonly auth: AuthService,
    private readonly listener: VaultEventListenerService
  ) {
    this.unsubscribeListener = this.listener.subscribe((evt) => this.broadcastVaultEvent(evt));
  }

  static createForTest(
    auth: AuthService,
    listener: VaultEventListenerService,
    deps: VaultEventsGatewayDeps = {}
  ): VaultEventsGateway {
    const gw = new VaultEventsGateway(auth, listener);
    gw.deps = deps;
    return gw;
  }

  onModuleDestroy(): void {
    if (this.unsubscribeListener) {
      this.unsubscribeListener();
      this.unsubscribeListener = null;
    }
    for (const c of this.clients) {
      try {
        c.ws.close(1001, 'Server shutting down');
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    this.wss?.close();
    this.wss = null;
  }

  getConnectedClientCount(): number {
    return this.clients.size;
  }

  attachUpgradeHandler(httpServer: Server): void {
    if (this.wss) return;
    this.wss = new WebSocketServer({ noServer: true });
    httpServer.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      void this.handleHttpUpgrade(req, socket, head);
    });
  }

  private async handleHttpUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer
  ): Promise<void> {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url || '/', 'http://localhost');
    } catch {
      return;
    }

    if (parsedUrl.pathname !== '/ws/vault-events') {
      return;
    }

    const headerOrCookieToken =
      extractRequestSessionToken({
        authorization: req.headers.authorization,
        cookie: req.headers.cookie,
      }) || '';
    const token = (parsedUrl.searchParams.get('token') || headerOrCookieToken || '').trim();

    if (!token) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    let user: AuthUser;
    try {
      const verified = await this.auth.verifySession(token);
      user =
        verified.kind === 'user' && !verified.address && verified.gmail
          ? await this.auth.hydrateUnboundUser(verified)
          : verified;
    } catch {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (!this.wss) {
      socket.destroy();
      return;
    }

    const requestedVaultId = (parsedUrl.searchParams.get('identityId') || '').trim();
    const userAgent =
      typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null;

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      void this.initializeVaultSocketSession(ws, user, requestedVaultId, userAgent);
    });
  }

  private async initializeVaultSocketSession(
    ws: WebSocket,
    user: AuthUser,
    requestedVaultId: string,
    userAgent?: string | null
  ): Promise<void> {
    const resolveFn =
      this.deps.resolveUserVaultIdsFn || ((u: AuthUser) => this.resolveDefaultUserVaultIds(u));
    const verifyOwnsFn =
      this.deps.verifyUserOwnsVaultFn ||
      ((u: AuthUser, id: string) => this.verifyDefaultUserOwnsVault(u, id));
    const readSnapshotFn = this.deps.readSnapshotFn || readPublicVaultBalanceSnapshot;

    const initialIds = await resolveFn(user).catch(() => []);
    const authorizedVaultIds = new Set<string>(initialIds.map((id) => normalizeVaultKey(id)).filter(Boolean));

    if (requestedVaultId && requestedVaultId.startsWith('0x')) {
      const normReq = normalizeVaultKey(requestedVaultId);
      if (authorizedVaultIds.has(normReq) || (await verifyOwnsFn(user, normReq).catch(() => false))) {
        authorizedVaultIds.add(normReq);
      }
    }

    for (const id of authorizedVaultIds) {
      this.listener.registerKnownVault({
        identityId: id,
        userAddress: user.address || null,
        agentName: user.agentName || null,
        suinsName: null,
        authorizedGmail: user.gmail || null,
      });
    }

    const accountGmails = new Set<string>();
    const accountAddresses = new Set<string>();
    if (user.gmail?.trim()) accountGmails.add(user.gmail.trim().toLowerCase());
    if (user.address?.trim()) accountAddresses.add(normalizeVaultKey(user.address));
    if (user.agentId?.trim()) accountAddresses.add(normalizeVaultKey(user.agentId));
    if (!this.deps.resolveUserVaultIdsFn) {
      const rec =
        (user.address ? await getUserRecordByAddressOrEmail(user.address).catch(() => null) : null) ||
        (user.gmail ? await getUserRecordByAddressOrEmail(user.gmail).catch(() => null) : null);
      if (rec?.gmail_email?.trim()) accountGmails.add(rec.gmail_email.trim().toLowerCase());
      if (rec?.user_address?.trim()) accountAddresses.add(normalizeVaultKey(rec.user_address));
      if (rec?.iwallet_identity_id?.trim()) {
        accountAddresses.add(normalizeVaultKey(rec.iwallet_identity_id));
      }
    }

    const clientEntry: ConnectedVaultClient = {
      ws,
      user,
      authorizedVaultIds,
      accountGmails,
      accountAddresses,
    };
    this.clients.add(clientEntry);
    this.auth.touchSessionActivity(user, { wsConnected: true, userAgent });

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      this.clients.delete(clientEntry);
      const jti = user.sessionJti;
      const hasOtherTab =
        Boolean(jti) &&
        Array.from(this.clients).some((c) => c.user.sessionJti && c.user.sessionJti === jti);
      if (!hasOtherTab) {
        this.auth.touchSessionActivity(user, { wsConnected: false });
      }
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);

    ws.on('message', (rawData) => {
      const text = typeof rawData === 'string' ? rawData : rawData.toString('utf8');
      void this.handleClientMessage(clientEntry, text);
    });

    const primaryVaultId =
      (requestedVaultId && authorizedVaultIds.has(normalizeVaultKey(requestedVaultId))
        ? normalizeVaultKey(requestedVaultId)
        : Array.from(authorizedVaultIds)[0]) || null;

    const snapshot = primaryVaultId ? await readSnapshotFn(primaryVaultId).catch(() => null) : null;

    if (ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'vault_connected',
          identityIds: Array.from(authorizedVaultIds),
          primaryIdentityId: primaryVaultId,
          snapshot,
          worker: this.listener.getWorkerStatus(),
          ts: Date.now(),
        })
      );
    }

    if (primaryVaultId) {
      const hasPendingReceiving =
        (snapshot &&
          (BigInt(snapshot.sui.receivingMist || '0') > 0n ||
            BigInt(snapshot.usdc.receivingRaw || '0') > 0n ||
            snapshot.tokens.some((t) => BigInt(t.receivingRaw || '0') > 0n))) ||
        !snapshot;
      if (hasPendingReceiving) {
        this.listener.nudgeVaultStaging(primaryVaultId, 'ws_connect');
      }
    }
  }

  private async handleClientMessage(clientEntry: ConnectedVaultClient, rawText: string): Promise<void> {
    let msg: Record<string, any>;
    try {
      msg = JSON.parse(rawText);
    } catch {
      return;
    }

    if (msg.type === 'ping') {
      if (clientEntry.ws.readyState === WebSocket.OPEN) {
        clientEntry.ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      }
      return;
    }

    if (msg.type === 'nudge_stage') {
      const target = msg.identityId ? normalizeVaultKey(String(msg.identityId)) : '';
      if (target && clientEntry.authorizedVaultIds.has(target)) {
        this.listener.nudgeVaultStaging(target, 'ws_client_nudge');
      } else {
        for (const id of clientEntry.authorizedVaultIds) {
          this.listener.nudgeVaultStaging(id, 'ws_client_nudge');
        }
      }
      return;
    }

    if (msg.type === 'watch_vault' && typeof msg.identityId === 'string') {
      const candidate = normalizeVaultKey(msg.identityId);
      if (!candidate.startsWith('0x')) return;

      const verifyOwnsFn =
        this.deps.verifyUserOwnsVaultFn ||
        ((u: AuthUser, id: string) => this.verifyDefaultUserOwnsVault(u, id));
      const readSnapshotFn = this.deps.readSnapshotFn || readPublicVaultBalanceSnapshot;

      const allowed =
        clientEntry.authorizedVaultIds.has(candidate) ||
        (await verifyOwnsFn(clientEntry.user, candidate).catch(() => false));
      if (!allowed) {
        if (clientEntry.ws.readyState === WebSocket.OPEN) {
          clientEntry.ws.send(
            JSON.stringify({
              type: 'vault_watch_denied',
              identityId: candidate,
              reason: 'NOT_VAULT_OWNER',
            })
          );
        }
        return;
      }

      clientEntry.authorizedVaultIds.add(candidate);
      this.listener.registerKnownVault({
        identityId: candidate,
        userAddress: clientEntry.user.address || null,
        agentName: clientEntry.user.agentName || null,
        suinsName: null,
        authorizedGmail: clientEntry.user.gmail || null,
      });

      const snapshot = await readSnapshotFn(candidate).catch(() => null);
      if (clientEntry.ws.readyState === WebSocket.OPEN) {
        clientEntry.ws.send(
          JSON.stringify({
            type: 'vault_snapshot',
            identityId: candidate,
            snapshot,
            ts: Date.now(),
          })
        );
      }
      this.listener.nudgeVaultStaging(candidate, 'ws_watch_vault');
    }
  }

  private broadcastVaultEvent(event: VaultSystemEvent): void {
    const targetKey = normalizeVaultKey(event.identityId);
    if (!targetKey) return;

    const frame = JSON.stringify({
      type: 'vault_event',
      event,
    });

    for (const clientEntry of this.clients) {
      if (
        clientEntry.ws.readyState === WebSocket.OPEN &&
        clientEntry.authorizedVaultIds.has(targetKey)
      ) {
        try {
          clientEntry.ws.send(frame);
        } catch {
          // ignore broken socket write
        }
      }
    }
  }

  /**
   * Broadcasts a lightweight `chat_updated` signal to all open devices/tabs belonging to the same
   * authenticated user so laptop and mobile chat threads sync in real time.
   */
  notifyUserChatUpdated(params: {
    gmail?: string | null;
    address?: string | null;
    identityId?: string | null;
    source?: string;
    originSessionId?: string | null;
    updatedAt?: string;
  }): void {
    const targetGmail = String(params.gmail || '').trim().toLowerCase();
    const targetAddr = normalizeVaultKey(params.address);
    const targetVault = normalizeVaultKey(params.identityId);
    if (!targetGmail && !targetAddr && !targetVault) return;

    const frame = JSON.stringify({
      type: 'chat_updated',
      source: params.source || 'sync',
      ...(params.originSessionId ? { originSessionId: params.originSessionId } : {}),
      updatedAt: params.updatedAt || new Date().toISOString(),
    });

    for (const clientEntry of this.clients) {
      if (clientEntry.ws.readyState !== WebSocket.OPEN) continue;
      const clientGmail = String(clientEntry.user.gmail || '').trim().toLowerCase();
      const clientAddr = normalizeVaultKey(clientEntry.user.address);
      const clientAgent = normalizeVaultKey(clientEntry.user.agentId);

      const matches =
        (Boolean(targetGmail) &&
          (clientGmail === targetGmail || clientEntry.accountGmails.has(targetGmail))) ||
        (Boolean(targetAddr) &&
          (clientAddr === targetAddr ||
            clientEntry.accountAddresses.has(targetAddr) ||
            clientEntry.authorizedVaultIds.has(targetAddr))) ||
        (Boolean(targetVault) &&
          (clientAgent === targetVault ||
            clientEntry.accountAddresses.has(targetVault) ||
            clientEntry.authorizedVaultIds.has(targetVault)));

      if (!matches) continue;
      try {
        clientEntry.ws.send(frame);
      } catch {
        // ignore broken socket write
      }
    }
  }

  /**
   * Sends a private real-time `system_alert` WebSocket frame ONLY to open authenticated
   * tabs belonging to the specified user (matched by gmail, wallet address, or vault ID).
   * Used for payment receipts, Naira deposit settlements, and personal account notices.
   */
  sendUserSystemAlert(
    target: {
      gmail?: string | null;
      address?: string | null;
      identityId?: string | null;
      addresses?: Array<string | null | undefined>;
    },
    alert: SystemAlertWsPayload
  ): number {
    const targetGmail = String(target.gmail || '').trim().toLowerCase();
    const targetAddrSet = new Set<string>();
    for (const raw of [target.address, target.identityId, ...(target.addresses || [])]) {
      const norm = normalizeVaultKey(raw);
      if (norm) targetAddrSet.add(norm);
    }
    if (!targetGmail && targetAddrSet.size === 0) return 0;

    const matchingClients = Array.from(this.clients).filter((clientEntry) => {
      if (clientEntry.ws.readyState !== WebSocket.OPEN) return false;
      const clientGmail = String(clientEntry.user.gmail || '').trim().toLowerCase();
      if (targetGmail && (clientGmail === targetGmail || clientEntry.accountGmails.has(targetGmail))) {
        return true;
      }
      const clientAddr = normalizeVaultKey(clientEntry.user.address);
      const clientAgent = normalizeVaultKey(clientEntry.user.agentId);
      for (const candidate of targetAddrSet) {
        if (
          clientAddr === candidate ||
          clientAgent === candidate ||
          clientEntry.accountAddresses.has(candidate) ||
          clientEntry.authorizedVaultIds.has(candidate)
        ) {
          return true;
        }
      }
      return false;
    });

    if (matchingClients.length === 0) return 0;

    const payloadWithCount: SystemAlertWsPayload = {
      ...alert,
      deliveries: {
        ...(alert.deliveries || {}),
        wsClients: matchingClients.length,
      },
    };
    const frame = JSON.stringify({
      type: 'system_alert',
      alert: payloadWithCount,
      ts: Date.now(),
    });

    let delivered = 0;
    for (const clientEntry of matchingClients) {
      try {
        clientEntry.ws.send(frame);
        delivered++;
      } catch {
        // ignore broken socket write
      }
    }
    return delivered;
  }

  /**
   * Broadcasts a real-time `system_alert` WebSocket frame (e.g. from background Solana Daily
   * Pool Scout crons or Proactive Watchlist Spike Alert monitors) to all open authenticated tabs.
   */
  broadcastSystemAlert(alert: SystemAlertWsPayload): number {
    const openClients = Array.from(this.clients).filter(
      (c) => c.ws.readyState === WebSocket.OPEN
    );
    if (openClients.length === 0) return 0;

    const payloadWithCount: SystemAlertWsPayload = {
      ...alert,
      deliveries: {
        ...(alert.deliveries || {}),
        wsClients: openClients.length,
      },
    };
    const frame = JSON.stringify({
      type: 'system_alert',
      alert: payloadWithCount,
      ts: Date.now(),
    });

    let delivered = 0;
    for (const clientEntry of openClients) {
      try {
        clientEntry.ws.send(frame);
        delivered++;
      } catch {
        // ignore broken socket write
      }
    }
    return delivered;
  }

  private async resolveDefaultUserVaultIds(user: AuthUser): Promise<string[]> {
    const found = new Set<string>();
    if (user.agentId && user.agentId.startsWith('0x')) {
      found.add(normalizeVaultKey(user.agentId));
    }

    const queries = [user.address, user.gmail].filter((q): q is string => Boolean(q && q.trim()));
    for (const q of queries) {
      const [dbAgents, ownedAgents, userRec] = await Promise.all([
        getIWalletAgentsForUser(q).catch(() => []),
        getOwnedIWalletAgentsForUser(q).catch(() => []),
        getUserRecordByAddressOrEmail(q).catch(() => null),
      ]);
      for (const row of dbAgents) {
        if (row.identity_id?.startsWith('0x')) found.add(normalizeVaultKey(row.identity_id));
      }
      for (const a of ownedAgents) {
        if (a.identity_id?.startsWith('0x')) found.add(normalizeVaultKey(a.identity_id));
      }
      if (userRec?.iwallet_identity_id?.startsWith('0x')) {
        found.add(normalizeVaultKey(userRec.iwallet_identity_id));
      }
    }

    if (found.size === 0 && (user.address || user.gmail)) {
      const onChain = await fetchOnChainIWalletForAddress(user.address || user.gmail).catch(
        () => null
      );
      if (onChain?.identityId) {
        found.add(normalizeVaultKey(onChain.identityId));
      }
    }

    return Array.from(found);
  }

  private async verifyDefaultUserOwnsVault(user: AuthUser, identityId: string): Promise<boolean> {
    const normCandidate = normalizeVaultKey(identityId);
    if (!normCandidate.startsWith('0x')) return false;

    if (user.agentId && normalizeVaultKey(user.agentId) === normCandidate) {
      return true;
    }

    const onChain = await fetchOnChainIWalletForAddress(identityId).catch(() => null);
    if (!onChain?.identityId) return false;

    const userAddr = normalizeVaultKey(user.address);
    if (
      userAddr &&
      (normalizeVaultKey(onChain.owner) === userAddr ||
        normalizeVaultKey(onChain.userOwnerAddress) === userAddr)
    ) {
      return true;
    }

    if (user.gmail) {
      const storedGmail = (onChain.storedAgent?.authorized_gmail || '').trim().toLowerCase();
      if (storedGmail && storedGmail === user.gmail.trim().toLowerCase()) {
        return true;
      }
      const dbRows = await getIWalletAgentsForUser(user.gmail).catch(() => []);
      if (dbRows.some((r) => normalizeVaultKey(r.identity_id) === normCandidate)) {
        return true;
      }
    }

    return false;
  }
}
