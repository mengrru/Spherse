import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { registerImagesRoutes } from "../routes/images.js";
import type { ProjectRegistry } from "../registry.js";
import { closeTestProject, openTestProject, type TestProject } from "./test-core.js";

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("images export route (real ProjectService contract)", () => {
  let tmpDir: string;
  let project: TestProject;
  let app: FastifyInstance;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-images-export-"));
    project = await openTestProject(tmpDir, { projectName: "Images" });
    fs.mkdirSync(path.join(tmpDir, ".spherse/generated-images"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".spherse/generated-images/gen.png"), PNG_BYTES);

    app = Fastify();
    app.addHook("preHandler", async (req: FastifyRequest) => {
      req.project = project;
    });
    registerImagesRoutes(app, {} as ProjectRegistry);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await closeTestProject(project);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("exports using a relative destination resolved against project root (not process.cwd)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/projects/p1/images/export",
      payload: { src: ".spherse/generated-images/gen.png", dest: "exports/out-rel.png" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(fs.readFileSync(path.join(tmpDir, "exports/out-rel.png")).equals(PNG_BYTES)).toBe(true);
  });

  it("exports using an absolute destination inside project root", async () => {
    const destAbs = path.join(tmpDir, "exports/out-abs.png");
    const res = await app.inject({
      method: "POST",
      url: "/api/projects/p1/images/export",
      payload: { src: ".spherse/generated-images/gen.png", dest: destAbs },
    });
    expect(res.statusCode).toBe(200);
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
      const res = await app.inject({
        method: "POST",
        url: "/api/projects/p1/images/export",
        payload: { src: ".spherse/generated-images/gen.png", dest },
      });
      expect(res.statusCode, `dest=${dest}`).toBe(403);
    }
  });

  it("returns 404 when the source image does not exist and 400 on invalid payload", async () => {
    const missing = await app.inject({
      method: "POST",
      url: "/api/projects/p1/images/export",
      payload: { src: ".spherse/generated-images/missing.png", dest: "exports/missing.png" },
    });
    expect(missing.statusCode).toBe(404);

    const bad = await app.inject({
      method: "POST",
      url: "/api/projects/p1/images/export",
      payload: { src: "" },
    });
    expect(bad.statusCode).toBe(400);
  });
});
