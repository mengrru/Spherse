import { uuid } from "../utils/random.js";
import type { Logger } from "../logger.js";
import { createSilentLogger } from "../logger.js";
import { isMissingFileError, type FsPort } from "./fs-port.js";

export type McpTransportType = "stdio" | "http";

export interface McpServerConfigBase {
  id: string;
  name: string;
  enabled: boolean;
  trusted?: boolean;
}

export interface McpStdioServerConfig extends McpServerConfigBase {
  transport: "stdio";
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export interface McpHttpServerConfig extends McpServerConfigBase {
  transport: "http";
  url: string;
  headers?: Record<string, string>;
}

export type McpServerConfig = McpStdioServerConfig | McpHttpServerConfig;

export interface AgentMcpConfig {
  servers: McpServerConfig[];
}

const SUPPORTED_TRANSPORTS: ReadonlySet<McpTransportType> = new Set([
  "stdio",
  "http",
]);

export type McpNormalizeWarnFn = (entry: unknown, reason: string) => void;

export function generateMcpServerId(): string {
  return uuid();
}

export function isMcpTransportType(value: unknown): value is McpTransportType {
  return typeof value === "string" && SUPPORTED_TRANSPORTS.has(value as McpTransportType);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function coerceHeaders(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, string> = {};
  let hasAny = false;
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === "string") {
      out[k] = v;
      hasAny = true;
    }
  }
  return hasAny ? out : undefined;
}

function coerceStringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const v of value) {
    if (typeof v === "string") out.push(v);
  }
  return out.length ? out : undefined;
}

function coerceEnv(value: unknown): Record<string, string> | undefined {
  return coerceHeaders(value);
}

export function normalizeMcpServer(raw: unknown): McpServerConfig | null {
  if (!isRecord(raw)) return null;

  const transport = raw.transport;
  if (!isMcpTransportType(transport)) return null;

  const id = typeof raw.id === "string" && raw.id ? raw.id : generateMcpServerId();
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  const enabled = raw.enabled !== false;

  const base: McpServerConfigBase = { id, name, enabled };
  if (raw.trusted === true) base.trusted = true;

  if (transport === "stdio") {
    const command = typeof raw.command === "string" ? raw.command.trim() : "";
    if (!command) return null;
    const cfg: McpStdioServerConfig = {
      ...base,
      transport: "stdio",
      command,
    };
    const args = coerceStringList(raw.args);
    if (args) cfg.args = args;
    const env = coerceEnv(raw.env);
    if (env) cfg.env = env;
    if (typeof raw.cwd === "string" && raw.cwd.trim()) cfg.cwd = raw.cwd.trim();
    return cfg;
  }

  const url = typeof raw.url === "string" ? raw.url.trim() : "";
  if (!url) return null;

  const headers = coerceHeaders(raw.headers);

  if (transport === "http") {
    const cfg: McpHttpServerConfig = { ...base, transport: "http", url };
    if (headers) cfg.headers = headers;
    return cfg;
  }

  return null;
}

export function normalizeMcpConfig(raw: unknown, onWarn?: McpNormalizeWarnFn): AgentMcpConfig {
  if (!isRecord(raw) || !Array.isArray(raw.servers)) {
    return { servers: [] };
  }
  const seenIds = new Set<string>();
  const servers: McpServerConfig[] = [];
  for (const entry of raw.servers) {
    const normalized = normalizeMcpServer(entry);
    if (!normalized) {
      if (isRecord(entry) && entry.transport === "sse") {
        onWarn?.(entry, "sse transport was removed; dropping server (migrate the server to streamable http)");
      }
      continue;
    }
    if (seenIds.has(normalized.id)) continue;
    seenIds.add(normalized.id);
    servers.push(normalized);
  }
  return { servers };
}

const TOOL_NAME_INVALID_CHARS = /[^a-zA-Z0-9_]/g;

export const MCP_TOOL_NAME_PREFIX = "mcp__";

export function sanitizeMcpToolSegment(name: string): string {
  const trimmed = name.trim().toLowerCase();
  const cleaned = trimmed.replace(TOOL_NAME_INVALID_CHARS, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned;
}

export function makeMcpToolName(
  serverName: string,
  serverId: string,
  toolName: string,
): string {
  const readable = sanitizeMcpToolSegment(serverName);
  const shortId = serverId.replace(/-/g, "").slice(0, 8);
  const server = readable ? `${readable}_${shortId}` : shortId;
  const tool = sanitizeMcpToolSegment(toolName) || "tool";
  return `${MCP_TOOL_NAME_PREFIX}${server}__${tool}`;
}

export class McpConfigStore {
  private fsPort: FsPort;
  private relMcpPath: string;
  private readonly logger: Logger;
  private readonly warnDropped = (entry: unknown, reason: string): void => {
    const name = isRecord(entry) && typeof entry.name === "string" ? entry.name : null;
    this.logger.warn({ server: name, reason }, "mcp config entry dropped");
  };

  constructor(fsPort: FsPort, relMcpPath: string, logger?: Logger) {
    this.fsPort = fsPort;
    this.relMcpPath = relMcpPath;
    this.logger = logger ?? createSilentLogger();
  }

  async getConfig(): Promise<AgentMcpConfig> {
    let raw: string;
    try {
      raw = await this.fsPort.readFile(this.relMcpPath);
    } catch (err) {
      if (isMissingFileError(err)) {
        return { servers: [] };
      }
      throw err;
    }
    return normalizeMcpConfig(JSON.parse(raw), this.warnDropped);
  }

  async saveConfig(config: {
    servers: ReadonlyArray<Record<string, unknown>>;
  }): Promise<AgentMcpConfig> {
    const normalized = normalizeMcpConfig(config, this.warnDropped);
    await this.fsPort.writeFile(this.relMcpPath, JSON.stringify(normalized, null, 2));
    return normalized;
  }
}
