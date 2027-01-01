import path from "node:path";
import type { FastifyInstance } from "fastify";
import { app } from "electron";
import { createMultiProjectServer, serverCloseBudgetMs } from "@spherse/server";
import type { ProjectRegistry, MultiProjectServer } from "@spherse/server";
import {
  getLocale,
  getMobileAccess,
  getServerToken,
  getModelSettingsPath,
  updateOpenProjectName,
} from "./settings.js";
import { getTunnelManager } from "./tunnel/manager.js";

interface ServerHandle {
  server: MultiProjectServer;
  fastify: FastifyInstance;
  registry: ProjectRegistry;
}

const SERVER_STAGE_TIMEOUT_MS = 10_000;

function logStageOutcome(stage: string, outcome: "timeout" | "error", detail?: unknown): void {
  if (outcome === "error") {
    console.error(`[server] shutdown stage "${stage}" failed:`, detail);
  } else {
    console.error(`[server] shutdown stage "${stage}" timed out after ${SERVER_STAGE_TIMEOUT_MS}ms, continuing`);
  }
}

async function closeServerHandle(handle: ServerHandle): Promise<void> {
  await handle.server.close({
    stageTimeoutMs: SERVER_STAGE_TIMEOUT_MS,
    onStageOutcome: logStageOutcome,
  });
}

export function getServerCloseBudgetMs(): number {
  return serverCloseBudgetMs(SERVER_STAGE_TIMEOUT_MS);
}

let serverHandle: ServerHandle | null = null;
let registeredProjects: Array<{ root: string; lastOpened?: string }> = [];
let appliedHosts: string[] = [];

function desiredHosts(): string[] {
  const mobile = getMobileAccess();
  if (mobile.mode === "manual") {
    return mobile.publicDomain?.trim() ? [mobile.publicDomain.trim()] : [];
  }
  if (!mobile.enabled) return [];
  const publicUrl = getTunnelManager().getState().publicUrl;
  return publicUrl ? [publicUrl] : [];
}

export function syncAllowedHosts(): void {
  if (!serverHandle) return;
  const desired = desiredHosts();
  if (appliedHosts.length) serverHandle.server.removeAllowedHosts(appliedHosts);
  if (desired.length) serverHandle.server.addAllowedHosts(desired);
  appliedHosts = desired;
}

export async function ensureServer(): Promise<void> {
  if (serverHandle) return;
  const result = await createMultiProjectServer({
    auth: { accessToken: getServerToken() },
    modelSettingsPath: getModelSettingsPath(),
    appVersion: app.getVersion(),
    rpcDebug: !app.isPackaged,
    getLocale,
    onProjectUpdated: (info) => {
      updateOpenProjectName(info.id, info.name, info.rootPath);
    },
  });
  serverHandle = { server: result, fastify: result.fastify, registry: result.registry };
  appliedHosts = [];
  for (const { root, lastOpened } of registeredProjects) {
    try {
      await serverHandle.registry.register(root, lastOpened ? { lastOpened } : undefined);
    } catch (err) {
      console.error(`[ensureServer] failed to re-register project at ${root}:`, err);
    }
  }
  syncAllowedHosts();
}

export async function restartServer(): Promise<void> {
  if (serverHandle) {
    const handle = serverHandle;
    serverHandle = null;
    registeredProjects = handle.registry.listInfo().map((info) => ({
      root: info.rootPath,
      lastOpened: info.lastOpened,
    }));
    await closeServerHandle(handle);
  }
}

export function getServerPort(): number {
  if (!serverHandle) throw new Error("Server not started");
  const address = serverHandle.fastify.server.address();
  return typeof address === "object" && address ? address.port : 0;
}

export async function registerProject(
  projectRoot: string,
  options?: { lastOpened?: string },
): Promise<{ projectId: string; name: string }> {
  if (!serverHandle) throw new Error("Server not started");
  const ctx = await serverHandle.registry.register(projectRoot, options);
  if (!registeredProjects.some((p) => p.root === projectRoot)) {
    registeredProjects.push({ root: projectRoot, lastOpened: options?.lastOpened });
  }
  const name =
    serverHandle.registry.getInfo?.(ctx.projectId)?.name ??
    ctx.handle?.project?.getName?.() ??
    path.basename(projectRoot);
  return { projectId: ctx.projectId, name };
}

export function getRegisteredProjectName(projectId: string): string | undefined {
  return serverHandle?.registry.getInfo?.(projectId)?.name;
}

export function setProjectLastOpened(projectId: string, lastOpened: string): void {
  if (!serverHandle) return;
  serverHandle.registry.setLastOpened(projectId, lastOpened);
}

export async function unregisterProject(projectId: string): Promise<void> {
  if (!serverHandle) return;
  await serverHandle.registry.remove(projectId);
}

export async function stopServer(): Promise<void> {
  if (!serverHandle) return;
  const handle = serverHandle;
  serverHandle = null;
  await closeServerHandle(handle);
  registeredProjects = [];
  appliedHosts = [];
}
