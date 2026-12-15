import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export const DEFAULT_COINGECKO_PUBLIC_MCP_URL = 'https://mcp.api.coingecko.com/mcp';
export const DEFAULT_COINGECKO_PRO_MCP_URL = 'https://mcp.pro-api.coingecko.com/mcp';
export const COINGECKO_MCP_DOCS_URL = 'https://docs.coingecko.com/ai-integration/mcp-server';

export type CoinGeckoMcpMode = 'remote' | 'local';

export interface CoinGeckoMcpToolInfo {
  name: string;
  description?: string;
  inputSchema?: Record<string, any>;
}

export interface CoinGeckoMcpStatus {
  enabled: boolean;
  mode: CoinGeckoMcpMode;
  endpoint: string;
  connected: boolean;
  transport: 'streamable-http' | 'sse' | 'stdio' | 'none';
  upstreamTools: string[];
  lastConnectedAt: string | null;
  lastError: string | null;
  docsUrl: string;
}

export interface CoinGeckoMcpCallResult {
  ok: boolean;
  toolName: string;
  endpoint: string;
  mode: CoinGeckoMcpMode;
  rawText: string;
  parsed: unknown;
  isError: boolean;
  attribution: string;
}

export interface CoinGeckoMcpClientOptions {
  enabled?: boolean;
  mode?: CoinGeckoMcpMode;
  url?: string;
  bearerToken?: string;
  proApiKey?: string;
  demoApiKey?: string;
  timeoutMs?: number;
  /** Optional injected client factory for deterministic unit tests (zero live network). */
  connectOverride?: () => Promise<{
    client: Pick<Client, 'listTools' | 'callTool' | 'close'>;
    transportKind: 'streamable-http' | 'sse' | 'stdio';
    endpoint: string;
  }>;
}

function isEnabledFromEnv(): boolean {
  const raw = (process.env.COINGECKO_MCP_ENABLED || 'true').trim().toLowerCase();
  return raw !== 'false' && raw !== '0' && raw !== 'off';
}

function resolveModeFromEnv(): CoinGeckoMcpMode {
  const raw = (process.env.COINGECKO_MCP_MODE || 'remote').trim().toLowerCase();
  return raw === 'local' ? 'local' : 'remote';
}

function resolveRemoteUrlFromEnv(bearerToken: string): string {
  const explicit = (process.env.COINGECKO_MCP_URL || '').trim();
  if (explicit) return explicit;
  return bearerToken ? DEFAULT_COINGECKO_PRO_MCP_URL : DEFAULT_COINGECKO_PUBLIC_MCP_URL;
}

function parseRemoteHeadersFromEnv(bearerToken: string): Record<string, string> {
  const headers: Record<string, string> = {};
  const extraRaw = (process.env.COINGECKO_MCP_HEADERS || '').trim();
  if (extraRaw) {
    try {
      const parsed = JSON.parse(extraRaw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === 'string' && v.trim()) {
            headers[k] = v.trim();
          }
        }
      }
    } catch {
      // ignore malformed optional JSON header env
    }
  }
  if (bearerToken && !headers.Authorization && !headers.authorization) {
    headers.Authorization = bearerToken.startsWith('Bearer ')
      ? bearerToken
      : `Bearer ${bearerToken}`;
  }
  return headers;
}

function extractTextFromMcpResult(res: any): string {
  const blocks = Array.isArray(res?.content) ? res.content : [];
  return blocks
    .filter((b: any) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b: any) => b.text)
    .join('\n');
}

function tryParseJson(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
}

/**
 * Official CoinGecko MCP Client Bridge (`https://docs.coingecko.com/ai-integration/mcp-server`).
 *
 * Connects lazily & reconnects automatically to:
 * - Remote Streamable HTTP (default `https://mcp.api.coingecko.com/mcp`, or `https://mcp.pro-api.coingecko.com/mcp`
 *   when `COINGECKO_MCP_BEARER_TOKEN` / `COINGECKO_MCP_URL` is provided), with automatic SSE fallback, OR
 * - Local official `@coingecko/coingecko-mcp` stdio server when `COINGECKO_MCP_MODE=local`
 *   (passing `COINGECKO_PRO_API_KEY` + `COINGECKO_ENVIRONMENT=pro`).
 */
export class CoinGeckoMcpClientService {
  private readonly enabled: boolean;
  private readonly mode: CoinGeckoMcpMode;
  private readonly remoteUrl: string;
  private readonly bearerToken: string;
  private readonly proApiKey: string;
  private readonly demoApiKey: string;
  private readonly timeoutMs: number;
  private readonly connectOverride?: CoinGeckoMcpClientOptions['connectOverride'];

  private client: Pick<Client, 'listTools' | 'callTool' | 'close'> | null = null;
  private connectPromise: Promise<void> | null = null;
  private transportKind: 'streamable-http' | 'sse' | 'stdio' | 'none' = 'none';
  private activeEndpoint = '';
  private cachedTools: CoinGeckoMcpToolInfo[] = [];
  private lastConnectedAt: string | null = null;
  private lastError: string | null = null;

  constructor(opts: CoinGeckoMcpClientOptions = {}) {
    this.enabled = opts.enabled ?? isEnabledFromEnv();
    this.mode = opts.mode ?? resolveModeFromEnv();
    this.bearerToken = (opts.bearerToken ?? process.env.COINGECKO_MCP_BEARER_TOKEN ?? '').trim();
    this.proApiKey = (opts.proApiKey ?? process.env.COINGECKO_PRO_API_KEY ?? '').trim();
    this.demoApiKey = (opts.demoApiKey ?? process.env.COINGECKO_API_KEY ?? '').trim();
    this.remoteUrl = (opts.url ?? resolveRemoteUrlFromEnv(this.bearerToken)).trim();
    this.timeoutMs = Math.max(5_000, Number(opts.timeoutMs ?? 25_000));
    this.connectOverride = opts.connectOverride;
    this.activeEndpoint =
      this.mode === 'local' ? 'stdio://@coingecko/coingecko-mcp' : this.remoteUrl;
  }

  getStatus(): CoinGeckoMcpStatus {
    return {
      enabled: this.enabled,
      mode: this.mode,
      endpoint: this.activeEndpoint || this.remoteUrl,
      connected: this.client !== null,
      transport: this.transportKind,
      upstreamTools: this.cachedTools.map((t) => t.name),
      lastConnectedAt: this.lastConnectedAt,
      lastError: this.lastError,
      docsUrl: COINGECKO_MCP_DOCS_URL,
    };
  }

  async ensureConnected(): Promise<void> {
    if (!this.enabled) {
      throw new Error('CoinGecko Official MCP bridge is disabled (COINGECKO_MCP_ENABLED=false).');
    }
    if (this.client) return;
    if (this.connectPromise) return this.connectPromise;

    this.connectPromise = this.performConnect().finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  }

  private async performConnect(): Promise<void> {
    try {
      if (this.connectOverride) {
        const res = await this.connectOverride();
        const listed = await res.client.listTools();
        this.client = res.client;
        this.transportKind = res.transportKind;
        this.activeEndpoint = res.endpoint;
        this.cachedTools = (listed.tools || []).map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema as Record<string, any> | undefined,
        }));
        this.lastConnectedAt = new Date().toISOString();
        this.lastError = null;
        return;
      }

      if (this.mode === 'local') {
        await this.connectLocalStdio();
        return;
      }

      await this.connectRemoteHttpWithFallback();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.client = null;
      this.transportKind = 'none';
      throw err;
    }
  }

  private async connectRemoteHttpWithFallback(): Promise<void> {
    const headers = parseRemoteHeadersFromEnv(this.bearerToken);
    const primaryUrl = new URL(this.remoteUrl);

    // 1. Primary: Streamable HTTP (Official recommended CoinGecko MCP transport)
    try {
      const client = new Client({
        name: 'iwallet-coingecko-mcp-client',
        version: '1.0.0',
      });
      const transport = new StreamableHTTPClientTransport(primaryUrl, {
        ...(Object.keys(headers).length > 0 ? { requestInit: { headers } } : {}),
      });
      await client.connect(transport);
      const listed = await client.listTools();
      this.client = client;
      this.transportKind = 'streamable-http';
      this.activeEndpoint = primaryUrl.toString();
      this.cachedTools = (listed.tools || []).map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema as Record<string, any> | undefined,
      }));
      this.lastConnectedAt = new Date().toISOString();
      this.lastError = null;
      return;
    } catch (streamErr) {
      // 2. Automatic SSE fallback if endpoint ends with /mcp
      const sseUrlStr = primaryUrl.toString().replace(/\/mcp\/?$/i, '/sse');
      if (sseUrlStr !== primaryUrl.toString()) {
        try {
          const client = new Client({
            name: 'iwallet-coingecko-mcp-client',
            version: '1.0.0',
          });
          const transport = new SSEClientTransport(new URL(sseUrlStr), {
            ...(Object.keys(headers).length > 0 ? { requestInit: { headers } } : {}),
          });
          await client.connect(transport);
          const listed = await client.listTools();
          this.client = client;
          this.transportKind = 'sse';
          this.activeEndpoint = sseUrlStr;
          this.cachedTools = (listed.tools || []).map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema as Record<string, any> | undefined,
          }));
          this.lastConnectedAt = new Date().toISOString();
          this.lastError = null;
          return;
        } catch {
          // fall through and rethrow primary error
        }
      }
      throw streamErr;
    }
  }

  private async connectLocalStdio(): Promise<void> {
    const usePro = Boolean(this.proApiKey);
    const childEnv: Record<string, string> = {
      PATH: process.env.PATH || '',
      HOME: process.env.HOME || '',
      NODE_ENV: process.env.NODE_ENV || 'production',
      COINGECKO_ENVIRONMENT: usePro ? 'pro' : 'demo',
      ...(usePro ? { COINGECKO_PRO_API_KEY: this.proApiKey } : {}),
      ...(!usePro && this.demoApiKey ? { COINGECKO_DEMO_API_KEY: this.demoApiKey } : {}),
    };

    const client = new Client({
      name: 'iwallet-coingecko-local-mcp-client',
      version: '1.0.0',
    });
    const transport = new StdioClientTransport({
      command: 'npx',
      args: ['-y', '@coingecko/coingecko-mcp'],
      env: childEnv,
    });
    await client.connect(transport);
    const listed = await client.listTools();
    this.client = client;
    this.transportKind = 'stdio';
    this.activeEndpoint = `stdio://@coingecko/coingecko-mcp (${usePro ? 'pro' : 'demo'})`;
    this.cachedTools = (listed.tools || []).map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema as Record<string, any> | undefined,
    }));
    this.lastConnectedAt = new Date().toISOString();
    this.lastError = null;
  }

  async listUpstreamTools(): Promise<CoinGeckoMcpToolInfo[]> {
    await this.ensureConnected();
    return [...this.cachedTools];
  }

  async callUpstreamTool(
    toolName: string,
    args: Record<string, unknown>
  ): Promise<CoinGeckoMcpCallResult> {
    const executeOnce = async (): Promise<CoinGeckoMcpCallResult> => {
      await this.ensureConnected();
      const active = this.client!;
      const res = await active.callTool(
        {
          name: toolName,
          arguments: args,
        },
        undefined,
        { timeout: this.timeoutMs }
      );
      const rawText = extractTextFromMcpResult(res);
      const parsed = tryParseJson(rawText);
      const isError = Boolean((res as any)?.isError);
      return {
        ok: !isError,
        toolName,
        endpoint: this.activeEndpoint,
        mode: this.mode,
        rawText,
        parsed,
        isError,
        attribution:
          'Data powered by CoinGecko Official MCP Server (https://docs.coingecko.com/ai-integration/mcp-server)',
      };
    };

    try {
      return await executeOnce();
    } catch (firstErr) {
      // Single clean reconnect retry in case remote MCP session expired or socket dropped
      await this.close().catch(() => {});
      try {
        return await executeOnce();
      } catch (retryErr) {
        const msg =
          retryErr instanceof Error
            ? retryErr.message
            : firstErr instanceof Error
              ? firstErr.message
              : String(retryErr);
        this.lastError = msg;
        throw new Error(`CoinGecko Official MCP call "${toolName}" failed: ${msg}`);
      }
    }
  }

  async searchDocs(params: {
    query: string;
    language?: 'typescript' | 'javascript' | 'http' | 'python';
    detail?: 'default' | 'verbose';
  }): Promise<CoinGeckoMcpCallResult> {
    return this.callUpstreamTool('search_docs', {
      query: params.query,
      language: params.language || 'typescript',
      ...(params.detail ? { detail: params.detail } : {}),
    });
  }

  async executeCode(params: {
    code: string;
    intent?: string;
  }): Promise<CoinGeckoMcpCallResult> {
    return this.callUpstreamTool('execute', {
      code: params.code,
      ...(params.intent ? { intent: params.intent } : {}),
    });
  }

  async close(): Promise<void> {
    const active = this.client;
    this.client = null;
    this.transportKind = 'none';
    if (active) {
      await active.close().catch(() => {});
    }
  }
}

export const coinGeckoMcpClientSingleton = new CoinGeckoMcpClientService();
