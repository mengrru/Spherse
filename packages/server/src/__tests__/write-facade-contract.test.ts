import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import type { ProjectRuntime } from "@spherse/core";
import { registerImagesRoutes } from "../routes/images.js";
import { registerAttachmentsRoutes } from "../routes/attachments.js";
import multipart from "@fastify/multipart";
import type { ProjectRegistry } from "../registry.js";
import { closeTestProject, openTestProject, type TestProject } from "./test-core.js";

declare module "fastify" {
  interface FastifyRequest {
    projectCtx?: { projectManager: import("@spherse/core").ProjectManager };
  }
}

describe("write facade contract: real ProjectManager through real routes", () => {
  let tmpDir: string;
  let project: TestProject;
  let runtime: ProjectRuntime;
  let pm: import("@spherse/core").ProjectManager;
  let app: FastifyInstance;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-facade-contract-"));
    project = await openTestProject(tmpDir, { projectName: "Contract" });
    runtime = project.runtime;
    pm = runtime.projectManager;

    app = Fastify();
    await app.register(multipart, { limits: { fileSize: 1024 * 1024 } });
    app.addHook("preHandler", async (req: FastifyRequest) => {
      req.projectCtx = { projectManager: pm };
    });
    registerImagesRoutes(app, {} as ProjectRegistry);
    registerAttachmentsRoutes(app, {} as ProjectRegistry);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await closeTestProject(project);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("attachments upload writeBinaryFile: attachments dir passes real SRV_WRITE (C1 seam)", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const boundary = "----contract";
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="c.png"\r\nContent-Type: image/png\r\n\r\n`,
      ),
      png,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const res = await app.inject({
      method: "POST",
      url: "/api/projects/p1/attachments",
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: body,
    });
    expect(res.statusCode).toBe(200);
    const json = res.json() as { path: string };
    expect(fs.existsSync(path.join(tmpDir, json.path))).toBe(true);
  });

  it("attachments delete deletePath: uploaded file removable through real facade", async () => {
    const target = ".spherse/attachments/c.png";
    const res = await app.inject({
      method: "DELETE",
      url: "/api/projects/p1/attachments",
      payload: { path: target },
    });
    expect(res.statusCode).toBe(200);
    expect(fs.existsSync(path.join(tmpDir, target))).toBe(false);
  });

  it("images export copyFileWithin: copies via real facade with policy", async () => {
    fs.mkdirSync(path.join(tmpDir, ".spherse/generated-images"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".spherse/generated-images/x.png"), Buffer.from([1, 2, 3]));
    const res = await app.inject({
      method: "POST",
      url: "/api/projects/p1/images/export",
      payload: { src: ".spherse/generated-images/x.png", dest: path.join(tmpDir, "export/x.png") },
    });
    expect(res.statusCode).toBe(200);
    expect(fs.readFileSync(path.join(tmpDir, "export/x.png"))).toEqual(Buffer.from([1, 2, 3]));
  });

  it("images export copyFileWithin denies escaping the project root (403)", async () => {
    const escape = path.join(os.tmpdir(), "spherse-facade-escape.png");
    const res = await app.inject({
      method: "POST",
      url: "/api/projects/p1/images/export",
      payload: { src: ".spherse/generated-images/x.png", dest: escape },
    });
    expect(res.statusCode).toBe(403);
    expect(fs.existsSync(escape)).toBe(false);
  });
});
