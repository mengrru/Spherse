import { describe, it, expect } from "vitest";
import type { Message } from "@earendil-works/pi-ai";
import {
  IMAGE_TOKEN_ESTIMATE,
  estimateTokens,
  estimateToolsTokens,
  extractLastUsageTotalTokens,
  readCurrentTokens,
  readCurrentTokensFromEntries,
} from "../../utils/token-estimate.js";
import { wrapDigestContent } from "../../services/sessions/digest.js";

describe("estimateTokens (string mode)", () => {
  it("returns 0 for empty string", () => {
    expect(estimateTokens("")).toBe(0);
  });

  it("estimates pure ASCII text reasonably", () => {
    const text = "hello world";
    const result = estimateTokens(text);
    expect(result).toBe(Math.ceil(11 / 4));
    expect(result).toBe(3);
  });

  it("estimates pure CJK text reasonably", () => {
    const text = "你好世界";
    const result = estimateTokens(text);
    expect(result).toBe(Math.ceil(4 / 1.5));
    expect(result).toBe(3);
  });

  it("estimates mixed CJK + ASCII with weighted sum", () => {
    const cjk = "你好"; // 2 cjk
    const ascii = "ab"; // 2 other
    const expected = Math.ceil(2 / 1.5 + 2 / 4);
    expect(estimateTokens(cjk + ascii)).toBe(expected);
  });

  it("is monotonic: longer text yields larger or equal estimate", () => {
    const short = "abc";
    const long = "abcdefghijklmnopqrstuvwxyz";
    expect(estimateTokens(long)).toBeGreaterThanOrEqual(estimateTokens(short));
  });

  it("is monotonic across CJK additions", () => {
    const a = "你";
    const b = "你好世界你好世界你好世界";
    expect(estimateTokens(b)).toBeGreaterThanOrEqual(estimateTokens(a));
  });
});

describe("estimateTokens (Message[] mode)", () => {
  it("returns 0 for empty array", () => {
    expect(estimateTokens([])).toBe(0);
  });

  it("matches string estimate for user message with string content", () => {
    const text = "hello world";
    const messages: Message[] = [
      { role: "user", content: text, timestamp: 0 },
    ];
    expect(estimateTokens(messages)).toBe(estimateTokens(text));
  });

  it("extracts text from assistant message content array (text block)", () => {
    const text = "assistant reply";
    const messages: Message[] = [
      {
        role: "assistant",
        content: [{ type: "text", text }],
        api: "anthropic",
        provider: "anthropic",
        model: "m",
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: 0,
      },
    ];
    expect(estimateTokens(messages)).toBe(estimateTokens(text));
  });

  it("extracts text from toolResult message content array (text block)", () => {
    const text = "tool result content";
    const messages: Message[] = [
      {
        role: "toolResult",
        toolCallId: "t1",
        toolName: "read",
        content: [{ type: "text", text }],
        isError: false,
        timestamp: 0,
      },
    ];
    expect(estimateTokens(messages)).toBe(estimateTokens(text));
  });

  it("sums tokens across multiple messages", () => {
    const a = "hello world";
    const b = "你好世界";
    const messages: Message[] = [
      { role: "user", content: a, timestamp: 0 },
      { role: "user", content: b, timestamp: 0 },
    ];
    expect(estimateTokens(messages)).toBe(estimateTokens(a + b));
  });

  it("handles thinking blocks", () => {
    const messages: Message[] = [
      {
        role: "assistant",
        content: [{ type: "thinking", thinking: "reasoning here" }],
        api: "anthropic",
        provider: "anthropic",
        model: "m",
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: 0,
      },
    ];
    expect(estimateTokens(messages)).toBe(estimateTokens("reasoning here"));
  });

  it("handles toolCall blocks by including tool name and stringifying arguments", () => {
    const messages: Message[] = [
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "t1",
            name: "read",
            arguments: { path: "/a" },
          },
        ],
        api: "anthropic",
        provider: "anthropic",
        model: "m",
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: 0,
      },
    ];
    expect(estimateTokens(messages)).toBe(estimateTokens("read" + JSON.stringify({ path: "/a" })));
  });

  it("accounts for active image blocks with a fixed token estimate and ignores stripped empty images", () => {
    const messages: Message[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "look" },
          { type: "image", data: "base64", mimeType: "image/png" },
          { type: "image", data: "", mimeType: "image/png" },
        ],
        timestamp: 0,
      },
    ];
    expect(estimateTokens(messages)).toBe(estimateTokens("look") + IMAGE_TOKEN_ESTIMATE);
  });
});

describe("estimateToolsTokens", () => {
  it("returns 0 for empty or undefined tool lists", () => {
    expect(estimateToolsTokens(undefined)).toBe(0);
    expect(estimateToolsTokens([])).toBe(0);
  });

  it("estimates schema tokens and handles non-serializable parameters safely", () => {
    const tools = [
      {
        name: "read_file",
        description: "Read a file from disk",
        parameters: { type: "object", properties: { path: { type: "string" } } },
      },
    ];
    const estimated = estimateToolsTokens(tools);
    expect(estimated).toBeGreaterThan(10);
    expect(estimateToolsTokens(tools)).toBe(estimated);

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(
      estimateToolsTokens([{ name: "bad_tool", description: "desc", parameters: circular }]),
    ).toBeGreaterThan(0);
  });
});

describe("extractLastUsageTotalTokens & readCurrentTokens", () => {
  it("skips error, aborted, and zero-token assistant messages", () => {
    const messages = [
      { role: "user", content: "q1" },
      { role: "assistant", stopReason: "stop", usage: { totalTokens: 5400 } },
      { role: "user", content: "q2" },
      { role: "assistant", stopReason: "error", usage: { totalTokens: 0 } },
      { role: "assistant", stopReason: "aborted", usage: { totalTokens: 120 } },
      { role: "assistant", stopReason: "stop", usage: { totalTokens: 0 } },
    ];
    expect(extractLastUsageTotalTokens(messages)).toBe(5400);
  });

  it("returns null when only failed or zero-token assistant messages exist", () => {
    const messages = [
      { role: "user", content: "q1" },
      { role: "assistant", stopReason: "error", usage: { totalTokens: 0 } },
    ];
    expect(extractLastUsageTotalTokens(messages)).toBeNull();
  });

  it("adds trailing message and image deltas after the last valid usage", () => {
    const messages = [
      { role: "user", content: "q1", timestamp: 1 },
      { role: "assistant", content: [{ type: "text", text: "a1" }], stopReason: "stop", usage: { totalTokens: 5000 }, timestamp: 2 },
      {
        role: "user",
        content: [
          { type: "text", text: "a".repeat(400) },
          { type: "image", data: "abc", mimeType: "image/png" },
        ],
        timestamp: 3,
      },
    ];
    expect(readCurrentTokens(messages, "sys")).toBe(5000 + 100 + IMAGE_TOKEN_ESTIMATE);
  });

  it("includes systemPrompt and tool schemas when falling back to heuristics", () => {
    const messages = [
      { role: "user", content: "hello world", timestamp: 1 },
      { role: "assistant", content: [], stopReason: "error", usage: { totalTokens: 0 }, timestamp: 2 },
    ];
    const tools = [{ name: "read_file", description: "Read file", parameters: { type: "object" } }];
    expect(readCurrentTokens(messages, "system prompt", tools)).toBe(
      estimateTokens("system prompt") + estimateToolsTokens(tools) + estimateTokens("hello world"),
    );
  });

  it("ignores stale pre-compaction usage in readCurrentTokensFromEntries", () => {
    const staleAssistant = {
      role: "assistant",
      content: [{ type: "text", text: "old reply" }],
      stopReason: "stop",
      usage: { totalTokens: 95_000 },
      timestamp: 2,
    };
    const digest = {
      role: "user",
      content: wrapDigestContent("summary"),
      timestamp: 100,
    };
    const nextUser = { role: "user", content: "next question", timestamp: 101 };
    const entries = [
      { seq: 10, message: digest },
      { seq: 8, message: staleAssistant },
      { seq: 11, message: nextUser },
    ];
    const live = [{ role: "system", content: "sys" }, digest, staleAssistant, nextUser];
    const tokens = readCurrentTokensFromEntries(entries, live, "sys");
    expect(tokens).toBeLessThan(1_000);

    const freshAssistant = {
      role: "assistant",
      content: [{ type: "text", text: "fresh" }],
      stopReason: "stop",
      usage: { totalTokens: 12_000 },
      timestamp: 102,
    };
    const entriesAfterFresh = [...entries, { seq: 12, message: freshAssistant }];
    const liveAfterFresh = [...live, freshAssistant];
    expect(readCurrentTokensFromEntries(entriesAfterFresh, liveAfterFresh, "sys")).toBe(12_000);
  });
});
