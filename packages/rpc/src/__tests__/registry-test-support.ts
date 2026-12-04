import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AssistantMessage,
  Component,
  OpenProjectHandle,
  StreamDecorator,
} from "@spherse/core";
import { createAgentHost, type AgentHost } from "@spherse/core";
import { createProject } from "@spherse/core/node";
import type { ProjectChatHub } from "../registry/index.js";
import type { RpcLogger } from "../host/index.js";

export const silentLogger: RpcLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

export const inertHub: ProjectChatHub = {
  startDetachedRun: async () => {},
  closeRuntime: () => {},
};

export const TEST_AGENT_PROFILE = `---
name: Registry Agent
tools:
  - read_file
---

Agent used by rpc registry contract tests.`;

export const STUB_PROVIDER_ID = "registry-stub";
export const STUB_MODEL_ID = "canned";
export const STUB_DEFAULT_MODEL = `${STUB_PROVIDER_ID}/${STUB_MODEL_ID}`;

function assistantMessage(text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-completions",
    provider: STUB_PROVIDER_ID,
    model: STUB_MODEL_ID,
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 1,
  };
}

export interface ScriptedStream {
  plugin: Component;
  enqueue(message: AssistantMessage): void;
}

export function scriptedStream(): ScriptedStream {
  const responses: AssistantMessage[] = [];
  const decorator: StreamDecorator = () =>
    ((_model: unknown) => ({
      async *[Symbol.asyncIterator]() {},
      result: async () => responses.shift() ?? assistantMessage("done"),
    })) as never;
  return {
    enqueue: (message) => {
      responses.push(message);
    },
    plugin: {
      name: "registry-scripted-stream",
      apply(ctx) {
        ctx.on("agent/stream-decorators", (_scope, list) => {
          list.push({ priority: 0, value: decorator });
        });
      },
    },
  };
}

export async function createScriptedHost(): Promise<AgentHost> {
  const host = await createAgentHost();
  host.models.configure({
    providerKeys: { [STUB_PROVIDER_ID]: "sk-registry" },
    customProviders: [
      {
        id: STUB_PROVIDER_ID,
        name: "Registry Stub",
        baseUrl: "http://127.0.0.1:9/v1",
        models: [STUB_MODEL_ID],
        keyless: false,
      },
    ],
  });
  return host;
}

export interface RealProject {
  root: string;
  host: AgentHost;
  handle: OpenProjectHandle;
  stream?: ScriptedStream;
}

export interface OpenRealProjectOptions {
  host?: AgentHost;
  scripted?: boolean;
  plugins?: Component[] | ((builtin: readonly Component[]) => Component[]);
}

export async function openRealProject(options: OpenRealProjectOptions = {}): Promise<RealProject> {
  const host = options.host ?? (options.scripted ? await createScriptedHost() : await createAgentHost());
  const stream = options.scripted ? scriptedStream() : undefined;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-rpc-registry-"));
  const requested = options.plugins;
  const base = (builtin: readonly Component[]): Component[] =>
    Array.isArray(requested) ? requested : requested ? requested(builtin) : [...builtin];
  const handle = await createProject(host.ctx, {
    projectRoot: root,
    projectName: "Registry",
    plugins: (builtin) => (stream ? [...base(builtin), stream.plugin] : base(builtin)),
    ...(options.scripted ? { runConfig: { defaultModel: STUB_DEFAULT_MODEL } } : {}),
  });
  return { root, host, handle, ...(stream ? { stream } : {}) };
}

export async function closeRealProject(project: RealProject): Promise<void> {
  await project.handle.fiber.dispose();
  await project.host.dispose();
  fs.rmSync(project.root, { recursive: true, force: true });
}

export function scriptedReply(project: RealProject, text: string): void {
  if (!project.stream) throw new Error("project was not opened with a scripted stream");
  project.stream.enqueue(assistantMessage(text));
}
