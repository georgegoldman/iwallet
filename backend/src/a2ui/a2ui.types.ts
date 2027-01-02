/**
 * A2UI v1.0 (Agent-to-User Interface) Protocol Types & Security Validators for iWallet.
 *
 * Security invariants for wallet production readiness:
 * 1. Agents NEVER emit raw HTML, CSS strings, or executable JavaScript.
 * 2. Every component node MUST match the strict `iwallet.v1` allowlisted component catalog.
 * 3. Every `@path` binding strictly blocks prototype-pollution segments (`__proto__`, `constructor`, `prototype`).
 * 4. Every `renderer_to_agent` action MUST be an allowlisted typed action executed deterministically
 *    on the server inside the caller's frozen `AgentExecutionContext` — zero prompt-string roundtripping.
 */

export const A2UI_PROTOCOL_VERSION = '1.0' as const;
export const A2UI_CATALOG_ID = 'iwallet.v1' as const;

export const A2UI_ALLOWED_COMPONENTS = [
  // Standard A2UI v1.0 layout & display primitives
  'Card',
  'Stack',
  'Row',
  'Grid',
  'Heading',
  'Text',
  'Badge',
  'Divider',
  'Alert',
  'KeyValueList',
  'Link',
  // Standard A2UI v1.0 interactive input primitives (bound to surface dataModel via `@path`)
  'TextInput',
  'NumberInput',
  'Select',
  'Toggle',
  'Button',
  // Trusted iWallet hybrid custom domain widgets
  'iwallet:NftPicturePicker',
  'iwallet:NftCollectionChooser',
  'iwallet:NftMarketplaceBrowser',
  'iwallet:NftDropCard',
  'iwallet:MarketChart',
  'iwallet:DataVisualization',
  'iwallet:TradePlanCard',
  'iwallet:AutopilotCockpit',
  'iwallet:PredictionMarketBoard',
  'iwallet:PerpsTradeBoard',
  'iwallet:VaultFundingCard',
] as const;

export type A2UIComponentName = (typeof A2UI_ALLOWED_COMPONENTS)[number];

const ALLOWED_COMPONENT_SET = new Set<string>(A2UI_ALLOWED_COMPONENTS);

export const A2UI_ALLOWED_ACTIONS = [
  'nft.mint',
  'nft.instant_mint',
  'nft.launch_collection',
  'nft.update_collection',
  'nft.select_collection',
  'nft.inspect_drop',
  'nft.reveal_collection',
  'nft.open_launch_studio',
  'nft.purchase_listing',
  'trade.execute_swap_plan',
  'trade.place_limit_plan',
  'autopilot.start',
  'autopilot.scan_now',
  'autopilot.pause_to_yield',
  'autopilot.resume',
  'autopilot.recall',
  'prediction.place_bet',
  'perps.open_position',
  'wallet.fund_with_naira',
  'wallet.stage_received_assets',
  'market.ask_ai',
  'surface.dismiss',
] as const;

export type A2UIAllowedActionName = (typeof A2UI_ALLOWED_ACTIONS)[number];

const ALLOWED_ACTION_SET = new Set<string>(A2UI_ALLOWED_ACTIONS);

const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

export interface A2UIPathRef {
  '@path': string;
}

export interface A2UIActionDescriptor {
  name: A2UIAllowedActionName;
  /** Optional static metadata merged with the reactive surface dataModel on dispatch. */
  payload?: Record<string, unknown>;
}

export interface A2UIComponentNode {
  id: string;
  component: A2UIComponentName;
  props?: Record<string, unknown>;
  children?: string[];
  /** Optional static boolean or `@path` reference controlling conditional visibility. */
  visible?: boolean | A2UIPathRef;
}

export type A2UISurfacePresentation = 'inline' | 'modal';

/**
 * `agent_to_renderer` single-message declarative UI surface envelope (A2UI v1.0).
 */
export interface A2UISurfaceEnvelope {
  version: typeof A2UI_PROTOCOL_VERSION;
  kind: 'a2ui_surface';
  surfaceId: string;
  catalogId: typeof A2UI_CATALOG_ID;
  title?: string;
  subtitle?: string;
  /** Render inline inside chat or as a compact launcher card that opens a focused modal. */
  presentation?: A2UISurfacePresentation;
  /** Optional CTA label shown on the compact chat launcher when `presentation === 'modal'`. */
  triggerLabel?: string;
  /** Ephemeral hint to open the modal immediately on mount (only on live interactive selection responses). */
  autoOpenModal?: boolean;
  /** True for deterministic TypeScript-authored wallet/NFT/confirmation surfaces. */
  deterministic: boolean;
  rootId: string;
  components: A2UIComponentNode[];
  dataModel: Record<string, unknown>;
}

/**
 * `renderer_to_agent` typed user action envelope dispatched from the client renderer.
 */
export interface A2UIActionEnvelope {
  version: typeof A2UI_PROTOCOL_VERSION;
  kind: 'a2ui_action';
  surfaceId: string;
  actionName: A2UIAllowedActionName;
  context: Record<string, unknown>;
}

export function isA2UIPathRef(value: unknown): value is A2UIPathRef {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>)['@path'] === 'string'
  );
}

export function isValidA2UIPath(pathStr: string): boolean {
  const clean = String(pathStr || '').trim();
  if (!clean || clean.length > 120) return false;
  const parts = clean.split('.');
  if (parts.length === 0 || parts.length > 8) return false;
  for (const part of parts) {
    if (!/^[a-zA-Z0-9_-]{1,40}$/.test(part) || FORBIDDEN_PATH_SEGMENTS.has(part)) {
      return false;
    }
  }
  return true;
}

export function validateA2UISurface(raw: unknown): A2UISurfaceEnvelope | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const s = raw as Record<string, unknown>;
  if (s.version !== A2UI_PROTOCOL_VERSION) return null;
  if (s.kind !== 'a2ui_surface') return null;
  if (s.catalogId !== A2UI_CATALOG_ID) return null;
  if (typeof s.surfaceId !== 'string' || !s.surfaceId.trim()) return null;
  if (typeof s.rootId !== 'string' || !s.rootId.trim()) return null;
  if (!Array.isArray(s.components) || s.components.length === 0 || s.components.length > 80) {
    return null;
  }

  const seenIds = new Set<string>();
  const validNodes: A2UIComponentNode[] = [];

  for (const item of s.components) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const node = item as Record<string, unknown>;
    const id = typeof node.id === 'string' ? node.id.trim() : '';
    const comp = typeof node.component === 'string' ? node.component.trim() : '';
    if (!id || seenIds.has(id) || !ALLOWED_COMPONENT_SET.has(comp)) return null;
    seenIds.add(id);

    if (node.visible !== undefined && typeof node.visible !== 'boolean') {
      if (!isA2UIPathRef(node.visible) || !isValidA2UIPath(node.visible['@path'])) {
        return null;
      }
    }

    const props =
      node.props && typeof node.props === 'object' && !Array.isArray(node.props)
        ? (node.props as Record<string, unknown>)
        : undefined;
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (FORBIDDEN_PATH_SEGMENTS.has(k)) return null;
        if (isA2UIPathRef(v) && !isValidA2UIPath(v['@path'])) return null;
        if (k === 'action' && v && typeof v === 'object') {
          const actionName = String((v as Record<string, unknown>).name || '').trim();
          if (!ALLOWED_ACTION_SET.has(actionName)) return null;
        }
      }
    }

    const children = Array.isArray(node.children)
      ? node.children.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
      : undefined;

    validNodes.push({
      id,
      component: comp as A2UIComponentName,
      ...(props ? { props } : {}),
      ...(children ? { children } : {}),
      ...(node.visible !== undefined ? { visible: node.visible as boolean | A2UIPathRef } : {}),
    });
  }

  if (!seenIds.has(s.rootId.trim())) return null;

  const dataModel =
    s.dataModel && typeof s.dataModel === 'object' && !Array.isArray(s.dataModel)
      ? (s.dataModel as Record<string, unknown>)
      : {};

  const presentation: A2UISurfacePresentation | undefined =
    s.presentation === 'modal' || s.presentation === 'inline' ? s.presentation : undefined;
  const triggerLabel =
    typeof s.triggerLabel === 'string' && s.triggerLabel.trim()
      ? s.triggerLabel.trim().slice(0, 80)
      : undefined;

  return {
    version: A2UI_PROTOCOL_VERSION,
    kind: 'a2ui_surface',
    surfaceId: s.surfaceId.trim().slice(0, 80),
    catalogId: A2UI_CATALOG_ID,
    ...(typeof s.title === 'string' && s.title.trim() ? { title: s.title.trim().slice(0, 120) } : {}),
    ...(typeof s.subtitle === 'string' && s.subtitle.trim()
      ? { subtitle: s.subtitle.trim().slice(0, 240) }
      : {}),
    ...(presentation ? { presentation } : {}),
    ...(triggerLabel ? { triggerLabel } : {}),
    ...(s.autoOpenModal === true ? { autoOpenModal: true } : {}),
    deterministic: Boolean(s.deterministic),
    rootId: s.rootId.trim(),
    components: validNodes,
    dataModel,
  };
}

export function sanitizeA2UIActionEnvelope(raw: unknown): A2UIActionEnvelope | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  // Accept both top-level envelope or wrapped `{ renderer_to_agent: { ... } }` per A2UI v1.0 wire framing
  const inner =
    r.renderer_to_agent && typeof r.renderer_to_agent === 'object' && !Array.isArray(r.renderer_to_agent)
      ? (r.renderer_to_agent as Record<string, unknown>)
      : r;

  const actionName = String(inner.actionName || (inner.action as any)?.name || '').trim();
  const surfaceId = String(inner.surfaceId || (inner.action as any)?.surfaceId || '').trim();
  const rawContext =
    inner.context && typeof inner.context === 'object' && !Array.isArray(inner.context)
      ? (inner.context as Record<string, unknown>)
      : (inner.action as any)?.context &&
          typeof (inner.action as any).context === 'object' &&
          !Array.isArray((inner.action as any).context)
        ? ((inner.action as any).context as Record<string, unknown>)
        : {};

  if (!surfaceId || surfaceId.length > 100) return null;
  if (!ALLOWED_ACTION_SET.has(actionName)) return null;

  // Strip prototype-pollution keys shallowly + recursively up to depth 5
  const cleanObject = (val: unknown, depth = 0): unknown => {
    if (depth > 5 || val === null || val === undefined) return val;
    if (typeof val === 'string') return val.slice(0, 2000);
    if (typeof val === 'number' || typeof val === 'boolean') return val;
    if (Array.isArray(val)) return val.slice(0, 30).map((item) => cleanObject(item, depth + 1));
    if (typeof val === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (FORBIDDEN_PATH_SEGMENTS.has(k)) continue;
        out[k] = cleanObject(v, depth + 1);
      }
      return out;
    }
    return undefined;
  };

  return {
    version: A2UI_PROTOCOL_VERSION,
    kind: 'a2ui_action',
    surfaceId,
    actionName: actionName as A2UIAllowedActionName,
    context: (cleanObject(rawContext) as Record<string, unknown>) || {},
  };
}
