import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { NodeFsPort } from "../node/node-fs-port.js";
import { SqliteSessionStore } from "../node/sqlite-session-store.js";
import { SqliteMemoryStore } from "../node/sqlite-memory-store.js";
import { installSkillZip } from "../node/node-skill-install.js";
import type { ProjectStorageOptions } from "../store/storage-port.js";
import type { Fiber } from "../cordis.js";
import type { Logger } from "../logger.js";
import { createAgentHost, type AgentHost } from "../host/create-agent-host.js";
import { openProject, type OpenProjectHandle, type OpenProjectOptions } from "../host/open-project.js";
import { PLATFORM_SERVICES, PlatformStorageComponent } from "../host/platform-storage.js";
import { ProjectService, type ProjectServiceOptions } from "../services/project/project-service.js";

export function makeStorage(root: string): ProjectStorageOptions {
  const absolute = (relPath: string): string => path.join(root, relPath);
  return {
    fsPort: new NodeFsPort(root),
    sessionStoreFactory: (ctx) =>
      new SqliteSessionStore(
        absolute(path.posix.join(ctx.relAgentDir, "sessions.db")),
        ctx.agentId,
        ctx.logger,
        ctx.onSessionChange,
      ),
    memoryStoreFactory: (ctx) => new SqliteMemoryStore(absolute(ctx.relAgentDir), ctx.fsPort),
    installSkillZip: (zipPath, relSkillDir, fileWriteMutex, options) =>
      installSkillZip(zipPath, root, relSkillDir, fileWriteMutex, options),
  };
}

export async function createTempProject(): Promise<string> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "wb-test-"));
  return tmpDir;
}

export async function cleanupDir(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true });
}

export async function writeFile(dir: string, relativePath: string, content: string): Promise<void> {
  const fullPath = path.join(dir, relativePath);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, content, "utf-8");
}

export async function readFile(dir: string, relativePath: string): Promise<string> {
  return fs.readFile(path.join(dir, relativePath), "utf-8");
}

export async function ensureDir(dir: string, relativePath: string): Promise<void> {
  await fs.mkdir(path.join(dir, relativePath), { recursive: true });
}

export function pathExists(dir: string, relativePath: string): boolean {
  return fsSync.existsSync(path.join(dir, relativePath));
}

export interface OpenTempProjectOptions extends Partial<Omit<OpenProjectOptions, "storage">> {
  existing?: boolean;
  storage?: (root: string) => ProjectStorageOptions;
  logger?: Logger;
}

export interface OpenedProject {
  root: string;
  host: AgentHost;
  handle: OpenProjectHandle;
}

export async function openTempProject(options: OpenTempProjectOptions = {}): Promise<OpenedProject> {
  const root = await createTempProject();
  const { existing = false, storage = makeStorage, logger, ...projectOptions } = options;
  const host = await createAgentHost({ logger });
  try {
    if (existing) {
      await writeFile(root, ".spherse/project.yaml", "id: existing-1\nname: Existing\ncreated: 1\n");
    }
    const handle = await openProject(host.ctx, {
      projectRoot: root,
      ...projectOptions,
      storage: storage(root),
    });
    return { root, host, handle };
  } catch (err) {
    await host.dispose();
    await cleanupDir(root);
    throw err;
  }
}

export async function closeProject(opened: OpenedProject): Promise<void> {
  await opened.handle.fiber.dispose();
  await opened.host.dispose();
  await cleanupDir(opened.root);
}

export interface LogEntry {
  level: string;
  text: string;
}

export function createRecordingLogger(entries: LogEntry[]): Logger {
  const record =
    (level: string) =>
    (message: unknown): void => {
      entries.push({ level, text: String(message) });
    };
  const logger: Logger = {
    level: "debug",
    info: record("info"),
    warn: record("warn"),
    error: record("error"),
    debug: record("debug"),
    trace: record("trace"),
    fatal: record("fatal"),
    child: () => logger,
  };
  return logger;
}

export async function useProjectService(
  host: AgentHost,
  options: ProjectServiceOptions,
): Promise<{ fiber: Fiber; project: ProjectService }> {
  const ctx = PLATFORM_SERVICES.reduce((scope, name) => scope.isolate(name), host.ctx).isolate("project");
  await ctx.use(PlatformStorageComponent, options.storage);
  const fiber = ctx.use(ProjectService, options);
  await fiber;
  return { fiber, project: fiber.ctx.project };
}
