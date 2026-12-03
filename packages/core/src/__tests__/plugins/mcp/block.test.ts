import { describe, expect, it } from "vitest";
import { mcpContextText } from "../../../plugins/mcp/block.js";
import type { McpServerInfo } from "../../../plugins/mcp/types.js";

function server(partial: Partial<McpServerInfo>): McpServerInfo {
  return {
    serverName: "srv",
    serverId: "s1",
    instructions: "",
    capabilities: {},
    resources: [],
    resourceTemplates: [],
    prompts: [],
    ...partial,
  } as McpServerInfo;
}

describe("mcpContextText", () => {
  it("returns null when no server has meaningful content", () => {
    expect(mcpContextText([server({})])).toBeNull();
    expect(mcpContextText([])).toBeNull();
  });

  it("renders instructions, resources and prompts", () => {
    const text = mcpContextText([
      server({
        serverName: "FS",
        instructions: "Use URIs starting with file://",
        capabilities: { resources: true, prompts: true },
        resources: [{ uri: "file:///foo", name: "foo", description: "a file", mimeType: "text/plain" }],
        resourceTemplates: [{ uriTemplate: "file:///{path}", name: "files", description: "any file" }],
        prompts: [
          { name: "summarize", description: "Summarize", arguments: [{ name: "path", required: true, description: "File path" }] },
        ],
      }),
    ]);
    expect(text).toBe(
      `<mcp-context>\n` +
        `<server name="FS" capabilities="resources,prompts">\n` +
        `<instructions>\nUse URIs starting with file://\n</instructions>\n` +
        `<resources>\n` +
        `<resource uri="file:///foo" name="foo" description="a file" mimeType="text/plain"/>\n` +
        `<resource-template uriTemplate="file:///{path}" name="files" description="any file"/>\n` +
        `</resources>\n` +
        `<prompts>\n` +
        `<prompt name="summarize" description="Summarize">\n` +
        `<arg name="path" required="true" description="File path"/>\n` +
        `</prompt>\n` +
        `</prompts>\n` +
        `</server>\n` +
        `</mcp-context>`,
    );
  });

  it("renders multiple servers and omits meaningless ones", () => {
    const text = mcpContextText([
      server({ serverName: "empty" }),
      server({
        serverName: "a",
        instructions: "rules-a",
      }),
      server({
        serverName: "b",
        capabilities: { prompts: true },
        prompts: [{ name: "p", description: "d" }],
      }),
    ]);
    expect(text).not.toBeNull();
    expect(text).not.toContain(`<server name="empty"`);
    expect(text).toContain(`<server name="a">`);
    expect(text).toContain(`<server name="b" capabilities="prompts">`);
    expect(text).toContain(`rules-a`);
    expect(text).toContain(`<prompt name="p" description="d"></prompt>`);
  });

  it("escapes attribute values", () => {
    const text = mcpContextText([
      server({ serverName: `a"b<c`, instructions: "  ", resources: [{ uri: 'file:///x"y', name: "n& m" }] }),
    ]);
    expect(text).toContain(`<server name="a&quot;b&lt;c">`);
    expect(text).toContain(`<resource uri="file:///x&quot;y" name="n&amp; m"/>`);
    expect(text).not.toContain("<instructions>");
  });
});
