import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { vi, type Mock } from "vitest";
import { createAgentHost, type AgentHost, type Logger } from "@spherse/core";
import { NodeFsPort } from "@spherse/storage/node";
import { createRunConfigFanout } from "@spherse/rpc/model-settings";
import type { AnyRpcGroup, ProjectChatHub } from "@spherse/rpc/registry";
import { BrowserProjectRegistry, type RegistryEntry } from "../worker/registry.js";

export const WARMUP_FAILED = "project warmup failed, skipping runtime";
export const AGENT_PROFILE = "---\nname: Barrier Agent\n---\nUsed by the browser registry tests.";

export class ProjectFsPort extends NodeFsPort {
  failConfigWrites = false;
  failWritePath: string | null = null;
  failWriteError: Error | null = null;
  writeGatePath: string | null = null;
  onWriteGateHit: (() => void) | null = null;
  writeGatePromise: Promise<void> | null = null;
  destroyed = false;

  constructor(private readonly dirPath: string) {
    super(dirPath);
  }

  override async writeFile(relPath: string, content: string): Promise<void> {
    if (this.failConfigWrites && relPath.endsWith("project.yaml")) throw new Error("disk full");
    if (this.writeGatePath && relPath === this.writeGatePath) {
      this.onWriteGateHit?.();
      if (this.writeGatePromise) await this.writeGatePromise;
    }
    if (this.failWritePath && relPath === this.failWritePath) {
      throw this.failWriteError ?? new Error("simulated write failure");
    }
    await super.writeFile(relPath, content);
  }

  async destroy(): Promise<void> {
    this.destroyed = true;
    fs.rmSync(this.dirPath, { recursive: true, force: true });
  }
}

export interface ProbeState {
  opened: Array<{ projectId: string; isClosed(): boolean }>;
  disposals: number;
}

export function createProbe(): { state: ProbeState; group: AnyRpcGroup } {
  const state: ProbeState = { opened: [], disposals: 0 };
  const group: AnyRpcGroup = {
    name: "test-project-probe",
    inject: ["project"],
    optional: false,
    methodSchemas: new Map(),
    apply(ctx) {
      const { project } = ctx;
      state.opened.push({
        projectId: project.projectId,
        isClosed: () => {
          try {
            void project.config;
            return false;
          } catch {
            return true;
          }
        },
      });
      ctx.effect(() => () => {
        state.disposals += 1;
      });
    },
  };
  return { state, group };
}

export const pendingGroup: AnyRpcGroup = {
  name: "test-pending-group",
  inject: ["serviceThatIsNeverProvided"],
  optional: false,
  methodSchemas: new Map(),
  apply() {},
};

export function createRegistry(
  host: AgentHost,
  options: { groups: ReadonlyArray<AnyRpcGroup> },
): { registry: BrowserProjectRegistry; warn: Mock; error: Mock } {
  const warn = vi.fn();
  const error = vi.fn();
  const logger: Logger = {
    level: "silent",
    info: () => {},
    warn,
    error,
    debug: () => {},
    trace: () => {},
    fatal: () => {},
    child: () => logger,
  };
  const chatHub: ProjectChatHub = { startDetachedRun: async () => {}, closeRuntime: () => {} };
  let registry: BrowserProjectRegistry;
  const fanout = createRunConfigFanout({
    listProjects: () => registry.listRecords().map((record) => record.handle),
  });
  registry = new BrowserProjectRegistry(logger, host, { chatHub, fanout, ...options });
  return { registry, warn, error };
}

export function registryEntry(dirName: string, id: string): RegistryEntry {
  return { id, name: dirName, dirName, createdAt: 1, lastOpened: "2026-01-01T00:00:00.000Z" };
}

export function writeProject(root: string, dirName: string, id: string): string {
  const metaDir = path.join(root, "projects", dirName, ".spherse");
  fs.mkdirSync(metaDir, { recursive: true });
  fs.writeFileSync(path.join(metaDir, "project.yaml"), `id: ${id}\nname: ${dirName}\ncreated: 1\n`);
  return metaDir;
}

export function readProjectId(root: string, dirName: string): string {
  const yaml = fs.readFileSync(path.join(root, "projects", dirName, ".spherse", "project.yaml"), "utf-8");
  return /^id: "?([^"\n]+)"?$/m.exec(yaml)![1];
}

export interface RegistryHooks {
  openFsPort: Mock<(dirName: string) => Promise<unknown>>;
  opfsFiles: Map<string, unknown>;
}

export async function setup(hooks: RegistryHooks): Promise<{ root: string; host: AgentHost }> {
  hooks.opfsFiles.clear();
  hooks.openFsPort.mockReset();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-browser-registry-"));
  hooks.openFsPort.mockImplementation(async (dirName: string) => new ProjectFsPort(path.join(root, dirName)));
  return { root, host: await createAgentHost() };
}
