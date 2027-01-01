import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { closeTestProject, openTestProject, type TestProject } from "./test-core.js";

describe("write facade contract: real project service through rpc content methods", () => {
  let tmpDir: string;
  let project: TestProject;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-facade-contract-"));
    project = await openTestProject(tmpDir, { projectName: "Contract" });
  });

  afterAll(async () => {
    await closeTestProject(project);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const call = (method: string, params: Record<string, unknown>) => project.call(method, params);

  it("content.save writeFile: user files are writable through the real facade", async () => {
    const frame = await call("content.save", { path: "chapters/one.md", content: "# One" });
    expect(frame).toMatchObject({ type: "result", ok: true });
    expect(frame.data).toEqual({ ok: true });
    expect(fs.readFileSync(path.join(tmpDir, "chapters/one.md"), "utf-8")).toBe("# One");
  });

  it("content.mkdir and content.touch createEntry: mkdir and touch work through the real facade", async () => {
    const mkdir = await call("content.mkdir", { path: "newdir" });
    expect(mkdir).toMatchObject({ type: "result", ok: true });
    expect(fs.statSync(path.join(tmpDir, "newdir")).isDirectory()).toBe(true);

    const touch = await call("content.touch", { path: "newdir/f.md" });
    expect(touch).toMatchObject({ type: "result", ok: true });
    expect(fs.readFileSync(path.join(tmpDir, "newdir/f.md"), "utf-8")).toBe("");
  });

  it("content.touch createEntry conflict maps to app error 102", async () => {
    const frame = await call("content.touch", { path: "newdir/f.md" });
    expect(frame).toMatchObject({ type: "result", ok: false, error: { code: 102 } });
  });

  it("content.delete deletePath: removes entries through the real facade; missing is ok", async () => {
    const frame = await call("content.delete", { path: "newdir/f.md" });
    expect(frame).toMatchObject({ type: "result", ok: true });
    expect(fs.existsSync(path.join(tmpDir, "newdir/f.md"))).toBe(false);

    const missing = await call("content.delete", {
      path: "never-there.md",
    });
    expect(missing).toMatchObject({ type: "result", ok: true });

    const deleteRoot = await call("content.delete", { path: "." });
    expect(deleteRoot).toMatchObject({ type: "result", ok: false, error: { code: 101 } });
  });

  it("content.rename renamePath: renames through the real facade, case-only renames pass", async () => {
    await call("content.save", {
      path: "newdir/renamed.md",
      content: "x",
    });
    const frame = await call("content.rename", {
      path: "newdir/renamed.md",
      to: "newdir/final.md",
    });
    expect(frame).toMatchObject({ type: "result", ok: true });
    expect(fs.existsSync(path.join(tmpDir, "newdir/final.md"))).toBe(true);

    fs.writeFileSync(path.join(tmpDir, "newdir/case.md"), "x");
    const caseOnly = await call("content.rename", {
      path: "newdir/case.md",
      to: "newdir/CASE.md",
    });
    expect(caseOnly).toMatchObject({ type: "result", ok: true });
    const kept =
      fs.existsSync(path.join(tmpDir, "newdir/case.md")) ||
      fs.existsSync(path.join(tmpDir, "newdir/CASE.md"));
    expect(kept).toBe(true);
  });

  it("content.rename: cross-directory surfaces as invalid params, missing source 100, existing destination 102, denied path 101", async () => {
    const crossDir = await call("content.rename", {
      path: "newdir/final.md",
      to: "elsewhere/final.md",
    });
    expect(crossDir).toMatchObject({ type: "result", ok: false, error: { code: -32602 } });

    const missing = await call("content.rename", {
      path: "nope.md",
      to: "nope2.md",
    });
    expect(missing).toMatchObject({ type: "result", ok: false, error: { code: 100 } });

    await call("content.touch", { path: "newdir/taken.md" });
    const conflict = await call("content.rename", {
      path: "newdir/final.md",
      to: "newdir/taken.md",
    });
    expect(conflict).toMatchObject({ type: "result", ok: false, error: { code: 102 } });

    fs.writeFileSync(path.join(tmpDir, "root-taken.md"), "x");
    const denied = await call("content.rename", {
      path: "root-taken.md",
      to: ".spherse/project.yaml",
    });
    expect(denied).toMatchObject({ type: "result", ok: false, error: { code: 101 } });
  });

  it("content.touch creating an entry literally named 'rename' still works", async () => {
    const frame = await call("content.touch", { path: "rename" });
    expect(frame).toMatchObject({ type: "result", ok: true });
    expect(fs.existsSync(path.join(tmpDir, "rename"))).toBe(true);
  });

  it("content.save still denies engine-internal paths via real policy (101)", async () => {
    const frame = await call("content.save", {
      path: ".spherse/project.yaml",
      content: "id: hacked",
    });
    expect(frame).toMatchObject({ type: "result", ok: false, error: { code: 101 } });
    expect(fs.readFileSync(path.join(tmpDir, ".spherse/project.yaml"), "utf-8")).not.toContain("hacked");
  });
});
