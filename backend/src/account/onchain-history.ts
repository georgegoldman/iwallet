const SUI_TESTNET_GRAPHQL =
  (process.env.SUI_GRAPHQL_URL || '').trim() || 'https://graphql.testnet.sui.io/graphql';

const MAX_FETCH_ALL_TXS = 200;
const GRAPHQL_PAGE_SIZE = 50;

const TX_FIELDS_FRAGMENT = `
fragment TxHistoryFields on Transaction {
  digest
  sender {
    address
  }
  kind {
    __typename
    ... on ProgrammableTransaction {
      commands(first: 25) {
        nodes {
          __typename
          ... on MoveCallCommand {
            function {
              module {
                package {
                  address
                }
                name
              }
              name
            }
          }
        }
      }
    }
  }
  effects {
    status
    timestamp
    checkpoint {
      sequenceNumber
    }
    balanceChanges {
      nodes {
        owner {
          address
        }
        coinType {
          repr
        }
        amount
      }
    }
    events {
      nodes {
        contents {
          type {
            repr
          }
          json
        }
      }
    }
  }
}
`;

const ONCHAIN_HISTORY_OBJECT_QUERY = `
${TX_FIELDS_FRAGMENT}
query IWalletObjectHistory($id: SuiAddress!, $first: Int!, $before: String) {
  transactions(last: $first, before: $before, filter: { affectedObject: $id }) {
    pageInfo {
      hasPreviousPage
      startCursor
    }
    nodes {
      ...TxHistoryFields
    }
  }
}
`;

const ONCHAIN_HISTORY_ADDRESS_QUERY = `
${TX_FIELDS_FRAGMENT}
query IWalletAddressHistory($id: SuiAddress!, $first: Int!, $before: String) {
  transactions(last: $first, before: $before, filter: { affectedAddress: $id }) {
    pageInfo {
      hasPreviousPage
      startCursor
    }
    nodes {
      ...TxHistoryFields
    }
  }
}
`;

export interface OnChainMoveCallSummary {
  packageAddress: string;
  module: string;
  function: string;
}

export interface OnChainEventSummary {
  eventType: string;
  shortName: string;
  data: Record<string, any>;
}

export interface OnChainBalanceChangeSummary {
  owner: string;
  coinType: string;
  amount: string;
}

export interface OnChainHistoryEntry {
  digest: string;
  suiscanUrl: string;
  timestamp: string | null;
  checkpoint: number | null;
  status: string;
  sender: string | null;
  protocol: string;
  action: string;
  reference: string;
  summary: string;
  moveCalls: OnChainMoveCallSummary[];
  events: OnChainEventSummary[];
  balanceChanges: OnChainBalanceChangeSummary[];
}

export interface OnChainHistoryResponse {
  identityId: string;
  totalFetched: number;
  returnedCount: number;
  hasMoreOnChain: boolean;
  transactions: OnChainHistoryEntry[];
}

function shortCoinSymbol(coinType?: string | null): string {
  if (!coinType) return 'COIN';
  const parts = String(coinType).split('::');
  return parts[parts.length - 1] || 'COIN';
}

function shortEventName(typeRepr: string): string {
  const withoutGenerics = typeRepr.split('<')[0] || typeRepr;
  const parts = withoutGenerics.split('::');
  return parts[parts.length - 1] || typeRepr;
}

function parseMoveCalls(node: any): OnChainMoveCallSummary[] {
  const cmds = node?.kind?.commands?.nodes;
  if (!Array.isArray(cmds)) return [];
  const calls: OnChainMoveCallSummary[] = [];
  for (const cmd of cmds) {
    if (cmd?.__typename !== 'MoveCallCommand') continue;
    const fn = cmd.function;
    const pkg = fn?.module?.package?.address;
    const mod = fn?.module?.name;
    const name = fn?.name;
    if (pkg && mod && name) {
      calls.push({ packageAddress: String(pkg), module: String(mod), function: String(name) });
    }
  }
  return calls;
}

function parseEvents(node: any): OnChainEventSummary[] {
  const evNodes = node?.effects?.events?.nodes;
  if (!Array.isArray(evNodes)) return [];
  return evNodes
    .map((ev: any) => {
      const eventType = String(ev?.contents?.type?.repr || '');
      if (!eventType) return null;
      return {
        eventType,
        shortName: shortEventName(eventType),
        data: (ev?.contents?.json && typeof ev.contents.json === 'object' ? ev.contents.json : {}) as Record<string, any>,
      };
    })
    .filter((e): e is OnChainEventSummary => e !== null);
}

function parseBalanceChanges(node: any): OnChainBalanceChangeSummary[] {
  const nodes = node?.effects?.balanceChanges?.nodes;
  if (!Array.isArray(nodes)) return [];
  return nodes
    .map((b: any) => ({
      owner: String(b?.owner?.address || ''),
      coinType: String(b?.coinType?.repr || ''),
      amount: String(b?.amount || '0'),
    }))
    .filter((b) => b.amount !== '0');
}

function classifyHistoryEntry(
  events: OnChainEventSummary[],
  moveCalls: OnChainMoveCallSummary[],
  balanceChanges: OnChainBalanceChangeSummary[],
  status: string
): { protocol: string; action: string; reference: string; summary: string } {
  const linked = events.find((e) => e.shortName === 'IdentityTxLinkedEvent');
  const tunnelOpened = events.find((e) => e.shortName === 'TunnelOpenedEvent');
  const tunnelTrade = events.find((e) => e.shortName === 'TunnelTradeEvent');
  const tunnelClosed = events.find((e) => e.shortName === 'TunnelClosedEvent');
  const gradInit = events.find((e) => e.shortName === 'GraduationInitiatedEvent');
  const gradExec = events.find((e) => e.shortName === 'GraduationExecutedEvent');
  const exec = events.find((e) => e.shortName === 'AgentExecutionEvent');
  const deposit = events.find((e) => e.shortName === 'VaultDepositEvent');
  const ownerWd = events.find((e) => e.shortName === 'OwnerWithdrawEvent');
  const created = events.find((e) => e.shortName === 'IdentityCreated');
  const policyUpd = events.find((e) => e.shortName === 'PolicyUpdatedEvent');
  const coinPolicyUpd = events.find((e) => e.shortName === 'CoinPolicyUpdatedEvent');

  if (linked) {
    const protocol = String(linked.data.protocol || 'iwallet');
    const action = String(linked.data.action || 'linked_tx');
    const reference = String(linked.data.reference || '');
    const summary = `[${protocol}] ${action}${reference ? ` (${reference})` : ''} — ${status}`;
    return { protocol, action, reference, summary };
  }

  if (tunnelOpened) {
    return {
      protocol: 'memcoin',
      action: 'open_tunnel',
      reference: String(tunnelOpened.data.tunnel_id || ''),
      summary: `[memcoin] Opened BondingCurveTunnel (${tunnelOpened.data.sui_amount || '0'} MIST seed) — ${status}`,
    };
  }

  if (tunnelTrade) {
    const side = String(tunnelTrade.data.side || 'TRADE').toLowerCase();
    return {
      protocol: 'memcoin',
      action: side === 'sell' ? 'sell_to_curve' : 'buy_from_curve',
      reference: String(tunnelTrade.data.tunnel_id || ''),
      summary: `[memcoin] Curve ${side.toUpperCase()} (${tunnelTrade.data.sui_amount || '0'} MIST SUI / ${tunnelTrade.data.token_amount || '0'} tokens) — ${status}`,
    };
  }

  if (tunnelClosed) {
    return {
      protocol: 'memcoin',
      action: 'close_tunnel',
      reference: String(tunnelClosed.data.tunnel_id || ''),
      summary: `[memcoin] Closed BondingCurveTunnel (${tunnelClosed.data.sui_amount || '0'} MIST SUI settled) — ${status}`,
    };
  }

  if (gradExec || gradInit) {
    const ev = gradExec || gradInit!;
    const action = gradExec ? 'execute_graduation' : 'initiate_graduation';
    return {
      protocol: 'memcoin',
      action,
      reference: String(ev.data.vault_id || ''),
      summary: `[memcoin] ${action} (vault ${String(ev.data.vault_id || '').slice(0, 10)}...) — ${status}`,
    };
  }

  if (created) {
    return {
      protocol: 'iwallet',
      action: 'create_identity',
      reference: String(created.data.id || ''),
      summary: `[iwallet] Created IIdentityV2 vault — ${status}`,
    };
  }

  if (exec) {
    const sym = shortCoinSymbol(exec.data.coin_type);
    const ref = `${exec.data.amount || '0'} ${sym} -> ${String(exec.data.recipient || '').slice(0, 10)}...`;
    return {
      protocol: 'iwallet',
      action: 'withdraw_with_proof',
      reference: String(exec.data.recipient || exec.data.coin_type || ''),
      summary: `[iwallet] ZK Groth16 execution (${ref}) — ${status}`,
    };
  }

  if (ownerWd) {
    const sym = shortCoinSymbol(ownerWd.data.coin_type);
    return {
      protocol: 'iwallet',
      action: 'owner_withdraw',
      reference: String(ownerWd.data.coin_type || ''),
      summary: `[iwallet] Owner Passkey sweep/withdraw (${ownerWd.data.amount || '0'} ${sym}) — ${status}`,
    };
  }

  if (deposit) {
    const sym = shortCoinSymbol(deposit.data.coin_type);
    return {
      protocol: 'iwallet',
      action: 'vault_deposit',
      reference: String(deposit.data.coin_type || ''),
      summary: `[iwallet] Vault deposit staged (${deposit.data.amount || '0'} ${sym}) — ${status}`,
    };
  }

  if (coinPolicyUpd) {
    const sym = shortCoinSymbol(coinPolicyUpd.data.coin_type);
    return {
      protocol: 'iwallet',
      action: 'coin_policy_updated',
      reference: String(coinPolicyUpd.data.coin_type || coinPolicyUpd.data.budget_cap || ''),
      summary: `[iwallet] ${sym} policy cap updated (${coinPolicyUpd.data.budget_cap || '0'} base units) — ${status}`,
    };
  }

  if (policyUpd) {
    return {
      protocol: 'iwallet',
      action: 'policy_updated',
      reference: String(policyUpd.data.budget_cap || ''),
      summary: `[iwallet] Policy cap updated (${policyUpd.data.budget_cap || '0'} MIST) — ${status}`,
    };
  }

  const meaningfulCall = moveCalls.find((c) => c.module !== 'coin');
  if (meaningfulCall) {
    const protocol =
      meaningfulCall.module.includes('tunnel') ||
      meaningfulCall.module.includes('graduation') ||
      meaningfulCall.module.includes('agent_policy')
        ? 'memcoin'
        : meaningfulCall.module.includes('prototype')
          ? 'iwallet'
          : meaningfulCall.module;
    return {
      protocol,
      action: meaningfulCall.function,
      reference: `${meaningfulCall.module}::${meaningfulCall.function}`,
      summary: `[${protocol}] ${meaningfulCall.module}::${meaningfulCall.function} — ${status}`,
    };
  }

  const firstChange = balanceChanges[0];
  if (firstChange) {
    const sym = shortCoinSymbol(firstChange.coinType);
    return {
      protocol: 'external_transfer',
      action: 'transfer_to_vault',
      reference: firstChange.coinType,
      summary: `[external_transfer] Transfer (${firstChange.amount} ${sym}) — ${status}`,
    };
  }

  return {
    protocol: 'sui',
    action: 'transaction',
    reference: '',
    summary: `[sui] Transaction — ${status}`,
  };
}

async function fetchPaginatedTransactions(
  query: string,
  identityId: string,
  targetLimit: number,
  fetchAll: boolean
): Promise<{ nodes: any[]; hasMore: boolean }> {
  const collected: any[] = [];
  let cursor: string | null = null;
  let hasMore = false;

  while (collected.length < targetLimit) {
    const pageSize = Math.min(GRAPHQL_PAGE_SIZE, targetLimit - collected.length);
    const res = await fetch(SUI_TESTNET_GRAPHQL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query,
        variables: { id: identityId, first: pageSize, before: cursor },
      }),
    });

    if (!res.ok) {
      throw new Error(`Sui GraphQL request failed (${res.status} ${res.statusText})`);
    }

    const payload = (await res.json()) as {
      data?: {
        transactions?: {
          pageInfo?: { hasPreviousPage?: boolean; startCursor?: string | null };
          nodes?: any[];
        };
      };
      errors?: Array<{ message?: string }>;
    };
    if (payload.errors?.length) {
      throw new Error(
        `Sui GraphQL query error: ${payload.errors.map((e) => e.message).filter(Boolean).join('; ')}`
      );
    }

    const txConn = payload.data?.transactions;
    const pageNodes = Array.isArray(txConn?.nodes) ? txConn.nodes : [];
    collected.push(...pageNodes.slice().reverse());

    hasMore = Boolean(txConn?.pageInfo?.hasPreviousPage);
    cursor = txConn?.pageInfo?.startCursor || null;

    if (!hasMore || !cursor || pageNodes.length === 0) break;
    if (!fetchAll && collected.length >= targetLimit) break;
  }

  return { nodes: collected, hasMore };
}

/**
 * Queries Sui Testnet GraphQL (`affectedObject` + `affectedAddress`) to retrieve every on-chain
 * transaction touching an `IIdentityV2` object (both mutated vault calls / `link_transaction_v2`
 * and external Slush-wallet transfers sent directly to the vault address).
 */
export async function fetchIWalletOnChainHistory(params: {
  identityId: string;
  limit?: number;
  fetchAll?: boolean;
  protocol?: string;
  action?: string;
}): Promise<OnChainHistoryResponse> {
  const cleanId = (params.identityId || '').trim();
  if (!/^0x[0-9a-fA-F]{16,}$/.test(cleanId)) {
    throw new Error(`Invalid IIdentityV2 object ID for on-chain history: "${params.identityId}"`);
  }

  const fetchAll = Boolean(params.fetchAll);
  const targetLimit = fetchAll
    ? MAX_FETCH_ALL_TXS
    : Math.max(1, Math.min(100, Number(params.limit || 20)));

  const [objRes, addrRes] = await Promise.all([
    fetchPaginatedTransactions(ONCHAIN_HISTORY_OBJECT_QUERY, cleanId, targetLimit, fetchAll),
    fetchPaginatedTransactions(ONCHAIN_HISTORY_ADDRESS_QUERY, cleanId, targetLimit, fetchAll).catch(
      () => ({ nodes: [], hasMore: false })
    ),
  ]);

  const byDigest = new Map<string, any>();
  for (const node of [...objRes.nodes, ...addrRes.nodes]) {
    const digest = String(node?.digest || '').trim();
    if (digest && !byDigest.has(digest)) {
      byDigest.set(digest, node);
    }
  }

  const normalized: OnChainHistoryEntry[] = Array.from(byDigest.values())
    .map((node) => {
      const digest = String(node?.digest || '');
      const status = String(node?.effects?.status || 'UNKNOWN');
      const checkpointNum =
        node?.effects?.checkpoint?.sequenceNumber != null
          ? Number(node.effects.checkpoint.sequenceNumber)
          : null;
      const events = parseEvents(node);
      const moveCalls = parseMoveCalls(node);
      const balanceChanges = parseBalanceChanges(node);
      const classified = classifyHistoryEntry(events, moveCalls, balanceChanges, status);

      return {
        digest,
        suiscanUrl: `https://suiscan.xyz/testnet/tx/${digest}`,
        timestamp: node?.effects?.timestamp ? String(node.effects.timestamp) : null,
        checkpoint: Number.isFinite(checkpointNum) ? checkpointNum : null,
        status,
        sender: node?.sender?.address ? String(node.sender.address) : null,
        ...classified,
        moveCalls,
        events,
        balanceChanges,
      };
    })
    .sort((a, b) => {
      if (a.checkpoint !== null && b.checkpoint !== null && a.checkpoint !== b.checkpoint) {
        return b.checkpoint - a.checkpoint;
      }
      const ta = a.timestamp ? Date.parse(a.timestamp) : 0;
      const tb = b.timestamp ? Date.parse(b.timestamp) : 0;
      return tb - ta;
    });

  const protocolFilter = params.protocol?.trim().toLowerCase();
  const actionFilter = params.action?.trim().toLowerCase();
  const filtered = normalized.filter((entry) => {
    if (protocolFilter && entry.protocol.toLowerCase() !== protocolFilter) return false;
    if (actionFilter && !entry.action.toLowerCase().includes(actionFilter)) return false;
    return true;
  });

  const truncated = fetchAll ? filtered : filtered.slice(0, targetLimit);
  return {
    identityId: cleanId,
    totalFetched: byDigest.size,
    returnedCount: truncated.length,
    hasMoreOnChain: objRes.hasMore || addrRes.hasMore || filtered.length > truncated.length,
    transactions: truncated,
  };
}
