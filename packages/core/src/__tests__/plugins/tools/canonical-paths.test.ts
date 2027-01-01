import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { llmAccessPolicy } from "../../../services/access/access-policy.js";
import { createCopyFileTool } from "../../../plugins/fs/tools/copy-file.js";
import { createEditFileTool } from "../../../plugins/fs/tools/edit-file.js";
import { createListFilesTool } from "../../../plugins/fs/tools/list-files.js";
import { createMoveFileTool } from "../../../plugins/fs/tools/move-file.js";
import { createReadFileTool } from "../../../plugins/fs/tools/read-file.js";
import { createSearchContentTool } from "../../../plugins/fs/tools/search-content.js";
import { createRenderCardTool } from "../../../plugins/render/tools/render-card.js";
import { createImageSearchTool } from "../../../plugins/deepseek-tools/tools/image-search.js";
import { createOcrDocumentTool } from "../../../plugins/deepseek-tools/tools/ocr-document.js";
import { FileWriteMutex } from "../../../utils/file-write-mutex.js";
import { cleanupDir, createTempProject, pathExists, readFile, writeFile, firstText } from "../../helpers.js";
import { readDeps, writeDeps } from "./helpers.js";

type Spelling = (relativePath: string) => string;

let projectRoot: string;

const spellings: Array<[string, Spelling]> = [
  ["absolute", (rel) => path.join(projectRoot, rel)],
  ["backslash", (rel) => rel.replace(/\//g, "\\")],
];

function gate(): { promise: Promise<void>; release: () => void } {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("file tools address and judge paths by their canonical form", () => {
  let mutex: FileWriteMutex;

  beforeEach(async () => {
    projectRoot = await createTempProject();
    mutex = new FileWriteMutex();
  });

  afterEach(async () => {
    await cleanupDir(projectRoot);
  });

  describe.each(spellings)("%s spelling", (_label, spell) => {
    it("edit_file edits the same file and takes the same lock key", async () => {
      await writeFile(projectRoot, "notes/a.txt", "old");
      const tool = createEditFileTool(writeDeps(projectRoot, undefined, mutex));
      const holding = gate();
      const locked = mutex.run("notes/a.txt", () => holding.promise);
      let settled = false;
      const pending = tool
        .execute("tc1", { path: spell("notes/a.txt"), old_string: "old", new_string: "new" }, undefined as never)
        .then((result) => {
          settled = true;
          return result;
        });
      await wait(30);
      expect(settled).toBe(false);

      holding.release();
      await locked;
      const result = await pending;
      expect(firstText(result)).toContain("Successfully edited");
      expect(await readFile(projectRoot, "notes/a.txt")).toBe("new");
    });

    it("edit_file denies editing another agent's profile.md and writes nothing", async () => {
      await writeFile(projectRoot, ".spherse/agents/other/profile.md", "# Other");
      const tool = createEditFileTool(writeDeps(projectRoot, undefined, mutex));

      const result = await tool.execute(
        "tc1",
        { path: spell(".spherse/agents/other/profile.md"), old_string: "Other", new_string: "hijacked" },
        undefined as never,
      );

      expect(result.details).toMatchObject({ denied: true });
      expect(firstText(result)).toContain("Access denied");
      expect(await readFile(projectRoot, ".spherse/agents/other/profile.md")).toBe("# Other");
    });

    it("move_file moves a user file and creates the destination's parents", async () => {
      await writeFile(projectRoot, "src.txt", "data");
      const tool = createMoveFileTool(writeDeps(projectRoot, undefined, mutex));

      const result = await tool.execute(
        "tc1",
        { source: spell("src.txt"), destination: spell("nested/dir/dest.txt") },
        undefined as never,
      );

      expect(firstText(result)).toContain("Successfully moved");
      expect(await readFile(projectRoot, "nested/dir/dest.txt")).toBe("data");
      expect(pathExists(projectRoot, "src.txt")).toBe(false);
    });

    it("move_file denies non-readable sources and meta destinations", async () => {
      await writeFile(projectRoot, ".spherse/agents/other/mcp.json", "{}");
      await writeFile(projectRoot, "src.txt", "data");
      const tool = createMoveFileTool(writeDeps(projectRoot, undefined, mutex));

      const asSource = await tool.execute(
        "tc1",
        { source: spell(".spherse/agents/other/mcp.json"), destination: "notes/mcp.json" },
        undefined as never,
      );
      expect(asSource.details).toMatchObject({ denied: true });

      const asDestination = await tool.execute(
        "tc1",
        { source: "src.txt", destination: spell(".spherse/plugins/evil/manifest.json") },
        undefined as never,
      );
      expect(asDestination.details).toMatchObject({ denied: true });

      expect(await readFile(projectRoot, ".spherse/agents/other/mcp.json")).toBe("{}");
      expect(await readFile(projectRoot, "src.txt")).toBe("data");
      expect(pathExists(projectRoot, ".spherse/plugins")).toBe(false);
    });

    it("copy_file copies a user file but denies reading mcp.json or writing meta destinations", async () => {
      await writeFile(projectRoot, ".spherse/agents/other/mcp.json", "{}");
      await writeFile(projectRoot, "src.txt", "data");
      const tool = createCopyFileTool(writeDeps(projectRoot, undefined, mutex));

      const ok = await tool.execute(
        "tc1",
        { source: spell("src.txt"), destination: spell("copy/dest.txt") },
        undefined as never,
      );
      expect(firstText(ok)).toContain("Successfully copied");

      const asSource = await tool.execute(
        "tc1",
        { source: spell(".spherse/agents/other/mcp.json"), destination: "notes/mcp.json" },
        undefined as never,
      );
      expect(asSource.details).toMatchObject({ denied: true });

      const asDestination = await tool.execute(
        "tc1",
        { source: "src.txt", destination: spell(".spherse/agents/other/mcp.json") },
        undefined as never,
      );
      expect(asDestination.details).toMatchObject({ denied: true });

      expect(await readFile(projectRoot, "copy/dest.txt")).toBe("data");
      expect(await readFile(projectRoot, ".spherse/agents/other/mcp.json")).toBe("{}");
      expect(pathExists(projectRoot, "notes/mcp.json")).toBe(false);
    });

    it("list_files lists a user directory but hides .spherse and denied directories", async () => {
      await writeFile(projectRoot, ".spherse/theme.css", "body{}");
      await writeFile(projectRoot, "secrets/key.txt", "secret");
      await writeFile(projectRoot, "public.md", "public");
      const tool = createListFilesTool(readDeps(projectRoot, llmAccessPolicy(projectRoot, ["secrets"])));

      const listed = await tool.execute("tc1", { path: spell(".") }, undefined as never);
      expect(firstText(listed)).toContain("📄 public.md");
      expect(firstText(listed)).not.toContain("secrets");
      expect(firstText(listed)).not.toContain(".spherse");

      const meta = await tool.execute("tc1", { path: spell(".spherse/agents"), recursive: true }, undefined as never);
      expect(meta.details).toMatchObject({ denied: true });
      expect(firstText(meta)).toContain("include_meta");

      const denied = await tool.execute("tc1", { path: spell("secrets") }, undefined as never);
      expect(denied.details).toMatchObject({ denied: true });
      expect(firstText(denied)).toContain("Access denied");
    });

    it("search_content searches a user directory but hides .spherse and denied directories", async () => {
      await writeFile(projectRoot, ".spherse/agents/other/notes.md", "needle-in-meta");
      await writeFile(projectRoot, "secrets/notes.md", "needle-in-secret");
      await writeFile(projectRoot, "public.md", "needle-in-public");
      const tool = createSearchContentTool(readDeps(projectRoot, llmAccessPolicy(projectRoot, ["secrets"])));

      const found = await tool.execute("tc1", { query: "needle" }, undefined as never);
      expect(firstText(found)).toContain("public.md:1: needle-in-public");
      expect(firstText(found)).not.toContain("needle-in-secret");
      expect(firstText(found)).not.toContain("needle-in-meta");

      const meta = await tool.execute("tc1", { query: "needle", path: spell(".spherse/agents") }, undefined as never);
      expect(meta.details).toMatchObject({ denied: true });
      expect(firstText(meta)).toContain("include_meta");

      const denied = await tool.execute("tc1", { query: "needle", path: spell("secrets") }, undefined as never);
      expect(denied.details).toMatchObject({ denied: true });
      expect(firstText(denied)).toContain("Access denied");
    });

    it("render_card renders a user file but not a meta file or a denied path", async () => {
      await writeFile(projectRoot, "output/report.html", "<h2>Report</h2>");
      await writeFile(projectRoot, ".spherse/agents/other/mcp.json", "{}");
      await writeFile(projectRoot, "secrets/card.html", "<strong>secret</strong>");
      const tool = createRenderCardTool(readDeps(projectRoot, llmAccessPolicy(projectRoot, ["secrets"])));

      const ok = await tool.execute("tc1", { type: "html", file_path: spell("output/report.html") }, undefined as never, undefined as never);
      expect(firstText(ok)).toBe("HTML card rendered successfully");

      const meta = await tool.execute("tc1", { type: "html", file_path: spell(".spherse/agents/other/mcp.json") }, undefined as never, undefined as never);
      expect(firstText(meta)).toContain("Access denied");

      const denied = await tool.execute("tc1", { type: "html", file_path: spell("secrets/card.html") }, undefined as never, undefined as never);
      expect(firstText(denied)).toContain("Access denied");
      expect(JSON.stringify(denied.details)).not.toContain("<strong>secret</strong>");
    });

    it.each([
      ["read_file", (rel: string) => createReadFileTool(readDeps(projectRoot)).execute("tc1", { path: rel }, undefined as never)],
      ["list_files", (rel: string) => createListFilesTool(readDeps(projectRoot)).execute("tc1", { path: rel }, undefined as never)],
      ["search_content", (rel: string) => createSearchContentTool(readDeps(projectRoot)).execute("tc1", { query: "x", path: rel }, undefined as never)],
      [
        "image_search",
        (rel: string) =>
          createImageSearchTool({ ...readDeps(projectRoot), getApiKey: () => "sk-test-12345678" }).execute(
            "tc1",
            { mode: "image", image_path: rel },
            undefined as never,
          ),
      ],
      [
        "ocr_document",
        (rel: string) =>
          createOcrDocumentTool({ ...readDeps(projectRoot), getApiKey: () => "sk-test-12345678" }).execute(
            "tc1",
            { path: rel },
            undefined as never,
          ),
      ],
    ])("%s rejects a path outside the project root", async (_name, run) => {
      await expect(run(spell("../outside.md"))).rejects.toThrow("Path traversal denied");
    });
  });

  it("rejects an absolute path outside the project root for every file tool", async () => {
    await writeFile(projectRoot, "src.txt", "data");
    await expect(
      createEditFileTool(writeDeps(projectRoot, undefined, mutex)).execute(
        "tc1",
        { path: "/etc/hosts", old_string: "a", new_string: "b" },
        undefined as never,
      ),
    ).rejects.toThrow("Path traversal denied");
    await expect(
      createMoveFileTool(writeDeps(projectRoot, undefined, mutex)).execute(
        "tc1",
        { source: "src.txt", destination: `${projectRoot}-bak/dest.txt` },
        undefined as never,
      ),
    ).rejects.toThrow("Path traversal denied");
    await expect(
      createCopyFileTool(writeDeps(projectRoot, undefined, mutex)).execute(
        "tc1",
        { source: "/etc/hosts", destination: "dest.txt" },
        undefined as never,
      ),
    ).rejects.toThrow("Path traversal denied");
    await expect(
      createListFilesTool(readDeps(projectRoot)).execute("tc1", { path: "/etc" }, undefined as never),
    ).rejects.toThrow("Path traversal denied");
    await expect(
      createSearchContentTool(readDeps(projectRoot)).execute("tc1", { query: "x", path: "/etc" }, undefined as never),
    ).rejects.toThrow("Path traversal denied");
    await expect(
      createRenderCardTool(readDeps(projectRoot)).execute("tc1", { type: "html", file_path: "/etc/hosts" }, undefined as never, undefined as never),
    ).rejects.toThrow("Path traversal denied");
    expect(await readFile(projectRoot, "src.txt")).toBe("data");
  });
});
