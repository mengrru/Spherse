import { afterEach, describe, expect, it, vi } from "vitest";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { AgentProfile } from "../../../types.js";
import { timePerceptionPlugin } from "../../../plugins/time-perception/index.js";
import { closeProject, openTempProject, type OpenedProject } from "../../helpers.js";
import { assistantMessage } from "../../host/sessions-helpers.js";
import { openHarness, type Harness } from "../../host/plugins-helpers.js";
import { blockKinds, collectBlocks, collectDecorators, collectPreviews, fakeScope } from "../helpers.js";

const PROFILE = (timePerception?: string) => `---
name: Clock
${timePerception ? `timePerception:\n${timePerception}\n` : ""}---

You tell time.`;

const ENABLED = ["  enabled: true", "  epochMs: 0", "  startMs: 0", "  flowRate: 60", "  timeZone: UTC"].join("\n");
const DISABLED = ["  enabled: false", "  epochMs: 0", "  startMs: 0", "  flowRate: 60"].join("\n");
const FROZEN = ["  enabled: true", "  epochMs: 0", "  startMs: 0", "  flowRate: 0"].join("\n");
const BLOCK_TEXT =
  "time-perception: enabled\nDo not output <time> tags in your replies; they are metadata for your awareness only.";

const MESSAGES = [
  { role: "user", content: "hello", timestamp: 100 },
  { role: "assistant", content: "hi", timestamp: 200 },
  { role: "user", content: [{ type: "text", text: "block" }], timestamp: 300 },
];

describe("timePerceptionPlugin contributions", () => {
  let opened: OpenedProject | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    if (opened) await closeProject(opened);
    opened = undefined;
  });

  const boot = async (timePerception?: string): Promise<{ profile: AgentProfile; handle: OpenedProject["handle"] }> => {
    opened = await openTempProject({ existing: true, plugins: [timePerceptionPlugin] });
    const profile = await opened.handle.agents.create("clock", PROFILE(timePerception));
    return { profile, handle: opened.handle };
  };

  const contributions = async (profile: AgentProfile, handle: OpenedProject["handle"]) => {
    const scope = fakeScope(profile);
    return {
      decorators: await collectDecorators(handle, scope),
      previews: await collectPreviews(handle, scope),
      blocks: await collectBlocks(handle, scope),
    };
  };

  it("contributes no decorator, no preview and no block when disabled or absent", async () => {
    for (const config of [undefined, DISABLED, FROZEN]) {
      const { profile, handle } = await boot(config);
      const { decorators, previews, blocks } = await contributions(profile, handle);

      expect(decorators, String(config)).toEqual([]);
      expect(previews, String(config)).toEqual([]);
      expect(blocks, String(config)).toEqual([]);
      await closeProject(opened!);
      opened = undefined;
    }
  });

  it("contributes the decorator and preview at priority 100 and the block at priority 200 when enabled", async () => {
    const { profile, handle } = await boot(ENABLED);
    const { decorators, previews, blocks } = await contributions(profile, handle);

    expect(decorators.map((entry) => entry.priority)).toEqual([100]);
    expect(previews.map((entry) => entry.priority)).toEqual([100]);
    expect(blockKinds(blocks)).toEqual(["time-perception"]);
    expect(blocks[0].priority).toBe(200);
    expect(blocks[0].render()).toBe(BLOCK_TEXT);
  });

  it("decorator injects a <time> prefix into outgoing user messages only", async () => {
    const { profile, handle } = await boot(ENABLED);
    const base = vi.fn((() => undefined) as unknown as StreamFn);
    const { value: wrap } = (await collectDecorators(handle, fakeScope(profile)))[0];

    await wrap(base)({ id: "m", provider: "p", api: "openai-completions" } as never, { messages: MESSAGES } as never, undefined);

    const passed = (base as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][1] as { messages: typeof MESSAGES };
    expect(passed.messages[0].content).toMatch(/^<time>[^<]+<\/time> hello$/);
    expect(passed.messages[1]).toBe(MESSAGES[1]);
    const block = passed.messages[2].content as Array<{ text: string }>;
    expect(block[0].text).toMatch(/^<time>.+<\/time> block$/);
  });

  it("preview transform mirrors the wire decorator output", async () => {
    const { profile, handle } = await boot(ENABLED);
    let captured: { messages: unknown } | undefined;
    const base = vi.fn((_model, context) => {
      captured = context as { messages: unknown };
      return {} as never;
    }) as unknown as StreamFn;
    const decorators = await collectDecorators(handle, fakeScope(profile));
    expect(decorators).toHaveLength(1);
    await decorators[0].value(base)({ id: "m", provider: "p", api: "x" } as never, { messages: MESSAGES } as never, undefined);

    const previews = await collectPreviews(handle, fakeScope(profile));
    expect(previews).toHaveLength(1);
    expect(previews[0].value(MESSAGES as never)).toEqual(captured!.messages);
  });

  it("leaves user messages without a timestamp and non-string content shapes intact", async () => {
    const { profile, handle } = await boot(ENABLED);
    const previews = await collectPreviews(handle, fakeScope(profile));
    const noTimestamp = { role: "user", content: "plain" };
    const imageFirst = { role: "user", content: [{ type: "image", data: "x", mimeType: "image/png" }], timestamp: 100 };

    const out = previews[0].value([noTimestamp, imageFirst] as never) as unknown[];

    expect(out[0]).toBe(noTimestamp);
    expect((out[1] as { content: Array<{ type: string; text?: string }> }).content[0]).toMatchObject({ type: "text" });
    expect((out[1] as { content: Array<{ text?: string }> }).content[0].text).toMatch(/^<time>/);
    expect((out[1] as { content: unknown[] }).content).toHaveLength(2);
  });

  it("never injects a <time> prefix onto <compaction-digest> messages even if timestamp is 0", async () => {
    const { profile, handle } = await boot(ENABLED);
    const previews = await collectPreviews(handle, fakeScope(profile));
    const digest = {
      role: "user",
      content: "<compaction-digest>\nEarlier summary\n</compaction-digest>",
      timestamp: 0,
    };
    const normal = { role: "user", content: "hi", timestamp: 1_760_000_000_000 };

    const out = previews[0].value([digest, normal] as never) as Array<{ content: string }>;

    expect(out[0]).toBe(digest);
    expect(out[0].content).not.toContain("<time>");
    expect(out[0].content).not.toContain("1970");
    expect(out[1].content).toMatch(/^<time>.*<\/time> hi$/);
  });
});

describe("timePerceptionPlugin in an assembled session", () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    await harness?.close();
    harness = undefined;
  });

  it("adds the time-perception block after the built-in prompt bands and prefixes wire and live user messages", async () => {
    harness = await openHarness({ plugins: [timePerceptionPlugin], profile: PROFILE(ENABLED) });
    const h = harness;
    const stream = h.stubs.scripted([assistantMessage("ok")]);
    const sessionId = await h.sessions().createSession(h.agentId);
    const prompt = h.sessions().getTurnContext(sessionId).systemPrompt;

    expect(prompt).toContain(`<session-context>`);
    expect(prompt.indexOf("<session-context>")).toBeLessThan(prompt.indexOf("time-perception: enabled"));

    await h.sessions().sendMessage(sessionId, "what time is it?", [], () => {});

    const wireUser = stream.calls()[0].messages.find((message) => (message as { role?: string }).role === "user") as {
      content: Array<{ text?: string }>;
    };
    expect(wireUser.content[0].text).toMatch(/^<time>.+<\/time> what time is it\?$/);
    const liveUser = [...h.sessions().getTurnContext(sessionId).messages]
      .reverse()
      .find((message) => (message as { role?: string }).role === "user") as { content: Array<{ text?: string }> };
    expect(liveUser.content[0].text).toBe(wireUser.content[0].text);
  });

  it("contributes nothing to a session whose profile has time perception off", async () => {
    harness = await openHarness({ plugins: [timePerceptionPlugin], profile: PROFILE(DISABLED) });
    const h = harness;
    const stream = h.stubs.scripted([assistantMessage("ok")]);
    const sessionId = await h.sessions().createSession(h.agentId);

    await h.sessions().sendMessage(sessionId, "what time is it?", [], () => {});

    expect(h.sessions().getTurnContext(sessionId).systemPrompt).not.toContain("time-perception: enabled");
    const wireUser = stream.calls()[0].messages.find((message) => (message as { role?: string }).role === "user") as {
      content: Array<{ text?: string }>;
    };
    expect(wireUser.content[0].text).toBe("what time is it?");
  });
});
