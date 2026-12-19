import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { NodeFsPort } from "../../../node/node-fs-port.js";
import {
  DEFAULT_MAX_TOOL_OUTPUT_CHARS,
  guardToolResult,
  truncateToolOutputText,
} from "../../../services/session/tool-output-guard.js";
import {
  TOOL_OUTPUTS_DIR,
  cleanupSessionToolOutputs,
  pruneStaleToolOutputs,
  sanitizeSessionDirSegment,
} from "../../../store/tool-output-store.js";
import { createReadFileTool } from "../../../plugins/fs/tools/read-file.js";
import { llmAccessPolicy } from "../../../services/access/access-policy.js";
import { cleanupDir, createTempProject } from "../../helpers.js";

describe("truncateToolOutputText", () => {
  it("passes through text within maxChars unchanged", () => {
    const input = "line 1\nline 2\nline 3";
    const result = truncateToolOutputText(input, 100);
    expect(result.truncated).toBe(false);
    expect(result.text).toBe(input);
    expect(result.totalLines).toBe(3);
  });

  it("keeps head (30%) and tail (70%) on line boundaries and preserves tail errors", () => {
    const lines: string[] = ["HEADER: build started"];
    for (let i = 1; i <= 500; i++) {
      lines.push(`log line ${i}: ${"x".repeat(80)}`);
    }
    lines.push("FATAL ERROR: assertion failed at src/app.ts:42");
    const input = lines.join("\n");

    const result = truncateToolOutputText(input, 4_000, {
      spillPath: ".spherse/tmp/tool-outputs/s1/tc1.txt",
    });

    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(4_000);
    expect(result.text).toContain("HEADER: build started");
    expect(result.text).toContain("FATAL ERROR: assertion failed at src/app.ts:42");
    expect(result.text).toContain(".spherse/tmp/tool-outputs/s1/tc1.txt");
    expect(result.text).toContain("read_file");
    expect(result.tailLines).toBeGreaterThan(result.headLines);
  });

  it("strictly enforces maxChars even for tiny budgets and does not split UTF-16 surrogates", () => {
    const emoji = "😀".repeat(200);
    for (const maxChars of [10, 25, 80, 150, 300]) {
      const result = truncateToolOutputText(emoji, maxChars, {
        spillPath: ".spherse/tmp/tool-outputs/s1/very-long-file-name.txt",
      });
      expect(result.truncated).toBe(true);
      expect(result.text.length).toBeLessThanOrEqual(maxChars);
      for (let i = 0; i < result.text.length; i++) {
        const code = result.text.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = result.text.charCodeAt(i + 1);
          expect(next).toBeGreaterThanOrEqual(0xdc00);
          expect(next).toBeLessThanOrEqual(0xdfff);
          i += 1;
        } else {
          expect(code < 0xdc00 || code > 0xdfff).toBe(true);
        }
      }
    }
  });
});

describe("guardToolResult and temp output lifecycle", () => {
  let projectRoot: string;
  let fsPort: NodeFsPort;

  beforeEach(async () => {
    projectRoot = await createTempProject();
    fsPort = new NodeFsPort(projectRoot);
  });

  afterEach(async () => {
    await cleanupDir(projectRoot);
  });

  it("returns undefined when total text is within budget", async () => {
    const result: AgentToolResult<unknown> = {
      content: [{ type: "text", text: "short output" }],
      details: { ok: true },
    };
    const override = await guardToolResult({
      toolName: "run_command",
      toolCallId: "tc-1",
      result,
      sessionId: "sess-1",
      projectRoot,
      fsPort,
    });
    expect(override).toBeUndefined();
  });

  it("spills oversized ephemeral tool output to .spherse/tmp/tool-outputs and lets read_file paginate it", async () => {
    const lines = Array.from({ length: 1000 }, (_, i) => `row-${i + 1}: ${"v".repeat(40)}`);
    const fullOutput = lines.join("\n");
    expect(fullOutput.length).toBeGreaterThan(DEFAULT_MAX_TOOL_OUTPUT_CHARS);

    const override = await guardToolResult({
      toolName: "mcp__logs__query",
      toolCallId: "call_abc123",
      result: {
        content: [
          { type: "text", text: fullOutput },
          { type: "image", data: "imgdata", mimeType: "image/png" },
        ],
        details: { server: "logs" },
      },
      sessionId: "sess_1",
      projectRoot,
      fsPort,
      maxChars: 2_000,
    });

    expect(override).toBeDefined();
    expect(override?.details).toBeUndefined();
    expect(override?.content).toHaveLength(2);
    expect(override?.content?.[1]).toEqual({ type: "image", data: "imgdata", mimeType: "image/png" });

    const text = (override?.content?.[0] as { type: "text"; text: string }).text;
    expect(text.length).toBeLessThanOrEqual(2_000);
    expect(text).toContain("row-1:");
    expect(text).toContain("row-1000:");

    const expectedRel = `${TOOL_OUTPUTS_DIR}/sess_1/call_abc123.txt`;
    expect(text).toContain(expectedRel);

    const readTool = createReadFileTool({
      projectRoot,
      fsPort,
      policy: llmAccessPolicy(projectRoot, []),
    });
    const page = await readTool.execute("r1", { path: expectedRel, offset: 500, limit: 3 }, undefined);
    const pageText = (page.content[0] as { text: string }).text;
    expect(pageText).toContain("row-500:");
    expect(pageText).toContain("row-502:");
    expect(pageText).not.toContain("row-503:");
  });

  it("does not spill read_file outputs to a duplicate temp file", async () => {
    const override = await guardToolResult({
      toolName: "read_file",
      toolCallId: "tc-read",
      result: {
        content: [{ type: "text", text: "z".repeat(5_000) }],
        details: { path: "big.txt" },
      },
      sessionId: "sess-read",
      projectRoot,
      fsPort,
      maxChars: 1_000,
    });

    expect(override).toBeDefined();
    const text = (override?.content?.[0] as { type: "text"; text: string }).text;
    expect(text.length).toBeLessThanOrEqual(1_000);
    expect(text).not.toContain(TOOL_OUTPUTS_DIR);
    expect(await fsPort.stat(TOOL_OUTPUTS_DIR)).toBeNull();
  });

  it("degrades gracefully to inline head+tail truncation when spilling fails", async () => {
    const failingFs = {
      ...fsPort,
      mkdirp: vi.fn().mockRejectedValue(new Error("disk full")),
      writeFile: vi.fn(),
    } as unknown as NodeFsPort;
    const warn = vi.fn();

    const override = await guardToolResult({
      toolName: "run_command",
      toolCallId: "tc-fail",
      result: {
        content: [{ type: "text", text: "a\n".repeat(2_000) + "TAIL_MARKER" }],
        details: {},
      },
      sessionId: "sess-1",
      projectRoot,
      fsPort: failingFs,
      maxChars: 1_000,
      log: { warn },
    });

    expect(override).toBeDefined();
    const text = (override?.content?.[0] as { type: "text"; text: string }).text;
    expect(text.length).toBeLessThanOrEqual(1_000);
    expect(text).toContain("TAIL_MARKER");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("sanitizes unsafe sessionId/toolCallId segments and cleans up session outputs", async () => {
    const evilSession = "../../escape/session";
    const safeDir = sanitizeSessionDirSegment(evilSession);
    expect(safeDir).not.toContain("..");
    expect(safeDir).not.toContain("/");

    const override = await guardToolResult({
      toolName: "run_command",
      toolCallId: "../bad/id",
      result: { content: [{ type: "text", text: "x".repeat(3_000) }], details: {} },
      sessionId: evilSession,
      projectRoot,
      fsPort,
      maxChars: 1_000,
    });
    expect(override).toBeDefined();
    const dirRel = `${TOOL_OUTPUTS_DIR}/${safeDir}`;
    expect(await fsPort.stat(dirRel)).not.toBeNull();

    await cleanupSessionToolOutputs(fsPort, projectRoot, evilSession);
    expect(await fsPort.stat(dirRel)).toBeNull();
  });

  it("pruneStaleToolOutputs removes expired files, preserves fresh ones, and ignores missing root silently", async () => {
    const warn = vi.fn();
    await pruneStaleToolOutputs(fsPort, projectRoot, { log: { warn } });
    expect(warn).not.toHaveBeenCalled();

    const oldDir = `${TOOL_OUTPUTS_DIR}/old-session`;
    const freshDir = `${TOOL_OUTPUTS_DIR}/fresh-session`;
    await fsPort.mkdirp(oldDir);
    await fsPort.mkdirp(freshDir);
    await fsPort.writeFile(`${oldDir}/old.txt`, "old");
    await fsPort.writeFile(`${freshDir}/fresh.txt`, "fresh");

    const now = Date.now();
    const staleDate = new Date(now - 48 * 60 * 60 * 1000);
    await fs.utimes(path.join(projectRoot, oldDir, "old.txt"), staleDate, staleDate);

    await pruneStaleToolOutputs(fsPort, projectRoot, {
      maxAgeMs: 24 * 60 * 60 * 1000,
      now,
      log: { warn },
    });

    expect(warn).not.toHaveBeenCalled();
    expect(await fsPort.stat(oldDir)).toBeNull();
    expect(await fsPort.stat(`${freshDir}/fresh.txt`)).not.toBeNull();
  });
});
