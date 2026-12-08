import { afterEach, describe, expect, it, vi } from "vitest";
import type { Component, Context as Ctx } from "../../cordis.js";
import { ConflictError } from "../../errors.js";
import type { ContextBlock, Prioritized, PreviewTransform, SessionScope } from "../../services/session/events.js";
import { assistantMessage } from "./sessions-helpers.js";
import {
  errors,
  fakeTool,
  openHarness,
  pluginOf,
  sleep,
  tagDecorator,
  toolNames,
  usePlugin,
  warnings,
  type Harness,
} from "./plugins-helpers.js";

describe("session assembly — merge rules", () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    await harness?.close();
    harness = undefined;
  });

  const boot = async (plugins: Component[] = [], profile?: string): Promise<Harness> => {
    harness = await openHarness({ plugins, profile });
    harness.stubs.scripted([assistantMessage("ok")]);
    return harness;
  };

  it("mounts whitelisted tools in whitelist order and leaves non-whitelisted contributions out", async () => {
    const h = await boot([
      pluginOf("tools", (ctx: Ctx) => {
        ctx.on("agent/tools", (_scope, tools) => {
          tools.push(fakeTool("c"), fakeTool("z"), fakeTool("a"), fakeTool("b"));
        });
      }),
    ]);
    const sessionId = await h.sessions().createSession(h.agentId);

    expect(toolNames(h.sessions().getTurnContext(sessionId).tools)).toEqual(["a", "b", "c"]);
  });

  it("silently ignores unknown or removed tool names in profile.tools while mounting known tools", async () => {
    const legacyProfile = "---\nname: Legacy\ntools:\n  - a\n  - append_changelog\n  - b\n---\n\nLegacy prompt.";
    const h = await boot(
      [
        pluginOf("tools", (ctx: Ctx) => {
          ctx.on("agent/tools", (_scope, tools) => {
            tools.push(fakeTool("a"), fakeTool("b"));
          });
        }),
      ],
      legacyProfile,
    );
    const sessionId = await h.sessions().createSession(h.agentId);

    expect(toolNames(h.sessions().getTurnContext(sessionId).tools)).toEqual(["a", "b"]);
  });

  it("appends feature tools after the whitelist, sorted by name, skipping one that collides with a mounted tool", async () => {
    const h = await boot([
      pluginOf("tools", (ctx: Ctx) => {
        ctx.on("agent/tools", (_scope, tools) => {
          tools.push(fakeTool("a"), fakeTool("b"), fakeTool("c"));
        });
        ctx.on("agent/feature-tools", async (_scope, tools) => {
          await sleep(3);
          tools.push(fakeTool("manage_trigger"), fakeTool("a"), fakeTool("manage_agent"));
        });
        ctx.on("agent/feature-tools", (_scope, tools) => {
          tools.push(fakeTool("render_card"));
        });
      }),
    ]);
    const sessionId = await h.sessions().createSession(h.agentId);

    expect(toolNames(h.sessions().getTurnContext(sessionId).tools)).toEqual([
      "a",
      "b",
      "c",
      "manage_agent",
      "manage_trigger",
      "render_card",
    ]);
    expect(warnings(h.entries).some((text) => text.includes('feature tool "a" collides with a mounted tool'))).toBe(true);
  });

  it("fails session creation with ConflictError naming the tool when agent/tools contributes a duplicate", async () => {
    const h = await boot([
      pluginOf("tools-a", (ctx: Ctx) => {
        ctx.on("agent/tools", (_scope, tools) => {
          tools.push(fakeTool("a"));
        });
      }),
      pluginOf("tools-b", (ctx: Ctx) => {
        ctx.on("agent/tools", async (_scope, tools) => {
          await sleep(2);
          tools.push(fakeTool("a"));
        });
      }),
    ]);

    await expect(h.sessions().createSession(h.agentId)).rejects.toBeInstanceOf(ConflictError);
    await expect(h.sessions().createSession(h.agentId)).rejects.toThrow(/Tool "a" is contributed more than once/);
    for (const session of await h.sessions().listSessions(h.agentId)) {
      expect(h.sessions().hasActiveSession(session.id)).toBe(false);
    }
  });

  it("reports the conflict even when the duplicated tool is not whitelisted", async () => {
    const h = await boot([
      pluginOf("tools-a", (ctx: Ctx) => {
        ctx.on("agent/tools", (_scope, tools) => {
          tools.push(fakeTool("dup"));
        });
      }),
      pluginOf("tools-b", (ctx: Ctx) => {
        ctx.on("agent/tools", (_scope, tools) => {
          tools.push(fakeTool("dup"));
        });
      }),
    ]);

    await expect(h.sessions().createSession(h.agentId)).rejects.toThrow(/Tool "dup"/);
  });

  it("fails session creation with ConflictError when two feature tools share a name", async () => {
    const h = await boot([
      pluginOf("features", (ctx: Ctx) => {
        ctx.on("agent/feature-tools", (_scope, tools) => {
          tools.push(fakeTool("extra"));
        });
        ctx.on("agent/feature-tools", async (_scope, tools) => {
          await sleep(2);
          tools.push(fakeTool("extra"), fakeTool("other"));
        });
      }),
    ]);

    await expect(h.sessions().createSession(h.agentId)).rejects.toThrow(/Feature tool "extra"/);
  });

  it("surfaces a conflict introduced by a plugin loaded after a session already assembled", async () => {
    const h = await boot([
      pluginOf("features", (ctx: Ctx) => {
        ctx.on("agent/feature-tools", (_scope, tools) => {
          tools.push(fakeTool("extra"));
        });
      }),
    ]);
    const first = await h.sessions().createSession(h.agentId);
    await usePlugin(
      h,
      pluginOf("late-features", (ctx: Ctx) => {
        ctx.on("agent/feature-tools", (_scope, tools) => {
          tools.push(fakeTool("extra"));
        });
      }),
    );

    await expect(h.sessions().createSession(h.agentId)).rejects.toThrow(/Feature tool "extra"/);
    expect(h.sessions().hasActiveSession(first)).toBe(true);
  });

  it("fails session creation when two attachment processors claim the same type", async () => {
    const h = await boot([
      pluginOf("att-a", (ctx: Ctx) => {
        ctx.on("agent/attachment-processors", (_scope, list) => {
          list.push({ type: "image", preprocess: async () => [] });
        });
      }),
      pluginOf("att-b", (ctx: Ctx) => {
        ctx.on("agent/attachment-processors", (_scope, list) => {
          list.push({ type: "image", preprocess: async () => [] });
        });
      }),
    ]);

    await expect(h.sessions().createSession(h.agentId)).rejects.toThrow(/Attachment processor "image"/);
  });

  it("keeps what failing listeners pushed, warns once per failure, and still creates the session", async () => {
    const h = await boot([
      pluginOf("half-broken", (ctx: Ctx) => {
        ctx.on("agent/tools", (_scope, tools) => {
          tools.push(fakeTool("a"));
          throw new Error("tools listener exploded");
        });
        ctx.on("agent/context-blocks", (_scope, blocks) => {
          blocks.push({ kind: "kept", priority: 100, render: () => "<kept />" });
          throw new Error("blocks listener exploded");
        });
        ctx.on("agent/stream-decorators", async () => {
          throw new Error("decorators listener exploded");
        });
      }),
      pluginOf("healthy", (ctx: Ctx) => {
        ctx.on("agent/tools", (_scope, tools) => {
          tools.push(fakeTool("b"));
        });
      }),
    ]);
    const sessionId = await h.sessions().createSession(h.agentId);
    const context = h.sessions().getTurnContext(sessionId);

    expect(toolNames(context.tools)).toEqual(["a", "b"]);
    expect(context.systemPrompt.endsWith("<kept />")).toBe(true);
    for (const text of ["tools listener exploded", "blocks listener exploded", "decorators listener exploded"]) {
      expect(warnings(h.entries).some((entry) => entry.includes(text) && entry.includes("pushed before the failure"))).toBe(true);
    }
    expect(errors(h.entries)).toEqual([]);
  });

  it("drops a block whose render throws, warns, and keeps the rest of the prompt", async () => {
    const h = await boot([
      pluginOf("broken-block", (ctx: Ctx) => {
        ctx.on("agent/context-blocks", (_scope, blocks) => {
          blocks.push({
            kind: "broken",
            render: () => {
              throw new Error("render boom");
            },
          });
          blocks.push({ kind: "fine", render: () => "<fine />" });
        });
      }),
    ]);
    const sessionId = await h.sessions().createSession(h.agentId);
    const prompt = h.sessions().getTurnContext(sessionId).systemPrompt;

    expect(prompt).toContain("Test agent for assembly.");
    expect(prompt.endsWith("<fine />")).toBe(true);
    expect(warnings(h.entries).some((text) => text.includes("render boom"))).toBe(true);
  });
});

describe("session assembly — order independence", () => {
  interface Contributor {
    readonly id: string;
    readonly blockPriority: number;
    readonly streamPriority: number;
    readonly delays: { readonly tools: number; readonly blocks: number; readonly decorators: number };
  }

  const traces = () => ({ decorators: [] as string[], projectors: [] as string[], previews: [] as string[] });

  const contributor = (spec: Contributor, trace: ReturnType<typeof traces>): Component =>
    pluginOf(`contributor-${spec.id}`, (ctx: Ctx) => {
      ctx.on("agent/tools", async (_scope, tools) => {
        await sleep(spec.delays.tools);
        tools.push(fakeTool(spec.id));
      });
      ctx.on("agent/context-blocks", async (_scope, blocks: ContextBlock[]) => {
        await sleep(spec.delays.blocks);
        blocks.push({ kind: `block-${spec.id}`, priority: spec.blockPriority, render: () => `<${spec.id} />` });
      });
      ctx.on("agent/stream-decorators", async (_scope, list: Prioritized<(base: never) => unknown>[]) => {
        await sleep(spec.delays.decorators);
        list.push({ priority: spec.streamPriority, value: tagDecorator(spec.id, trace.decorators) as never });
      });
      ctx.on("agent/context-projectors", (_scope, list) => {
        list.push({
          priority: spec.streamPriority,
          value: (messages) => {
            trace.projectors.push(spec.id);
            return [...messages];
          },
        });
      });
      ctx.on("agent/preview-transforms", (_scope, list: Prioritized<PreviewTransform>[]) => {
        list.push({
          priority: spec.streamPriority,
          value: (messages) => {
            trace.previews.push(spec.id);
            return [...messages];
          },
        });
      });
    });

  const A: Contributor = { id: "a", blockPriority: 300, streamPriority: 50, delays: { tools: 1, blocks: 7, decorators: 3 } };
  const B: Contributor = { id: "b", blockPriority: 200, streamPriority: 100, delays: { tools: 9, blocks: 2, decorators: 11 } };
  const C: Contributor = { id: "c", blockPriority: 100, streamPriority: 200, delays: { tools: 5, blocks: 12, decorators: 6 } };

  const permutations = (items: Contributor[]): Contributor[][] =>
    items.length <= 1
      ? [items]
      : items.flatMap((item, index) =>
          permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]),
        );

  const snapshot = async (specs: Contributor[]) => {
    const trace = traces();
    const h = await openHarness({ plugins: specs.map((spec) => contributor(spec, trace)) });
    try {
      h.stubs.scripted([assistantMessage("ok")]);
      const sessionId = await h.sessions().createSession(h.agentId);
      const context = h.sessions().getTurnContext(sessionId);
      const before = { decorators: [...trace.decorators], projectors: [...trace.projectors], previews: [...trace.previews] };
      await h.sessions().sendMessage(sessionId, "hi", [], () => {});
      return {
        tools: toolNames(context.tools),
        systemPrompt: context.systemPrompt
          .replaceAll(sessionId, "<session-id>")
          .replace(/agent-slug: .*/, "agent-slug: <agent-slug>"),
        before,
        after: trace,
      };
    } finally {
      await h.close();
    }
  };

  let baseline: Awaited<ReturnType<typeof snapshot>> | undefined;

  const patterns: Record<string, (spec: Contributor) => Contributor> = {
    "as declared": (spec) => spec,
    "delays reversed": (spec) => ({ ...spec, delays: { tools: 13 - spec.delays.tools, blocks: 14 - spec.delays.blocks, decorators: 14 - spec.delays.decorators } }),
    "delays rotated": (spec) => ({ ...spec, delays: { tools: spec.delays.decorators, blocks: spec.delays.tools, decorators: spec.delays.blocks } }),
  };

  for (const [label, reshape] of Object.entries(patterns)) {
    for (const order of permutations([A, B, C])) {
      const names = order.map((spec) => spec.id).join(",");
      it(`yields the same assembly for plugin order ${names} (${label})`, async () => {
        const result = await snapshot(order.map(reshape));
        baseline ??= result;

        expect(result.tools).toEqual(["a", "b", "c"]);
        expect(result.systemPrompt.endsWith("<a />\n\n<b />\n\n<c />")).toBe(true);
        expect(result.before.projectors).toEqual(["a", "b", "c"]);
        expect(result.before.previews).toEqual(["c", "b", "a"]);
        expect(result.after.decorators).toEqual(["c", "b", "a"]);
        expect(result).toEqual(baseline);
      });
    }
  }

  it("wraps stream decorators by ascending priority with the default 100 between explicit bands", async () => {
    const trace = traces();
    const h = await openHarness({
      plugins: [
        pluginOf("web-search-like", (ctx: Ctx) => {
          ctx.on("agent/stream-decorators", async (_scope, list) => {
            await sleep(5);
            list.push({ priority: 50, value: tagDecorator("inner", trace.decorators) });
          });
        }),
        pluginOf("third-party", (ctx: Ctx) => {
          ctx.on("agent/stream-decorators", (_scope, list) => {
            list.push({ value: tagDecorator("default", trace.decorators) });
          });
        }),
        pluginOf("time-perception-like", (ctx: Ctx) => {
          ctx.on("agent/stream-decorators", async (_scope, list) => {
            await sleep(2);
            list.push({ priority: 100, value: tagDecorator("outer", trace.decorators) });
          });
        }),
      ],
    });
    try {
      h.stubs.scripted([assistantMessage("ok")]);
      const sessionId = await h.sessions().createSession(h.agentId);
      await h.sessions().sendMessage(sessionId, "hi", [], () => {});

      expect(trace.decorators).toEqual(["outer", "default", "inner"]);
    } finally {
      await h.close();
    }
  });
});

describe("session assembly — SessionScope", () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    await harness?.close();
    harness = undefined;
  });

  it("toolNames() is empty during agent/tools, then resolves to the sorted pre-whitelist catalog without feature or namespaced tools", async () => {
    const seen: Record<string, readonly string[]> = {};
    const frozen: boolean[] = [];
    harness = await openHarness({
      plugins: [
        pluginOf("catalog", (ctx: Ctx) => {
          ctx.on("agent/tools", (scope, tools) => {
            seen.duringTools = [...scope.toolNames()];
            tools.push(fakeTool("c"), fakeTool("z"), fakeTool("a"));
            seen.afterOwnPush = [...scope.toolNames()];
          });
          ctx.on("agent/tools", (scope, tools) => {
            tools.push(fakeTool("m"));
            seen.fromSecondListener = [...scope.toolNames()];
          });
          ctx.on("agent/feature-tools", (scope, tools) => {
            seen.duringFeature = [...scope.toolNames()];
            tools.push(fakeTool("manage_agent"));
          });
          ctx.on("agent/context-blocks", (scope) => {
            seen.duringBlocks = [...scope.toolNames()];
            frozen.push(Object.isFrozen(scope.toolNames()));
          });
          ctx.on("agent/turn/before", (scope, turn) => {
            turn.tools.replaceNamespace("mcp__", [fakeTool("mcp__srv__tool")]);
            seen.duringTurn = [...scope.toolNames()];
          });
          ctx.on("agent/tool/before", (scope, _call, next) => {
            seen.duringTool = [...scope.toolNames()];
            return next();
          });
        }),
      ],
    });
    harness.stubs.scripted([
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "tc-1", name: "a", arguments: {} }],
        stopReason: "toolUse",
        api: "openai-completions",
        provider: "openai",
        model: "stub",
        timestamp: 1,
      } as never,
      assistantMessage("done"),
    ]);
    const sessionId = await harness.sessions().createSession(harness.agentId);
    await harness.sessions().sendMessage(sessionId, "hi", [], () => {});

    const catalog = ["a", "c", "m", "z"];
    expect(seen.duringTools).toEqual([]);
    expect(seen.afterOwnPush).toEqual([]);
    expect(seen.fromSecondListener).toEqual([]);
    expect(seen.duringFeature).toEqual(catalog);
    expect(seen.duringBlocks).toEqual(catalog);
    expect(seen.duringTurn).toEqual(catalog);
    expect(seen.duringTool).toEqual(catalog);
    expect(frozen).toEqual([true]);
    expect(toolNames(harness.sessions().getTurnContext(sessionId).tools)).toEqual(["a", "c", "manage_agent", "mcp__srv__tool"]);
  });

  it("hands every listener of one assembly the same frozen scope carrying ids, profile and gates", async () => {
    const scopes: SessionScope[] = [];
    harness = await openHarness({
      plugins: [
        pluginOf("scope-probe", (ctx: Ctx) => {
          for (const name of ["agent/tools", "agent/context-blocks", "agent/turn/before", "agent/tool/after", "agent/reload"] as const) {
            ctx.on(name, (scope: SessionScope) => {
              scopes.push(scope);
            });
          }
        }),
      ],
    });
    harness.stubs.scripted([assistantMessage("ok")]);
    const sessionId = await harness.sessions().createSession(harness.agentId);
    await harness.sessions().sendMessage(sessionId, "hi", [], () => {});

    expect(scopes).toHaveLength(3);
    for (const scope of scopes) {
      expect(scope).toBe(scopes[0]);
      expect(Object.isFrozen(scope)).toBe(true);
      expect(scope.agentId).toBe(harness.agentId);
      expect(scope.sessionId).toBe(sessionId);
      expect(scope.profile).toEqual(harness.opened.handle.agents.getProfile(harness.agentId));
      expect(typeof scope.approval.request).toBe("function");
      expect(typeof scope.ask.ask).toBe("function");
    }
  });
});
