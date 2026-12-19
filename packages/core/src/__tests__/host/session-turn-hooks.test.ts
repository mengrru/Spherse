import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentTool, StreamFn } from "@earendil-works/pi-agent-core";
import type { Context as Ctx } from "../../cordis.js";
import { estimateTokens, estimateToolsTokens } from "../../utils/token-estimate.js";
import type { TurnEnd, TurnStart } from "../../services/session/events.js";
import { withApproval } from "../../services/session/with-approval.js";
import {
  TEST_AGENT_PROFILE,
  agentStore,
  assistantEvent,
  assistantMessage,
  seedEvents,
  toolCallMessage,
  userEvent,
} from "./sessions-helpers.js";
import { errors, fakeTool, openHarness, pluginOf, texts, toolNames, warnings, type Harness } from "./plugins-helpers.js";

type Plugins = NonNullable<NonNullable<Parameters<typeof openHarness>[0]>["plugins"]>;

const DONE = assistantMessage("done");
const READ_FILE_CALL = toolCallMessage([{ id: "tc-1", name: "read_file", arguments: {} }]);

const toolsPlugin = (execute?: AgentTool["execute"]) =>
  pluginOf("tools", (ctx: Ctx) => {
    ctx.on("agent/tools", (_scope, tools) => {
      tools.push(fakeTool("read_file", execute));
    });
  });

const toolResultOf = async (h: Harness, sessionId: string, toolName = "read_file") =>
  (await h.sessions().getSessionHistory(h.agentId, sessionId)).find(
    (message) =>
      (message as { role?: string; toolName?: string }).role === "toolResult" &&
      (message as { toolName?: string }).toolName === toolName,
  ) as { isError?: boolean; content: unknown; details: unknown };

describe("agent/turn/before", () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    await harness?.close();
    harness = undefined;
  });

  const boot = async (plugins: Plugins = []): Promise<Harness> => {
    harness = await openHarness({ plugins: [toolsPlugin(), ...plugins], profile: TEST_AGENT_PROFILE });
    harness.stubs.scripted([DONE]);
    return harness;
  };

  it("runs awaited listeners before the provider request; TurnStart.tools replaces a namespace wholesale and idempotently", async () => {
    const batches: AgentTool[][] = [[fakeTool("mcp__a"), fakeTool("mcp__b")], [fakeTool("mcp__c")], []];
    const seen: Array<{ namespaces: string[]; current: string[] }> = [];
    const order: string[] = [];
    const h = await boot([
      pluginOf("hooks", (ctx: Ctx) => {
        ctx.on("agent/stream-decorators", (_scope, list) => {
          list.push({
            value: (base: StreamFn) => (...args: Parameters<StreamFn>) => {
              order.push("stream");
              return base(...args);
            },
          });
        });
        ctx.on("agent/turn/before", (_scope, turn: TurnStart) => {
          order.push("turn/before");
          const batch = batches[seen.length];
          turn.tools.replaceNamespace("mcp__", batch);
          turn.tools.replaceNamespace("mcp__", batch);
          seen.push({ namespaces: [...turn.tools.namespaces()], current: toolNames(turn.tools.toolsOf("mcp__")) });
        });
      }),
    ]);
    const stream = h.stubs.scripted([DONE]);
    const sessionId = await h.sessions().createSession(h.agentId);
    const tools = () => toolNames(h.sessions().getTurnContext(sessionId).tools);

    await h.sessions().sendMessage(sessionId, "one", [], () => {});
    expect(tools()).toEqual(["read_file", "mcp__a", "mcp__b"]);
    expect(JSON.stringify(stream.calls()[0].messages)).toContain("mcp__a");

    await h.sessions().sendMessage(sessionId, "two", [], () => {});
    expect(tools()).toEqual(["read_file", "mcp__c"]);

    await h.sessions().sendMessage(sessionId, "three", [], () => {});
    expect(tools()).toEqual(["read_file"]);

    expect(seen).toEqual([
      { namespaces: ["mcp__"], current: ["mcp__a", "mcp__b"] },
      { namespaces: ["mcp__"], current: ["mcp__c"] },
      { namespaces: [], current: [] },
    ]);
    expect(order).toEqual(["turn/before", "stream", "turn/before", "stream", "turn/before", "stream"]);
  });

  it("setContextRegion writes, updates and strips named regions at the end of the leading system message", async () => {
    const writes: Array<Array<[string, string | null]>> = [
      [
        ["mcp", "<mcp-context>servers</mcp-context>"],
        ["alpha", "<alpha />"],
      ],
      [["mcp", null]],
      [
        ["alpha", "  "],
        ["mcp", "<mcp-context>again</mcp-context>"],
      ],
    ];
    let turns = 0;
    const h = await boot([
      pluginOf("regions", (ctx: Ctx) => {
        ctx.on("agent/turn/before", (_scope, turn: TurnStart) => {
          for (const [kind, text] of writes[turns]) {
            turn.setContextRegion(kind, text);
            turn.setContextRegion(kind, text);
          }
          turns += 1;
        });
      }),
    ]);
    const stream = h.stubs.scripted([DONE]);
    const sessionId = await h.sessions().createSession(h.agentId);
    const base = h.sessions().getTurnContext(sessionId).systemPrompt;
    const prompt = () => h.sessions().getTurnContext(sessionId).systemPrompt;
    expect(base).toContain("Test agent for sessions.");

    await h.sessions().sendMessage(sessionId, "one", [], () => {});
    expect(prompt()).toBe(`${base}\n\n<alpha />\n\n<mcp-context>servers</mcp-context>`);
    expect(JSON.stringify(stream.calls()[0].messages[0])).toContain("<mcp-context>servers</mcp-context>");

    await h.sessions().sendMessage(sessionId, "two", [], () => {});
    expect(prompt()).toBe(`${base}\n\n<alpha />`);

    await h.sessions().sendMessage(sessionId, "three", [], () => {});
    expect(prompt()).toBe(`${base}\n\n<mcp-context>again</mcp-context>`);
  });

  it("fails the turn before anything is persisted when a listener throws, after every listener ran", async () => {
    const ran: string[] = [];
    const h = await boot([
      pluginOf("hooks", (ctx: Ctx) => {
        ctx.on("agent/turn/before", () => {
          ran.push("first");
          throw new Error("turn hook boom");
        });
        ctx.on("agent/turn/before", async () => {
          await new Promise((resolve) => setTimeout(resolve, 2));
          ran.push("second");
        });
      }),
    ]);
    const stream = h.stubs.scripted([DONE]);
    const sessionId = await h.sessions().createSession(h.agentId);

    const first = await h.sessions().sendMessage(sessionId, "hi", [], () => {}).then(
      () => "resolved",
      (err: unknown) => err,
    );
    const second = await h.sessions().sendMessage(sessionId, "hi", [], () => {}).then(
      () => "resolved",
      (err: unknown) => err,
    );

    expect(first).toBeInstanceOf(AggregateError);
    expect((first as AggregateError).message).toMatch(/agent\/turn\/before/);
    expect((first as AggregateError).errors.map((err: Error) => err.message)).toEqual(["turn hook boom"]);
    expect(second).toBeInstanceOf(AggregateError);

    expect(ran).toEqual(["first", "second", "first", "second"]);
    expect(stream.calls()).toHaveLength(0);
    expect(await h.sessions().getSessionLastSeq(h.agentId, sessionId)).toBe(-1);
  });

  it("runs before a retried turn too", async () => {
    let starts = 0;
    const h = await boot([
      pluginOf("hooks", (ctx: Ctx) => {
        ctx.on("agent/turn/before", () => {
          starts += 1;
        });
      }),
    ]);
    const store = agentStore(h.opened, h.agentId).sessions;
    const sessionId = await store.createSession();
    await seedEvents(store, sessionId, [userEvent("hi"), assistantEvent("", { stopReason: "error", errorMessage: "boom" })]);
    await h.sessions().restoreSession(h.agentId, sessionId);
    h.stubs.scripted([assistantMessage("recovered")]);

    await h.sessions().retryLastTurn(sessionId, () => {});

    expect(starts).toBe(1);
    expect(await h.sessions().getSessionHistory(h.agentId, sessionId)).toEqual([
      expect.objectContaining({ role: "user" }),
      expect.objectContaining({ role: "assistant", content: [{ type: "text", text: "recovered" }] }),
    ]);
  });
});

describe("agent/turn/after", () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    await harness?.close();
    harness = undefined;
  });

  const boot = async (plugins: Plugins = []): Promise<Harness> => {
    harness = await openHarness({ plugins: [toolsPlugin(), ...plugins], profile: TEST_AGENT_PROFILE });
    return harness;
  };

  const summarizingPlugin = (outcomes: unknown[], extra?: (turn: TurnEnd) => void) =>
    pluginOf("hooks", (ctx: Ctx) => {
      ctx.on("agent/turn/after", async (_scope, turn: TurnEnd) => {
        const outcome = await turn.summarize({ messages: [], maxTokens: 500, instruction: "Summarize now" });
        outcomes.push(outcome);
        extra?.(turn);
      });
    });

  it("hands listeners the log and token usage; summarize() sends through the base stream function, not the decorators", async () => {
    const markers: unknown[] = [];
    const contexts: unknown[] = [];
    const outcomes: unknown[] = [];
    const h = await boot([
      pluginOf("hooks", (ctx: Ctx) => {
        ctx.on("agent/turn/after", async (_scope, turn: TurnEnd) => {
          contexts.push({ ...turn.context });
          outcomes.push(
            await turn.summarize({
              messages: turn.log.events.flatMap((event) => (event.type === "user/message" ? [event.data.message] : [])),
              maxTokens: 500,
              instruction: "Summarize now",
            }),
          );
          turn.log.append("compaction/applied", {
            anchorSeq: 0,
            digestContent: "digest of the question",
            excludedSeqs: [0],
          });
        });
      }),
      pluginOf("decorator", (ctx: Ctx) => {
        ctx.on("agent/stream-decorators", (_scope, list) => {
          list.push({
            priority: 10,
            value: (base: StreamFn) => (model, context, options) => {
              markers.push("decorated");
              return base(model, context, { ...options, marker: "decorated" } as never);
            },
          });
        });
      }),
    ]);
    const stream = h.stubs.recording([assistantMessage("ok"), assistantMessage("the summary")]);
    const sessionId = await h.sessions().createSession(h.agentId);
    const prompt = h.sessions().getTurnContext(sessionId).systemPrompt;

    await h.sessions().sendMessage(sessionId, "hello", [], () => {});

    expect(markers).toEqual(["decorated"]);
    expect(stream.calls()).toHaveLength(2);
    expect(stream.calls()[0].options).toMatchObject({ marker: "decorated" });
    const summary = stream.calls()[1];
    expect(summary.options).not.toHaveProperty("marker");
    expect(summary.options).toMatchObject({ sessionId, maxTokens: 500 });
    expect(summary.model).toMatchObject({ id: "gpt-4o", provider: "openai" });
    expect(summary.messages[0]).toMatchObject({ role: "system", content: prompt });
    expect(summary.messages.at(-1)).toMatchObject({ role: "user", content: "Summarize now" });
    expect(summary.messages.map((message) => (message as { role?: string }).role)).toEqual([
      "system",
      "user",
      "user",
    ]);

    expect(contexts).toEqual([
      {
        currentTokens: 15,
        contextWindow: 200_000,
        systemPromptTokens: estimateTokens(prompt),
        toolSchemaTokens: estimateToolsTokens(h.sessions().getTurnContext(sessionId).tools),
        maxOutputTokens: null,
      },
    ]);
    expect(outcomes).toEqual([{ text: "the summary" }]);
    expect(JSON.stringify(h.sessions().getTurnContext(sessionId).messages[1])).toContain("digest of the question");
    expect((await h.sessions().readSessionEventsAfter(h.agentId, sessionId, -1, 100)).map((event) => event.type)).toEqual([
      "user/message",
      "turn/start",
      "assistant/message",
      "turn/end",
      "compaction/applied",
    ]);
  });

  it.each([
    ["error", "error"],
    ["aborted", "aborted"],
  ] as const)("summarize() returns null when the summary stream ends in %s", async (_label, stopReason) => {
    const outcomes: unknown[] = [];
    const h = await boot([summarizingPlugin(outcomes)]);
    h.stubs.scripted([assistantMessage("ok"), assistantMessage("partial", stopReason)]);
    const sessionId = await h.sessions().createSession(h.agentId);

    await h.sessions().sendMessage(sessionId, "hello", [], () => {});

    expect(outcomes).toEqual([null]);
  });

  it("summarize() returns null and warns when the stream function throws", async () => {
    const outcomes: unknown[] = [];
    const h = await boot([summarizingPlugin(outcomes)]);
    const turnResponse = h.stubs.scripted([assistantMessage("ok")]).fn;
    let calls = 0;
    h.stubs.streamFn(
      ((model, context, options) => {
        calls += 1;
        if (calls === 1) return turnResponse(model as never, context as never, options as never);
        throw new Error("stream exploded");
      }) as StreamFn,
    );
    const sessionId = await h.sessions().createSession(h.agentId);

    await expect(h.sessions().sendMessage(sessionId, "hello", [], () => {})).resolves.toBeUndefined();

    expect(outcomes).toEqual([null]);
    expect(warnings(h.entries).some((text) => text.includes("stream exploded") && text.includes("summary request failed"))).toBe(true);
  });

  it("fails the turn after the facts were persisted when a listener throws, after every listener ran", async () => {
    const ran: string[] = [];
    const h = await boot([
      pluginOf("hooks", (ctx: Ctx) => {
        ctx.on("agent/turn/after", () => {
          ran.push("first");
          throw new Error("after hook boom");
        });
        ctx.on("agent/turn/after", async () => {
          await new Promise((resolve) => setTimeout(resolve, 2));
          ran.push("second");
        });
      }),
    ]);
    h.stubs.scripted([assistantMessage("ok")]);
    const sessionId = await h.sessions().createSession(h.agentId);

    const failure = await h.sessions().sendMessage(sessionId, "hi", [], () => {}).then(
      () => "resolved",
      (err: unknown) => err,
    );

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors.map((err: Error) => err.message)).toEqual(["after hook boom"]);
    expect(ran).toEqual(["first", "second"]);
    expect((await h.sessions().readSessionEventsAfter(h.agentId, sessionId, -1, 100)).map((event) => event.type)).toEqual([
      "user/message",
      "turn/start",
      "assistant/message",
      "turn/end",
    ]);
  });

  const countingAfterHook = (seen: string[]): Plugins => [
    pluginOf("hooks", (ctx: Ctx) => {
      ctx.on("agent/turn/after", (scope, turn: TurnEnd) => {
        seen.push(`${scope.sessionId}:${turn.log.events.at(-1)?.type}`);
      });
    }),
  ];

  it("does not dispatch agent/turn/after when the session is disposed while the turn is in flight", async () => {
    const seen: string[] = [];
    const h = await boot(countingAfterHook(seen));
    const gate = h.stubs.gated();
    const sessionId = await h.sessions().createSession(h.agentId);
    const send = h.sessions().sendMessage(sessionId, "hi", [], () => {});
    await vi.waitFor(() => expect(gate.started()).toBe(1));

    await h.sessions().destroySession(sessionId);
    await expect(send).resolves.toBeUndefined();

    expect(seen).toEqual([]);
    expect((await h.sessions().readSessionEventsAfter(h.agentId, sessionId, -1, 100)).map((event) => event.type)).toEqual([
      "user/message",
      "turn/start",
      "assistant/message",
      "turn/end",
    ]);
  });

  it("does not dispatch agent/turn/after for a retried turn that is aborted by disposing the session", async () => {
    const seen: string[] = [];
    const h = await boot(countingAfterHook(seen));
    const store = agentStore(h.opened, h.agentId).sessions;
    const sessionId = await store.createSession();
    await seedEvents(store, sessionId, [userEvent("hi"), assistantEvent("", { stopReason: "error", errorMessage: "boom" })]);
    await h.sessions().restoreSession(h.agentId, sessionId);
    const gate = h.stubs.gated();
    const retry = h.sessions().retryLastTurn(sessionId, () => {});
    await vi.waitFor(() => expect(gate.started()).toBe(1));

    await h.sessions().destroySession(sessionId);
    await expect(retry).resolves.toBeUndefined();

    expect(seen).toEqual([]);
    expect((await h.sessions().readSessionEventsAfter(h.agentId, sessionId, -1, 100)).map((event) => event.type)).toEqual([
      "user/message",
      "assistant/message",
      "turn/retried",
      "turn/start",
      "assistant/message",
      "turn/end",
    ]);
  });

  it("still dispatches agent/turn/after when the user aborts the turn", async () => {
    const seen: string[] = [];
    const h = await boot(countingAfterHook(seen));
    const gate = h.stubs.gated();
    const sessionId = await h.sessions().createSession(h.agentId);
    const send = h.sessions().sendMessage(sessionId, "hi", [], () => {});
    await vi.waitFor(() => expect(gate.started()).toBe(1));

    h.sessions().abortSession(sessionId);
    await expect(send).resolves.toBeUndefined();

    expect(seen).toEqual([`${sessionId}:turn/end`]);
    expect(await h.sessions().getSessionHistory(h.agentId, sessionId)).toHaveLength(2);
  });
});

describe("agent/tool/before and agent/tool/after", () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    await harness?.close();
    harness = undefined;
  });

  const boot = async (plugins: Plugins, execute?: AgentTool["execute"]) => {
    harness = await openHarness({ plugins: [toolsPlugin(execute), ...plugins], profile: TEST_AGENT_PROFILE });
    harness.stubs.scripted([READ_FILE_CALL, DONE]);
    return { h: harness, sessionId: await harness.sessions().createSession(harness.agentId) };
  };

  it("a veto short-circuits later listeners and pi receives the block instead of executing the tool", async () => {
    const ran: string[] = [];
    const nextResults: unknown[] = [];
    const execute = vi.fn();
    const { h, sessionId } = await boot(
      [
        pluginOf("veto-a", (ctx: Ctx) => {
          ctx.on("agent/tool/before", async (_scope, call, next) => {
            ran.push(`a:${call.toolName}:${JSON.stringify(call.args)}:${call.toolCallId}`);
            const result = await next();
            nextResults.push(result);
            return result;
          });
        }),
        pluginOf("veto-b", (ctx: Ctx) => {
          ctx.on("agent/tool/before", async () => {
            ran.push("b");
            return { block: true as const, reason: "blocked by policy" };
          });
        }),
        pluginOf("veto-c", (ctx: Ctx) => {
          ctx.on("agent/tool/before", (_scope, _call, next) => {
            ran.push("c");
            return next();
          });
        }),
      ],
      execute,
    );

    await h.sessions().sendMessage(sessionId, "hi", [], () => {});

    expect(ran).toEqual(["a:read_file:{}:tc-1", "b"]);
    expect(nextResults).toEqual([{ block: true, reason: "blocked by policy" }]);
    expect(execute).not.toHaveBeenCalled();
    expect(await toolResultOf(h, sessionId)).toMatchObject({ isError: true });
    expect(texts((await toolResultOf(h, sessionId)).content)).toBe("blocked by policy");
  });

  it("runs every listener and executes the tool when nobody vetoes", async () => {
    const ran: string[] = [];
    const execute = vi.fn(async () => ({ content: [{ type: "text" as const, text: "ran read_file" }], details: {} }));
    const { h, sessionId } = await boot(
      [
        pluginOf("pass-a", (ctx: Ctx) => {
          ctx.on("agent/tool/before", async (_scope, _call, next) => {
            await new Promise((resolve) => setTimeout(resolve, 3));
            ran.push("a");
            return next();
          });
        }),
        pluginOf("pass-b", (ctx: Ctx) => {
          ctx.on("agent/tool/before", async (_scope, _call, next) => {
            ran.push("b");
            return next();
          });
        }),
      ],
      execute,
    );

    await h.sessions().sendMessage(sessionId, "hi", [], () => {});

    expect(ran).toEqual(["a", "b"]);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(await toolResultOf(h, sessionId)).toMatchObject({ isError: false });
    expect(texts((await toolResultOf(h, sessionId)).content)).toBe("ran read_file");
  });

  it("fails the tool call, without executing the tool, when a listener throws", async () => {
    const execute = vi.fn();
    const { h, sessionId } = await boot(
      [
        pluginOf("boom", (ctx: Ctx) => {
          ctx.on("agent/tool/before", async () => {
            throw new Error("policy check failed");
          });
        }),
      ],
      execute,
    );

    await h.sessions().sendMessage(sessionId, "hi", [], () => {});

    expect(execute).not.toHaveBeenCalled();
    expect(await toolResultOf(h, sessionId)).toMatchObject({ isError: true });
    expect(texts((await toolResultOf(h, sessionId)).content)).toBe("policy check failed");
  });

  it("observes every executed result on agent/tool/after; failing observers are logged and the tool result is kept", async () => {
    const observed: unknown[] = [];
    const { h, sessionId } = await boot([
      pluginOf("observers", (ctx: Ctx) => {
        ctx.on("agent/tool/after", (_scope, result) => {
          observed.push({
            toolName: result.toolName,
            toolCallId: result.toolCallId,
            isError: result.isError,
            text: texts(result.result.content),
          });
        });
        ctx.on("agent/tool/after", () => {
          throw new Error("observer boom");
        });
        ctx.on("agent/tool/after", async () => {
          throw new Error("async observer boom");
        });
      }),
    ]);

    await expect(h.sessions().sendMessage(sessionId, "hi", [], () => {})).resolves.toBeUndefined();

    expect(observed).toEqual([{ toolName: "read_file", toolCallId: "tc-1", isError: false, text: "ran read_file" }]);
    expect(await toolResultOf(h, sessionId)).toMatchObject({ isError: false });
    await vi.waitFor(() =>
      expect(errors(h.entries).filter((text) => /observer boom/.test(text))).toHaveLength(2),
    );
  });

  it("keeps approvals tool-level: withApproval asks the gate for the rejected result shape, independent of the veto event", async () => {
    const observed: unknown[] = [];
    harness = await openHarness({
      plugins: [
        toolsPlugin(),
        pluginOf("approved-tool", (ctx: Ctx) => {
          ctx.on("agent/feature-tools", (scope, tools) => {
            tools.push(withApproval(fakeTool("approved_tool"), scope.approval));
          });
          ctx.on("agent/tool/before", (_scope, call, next) => {
            observed.push(`veto-seen:${call.toolName}`);
            return next();
          });
          ctx.on("agent/tool/after", (_scope, result) => {
            observed.push(`after:${(result.result.details as { rejected?: boolean }).rejected === true}`);
          });
        }),
      ],
      profile: TEST_AGENT_PROFILE,
    });
    const h = harness;
    h.stubs.scripted([toolCallMessage([{ id: "tc-9", name: "approved_tool", arguments: {} }]), DONE]);
    const sessionId = await h.sessions().createSession(h.agentId);

    await h.sessions().sendMessage(sessionId, "hi", [], (event) => {
      if (event.type === "control_request") {
        void h.sessions().resolveControlRequest(sessionId, event.requestId, { approved: false, reason: "nope" });
      }
    });

    const rejected = await toolResultOf(h, sessionId, "approved_tool");
    expect(texts(rejected.content)).toBe("Execution rejected by user: nope.");
    expect(rejected.details).toEqual({ rejected: true, reason: "nope" });
    expect(observed).toEqual(["veto-seen:approved_tool", "after:true"]);
  });
});

describe("agent/reload", () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    await harness?.close();
    harness = undefined;
  });

  it("is observed with the fresh scope once a pending reload applied, before the turn runs; a failing listener does not break the turn", async () => {
    const seen: string[] = [];
    harness = await openHarness({
      plugins: [
        pluginOf("reload-observer", (ctx: Ctx) => {
          ctx.on("agent/reload", (scope) => {
            seen.push(`reload:${scope.agentId === harness!.agentId}:${scope.profile.systemPrompt}`);
          });
          ctx.on("agent/reload", () => {
            throw new Error("reload observer boom");
          });
          ctx.on("agent/stream-decorators", (_scope, list) => {
            list.push({
              value: (base: StreamFn) => (...args: Parameters<StreamFn>) => {
                seen.push("stream");
                return base(...args);
              },
            });
          });
        }),
      ],
      profile: TEST_AGENT_PROFILE,
    });
    const h = harness;
    h.stubs.scripted([assistantMessage("ok")]);
    const sessionId = await h.sessions().createSession(h.agentId);
    await h.sessions().sendMessage(sessionId, "one", [], () => {});
    expect(seen).toEqual(["stream"]);

    await h.opened.handle.agents.update(h.agentId, TEST_AGENT_PROFILE.replace("Test agent for sessions.", "Reloaded prompt body."));
    await expect(h.sessions().sendMessage(sessionId, "two", [], () => {})).resolves.toBeUndefined();

    expect(seen).toEqual(["stream", "reload:true:Reloaded prompt body.", "stream"]);
    expect(h.sessions().getTurnContext(sessionId).systemPrompt).toContain("Reloaded prompt body.");
    await vi.waitFor(() => expect(errors(h.entries).some((text) => text.includes("reload observer boom"))).toBe(true));
  });

  it("hands session/event and session/closed the fresh scope after a reload", async () => {
    const factScopes: string[] = [];
    const closedScopes: string[] = [];
    harness = await openHarness({ profile: TEST_AGENT_PROFILE });
    const h = harness;
    h.stubs.scripted([assistantMessage("ok")]);
    h.opened.handle.ctx.on("session/event", (scope) => factScopes.push(scope.profile.systemPrompt));
    h.opened.handle.ctx.on("session/closed", (scope) => closedScopes.push(scope.profile.systemPrompt));
    const sessionId = await h.sessions().createSession(h.agentId);
    await h.sessions().sendMessage(sessionId, "one", [], () => {});
    await h.opened.handle.agents.update(h.agentId, TEST_AGENT_PROFILE.replace("Test agent for sessions.", "Reloaded prompt body."));

    await h.sessions().sendMessage(sessionId, "two", [], () => {});
    await h.sessions().destroySession(sessionId);

    expect(factScopes.slice(0, 4)).toEqual(Array.from({ length: 4 }, () => "Test agent for sessions."));
    expect(factScopes.slice(4)).toEqual(Array.from({ length: 4 }, () => "Reloaded prompt body."));
    expect(closedScopes).toEqual(["Reloaded prompt body."]);
  });

  it("is not observed when the reload fails and the previous config is kept", async () => {
    let duplicate = false;
    const seen: string[] = [];
    harness = await openHarness({
      plugins: [
        toolsPlugin(),
        pluginOf("reload-observer", (ctx: Ctx) => {
          ctx.on("agent/reload", () => {
            seen.push("reload");
          });
          ctx.on("agent/tools", (_scope, tools) => {
            if (duplicate) tools.push(fakeTool("read_file"));
          });
        }),
      ],
      profile: TEST_AGENT_PROFILE,
    });
    const h = harness;
    h.stubs.scripted([assistantMessage("ok")]);
    const sessionId = await h.sessions().createSession(h.agentId);
    const before = h.sessions().getTurnContext(sessionId).systemPrompt;
    duplicate = true;
    await h.opened.handle.agents.update(h.agentId, TEST_AGENT_PROFILE.replace("Test agent for sessions.", "Reloaded prompt body."));

    await expect(h.sessions().sendMessage(sessionId, "two", [], () => {})).resolves.toBeUndefined();

    expect(seen).toEqual([]);
    expect(h.sessions().getTurnContext(sessionId).systemPrompt).toBe(before);
    expect(warnings(h.entries).some((text) => text.includes("agent config reload failed"))).toBe(true);
  });
});
