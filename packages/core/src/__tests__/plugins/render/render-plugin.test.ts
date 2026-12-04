import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { renderPlugin } from "../../../plugins/render/index.js";
import { closeProject, openTempProject, type OpenedProject } from "../../helpers.js";
import { toolNames } from "../../host/plugins-helpers.js";
import { collectTools, fakeScope, toolByName } from "../helpers.js";

const PROFILE = `---
name: Renderer
tools:
  - render_card
---

You render.`;

describe("renderPlugin", () => {
  let opened: OpenedProject | undefined;

  afterEach(async () => {
    if (opened) await closeProject(opened);
    opened = undefined;
  });

  const boot = async () => {
    opened = await openTempProject({ existing: true, plugins: [renderPlugin] });
    const profile = await opened.handle.agents.create("renderer", PROFILE);
    return { handle: opened.handle, root: opened.root, profile };
  };

  it("contributes render_card through agent/tools and mounts it in a session", async () => {
    const { handle, profile } = await boot();
    const tools = await collectTools(handle, fakeScope(profile));
    const sessionId = await handle.sessions.createSession(profile.id);

    expect(tools.map((tool) => tool.name)).toEqual(["render_card"]);
    expect(toolNames(handle.sessions.getTurnContext(sessionId).tools)).toEqual(["render_card"]);
  });

  it("reads the card file through the project fs port under the agent's access policy", async () => {
    const { handle, root, profile } = await boot();
    fs.mkdirSync(path.join(root, "output"), { recursive: true });
    fs.writeFileSync(path.join(root, "output", "report.html"), "<h2>Report</h2>");
    fs.mkdirSync(path.join(root, "secrets"), { recursive: true });
    fs.writeFileSync(path.join(root, "secrets", "card.html"), "<strong>secret</strong>");
    await handle.project.updateAiAccessSettings(["secrets"]);
    const tools = await collectTools(handle, fakeScope(profile));
    const render = toolByName(tools, "render_card");

    const ok = await render.execute("tc-1", { type: "html", file_path: "output/report.html" }, undefined);
    expect(ok.content[0].text).toBe("HTML card rendered successfully");
    expect(ok.details).toMatchObject({ cardType: "html", file_path: "output/report.html" });

    const denied = await render.execute("tc-2", { type: "html", file_path: "secrets/card.html" }, undefined);
    expect(denied.content[0].text).toContain("Access denied");
    expect(JSON.stringify(denied.details)).not.toContain("<strong>secret</strong>");
  });
  it("applies the same policy to absolute in-root spellings of file_path", async () => {
    const { handle, root, profile } = await boot();
    fs.mkdirSync(path.join(root, "output"), { recursive: true });
    fs.writeFileSync(path.join(root, "output", "report.html"), "<h2>Report</h2>");
    fs.mkdirSync(path.join(root, ".spherse/agents/other/memory"), { recursive: true });
    fs.writeFileSync(path.join(root, ".spherse/agents/other/memory/core.html"), "<strong>private memory</strong>");
    await handle.project.updateAiAccessSettings(["secrets"]);
    const tools = await collectTools(handle, fakeScope(profile));
    const render = toolByName(tools, "render_card");
    const abs = (rel: string) => path.join(root, rel);

    const ok = await render.execute("tc-1", { type: "html", file_path: abs("output/report.html") }, undefined);
    expect(ok.content[0].text).toBe("HTML card rendered successfully");

    const denied = await render.execute("tc-2", { type: "html", file_path: abs("secrets/card.html") }, undefined);
    expect(denied.content[0].text).toContain("Access denied");

    const meta = await render.execute("tc-3", { type: "html", file_path: abs(".spherse/agents/other/memory/core.html") }, undefined);
    expect(meta.content[0].text).toContain("Access denied");
    expect(JSON.stringify(meta.details)).not.toContain("private memory");

    await expect(
      render.execute("tc-4", { type: "html", file_path: `${root}-bak/card.html` }, undefined),
    ).rejects.toThrow("Path traversal denied");
  });
});
