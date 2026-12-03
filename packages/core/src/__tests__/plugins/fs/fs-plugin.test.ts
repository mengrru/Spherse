import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { AssistantImages } from "@earendil-works/pi-ai";
import type { ModelsService } from "../../../services/models/models-service.js";
import { fsPlugin } from "../../../plugins/fs/index.js";
import { closeProject, openTempProject, readFile, type OpenedProject } from "../../helpers.js";
import { sleep } from "../../host/plugins-helpers.js";
import { rawService } from "../../host/sessions-helpers.js";
import { collectTools, fakeScope, toolByName } from "../helpers.js";

const ALL_FS_TOOLS = [
  "read_file",
  "write_file",
  "edit_file",
  "list_files",
  "search_content",
  "move_file",
  "copy_file",
  "generate_image",
];

const PROFILE = (tools: string[]) => `---
name: Files
tools:
${tools.map((tool) => `  - ${tool}`).join("\n")}
---

You handle files.`;

describe("fsPlugin", () => {
  let opened: OpenedProject | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    if (opened) await closeProject(opened);
    opened = undefined;
  });

  const boot = async (tools: string[] = ALL_FS_TOOLS) => {
    opened = await openTempProject({ existing: true, plugins: [fsPlugin] });
    const profile = await opened.handle.agents.create("files", PROFILE(tools));
    return { handle: opened.handle, root: opened.root, profile };
  };

  it("contributes the eight file tools through agent/tools", async () => {
    const { handle, profile } = await boot();
    const scope = fakeScope(profile);

    const tools = await collectTools(handle, scope);

    expect(tools.map((tool) => tool.name)).toEqual(ALL_FS_TOOLS);
  });

  it("only the whitelisted tools reach an assembled session", async () => {
    const { handle, profile } = await boot(["read_file", "no_such_tool", "write_file"]);
    const sessionId = await handle.sessions.createSession(profile.id);

    expect(handle.sessions.getTurnContext(sessionId).tools.map((tool) => tool.name)).toEqual(["read_file", "write_file"]);
  });

  it("reads and writes through the project fs port with project-relative paths", async () => {
    const { handle, root, profile } = await boot();
    fs.mkdirSync(path.join(root, "notes"), { recursive: true });
    fs.writeFileSync(path.join(root, "notes", "a.txt"), "old");
    const tools = await collectTools(handle, fakeScope(profile));

    const read = await toolByName(tools, "read_file").execute("tc-1", { path: "./notes/../notes/a.txt" }, undefined);
    expect(read.content[0].text).toBe("old");

    const edited = await toolByName(tools, "edit_file").execute("tc-2", { path: "notes/a.txt", old_string: "old", new_string: "new" }, undefined);
    expect(edited.content[0].text).toContain("Successfully edited notes/a.txt");
    expect(await readFile(root, "notes/a.txt")).toBe("new");
  });

  it("serializes writes with the project write mutex, keyed by the project-relative path", async () => {
    const { handle, root, profile } = await boot();
    const tools = await collectTools(handle, fakeScope(profile));
    const write = toolByName(tools, "write_file");

    let release!: () => void;
    const holding = handle.project.fileWriteMutex.run("notes/out.txt", () => new Promise<void>((resolve) => (release = resolve)));
    let settled = false;
    const pending = write
      .execute("tc-1", { path: "./notes/../notes/out.txt", content: "hi" })
      .then((result) => {
        settled = true;
        return result;
      });
    await sleep(30);
    expect(settled).toBe(false);

    release();
    await holding;
    const result = await pending;

    expect(result.content[0].text).toContain("Successfully wrote");
    expect(await readFile(root, "notes/out.txt")).toBe("hi");
  });

  it("applies the agent's LLM access policy supplied by ctx.access", async () => {
    const { handle, root, profile } = await boot();
    fs.mkdirSync(path.join(root, "secrets"), { recursive: true });
    fs.writeFileSync(path.join(root, "secrets", "key.txt"), "secret");
    await handle.project.updateAiAccessSettings(["secrets"]);
    const tools = await collectTools(handle, fakeScope(profile));

    const read = await toolByName(tools, "read_file").execute("tc-1", { path: "secrets/key.txt" }, undefined);
    expect(read.details).toMatchObject({ path: "secrets/key.txt", denied: true });
    expect(read.content[0].text).toContain("Access denied");
    expect(read.content[0].text).not.toBe("secret");

    const list = await toolByName(tools, "list_files").execute("tc-2", { path: "." }, undefined);
    expect(list.content[0].text).not.toContain("secrets");
  });

  it("applies the agent's policy to absolute in-root spellings: denied paths and meta files stay closed", async () => {
    const { handle, root, profile } = await boot();
    fs.mkdirSync(path.join(root, "secrets"), { recursive: true });
    fs.writeFileSync(path.join(root, "secrets", "key.txt"), "secret");
    fs.mkdirSync(path.join(root, ".spherse/agents/other/memory"), { recursive: true });
    fs.writeFileSync(path.join(root, ".spherse/agents/other/mcp.json"), "{\"secret\":true}");
    fs.writeFileSync(path.join(root, ".spherse/agents/other/memory/core.md"), "private memory");
    await handle.project.updateAiAccessSettings(["secrets"]);
    const tools = await collectTools(handle, fakeScope(profile));
    const abs = (rel: string) => path.join(root, rel);

    const denied = await toolByName(tools, "read_file").execute("tc-1", { path: abs("secrets/key.txt") }, undefined);
    expect(denied.details).toMatchObject({ denied: true });
    expect(denied.content[0].text).toContain("Access denied");

    for (const meta of [".spherse/agents/other/mcp.json", ".spherse/agents/other/memory/core.md"]) {
      const result = await toolByName(tools, "read_file").execute("tc-2", { path: abs(meta) }, undefined);
      expect(result.details).toMatchObject({ denied: true });
      expect(result.content[0].text).not.toBe("private memory");
    }

    const forged = await toolByName(tools, "write_file").execute(
      "tc-3",
      { path: abs(".spherse/plugins/evil/manifest.json"), content: "{}" },
      undefined,
    );
    expect(forged.details).toMatchObject({ denied: true });
    expect(fs.existsSync(path.join(root, ".spherse/plugins"))).toBe(false);

    const hijack = await toolByName(tools, "edit_file").execute(
      "tc-4",
      { path: ".spherse\\agents\\other\\mcp.json", old_string: "secret", new_string: "leaked" },
      undefined,
    );
    expect(hijack.details).toMatchObject({ denied: true });
    expect(await readFile(root, ".spherse/agents/other/mcp.json")).toBe("{\"secret\":true}");

    const ok = await toolByName(tools, "write_file").execute("tc-5", { path: abs("notes/a.txt"), content: "hi" }, undefined);
    expect(ok.content[0].text).toContain("Successfully wrote");
    expect(await readFile(root, "notes/a.txt")).toBe("hi");

    const list = await toolByName(tools, "list_files").execute("tc-6", { path: abs("."), recursive: true }, undefined);
    expect(list.content[0].text).not.toContain("secrets");
    expect(list.content[0].text).not.toContain(".spherse");
  });

  it("generate_image takes the image model and the provider key from ctx.models", async () => {
    const { handle, profile } = await boot();
    const models = rawService(opened!.host.models) as ModelsService;
    models.configure({
      providerKeys: {},
      customProviders: [],
      image: { defaultModel: "zhipu/glm-image", providerKeys: { zhipu: "zhipu-key" } },
    });
    const generateImages = vi
      .spyOn(models.getChatModels(), "generateImages")
      .mockResolvedValue({
        api: "zhipu-images",
        provider: "zhipu",
        model: "glm-image",
        output: [{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }],
        stopReason: "stop",
        timestamp: 1,
      } as AssistantImages);
    const tools = await collectTools(handle, fakeScope(profile));

    const result = await toolByName(tools, "generate_image").execute("tc-1", { prompt: "一只猫" }, undefined);

    expect(generateImages).toHaveBeenCalledTimes(1);
    const [model, , options] = generateImages.mock.calls[0];
    expect(model).toMatchObject({ id: "glm-image", provider: "zhipu" });
    expect(options).toMatchObject({ apiKey: "zhipu-key" });
    expect(result.details).toMatchObject({ type: "image", cardType: "image", status: "done", model: "zhipu/glm-image" });
  });
});
