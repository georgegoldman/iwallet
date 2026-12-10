import crypto from 'node:crypto';
import { nowIso, sb } from '../supabase.js';
import type {
  AutopilotAllocationRow,
  AutopilotPositionRow,
  AutopilotPositionStatus,
  AutopilotRegime,
  AutopilotRiskTier,
  AutopilotSessionRow,
  AutopilotSessionStatus,
} from './autopilot.types.js';

export interface CreateSessionParams {
  parentIdentityId: string;
  sessionVaultId: string;
  keeperAddress: string;
  ownerAddress: string | null;
  riskTier: AutopilotRiskTier;
  initialDepositUsd: number;
  highWaterEquityUsd: number;
  maxSlippageBps: number;
  maxDailyDrawdownBps: number;
  paperTrade: boolean;
  status: AutopilotSessionStatus;
  expiresAt: string;
  bootTxDigest?: string | null;
}

export interface CreateAllocationParams {
  sessionId: string;
  regime: AutopilotRegime;
  confidence: number;
  safeHarborPct: number;
  spotMomentumPct: number;
  rangeGridPct: number;
  reasoningSummary: string;
  chatNodeId?: string | null;
  txDigest?: string | null;
  simulatedOnly: boolean;
}

export interface CreatePositionParams {
  sessionId: string;
  cartridgeId: string;
  coinType: string;
  entryPriceUsd: number;
  highWaterMarkUsd: number;
  trailingStopUsd: number;
  hardStopUsd: number;
  trailingStopBps: number;
  stagnationDeadline: string;
  status: AutopilotPositionStatus;
  exitReason?: string | null;
  exitTxDigest?: string | null;
  realizedPnlUsd?: number | null;
}

export interface AutopilotStore {
  createSession(params: CreateSessionParams): Promise<AutopilotSessionRow>;
  getSessionById(id: string): Promise<AutopilotSessionRow | null>;
  getLatestSessionForIdentity(
    parentIdentityIds: ReadonlyArray<string>,
    ownerAddress?: string | null
  ): Promise<AutopilotSessionRow | null>;
  listActiveSessions(): Promise<AutopilotSessionRow[]>;
  updateSession(
    id: string,
    patch: Partial<
      Pick<
        AutopilotSessionRow,
        | 'status'
        | 'high_water_equity_usd'
        | 'expires_at'
        | 'risk_tier'
        | 'boot_tx_digest'
      >
    >
  ): Promise<AutopilotSessionRow>;

  insertAllocation(params: CreateAllocationParams): Promise<AutopilotAllocationRow>;
  listAllocations(sessionId: string, limit?: number): Promise<AutopilotAllocationRow[]>;

  insertPosition(params: CreatePositionParams): Promise<AutopilotPositionRow>;
  listPositions(sessionId: string, status?: AutopilotPositionStatus): Promise<AutopilotPositionRow[]>;
  updatePosition(
    id: string,
    patch: Partial<
      Pick<
        AutopilotPositionRow,
        | 'entry_price_usd'
        | 'high_water_mark_usd'
        | 'trailing_stop_usd'
        | 'hard_stop_usd'
        | 'trailing_stop_bps'
        | 'stagnation_deadline'
        | 'status'
        | 'exit_reason'
        | 'exit_tx_digest'
        | 'realized_pnl_usd'
      >
    >
  ): Promise<AutopilotPositionRow>;
}

function normalizeSessionRow(raw: any): AutopilotSessionRow {
  return {
    id: String(raw.id),
    parent_identity_id: String(raw.parent_identity_id),
    session_vault_id: String(raw.session_vault_id),
    keeper_address: String(raw.keeper_address),
    owner_address: raw.owner_address ? String(raw.owner_address) : null,
    risk_tier: raw.risk_tier as AutopilotRiskTier,
    initial_deposit_usd: Number(raw.initial_deposit_usd || 0),
    high_water_equity_usd: Number(raw.high_water_equity_usd || 0),
    max_slippage_bps: Number(raw.max_slippage_bps || 100),
    max_daily_drawdown_bps: Number(raw.max_daily_drawdown_bps || 500),
    paper_trade: raw.paper_trade !== false,
    status: raw.status as AutopilotSessionStatus,
    expires_at: String(raw.expires_at),
    last_grpc_checkpoint: Number(raw.last_grpc_checkpoint || 0),
    boot_tx_digest: raw.boot_tx_digest ? String(raw.boot_tx_digest) : null,
    created_at: String(raw.created_at),
    updated_at: String(raw.updated_at),
  };
}

function normalizeAllocationRow(raw: any): AutopilotAllocationRow {
  return {
    id: String(raw.id),
    session_id: String(raw.session_id),
    regime: raw.regime as AutopilotRegime,
    confidence: Number(raw.confidence || 0),
    safe_harbor_pct: Number(raw.safe_harbor_pct || 0),
    spot_momentum_pct: Number(raw.spot_momentum_pct || 0),
    range_grid_pct: Number(raw.range_grid_pct || 0),
    reasoning_summary: String(raw.reasoning_summary || ''),
    chat_node_id: raw.chat_node_id ? String(raw.chat_node_id) : null,
    tx_digest: raw.tx_digest ? String(raw.tx_digest) : null,
    simulated_only: raw.simulated_only !== false,
    created_at: String(raw.created_at),
  };
}

function normalizePositionRow(raw: any): AutopilotPositionRow {
  return {
    id: String(raw.id),
    session_id: String(raw.session_id),
    cartridge_id: String(raw.cartridge_id),
    coin_type: String(raw.coin_type),
    entry_price_usd: Number(raw.entry_price_usd || 0),
    high_water_mark_usd: Number(raw.high_water_mark_usd || 0),
    trailing_stop_usd: Number(raw.trailing_stop_usd || 0),
    hard_stop_usd: Number(raw.hard_stop_usd || 0),
    trailing_stop_bps: Number(raw.trailing_stop_bps || 120),
    stagnation_deadline: String(raw.stagnation_deadline),
    status: raw.status as AutopilotPositionStatus,
    exit_reason: raw.exit_reason ? String(raw.exit_reason) : null,
    exit_tx_digest: raw.exit_tx_digest ? String(raw.exit_tx_digest) : null,
    realized_pnl_usd:
      raw.realized_pnl_usd === null || raw.realized_pnl_usd === undefined
        ? null
        : Number(raw.realized_pnl_usd),
    created_at: String(raw.created_at),
    updated_at: String(raw.updated_at),
  };
}

export class SupabaseAutopilotStore implements AutopilotStore {
  async createSession(params: CreateSessionParams): Promise<AutopilotSessionRow> {
    const { data, error } = await sb
      .from('autopilot_sessions')
      .insert({
        parent_identity_id: params.parentIdentityId,
        session_vault_id: params.sessionVaultId,
        keeper_address: params.keeperAddress,
        owner_address: params.ownerAddress,
        risk_tier: params.riskTier,
        initial_deposit_usd: params.initialDepositUsd,
        high_water_equity_usd: params.highWaterEquityUsd,
        max_slippage_bps: params.maxSlippageBps,
        max_daily_drawdown_bps: params.maxDailyDrawdownBps,
        paper_trade: params.paperTrade,
        status: params.status,
        expires_at: params.expiresAt,
        boot_tx_digest: params.bootTxDigest ?? null,
        updated_at: nowIso(),
      })
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(`autopilot_sessions.insert: ${error?.message || 'empty result'}`);
    }
    return normalizeSessionRow(data);
  }

  async getSessionById(id: string): Promise<AutopilotSessionRow | null> {
    const { data, error } = await sb
      .from('autopilot_sessions')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (error) throw new Error(`autopilot_sessions.getById: ${error.message}`);
    return data ? normalizeSessionRow(data) : null;
  }

  async getLatestSessionForIdentity(
    parentIdentityIds: ReadonlyArray<string>,
    ownerAddress?: string | null
  ): Promise<AutopilotSessionRow | null> {
    const cleanIds = Array.from(
      new Set(parentIdentityIds.map((v) => String(v || '').trim()).filter(Boolean))
    );
    const cleanOwner = ownerAddress ? String(ownerAddress).trim().toLowerCase() : '';

    // Check active / paused / cooldown first, then recalled
    const query = sb
      .from('autopilot_sessions')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(10);

    if (cleanIds.length > 0 && cleanOwner) {
      const orParts = [
        ...cleanIds.map((id) => `parent_identity_id.eq.${id}`),
        `owner_address.ilike.${cleanOwner}`,
      ];
      query.or(orParts.join(','));
    } else if (cleanIds.length > 0) {
      query.in('parent_identity_id', cleanIds);
    } else if (cleanOwner) {
      query.ilike('owner_address', cleanOwner);
    } else {
      return null;
    }

    const { data, error } = await query;
    if (error) throw new Error(`autopilot_sessions.getLatest: ${error.message}`);
    const rows = (data || []).map(normalizeSessionRow);
    if (rows.length === 0) return null;

    const live = rows.find((r) => r.status !== 'RECALLED');
    return live || rows[0]!;
  }

  async listActiveSessions(): Promise<AutopilotSessionRow[]> {
    const { data, error } = await sb
      .from('autopilot_sessions')
      .select('*')
      .in('status', ['ACTIVE', 'PAUSED_IN_YIELD', 'COOLDOWN_24H'])
      .order('updated_at', { ascending: true })
      .limit(100);
    if (error) throw new Error(`autopilot_sessions.listActive: ${error.message}`);
    return (data || []).map(normalizeSessionRow);
  }

  async updateSession(
    id: string,
    patch: Partial<
      Pick<
        AutopilotSessionRow,
        'status' | 'high_water_equity_usd' | 'expires_at' | 'risk_tier' | 'boot_tx_digest'
      >
    >
  ): Promise<AutopilotSessionRow> {
    const { data, error } = await sb
      .from('autopilot_sessions')
      .update({
        ...patch,
        updated_at: nowIso(),
      })
      .eq('id', id)
      .select('*')
      .single();
    if (error || !data) {
      throw new Error(`autopilot_sessions.update: ${error?.message || 'empty result'}`);
    }
    return normalizeSessionRow(data);
  }

  async insertAllocation(params: CreateAllocationParams): Promise<AutopilotAllocationRow> {
    const { data, error } = await sb
      .from('autopilot_allocations')
      .insert({
        session_id: params.sessionId,
        regime: params.regime,
        confidence: params.confidence,
        safe_harbor_pct: params.safeHarborPct,
        spot_momentum_pct: params.spotMomentumPct,
        range_grid_pct: params.rangeGridPct,
        reasoning_summary: params.reasoningSummary,
        chat_node_id: params.chatNodeId ?? null,
        tx_digest: params.txDigest ?? null,
        simulated_only: params.simulatedOnly,
      })
      .select('*')
      .single();
    if (error || !data) {
      throw new Error(`autopilot_allocations.insert: ${error?.message || 'empty result'}`);
    }
    return normalizeAllocationRow(data);
  }

  async listAllocations(sessionId: string, limit = 10): Promise<AutopilotAllocationRow[]> {
    const { data, error } = await sb
      .from('autopilot_allocations')
      .select('*')
      .eq('session_id', sessionId)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw new Error(`autopilot_allocations.list: ${error.message}`);
    return (data || []).map(normalizeAllocationRow);
  }

  async insertPosition(params: CreatePositionParams): Promise<AutopilotPositionRow> {
    const { data, error } = await sb
      .from('autopilot_positions')
      .insert({
        session_id: params.sessionId,
        cartridge_id: params.cartridgeId,
        coin_type: params.coinType,
        entry_price_usd: params.entryPriceUsd,
        high_water_mark_usd: params.highWaterMarkUsd,
        trailing_stop_usd: params.trailingStopUsd,
        hard_stop_usd: params.hardStopUsd,
        trailing_stop_bps: params.trailingStopBps,
        stagnation_deadline: params.stagnationDeadline,
        status: params.status,
        exit_reason: params.exitReason ?? null,
        exit_tx_digest: params.exitTxDigest ?? null,
        realized_pnl_usd: params.realizedPnlUsd ?? null,
        updated_at: nowIso(),
      })
      .select('*')
      .single();
    if (error || !data) {
      throw new Error(`autopilot_positions.insert: ${error?.message || 'empty result'}`);
    }
    return normalizePositionRow(data);
  }

  async listPositions(
    sessionId: string,
    status?: AutopilotPositionStatus
  ): Promise<AutopilotPositionRow[]> {
    let q = sb
      .from('autopilot_positions')
      .select('*')
      .eq('session_id', sessionId)
      .order('created_at', { ascending: false })
      .limit(100);
    if (status) {
      q = q.eq('status', status);
    }
    const { data, error } = await q;
    if (error) throw new Error(`autopilot_positions.list: ${error.message}`);
    return (data || []).map(normalizePositionRow);
  }

  async updatePosition(
    id: string,
    patch: Partial<
      Pick<
        AutopilotPositionRow,
        | 'entry_price_usd'
        | 'high_water_mark_usd'
        | 'trailing_stop_usd'
        | 'hard_stop_usd'
        | 'trailing_stop_bps'
        | 'stagnation_deadline'
        | 'status'
        | 'exit_reason'
        | 'exit_tx_digest'
        | 'realized_pnl_usd'
      >
    >
  ): Promise<AutopilotPositionRow> {
    const { data, error } = await sb
      .from('autopilot_positions')
      .update({
        ...patch,
        updated_at: nowIso(),
      })
      .eq('id', id)
      .select('*')
      .single();
    if (error || !data) {
      throw new Error(`autopilot_positions.update: ${error?.message || 'empty result'}`);
    }
    return normalizePositionRow(data);
  }
}

/**
 * Deterministic in-memory Autopilot store for unit tests (zero live Supabase writes).
 */
export function createInMemoryAutopilotStore(): AutopilotStore {
  const sessions = new Map<string, AutopilotSessionRow>();
  const allocations: AutopilotAllocationRow[] = [];
  const positions = new Map<string, AutopilotPositionRow>();

  return {
    async createSession(params) {
      const ts = new Date().toISOString();
      const row: AutopilotSessionRow = {
        id: crypto.randomUUID(),
        parent_identity_id: params.parentIdentityId,
        session_vault_id: params.sessionVaultId,
        keeper_address: params.keeperAddress,
        owner_address: params.ownerAddress,
        risk_tier: params.riskTier,
        initial_deposit_usd: params.initialDepositUsd,
        high_water_equity_usd: params.highWaterEquityUsd,
        max_slippage_bps: params.maxSlippageBps,
        max_daily_drawdown_bps: params.maxDailyDrawdownBps,
        paper_trade: params.paperTrade,
        status: params.status,
        expires_at: params.expiresAt,
        last_grpc_checkpoint: 0,
        boot_tx_digest: params.bootTxDigest ?? null,
        created_at: ts,
        updated_at: ts,
      };
      sessions.set(row.id, row);
      return { ...row };
    },
    async getSessionById(id) {
      const r = sessions.get(id);
      return r ? { ...r } : null;
    },
    async getLatestSessionForIdentity(parentIdentityIds, ownerAddress) {
      const idSet = new Set(parentIdentityIds.map((v) => String(v || '').trim().toLowerCase()).filter(Boolean));
      const cleanOwner = ownerAddress ? String(ownerAddress).trim().toLowerCase() : '';
      const matched = Array.from(sessions.values())
        .filter((s) => {
          if (idSet.has(s.parent_identity_id.toLowerCase())) return true;
          if (cleanOwner && s.owner_address?.toLowerCase() === cleanOwner) return true;
          return false;
        })
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      if (!matched.length) return null;
      return { ...(matched.find((r) => r.status !== 'RECALLED') || matched[0]!) };
    },
    async listActiveSessions() {
      return Array.from(sessions.values())
        .filter((s) => s.status !== 'RECALLED')
        .map((s) => ({ ...s }));
    },
    async updateSession(id, patch) {
      const existing = sessions.get(id);
      if (!existing) throw new Error(`Session ${id} not found`);
      const next: AutopilotSessionRow = {
        ...existing,
        ...patch,
        updated_at: new Date().toISOString(),
      };
      sessions.set(id, next);
      return { ...next };
    },
    async insertAllocation(params) {
      const row: AutopilotAllocationRow = {
        id: crypto.randomUUID(),
        session_id: params.sessionId,
        regime: params.regime,
        confidence: params.confidence,
        safe_harbor_pct: params.safeHarborPct,
        spot_momentum_pct: params.spotMomentumPct,
        range_grid_pct: params.rangeGridPct,
        reasoning_summary: params.reasoningSummary,
        chat_node_id: params.chatNodeId ?? null,
        tx_digest: params.txDigest ?? null,
        simulated_only: params.simulatedOnly,
        created_at: new Date().toISOString(),
      };
      allocations.push(row);
      return { ...row };
    },
    async listAllocations(sessionId, limit = 10) {
      return allocations
        .filter((a) => a.session_id === sessionId)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, limit)
        .map((a) => ({ ...a }));
    },
    async insertPosition(params) {
      const ts = new Date().toISOString();
      const row: AutopilotPositionRow = {
        id: crypto.randomUUID(),
        session_id: params.sessionId,
        cartridge_id: params.cartridgeId,
        coin_type: params.coinType,
        entry_price_usd: params.entryPriceUsd,
        high_water_mark_usd: params.highWaterMarkUsd,
        trailing_stop_usd: params.trailingStopUsd,
        hard_stop_usd: params.hardStopUsd,
        trailing_stop_bps: params.trailingStopBps,
        stagnation_deadline: params.stagnationDeadline,
        status: params.status,
        exit_reason: params.exitReason ?? null,
        exit_tx_digest: params.exitTxDigest ?? null,
        realized_pnl_usd: params.realizedPnlUsd ?? null,
        created_at: ts,
        updated_at: ts,
      };
      positions.set(row.id, row);
      return { ...row };
    },
    async listPositions(sessionId, status) {
      return Array.from(positions.values())
        .filter((p) => p.session_id === sessionId && (!status || p.status === status))
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .map((p) => ({ ...p }));
    },
    async updatePosition(id, patch) {
      const existing = positions.get(id);
      if (!existing) throw new Error(`Position ${id} not found`);
      const next: AutopilotPositionRow = {
        ...existing,
        ...patch,
        updated_at: new Date().toISOString(),
      };
      positions.set(id, next);
      return { ...next };
    },
  };
}
