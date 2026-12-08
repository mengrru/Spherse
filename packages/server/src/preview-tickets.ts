import { randomBytes, timingSafeEqual } from "node:crypto";

const DEFAULT_TICKET_TTL_MS = 4 * 60 * 60 * 1000;
const MAX_TICKETS_PER_PROJECT = 16;

interface TicketEntry {
  ticket: string;
  expiresAt: number;
}

export interface PreviewTicketManagerOptions {
  ttlMs?: number;
  maxPerProject?: number;
  now?: () => number;
}

function safeEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}

export class PreviewTicketManager {
  private readonly byProject = new Map<string, TicketEntry[]>();
  private readonly ttlMs: number;
  private readonly maxPerProject: number;
  private readonly now: () => number;

  constructor(options: PreviewTicketManagerOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_TICKET_TTL_MS;
    this.maxPerProject = options.maxPerProject ?? MAX_TICKETS_PER_PROJECT;
    this.now = options.now ?? (() => Date.now());
  }

  issue(projectId: string): { ticket: string; expiresAt: number } {
    const currentNow = this.now();
    const ticket = randomBytes(32).toString("base64url");
    const expiresAt = currentNow + this.ttlMs;
    const active = (this.byProject.get(projectId) ?? []).filter((entry) => entry.expiresAt > currentNow);
    active.push({ ticket, expiresAt });
    while (active.length > this.maxPerProject) {
      active.shift();
    }
    this.byProject.set(projectId, active);
    return { ticket, expiresAt };
  }

  verify(ticket: string, projectId: string): boolean {
    if (!ticket || !projectId) return false;
    const entries = this.byProject.get(projectId);
    if (!entries || entries.length === 0) return false;
    const currentNow = this.now();
    const active = entries.filter((entry) => entry.expiresAt > currentNow);
    if (active.length !== entries.length) {
      if (active.length === 0) this.byProject.delete(projectId);
      else this.byProject.set(projectId, active);
    }
    let matched = false;
    for (const entry of active) {
      if (safeEqual(entry.ticket, ticket)) {
        matched = true;
      }
    }
    return matched;
  }

  revokeProject(projectId: string): void {
    this.byProject.delete(projectId);
  }

  clear(): void {
    this.byProject.clear();
  }
}

export function redactPreviewUrl(rawUrl: string): string {
  const withoutQuery = rawUrl.includes("?") ? `${rawUrl.split("?", 1)[0]}?<redacted>` : rawUrl;
  return withoutQuery.replace(/(\/__(?:auth|ticket)\/)[^/?]+/g, "$1<redacted>");
}
