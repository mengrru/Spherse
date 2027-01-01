import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RpcErrorCode } from "@spherse/contracts";
import { contentGroup } from "../../../methods/content-group.js";
import { dataOf, projectPool, type GroupedProject } from "./support.js";

const CONTENT_METHODS = [
  "content.stat",
  "content.read",
  "content.list",
  "content.save",
  "content.rename",
  "content.delete",
  "content.mkdir",
  "content.touch",
  "content.fileTree",
  "attachments.delete",
];

async function writeFixtures(project: GroupedProject): Promise<void> {
  const root = project.root;
  await fs.writeFile(path.join(root, "notes.md"), "hello world", "utf-8");
  await fs.writeFile(
    path.join(root, "doc.pdf"),
    Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x35, 0x00, 0x0a]),
  );
  await fs.writeFile(path.join(root, "empty.txt"), "", "utf-8");
  await fs.mkdir(path.join(root, "dir", "nested"), { recursive: true });
  await fs.writeFile(path.join(root, "dir", "a.md"), "a", "utf-8");
  await fs.writeFile(path.join(root, "dir", "nested", "b.md"), "b", "utf-8");
  await fs.mkdir(path.join(root, ".git"), { recursive: true });
  await fs.writeFile(path.join(root, ".git", "skip.js"), "x", "utf-8");
  await fs.mkdir(path.join(root, "node_modules", "pkg"), { recursive: true });
  await fs.writeFile(path.join(root, "node_modules", "pkg", "i.js"), "x", "utf-8");
}

const read = (project: GroupedProject, relPath: string): Promise<string> =>
  fs.readFile(path.join(project.root, relPath), "utf-8");

describe("rpc-content on a real core project", () => {
  const pool = projectPool();

  afterEach(() => pool.closeAll());

  it("registers exactly the ten content methods in declaration order", async () => {
    const project = await pool.open({ groups: [contentGroup] });

    expect([...project.rpc.methods.keys()]).toEqual(CONTENT_METHODS);
    expect(contentGroup).toMatchObject({ name: "rpc-content", inject: ["project"], optional: false });
    expect(await project.call("data.read", { file: "board.data.json", key: "score" })).toMatchObject({
      ok: false,
      error: { code: -32601, message: "Method not found: data.read" },
    });
  });

  it("content.stat and content.read go through the project fs port", async () => {
    const project = await pool.open({ groups: [contentGroup] });
    await writeFixtures(project);

    expect(dataOf(await project.call("content.stat", { path: "notes.md" }))).toMatchObject({
      size: 11,
      isDirectory: false,
      mtime: expect.any(Number),
    });
    expect(dataOf(await project.call("content.stat", { path: "dir" }))).toMatchObject({
      isDirectory: true,
      size: expect.any(Number),
    });
    expect(dataOf(await project.call("content.read", { path: "notes.md" }))).toEqual({
      content: "hello world",
      path: "notes.md",
      binary: false,
    });
    expect(dataOf(await project.call("content.read", { path: "doc.pdf" }))).toEqual({
      content: "",
      path: "doc.pdf",
      binary: true,
    });
    expect(dataOf(await project.call("content.read", { path: "empty.txt" }))).toEqual({
      content: "",
      path: "empty.txt",
      binary: false,
    });
  });

  it("accepts backslash separators and absolute paths inside the project, echoing the requested path", async () => {
    const project = await pool.open({ groups: [contentGroup] });
    await writeFixtures(project);

    expect(dataOf(await project.call("content.read", { path: "dir\\nested\\b.md" }))).toEqual({
      content: "b",
      path: "dir\\nested\\b.md",
      binary: false,
    });
    expect(dataOf(await project.call("content.list", { path: "dir\\nested" }))).toEqual([{ name: "b.md", type: "file" }]);
    expect(dataOf(await project.call("content.stat", { path: "dir\\a.md" }))).toMatchObject({ size: 1, isDirectory: false });

    const absolute = path.join(project.root, "dir", "nested", "b.md");
    expect(dataOf(await project.call("content.read", { path: absolute }))).toEqual({
      content: "b",
      path: absolute,
      binary: false,
    });
    expect(dataOf(await project.call("content.read", { path: `${project.root}\\notes.md` }))).toEqual({
      content: "hello world",
      path: `${project.root}\\notes.md`,
      binary: false,
    });
    expect(dataOf(await project.call("content.list", { path: path.join(project.root, "dir") }))).toEqual([
      { name: "a.md", type: "file" },
      { name: "nested", type: "directory" },
    ]);
  });

  it("content.list returns directory entries and distinguishes files from directories", async () => {
    const project = await pool.open({ groups: [contentGroup] });
    await writeFixtures(project);

    expect(dataOf(await project.call("content.list", { path: "dir" }))).toEqual([
      { name: "a.md", type: "file" },
      { name: "nested", type: "directory" },
    ]);
    expect(dataOf(await project.call("content.list"))).toEqual(expect.arrayContaining([{ name: "notes.md", type: "file" }]));
    expect(await project.call("content.list", { path: "notes.md" })).toMatchObject({
      ok: false,
      error: { code: 102, message: "Path is not a directory" },
    });
    expect(await project.call("content.list", { path: "missing-dir" })).toMatchObject({
      ok: false,
      error: { code: 100, message: "Not found" },
    });
  });

  it("maps missing paths and the access policy to the wire error codes", async () => {
    const project = await pool.open({ groups: [contentGroup] });
    await writeFixtures(project);

    expect(await project.call("content.stat", { path: "does-not-exist.txt" })).toMatchObject({
      ok: false,
      error: { code: 100, message: "Not found", data: { code: "file_not_found" } },
    });
    expect(await project.call("content.read", { path: "nope.md" })).toEqual({
      type: "result",
      id: expect.any(Number),
      ok: false,
      error: { code: 100, message: "Not found", data: { code: "file_not_found" } },
    });
    expect(await project.call("content.read", { path: "dir" })).toMatchObject({
      ok: false,
      error: { code: 102, message: "Path is a directory" },
    });

    for (const [method, params] of [
      ["content.read", { path: ".spherse/agents/a/profile.md" }],
      ["content.stat", { path: ".spherse" }],
      ["content.read", { path: path.join(os.tmpdir(), "outside-notes.md") }],
      ["content.list", { path: ".." }],
    ] as const) {
      expect(await project.call(method, params)).toMatchObject({ ok: false, error: { code: 101, message: expect.any(String) } });
    }
    expect(await project.call("content.stat", {})).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid params for content.stat" },
    });
  });

  it("content.save, content.mkdir and content.touch write through the real write facade", async () => {
    const project = await pool.open({ groups: [contentGroup] });

    expect(dataOf(await project.call("content.save", { path: "chapters/one.md", content: "# One" }))).toEqual({ ok: true });
    expect(await read(project, "chapters/one.md")).toBe("# One");
    expect(dataOf(await project.call("content.mkdir", { path: "newdir" }))).toEqual({ ok: true });
    expect((await fs.stat(path.join(project.root, "newdir"))).isDirectory()).toBe(true);
    expect(dataOf(await project.call("content.touch", { path: "newdir/f.md" }))).toEqual({ ok: true });
    expect(await read(project, "newdir/f.md")).toBe("");
    expect(dataOf(await project.call("content.touch", { path: "rename" }))).toEqual({ ok: true });
    expect((await fs.stat(path.join(project.root, "rename"))).isFile()).toBe(true);

    expect(await project.call("content.touch", { path: "newdir/f.md" })).toMatchObject({
      ok: false,
      error: { code: 102, message: "Entry already exists: newdir/f.md" },
    });
    expect(await project.call("content.mkdir", { path: "newdir" })).toMatchObject({
      ok: false,
      error: { code: 102 },
    });
    expect(await project.call("content.save", { path: ".spherse/project.yaml", content: "id: hacked" })).toMatchObject({
      ok: false,
      error: { code: 101, message: expect.stringContaining("Access denied") },
    });
    expect(await read(project, ".spherse/project.yaml")).not.toContain("hacked");
    expect(await project.call("content.save", { path: "x.md", content: 5 })).toMatchObject({
      ok: false,
      error: { code: -32602 },
    });
  });

  it("content.delete removes entries through the facade and treats a missing path as success", async () => {
    const project = await pool.open({ groups: [contentGroup] });
    await fs.mkdir(path.join(project.root, "gone"), { recursive: true });
    await fs.writeFile(path.join(project.root, "gone", "a.md"), "a", "utf-8");
    await fs.writeFile(path.join(project.root, "single.md"), "s", "utf-8");

    expect(dataOf(await project.call("content.delete", { path: "gone" }))).toEqual({ ok: true });
    expect(await fs.stat(path.join(project.root, "gone")).catch(() => null)).toBeNull();
    expect(dataOf(await project.call("content.delete", { path: "single.md" }))).toEqual({ ok: true });
    expect(await fs.stat(path.join(project.root, "single.md")).catch(() => null)).toBeNull();
    expect(dataOf(await project.call("content.delete", { path: "never-there.md" }))).toEqual({ ok: true });
    expect(await project.call("content.delete", { path: ".spherse/project.yaml" })).toMatchObject({
      ok: false,
      error: { code: 101 },
    });
  });

  it("content.rename keeps renames inside one directory and surfaces the facade errors", async () => {
    const project = await pool.open({ groups: [contentGroup] });
    await fs.mkdir(path.join(project.root, "docs"), { recursive: true });
    await fs.writeFile(path.join(project.root, "docs", "a.md"), "x", "utf-8");
    await fs.writeFile(path.join(project.root, "docs", "taken.md"), "x", "utf-8");
    await fs.writeFile(path.join(project.root, "root.md"), "x", "utf-8");
    const configBefore = await read(project, ".spherse/project.yaml");

    expect(dataOf(await project.call("content.rename", { path: "docs/a.md", to: "docs/final.md" }))).toEqual({ ok: true });
    expect(await read(project, "docs/final.md")).toBe("x");
    expect(await fs.stat(path.join(project.root, "docs", "a.md")).catch(() => null)).toBeNull();

    expect(await project.call("content.rename", { path: "docs/final.md", to: "elsewhere/final.md" })).toMatchObject({
      ok: false,
      error: { code: -32602, message: expect.stringContaining("Rename must stay in the same directory") },
    });
    expect(await project.call("content.rename", { path: "nope.md", to: "nope2.md" })).toMatchObject({
      ok: false,
      error: { code: 100, message: "Entry not found: nope.md" },
    });
    expect(await project.call("content.rename", { path: "docs/final.md", to: "docs/taken.md" })).toMatchObject({
      ok: false,
      error: { code: 102, message: "Entry already exists: docs/taken.md" },
    });
    expect(await project.call("content.rename", { path: "root.md", to: ".spherse/project.yaml" })).toMatchObject({
      ok: false,
      error: { code: 101 },
    });
    expect(await read(project, ".spherse/project.yaml")).toBe(configBefore);
    expect(await read(project, "root.md")).toBe("x");
  });

  it("content.fileTree walks the project and skips hidden directories and node_modules", async () => {
    const project = await pool.open({ groups: [contentGroup] });
    await writeFixtures(project);

    const files = dataOf<string[]>(await project.call("content.fileTree"));
    expect([...files].sort()).toEqual([
      "AGENTS.md",
      "dir/a.md",
      "dir/nested/b.md",
      "doc.pdf",
      "empty.txt",
      "notes.md",
    ]);
  });

  it("attachments.delete removes attachment files through the real facade and rejects paths outside attachments", async () => {
    const project = await pool.open({ groups: [contentGroup] });
    const pngBytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]);
    const saved = await project.handle.project.saveAttachment(pngBytes, "image/png");
    expect(await fs.stat(path.join(project.root, saved.path))).toBeTruthy();

    expect(dataOf(await project.call("attachments.delete", { path: saved.path }))).toEqual({ ok: true });
    expect(await fs.stat(path.join(project.root, saved.path)).catch(() => null)).toBeNull();
    expect(dataOf(await project.call("attachments.delete", { path: saved.path }))).toEqual({ ok: true });
    expect(await project.call("attachments.delete", { path: "notes.md" })).toMatchObject({
      ok: false,
      error: { code: RpcErrorCode.AppAccessDenied },
    });
  });
});
