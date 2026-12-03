import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
  buildAgentProfile,
  buildAgentPrompt,
  buildPreloadedContext,
  buildProjectInstructions,
  buildSessionContext,
  constructAgent,
  serializeBlocks,
} from "../../bridge/agent-construction.js";
import { EMPTY_CONTRIBUTIONS, selectTools } from "../../services/session/contributions.js";
import { llmAccessPolicy } from "../../services/access/access-policy.js";
import type { AccessService } from "../../services/access/access-service.js";
import type { ProjectService } from "../../services/project/project-service.js";
import type { ModelsService } from "../../services/models/models-service.js";
import type { AgentProfile } from "../../types.js";
import { NodeFsPort } from "../../node/node-fs-port.js";
import { cleanupDir, writeFile } from "../helpers.js";

describe("serializeBlocks", () => {
  describe("individual blocks", () => {
    it("serializes project-instructions", () => {
      const out = serializeBlocks([buildProjectInstructions("do good")]);
      expect(out).toBe("<project-instructions>\ndo good\n</project-instructions>");
    });

    it("returns null block for empty project instructions", () => {
      expect(buildProjectInstructions("   ")).toBeNull();
    });

    it("serializes agent-profile", () => {
      const out = serializeBlocks([buildAgentProfile("You are a test")]);
      expect(out).toBe("<agent-profile>\nYou are a test\n</agent-profile>");
    });

    it("returns null block for empty agent profile", () => {
      expect(buildAgentProfile("")).toBeNull();
    });

    it("serializes session-context with name, slug and session id", () => {
      const out = serializeBlocks([
        buildSessionContext({ name: "Helper", slug: "helper", sessionId: "s1" }),
      ]);
      expect(out).toBe(
        "<session-context>\nagent-name: Helper\nagent-slug: helper\nsession-id: s1\n</session-context>",
      );
    });

    it("includes alias when present; time perception is not part of session-context", () => {
      const out = serializeBlocks([
        buildSessionContext({
          name: "Helper",
          alias: "小明",
          slug: "helper",
          sessionId: "s1",
        }),
      ]);
      expect(out).toContain("agent-alias: 小明");
      expect(out).not.toContain("time-perception");
    });

    it("serializes preloaded-context files", () => {
      const out = serializeBlocks([
        buildPreloadedContext([
          { path: "docs/guide.md", content: "# Guide" },
          { path: "notes.txt", content: "plain" },
        ]),
      ]);
      expect(out).toContain('<context-file path="docs/guide.md">\n# Guide\n</context-file>');
      expect(out).toContain('<context-file path="notes.txt">\nplain\n</context-file>');
    });

    it("escapes attribute-breaking characters in context file paths", () => {
      const out = serializeBlocks([buildPreloadedContext([{ path: 'a"b<c>.md', content: "x" }])]);
      expect(out).toContain('<context-file path="a&quot;b&lt;c&gt;.md">');
    });

    it("returns null block for no files", () => {
      expect(buildPreloadedContext([])).toBeNull();
    });

    it("returns empty string when no block renders", () => {
      expect(serializeBlocks([null, null])).toBe("");
    });

    it("drops blocks that render to whitespace only", () => {
      const blank = { kind: "blank", render: () => "  \n " };
      expect(serializeBlocks([blank, buildAgentProfile("PROFILE")])).toBe("<agent-profile>\nPROFILE\n</agent-profile>");
    });
  });

  it("combines all blocks with blank lines between sections", () => {
    const out = serializeBlocks([
      buildProjectInstructions("AGENTS"),
      buildAgentProfile("PROFILE"),
      buildSessionContext({ name: "N", slug: "n", sessionId: "s" }),
      buildPreloadedContext([{ path: "f.md", content: "x" }]),
    ]);
    const sections = out.split("\n\n");
    expect(sections).toHaveLength(4);
    expect(out).toContain("<project-instructions>\nAGENTS\n</project-instructions>");
    expect(out).toContain("<agent-profile>\nPROFILE\n</agent-profile>");
    expect(out).toContain("<session-context>");
    expect(out).toContain("<preloaded-context>");
  });
});

describe("selectTools", () => {
  const tool = (name: string) => ({ name, label: name }) as never;

  it("keeps only whitelisted tools and orders them like the whitelist", () => {
    const selected = selectTools([tool("b"), tool("a"), tool("c")], ["c", "missing", "a"]);
    expect(selected.map((t) => t.name)).toEqual(["c", "a"]);
  });

  it("returns an empty list when nothing is contributed", () => {
    expect(selectTools([], ["read_file"])).toEqual([]);
  });
});

describe("buildAgentPrompt / constructAgent", () => {
  let projectRoot: string;
  const profile: AgentProfile = {
    id: "agent-1",
    name: "Prompt Agent",
    slug: "prompt-agent",
    systemPrompt: "You are a prompt probe.",
    tools: ["read_file"],
    filePath: ".spherse/agents/prompt-agent/profile.md",
  };
  const modelsOf = () => {
    const getChatStreamFn = vi.fn(() => vi.fn());
    const resolveModelById = vi.fn((modelId: string) => ({ id: modelId, provider: "p", contextWindow: 1000 }));
    return { models: { getChatStreamFn, resolveModelById } as unknown as ModelsService, getChatStreamFn };
  };

  beforeEach(async () => {
    projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wb-agent-construction-"));
    await fs.promises.writeFile(path.join(projectRoot, "AGENTS.md"), "# Custom Project\n\nCustom instructions here.");
    await writeFile(projectRoot, "world/magic.md", "Magic system content");
    await writeFile(projectRoot, "secrets/key.md", "secret context");
  });

  afterEach(async () => {
    await cleanupDir(projectRoot);
  });

  const services = (context?: string[], deniedPaths: string[] = []) => {
    const project = {
      rootPath: projectRoot,
      fsPort: new NodeFsPort(projectRoot),
      readIndex: async () => fs.readFileSync(path.join(projectRoot, "AGENTS.md"), "utf-8"),
    } as unknown as ProjectService;
    const access = { forAgent: () => llmAccessPolicy(projectRoot, deniedPaths) } as unknown as AccessService;
    return { project, access, profile: context ? { ...profile, context } : profile };
  };

  it("builds the prompt from project instructions, profile, session context and preloaded context", async () => {
    const input = services(["world/magic.md"]);

    const { systemPrompt, tools } = await buildAgentPrompt({
      ...input,
      sessionId: "s-1",
      contributions: EMPTY_CONTRIBUTIONS,
    });

    expect(systemPrompt).toBe(
      [
        "<project-instructions>\n# Custom Project\n\nCustom instructions here.\n</project-instructions>",
        "<agent-profile>\nYou are a prompt probe.\n</agent-profile>",
        "<session-context>\nagent-name: Prompt Agent\nagent-slug: prompt-agent\nsession-id: s-1\n</session-context>",
        '<preloaded-context>\n<context-file path="world/magic.md">\nMagic system content\n</context-file>\n</preloaded-context>',
      ].join("\n\n"),
    );
    expect(tools).toEqual([]);
  });

  it("omits empty blocks and skips context files denied by the agent policy", async () => {
    const input = services(["world/magic.md", "secrets/key.md"], ["secrets"]);

    const { systemPrompt } = await buildAgentPrompt({
      ...input,
      profile: { ...input.profile, systemPrompt: "  " },
      sessionId: "s-2",
      contributions: EMPTY_CONTRIBUTIONS,
    });

    expect(systemPrompt).toBe(
      [
        "<project-instructions>\n# Custom Project\n\nCustom instructions here.\n</project-instructions>",
        "<session-context>\nagent-name: Prompt Agent\nagent-slug: prompt-agent\nsession-id: s-2\n</session-context>",
        '<preloaded-context>\n<context-file path="world/magic.md">\nMagic system content\n</context-file>\n</preloaded-context>',
      ].join("\n\n"),
    );
  });

  it("appends contributed blocks after the built-in ones and filters tools through the profile whitelist", async () => {
    const input = services();
    const read_file = { name: "read_file", label: "read" } as never;
    const write_file = { name: "write_file", label: "write" } as never;
    const feature = { name: "manage_agent", label: "manage" } as never;

    const { systemPrompt, tools } = await buildAgentPrompt({
      ...input,
      sessionId: "s-3",
      contributions: {
        ...EMPTY_CONTRIBUTIONS,
        tools: [write_file, read_file],
        featureTools: [feature],
        blocks: [{ kind: "skill-catalog", render: () => "<skill-catalog />" }],
      },
    });

    expect(systemPrompt.endsWith("<skill-catalog />")).toBe(true);
    expect(systemPrompt.indexOf("</session-context>")).toBeLessThan(systemPrompt.indexOf("<skill-catalog />"));
    expect(systemPrompt).not.toContain("write_file");
    expect(tools.map((t) => t.name)).toEqual(["read_file", "manage_agent"]);
  });

  it("constructs an Agent whose initial state carries the prompt, tools, model and thinking level", async () => {
    const input = services();
    const stubs = modelsOf();

    const agent = await constructAgent({
      ...input,
      sessionId: "s-4",
      contributions: EMPTY_CONTRIBUTIONS,
      models: stubs.models,
      runConfig: { current: () => ({ defaultModel: "m-1", thinkingLevel: "low", sampling: { temperature: 0.2 } }) },
      logger: { warn: vi.fn() } as never,
    });

    expect(stubs.getChatStreamFn).toHaveBeenCalledWith({ temperature: 0.2 });
    expect(agent.sessionId).toBe("s-4");
    expect(agent.state.systemPrompt).toContain("You are a prompt probe.");
    expect(agent.state.model.id).toBe("m-1");
    expect(agent.state.thinkingLevel).toBe("low");
    expect(agent.state.tools).toEqual([]);
    expect(agent.transformContext).toBeUndefined();
  });

  it("leaves the model unset for the caller to configure when none resolves and warns once", async () => {
    const input = services();
    const warn = vi.fn();
    const resolveModelById = vi.fn(() => {
      throw new Error("unknown model");
    });

    const agent = await constructAgent({
      ...input,
      sessionId: "s-5",
      contributions: EMPTY_CONTRIBUTIONS,
      models: { getChatStreamFn: vi.fn(), resolveModelById } as never,
      runConfig: { current: () => ({ defaultModel: "p/missing", thinkingLevel: "high" }) },
      logger: { warn } as never,
    });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(agent.state.thinkingLevel).toBe("high");
    expect(agent.state.model.id).toBe("unknown");
  });

  it("prefers the profile model and thinking level over the run config", async () => {
    const input = services();
    const stubs = modelsOf();

    const agent = await constructAgent({
      ...input,
      profile: { ...input.profile, model: "p/agent-own", thinkingLevel: "off" },
      sessionId: "s-6",
      contributions: EMPTY_CONTRIBUTIONS,
      models: stubs.models,
      runConfig: { current: () => ({ defaultModel: "p/global", thinkingLevel: "high" }) },
      logger: { warn: vi.fn() } as never,
    });

    expect(agent.state.model.id).toBe("p/agent-own");
    expect(agent.state.thinkingLevel).toBe("off");
  });

  it("convertToLlm applies context projectors in order and then keeps only LLM roles", async () => {
    const input = services();
    const seen: string[] = [];
    const agent = await constructAgent({
      ...input,
      sessionId: "s-7",
      contributions: {
        ...EMPTY_CONTRIBUTIONS,
        contextProjectors: [
          (messages) => {
            seen.push(`first:${messages.length}`);
            return [...messages, { role: "user", content: "injected", timestamp: 0 }];
          },
          (messages) => {
            seen.push(`second:${messages.length}`);
            return messages.map((m) => (m.role === "user" ? { ...m, content: "projected" } : m));
          },
        ],
      },
      models: modelsOf().models,
      runConfig: { current: () => ({}) },
      logger: { warn: vi.fn() } as never,
    });

    const out = await agent.convertToLlm([
      { role: "system", content: "p", timestamp: 0 },
      { role: "user", content: "q", timestamp: 1 },
      { role: "toolResult", toolCallId: "t", toolName: "n", content: [], timestamp: 2 },
      { role: "notification", content: "ui-only", timestamp: 3 },
    ] as AgentMessage[]);

    expect(seen).toEqual(["first:4", "second:5"]);
    expect(out).toEqual([
      { role: "system", content: "p", timestamp: 0 },
      { role: "user", content: "projected", timestamp: 1 },
      { role: "toolResult", toolCallId: "t", toolName: "n", content: [], timestamp: 2 },
      { role: "user", content: "projected", timestamp: 0 },
    ]);
  });

  it("does not resolve a model when neither the profile nor the run config names one", async () => {
    const resolveModelById = vi.fn();

    await constructAgent({
      ...services(),
      sessionId: "s-8",
      contributions: EMPTY_CONTRIBUTIONS,
      models: { getChatStreamFn: vi.fn(), resolveModelById } as never,
      runConfig: { current: () => ({}) },
      logger: { warn: vi.fn() } as never,
    });

    expect(resolveModelById).not.toHaveBeenCalled();
  });
});
