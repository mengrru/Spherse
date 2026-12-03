import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContextBlock } from "../../../services/session/events.js";
import { llmAccessPolicy } from "../../../services/access/access-policy.js";
import type { AccessService } from "../../../services/access/access-service.js";
import type { ProjectService } from "../../../services/project/project-service.js";
import type { AgentProfile } from "../../../types.js";
import { NodeFsPort } from "../../../node/node-fs-port.js";
import { cleanupDir, writeFile } from "../../helpers.js";
import {
  buildAgentProfile,
  buildPreloadedContext,
  buildProjectInstructions,
  buildSessionContext,
  buildSystemPrompt,
  orderBlocks,
  serializeBlocks,
} from "../../../services/session/prompt-blocks.js";
import { DEFAULT_CONTRIBUTION_PRIORITY } from "../../../services/session/assembly.js";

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

describe("orderBlocks", () => {
  const block = (kind: string, text: string, priority?: number): ContextBlock => ({
    kind,
    ...(priority !== undefined ? { priority } : {}),
    render: () => text,
  });
  const layout = (blocks: ReadonlyArray<ContextBlock | null>) => orderBlocks(blocks, 100).map((b) => b.text);

  it("sorts by priority descending, then kind ascending, then rendered text ascending", () => {
    const blocks = [
      block("zeta", "Z", 300),
      block("alpha", "A", 300),
      block("beta", "B2", 300),
      block("beta", "B1", 300),
      block("low", "L", 50),
      block("top", "T", 1000),
      block("plain", "P"),
    ];

    expect(layout(blocks)).toEqual(["T", "A", "B1", "B2", "Z", "P", "L"]);
  });

  it("is independent of contribution order", () => {
    const blocks = [
      block("low", "L", 50),
      block("beta", "B1", 300),
      block("plain", "P"),
      block("alpha", "A", 300),
      block("top", "T", 1000),
      block("beta", "B2", 300),
    ];
    const first = layout(blocks);
    const second = layout([...blocks].reverse());
    const third = layout([blocks[3], blocks[0], blocks[5], blocks[2], blocks[1], blocks[4]]);

    expect(second).toEqual(first);
    expect(third).toEqual(first);
  });

  it("applies the default priority when a block declares none", () => {
    expect(layout([block("explicit", "E", DEFAULT_CONTRIBUTION_PRIORITY), block("implicit", "I")])).toEqual(["E", "I"]);
    expect(orderBlocks([block("implicit", "I")], 100)[0].priority).toBe(DEFAULT_CONTRIBUTION_PRIORITY);
  });

  it("drops blocks that render to whitespace and reports a failing render instead of throwing", () => {
    const failures: string[] = [];
    const out = orderBlocks(
      [
        block("blank", " \n "),
        { kind: "broken", render: () => { throw new Error("render boom"); } },
        block("ok", "OK"),
      ],
      100,
      (err, block) => failures.push(`${block.kind}:${(err as Error).message}`),
    );

    expect(out.map((b) => b.text)).toEqual(["OK"]);
    expect(failures).toEqual(["broken:render boom"]);
  });
});

describe("buildSystemPrompt", () => {
  let projectRoot: string;
  const profile: AgentProfile = {
    id: "agent-1",
    name: "Prompt Agent",
    slug: "prompt-agent",
    systemPrompt: "You are a prompt probe.",
    tools: ["read_file"],
    filePath: ".spherse/agents/prompt-agent/profile.md",
  };

  beforeEach(async () => {
    projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wb-prompt-blocks-"));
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

  const build = (input: ReturnType<typeof services>, blocks: ReadonlyArray<ContextBlock | null> = []) =>
    buildSystemPrompt({
      profile: input.profile,
      sessionId: "s-1",
      blocks,
      project: input.project,
      access: input.access,
      defaultPriority: DEFAULT_CONTRIBUTION_PRIORITY,
    });

  it("builds the prompt from project instructions, profile, session context and preloaded context", async () => {
    const systemPrompt = await build(services(["world/magic.md"]));

    expect(systemPrompt).toBe(
      [
        "<project-instructions>\n# Custom Project\n\nCustom instructions here.\n</project-instructions>",
        "<agent-profile>\nYou are a prompt probe.\n</agent-profile>",
        "<session-context>\nagent-name: Prompt Agent\nagent-slug: prompt-agent\nsession-id: s-1\n</session-context>",
        '<preloaded-context>\n<context-file path="world/magic.md">\nMagic system content\n</context-file>\n</preloaded-context>',
      ].join("\n\n"),
    );
  });

  it("omits empty blocks and skips context files denied by the agent policy", async () => {
    const input = services(["world/magic.md", "secrets/key.md"], ["secrets"]);
    const systemPrompt = await buildSystemPrompt({
      ...input,
      profile: { ...input.profile, systemPrompt: "  " },
      sessionId: "s-2",
      blocks: [],
      project: input.project,
      access: input.access,
      defaultPriority: DEFAULT_CONTRIBUTION_PRIORITY,
    });

    expect(systemPrompt).toBe(
      [
        "<project-instructions>\n# Custom Project\n\nCustom instructions here.\n</project-instructions>",
        "<session-context>\nagent-name: Prompt Agent\nagent-slug: prompt-agent\nsession-id: s-2\n</session-context>",
        '<preloaded-context>\n<context-file path="world/magic.md">\nMagic system content\n</context-file>\n</preloaded-context>',
      ].join("\n\n"),
    );
  });

  it("places third-party blocks after the built-in bands and orders them among themselves", async () => {
    const systemPrompt = await build(services(), [
      { kind: "memory", priority: 100, render: () => "<memory />" },
      { kind: "zeta", priority: 100, render: () => "<zeta />" },
      { kind: "skill", priority: 300, render: () => "<skill-catalog />" },
    ]);

    expect(systemPrompt.indexOf("</session-context>")).toBeLessThan(systemPrompt.indexOf("<skill-catalog />"));
    expect(systemPrompt.indexOf("<skill-catalog />")).toBeLessThan(systemPrompt.indexOf("<memory />"));
    expect(systemPrompt.indexOf("<memory />")).toBeLessThan(systemPrompt.indexOf("<zeta />"));
  });

  it("lets a block outrank the built-in bands only with an explicit higher priority", async () => {
    const systemPrompt = await build(services(), [{ kind: "preamble", priority: 1001, render: () => "<preamble />" }]);

    expect(systemPrompt.startsWith("<preamble />\n\n<project-instructions>")).toBe(true);
  });

  it("passes the failure of a contributed block renderer to onRenderError and keeps the prompt usable", async () => {
    const onRenderError = vi.fn();
    const systemPrompt = await buildSystemPrompt({
      ...services(),
      sessionId: "s-3",
      blocks: [{ kind: "broken", render: () => { throw new Error("render boom"); } }],
      defaultPriority: DEFAULT_CONTRIBUTION_PRIORITY,
      onRenderError,
    });

    expect(systemPrompt).toContain("You are a prompt probe.");
    expect(onRenderError).toHaveBeenCalledTimes(1);
    expect(onRenderError.mock.calls[0][1]).toMatchObject({ kind: "broken" });
  });
});
