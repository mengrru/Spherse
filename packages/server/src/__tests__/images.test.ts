import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RpcErrorCode } from "@spherse/contracts";
import { closeTestProject, openTestProject, type TestProject } from "./test-core.js";

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("images.export RPC group (real ProjectService contract)", () => {
  let tmpDir: string;
  let project: TestProject;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-images-export-"));
    project = await openTestProject(tmpDir, { projectName: "Images" });
    fs.mkdirSync(path.join(tmpDir, ".spherse/generated-images"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".spherse/generated-images/gen.png"), PNG_BYTES);
  });

  afterAll(async () => {
    await closeTestProject(project);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("exports using a relative destination resolved against project root (not process.cwd)", async () => {
    const frame = await project.call("images.export", {
      src: ".spherse/generated-images/gen.png",
      dest: "exports/out-rel.png",
    });
    expect(frame).toMatchObject({ type: "result", ok: true, data: { ok: true } });
    expect(fs.readFileSync(path.join(tmpDir, "exports/out-rel.png")).equals(PNG_BYTES)).toBe(true);
  });

  it("exports using an absolute destination inside project root", async () => {
    const destAbs = path.join(tmpDir, "exports/out-abs.png");
    const frame = await project.call("images.export", {
      src: ".spherse/generated-images/gen.png",
      dest: destAbs,
    });
    expect(frame).toMatchObject({ type: "result", ok: true, data: { ok: true } });
    expect(fs.readFileSync(destAbs).equals(PNG_BYTES)).toBe(true);
  });

  it("rejects destinations escaping project root, drive-relative paths, and project root itself", async () => {
    for (const dest of [
      "../escape.png",
      path.join(os.tmpdir(), "outside-export.png"),
      "C:drive-relative.png",
      ".",
      tmpDir,
    ]) {
      const frame = await project.call("images.export", {
        src: ".spherse/generated-images/gen.png",
        dest,
      });
      expect(frame, `dest=${dest}`).toMatchObject({
        type: "result",
        ok: false,
        error: { code: RpcErrorCode.AppAccessDenied },
      });
    }
  });

  it("returns AppNotFound when the source image does not exist and InvalidParams on invalid payload", async () => {
    const missing = await project.call("images.export", {
      src: ".spherse/generated-images/missing.png",
      dest: "exports/missing.png",
    });
    expect(missing).toMatchObject({
      type: "result",
      ok: false,
      error: { code: RpcErrorCode.AppNotFound },
    });

    const bad = await project.call("images.export", { src: "" });
    expect(bad).toMatchObject({
      type: "result",
      ok: false,
      error: { code: RpcErrorCode.InvalidParams },
    });
  });
});
