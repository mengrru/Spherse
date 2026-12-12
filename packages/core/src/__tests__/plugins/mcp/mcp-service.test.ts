import { afterEach, describe, expect, it } from "vitest";
import { NotFoundError } from "../../../errors.js";
import { mcpPlugin } from "../../../plugins/mcp/index.js";
import { closeProject, openTempProject, type OpenedProject } from "../../helpers.js";

describe("McpService config delegation", () => {
  let opened: OpenedProject | null = null;

  afterEach(async () => {
    if (opened) {
      await closeProject(opened);
      opened = null;
    }
  });

  it("reads and persists normalized config through agents and invalidates cached revision", async () => {
    opened = await openTempProject({ existing: true, plugins: [mcpPlugin] });
    const mcp = opened.handle.ctx.get("mcp");
    expect(mcp).toBeDefined();

    const created = await opened.handle.agents.create(
      "mcp-svc-agent",
      "---\nname: MCP Svc Agent\n---\nHello\n",
    );

    expect(await mcp!.getConfig(created.id)).toEqual({ servers: [] });
    const revBefore = mcp!.revision(created.id);

    const saved = await mcp!.updateConfig(created.id, {
      servers: [
        {
          id: "srv-1",
          name: "Remote",
          enabled: false,
          transport: "http",
          url: "https://mcp.example/v1",
        },
      ],
    });

    expect(saved).toEqual({
      servers: [
        {
          id: "srv-1",
          name: "Remote",
          enabled: false,
          transport: "http",
          url: "https://mcp.example/v1",
        },
      ],
    });
    expect(await mcp!.getConfig(created.id)).toEqual(saved);
    expect(mcp!.revision(created.id)).toBeGreaterThan(revBefore);
  });

  it("throws NotFoundError for unknown agents on getConfig and updateConfig", async () => {
    opened = await openTempProject({ existing: true, plugins: [mcpPlugin] });
    const mcp = opened.handle.ctx.get("mcp")!;

    await expect(mcp.getConfig("ghost")).rejects.toThrow(NotFoundError);
    await expect(mcp.updateConfig("ghost", { servers: [] })).rejects.toThrow(NotFoundError);
  });
});
