import fs from "node:fs";
import path from "node:path";
import { vi, type Mock } from "vitest";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { symbols, type Fiber } from "../../cordis.js";
import type { ModelsService } from "../../services/models/models-service.js";
import { EVENT_SCHEMA_VERSION, type SessionEventType, type SessionEventMap } from "../../services/sessions/events.js";
import type { AgentStore } from "../../store/agent-store.js";
import type { SessionStorePort } from "../../store/session-port.js";
import type { AgentProfile } from "../../types.js";
import type { OpenedProject } from "../helpers.js";

export const TEST_AGENT_PROFILE = `---
name: Test Agent
tools:
  - read_file
---

Test agent for sessions.`;

const CONTEXT_WINDOW = 200_000;

export function unwrap(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  const inner = Reflect.get(value, symbols.original);
  return inner === undefined ? value : unwrap(inner);
}

export function rawService<T extends object>(service: T): T {
  return unwrap(service) as T;
}

export function agentStore(opened: OpenedProject, agentId: string): AgentStore {
  const store = opened.handle.agents.get(agentId);
  if (!store) throw new Error(`no agent store for ${agentId}`);
  return store;
}

export async function createTestAgent(opened: OpenedProject, content: string = TEST_AGENT_PROFILE): Promise<AgentProfile> {
  return opened.handle.agents.create("test-agent", content);
}

export interface SeedEvent {
  type: SessionEventType;
  data: SessionEventMap[SessionEventType];
}

export async function seedEvents(store: SessionStorePort, sessionId: string, events: ReadonlyArray<SeedEvent>): Promise<void> {
  await store.appendEvents(
    sessionId,
    events.map((event, seq) => ({ type: event.type, seq, time: seq + 1, data: event.data }) as never),
    EVENT_SCHEMA_VERSION,
  );
}

export const userEvent = (text: string): SeedEvent => ({
  type: "user/message",
  data: { message: { role: "user", content: [{ type: "text", text }], timestamp: 1 } as never },
});

export const assistantEvent = (text: string, extra: Record<string, unknown> = {}): SeedEvent => ({
  type: "assistant/message",
  data: {
    message: {
      role: "assistant",
      content: [{ type: "text", text }],
      stopReason: "stop",
      timestamp: 2,
      ...extra,
    } as never,
  },
});

export function sessionFibers(opened: OpenedProject): Fiber[] {
  const runtime = [...opened.host.ctx.registry.values()].find((candidate) => candidate.name === "session");
  return runtime ? [...runtime.fibers] : [];
}

export function sessionFiberOf(opened: OpenedProject, sessionId: string): Fiber | undefined {
  return sessionFibers(opened).find((fiber) => fiber.config?.sessionId === sessionId);
}

export function agentDbPath(opened: OpenedProject, agentId: string): string {
  return path.join(opened.root, agentStore(opened, agentId).getRelAgentDir(), "sessions.db");
}

export function exists(opened: OpenedProject, relativePath: string): boolean {
  return fs.existsSync(path.join(opened.root, relativePath));
}

export function assistantMessage(text: string, stopReason: "stop" | "aborted" | "error" = "stop"): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-completions",
    provider: "openai",
    model: "stub",
    usage: {
      input: 10,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 15,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    ...(stopReason === "error" ? { errorMessage: "provider down" } : {}),
    timestamp: Date.now(),
  } as AssistantMessage;
}

interface StreamCall {
  model: { id: string; provider: string };
  messages: unknown[];
  reasoning: string;
}

function recordCall(target: StreamCall[], model: unknown, context: { messages?: unknown[] }, options?: { reasoning?: string }): void {
  const typed = model as { id: string; provider: string };
  target.push({ model: typed, messages: structuredClone(context.messages ?? []), reasoning: options?.reasoning ?? "off" });
}

export interface ScriptedStream {
  fn: StreamFn;
  calls(): StreamCall[];
}

export function scriptedStream(responses: readonly AssistantMessage[]): ScriptedStream {
  const calls: StreamCall[] = [];
  const fn = ((model: unknown, context: { messages?: unknown[] }, options?: { reasoning?: string }) => {
    recordCall(calls, model, context, options);
    const response = responses[Math.min(calls.length - 1, responses.length - 1)];
    return {
      async *[Symbol.asyncIterator]() {},
      result: async () => response,
    };
  }) as unknown as StreamFn;
  return { fn, calls: () => calls };
}

export interface GatedStream {
  fn: StreamFn;
  started(): number;
  calls(): StreamCall[];
}

export function gatedStream(): GatedStream {
  const calls: StreamCall[] = [];
  let started = 0;
  const fn = ((model: unknown, context: { messages?: unknown[] }, options?: { reasoning?: string; signal?: AbortSignal }) => {
    recordCall(calls, model, context, options);
    return {
      async *[Symbol.asyncIterator]() {},
      result: () =>
        new Promise<AssistantMessage>((resolve) => {
          started += 1;
          if (options?.signal?.aborted) {
            resolve(assistantMessage("cut", "aborted"));
            return;
          }
          options?.signal?.addEventListener("abort", () => resolve(assistantMessage("cut", "aborted")));
        }),
    };
  }) as unknown as StreamFn;
  return { fn, started: () => started, calls: () => calls };
}

export interface HangingStream {
  fn: StreamFn;
  started(): number;
  calls(): StreamCall[];
}

export function hangingStream(): HangingStream {
  const calls: StreamCall[] = [];
  let started = 0;
  const fn = ((model: unknown, context: { messages?: unknown[] }, options?: { reasoning?: string }) => {
    recordCall(calls, model, context, options);
    return {
      [Symbol.asyncIterator]: () => {
        started += 1;
        return { next: () => new Promise<IteratorResult<never>>(() => {}) };
      },
      result: () => new Promise<AssistantMessage>(() => {}),
    };
  }) as unknown as StreamFn;
  return { fn, started: () => started, calls: () => calls };
}

export interface RecordingStream {
  fn: StreamFn;
  calls(): Array<{ model: unknown; messages: unknown[]; options: unknown }>;
}

export function recordingStream(responses: readonly AssistantMessage[]): RecordingStream {
  const calls: Array<{ model: unknown; messages: unknown[]; options: unknown }> = [];
  const fn = ((model: unknown, context: { messages?: unknown[] }, options?: unknown) => {
    const response = responses[Math.min(calls.length, responses.length - 1)];
    calls.push({
      model,
      messages: structuredClone(context.messages ?? []),
      options: JSON.parse(JSON.stringify(options ?? null, (_key, value: unknown) => (typeof value === "function" ? undefined : value))),
    });
    return {
      async *[Symbol.asyncIterator]() {},
      result: async () => response,
    };
  }) as unknown as StreamFn;
  return { fn, calls: () => calls };
}

export function toolCallMessage(calls: ReadonlyArray<{ id: string; name: string; arguments?: unknown }>): AssistantMessage {
  return {
    role: "assistant",
    content: calls.map((call) => ({ type: "toolCall", id: call.id, name: call.name, arguments: call.arguments ?? {} })),
    api: "openai-completions",
    provider: "openai",
    model: "stub",
    usage: {
      input: 10,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 15,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "toolUse",
    timestamp: Date.now(),
  } as AssistantMessage;
}

export interface ModelStubs {
  readonly stream: Mock<ModelsService["getChatStreamFn"]>;
  readonly resolve: Mock<(modelId: string) => unknown>;
  scripted(responses: readonly AssistantMessage[]): ScriptedStream;
  gated(): GatedStream;
  hanging(): HangingStream;
  recording(responses: readonly AssistantMessage[]): RecordingStream;
  streamFn(fn: StreamFn): void;
  resolved(): string[];
  unresolve(modelId: string): void;
  restore(): void;
}

export function stubModels(opened: OpenedProject): ModelStubs {
  const models = rawService(opened.host.models) as ModelsService;
  const unresolvable = new Set<string>();
  const resolve = vi.spyOn(models, "resolveModelById").mockImplementation((modelId: string) => {
    if (unresolvable.has(modelId)) throw new Error(`unknown model ${modelId}`);
    const slashIdx = modelId.indexOf("/");
    return (
      slashIdx >= 0
        ? { id: modelId.slice(slashIdx + 1), provider: modelId.slice(0, slashIdx), contextWindow: CONTEXT_WINDOW }
        : { id: modelId, provider: modelId, contextWindow: CONTEXT_WINDOW }
    ) as never;
  });
  let current: StreamFn = scriptedStream([assistantMessage("unused")]).fn;
  const relay = ((model: unknown, context: { messages?: unknown[] }, options?: { reasoning?: string }) =>
    current(model as never, context as never, options as never)) as StreamFn;
  const stream = vi.spyOn(models, "getChatStreamFn").mockReturnValue(relay);
  return {
    stream,
    resolve,
    scripted: (responses) => {
      const scripted = scriptedStream(responses);
      current = scripted.fn;
      return scripted;
    },
    gated: () => {
      const gate = gatedStream();
      current = gate.fn;
      return gate;
    },
    hanging: () => {
      const hanging = hangingStream();
      current = hanging.fn;
      return hanging;
    },
    recording: (responses) => {
      const recording = recordingStream(responses);
      current = recording.fn;
      return recording;
    },
    streamFn: (fn) => {
      current = fn;
    },
    resolved: () => resolve.mock.calls.map(([modelId]) => modelId),
    unresolve: (modelId) => void unresolvable.add(modelId),
    restore: () => {
      resolve.mockRestore();
      stream.mockRestore();
    },
  };
}
