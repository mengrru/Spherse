import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentHost, type AgentHost } from "../../host/create-agent-host.js";
import { openProject, type OpenProjectHandle } from "../../host/open-project.js";
import { llmAccessPolicy } from "../../services/access/access-policy.js";
import type { FsWatchEvent } from "../../store/fs-port.js";
import { installBrowserPolyfills } from "./browser-polyfills.js";
import { createBrowserStorage, type BrowserStorage } from "./browser-storage.js";

installBrowserPolyfills();

describe("ProjectService write facade (browser mode, OPFS)", () => {
  let host: AgentHost;
  let handle: OpenProjectHandle | undefined;
  let browser: BrowserStorage | undefined;
  let root: string;

  beforeEach(async () => {
    host = await createAgentHost();
  });

  afterEach(async () => {
    await handle?.fiber.dispose();
    await host.dispose();
    await browser?.destroy();
  });

  const open = async (): Promise<OpenProjectHandle> => {
    const rootName = `project-service-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    root = `/${rootName}`;
    browser = await createBrowserStorage(rootName);
    await browser.storage.fsPort.writeFile(".spherse/project.yaml", "id: browser-1\nname: Browser\ncreated: 1\n");
    handle = await openProject(host.ctx, { projectRoot: root, storage: browser.storage });
    return handle;
  };

  it("updateIndex and appendChangelog go through the facade on OPFS without losing lines", async () => {
    const { project } = await open();

    await project.updateIndex("# Browser index");
    expect(await project.readIndex()).toBe("# Browser index");
    expect(await browser!.storage.fsPort.readFile("AGENTS.md")).toBe("# Browser index");

    const total = 12;
    await Promise.all(
      Array.from({ length: total }, (_, i) =>
        project.appendChangelog({ agent: `writer-${i}`, action: "create", target: `ch${i}.md`, description: `d${i}` }),
      ),
    );

    const changelog = await browser!.storage.fsPort.readFile("CHANGELOG.md");
    const lines = changelog.split("\n").filter(Boolean);
    expect(lines).toHaveLength(total);
    expect(lines.map((line) => /writer-(\d+) \/ create/.exec(line)![1])).toEqual(
      Array.from({ length: total }, (_, i) => String(i)),
    );
  });

  it("resolves backslash and absolute spellings to one canonical OPFS path and policy verdict", async () => {
    const { project } = await open();

    await project.writeFile("notes\\a.md", "hi");
    expect(await browser!.storage.fsPort.readFile("notes/a.md")).toBe("hi");

    await project.writeFile(`${root}/notes/b.md`, "ho");
    expect(await browser!.storage.fsPort.readFile("notes/b.md")).toBe("ho");

    await expect(project.writeFile(`${root}/.spherse/agents/ghost/profile.md`, "x")).rejects.toThrow(/not permitted/);
    await expect(project.writeFile("..\\escape.md", "x")).rejects.toThrow(/traversal denied/i);

    const policy = llmAccessPolicy(root, ["notes"]);
    expect(policy.canRead(`${root}/notes/a.md`)).toBe(false);
    expect(policy.canRead("notes\\a.md")).toBe(false);
    expect(policy.canRead(`${root}/docs/a.md`)).toBe(true);
    expect(policy.canWrite(`${root}/.spherse/agents/ghost/mcp.json`)).toBe(false);
  });

  it("emits fs/changed cordis events from OPFS facade operations and cleans up on unsubscribe", async () => {
    const opened = await open();
    const events: FsWatchEvent[] = [];
    const off = opened.ctx.on("fs/changed", (event) => events.push(event));

    await opened.project.writeFile("docs/hello.md", "v1");
    await opened.project.writeFile("docs/hello.md", "v2");
    await opened.project.createEntry("docs/empty-dir", "mkdir");
    await opened.project.renamePath("docs/hello.md", "docs/world.md");
    await opened.project.deletePath("docs/world.md");

    expect(events).toEqual([
      { relPath: "docs", kind: "add" },
      { relPath: "docs/hello.md", kind: "add" },
      { relPath: "docs/hello.md", kind: "change" },
      { relPath: "docs/empty-dir", kind: "add" },
      { relPath: "docs/hello.md", kind: "unlink" },
      { relPath: "docs/world.md", kind: "add" },
      { relPath: "docs/world.md", kind: "unlink" },
    ]);

    off();
    events.length = 0;
    await opened.project.writeFile("docs/silent.md", "after-unsub");
    expect(events).toEqual([]);
  });
});
