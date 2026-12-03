import type { AgentTool, StreamFn } from "@earendil-works/pi-agent-core";
import type { Component, Context as Ctx } from "../../cordis.js";
import { createAgentHost } from "../../host/create-agent-host.js";
import { openProject } from "../../host/open-project.js";
import type { SessionsService } from "../../services/sessions/sessions-service.js";
import {
  cleanupDir,
  closeProject,
  createRecordingLogger,
  createTempProject,
  makeStorage,
  writeFile,
  type LogEntry,
  type OpenedProject,
} from "../helpers.js";
import { createTestAgent, stubModels, type ModelStubs } from "./sessions-helpers.js";

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export const RUN_CONFIG = { defaultModel: "openai/gpt-4o" };

export const ASSEMBLY_PROFILE = `---
name: Test Agent
tools:
  - a
  - b
  - c
---

Test agent for assembly.`;

const NO_PARAMETERS = Object.freeze({ type: "object", properties: {} });

export function fakeTool(name: string, execute?: AgentTool["execute"]): AgentTool {
  return {
    name,
    label: name,
    description: `${name} tool`,
    parameters: NO_PARAMETERS,
    execute:
      execute ??
      (async () => ({
        content: [{ type: "text", text: `ran ${name}` }],
        details: {},
      })),
  } as unknown as AgentTool;
}

export const toolNames = (tools: ReadonlyArray<{ name: string }>): string[] => tools.map((tool) => tool.name);

export function tagDecorator(name: string, order: string[]): (base: StreamFn) => StreamFn {
  return (base) =>
    ((model: unknown, context: unknown, options?: unknown) => {
      order.push(name);
      return (base as (m: unknown, c: unknown, o?: unknown) => unknown)(model, context, options);
    }) as StreamFn;
}

export function pluginOf(name: string, register: (ctx: Ctx) => void, inject: string[] = []): Component {
  return {
    name,
    inject,
    apply: register,
  };
}

export const texts = (contents: unknown): string =>
  ((contents as Array<{ type?: string; text?: string }>) ?? [])
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("");

export const warnings = (entries: readonly LogEntry[]): string[] =>
  entries.filter((entry) => entry.level === "warn").map((entry) => entry.text);

export const errors = (entries: readonly LogEntry[]): string[] =>
  entries.filter((entry) => entry.level === "error").map((entry) => entry.text);

export interface Harness {
  readonly opened: OpenedProject;
  readonly entries: LogEntry[];
  readonly stubs: ModelStubs;
  readonly agentId: string;
  sessions(): SessionsService;
  close(): Promise<void>;
}

export interface HarnessOptions {
  readonly plugins?: Component[];
  readonly profile?: string;
  readonly runConfig?: { defaultModel?: string };
}

export async function openHarness(options: HarnessOptions = {}): Promise<Harness> {
  const entries: LogEntry[] = [];
  const root = await createTempProject();
  const host = await createAgentHost({ logger: createRecordingLogger(entries) });
  try {
    await writeFile(root, ".spherse/project.yaml", "id: harness-1\nname: Harness\ncreated: 1\n");
    const handle = await openProject(host.ctx, {
      projectRoot: root,
      runConfig: options.runConfig ?? RUN_CONFIG,
      storage: makeStorage(root),
      plugins: options.plugins ?? [],
    });
    const opened: OpenedProject = { root, host, handle };
    const stubs = stubModels(opened);
    const agentId = (await createTestAgent(opened, options.profile ?? ASSEMBLY_PROFILE)).id;
    return {
      opened,
      entries,
      stubs,
      agentId,
      sessions: () => handle.sessions,
      close: async () => {
        stubs.restore();
        await closeProject(opened);
      },
    };
  } catch (err) {
    await host.dispose();
    await cleanupDir(root);
    throw err;
  }
}

export async function usePlugin(harness: Harness, plugin: Component): Promise<void> {
  const fiber = harness.opened.handle.ctx.use(plugin);
  await fiber;
}
