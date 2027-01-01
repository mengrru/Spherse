import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import multipart from "@fastify/multipart";
import { RpcErrorCode } from "@spherse/contracts";
import { registerAttachmentsRoutes } from "../routes/attachments.js";
import type { ProjectRecord, ProjectRegistry } from "../registry.js";
import { closeTestProject, openTestProject, type TestProject } from "./test-core.js";

declare module "fastify" {
  interface FastifyRequest {
    project?: ProjectRecord;
  }
}

describe("write facade contract: real project service through real routes and RPC groups", () => {
  let tmpDir: string;
  let project: TestProject;
  let app: FastifyInstance;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-facade-contract-"));
    project = await openTestProject(tmpDir, { projectName: "Contract" });

    app = Fastify();
    await app.register(multipart, { limits: { fileSize: 1024 * 1024 } });
    app.addHook("preHandler", async (req: FastifyRequest) => {
      req.project = project;
    });
    registerAttachmentsRoutes(app, {} as ProjectRegistry);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await closeTestProject(project);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("attachments upload writeBinaryFile + attachments.delete RPC: real facade end-to-end", async () => {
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

    const del = await project.call("attachments.delete", { path: json.path });
    expect(del).toMatchObject({ type: "result", ok: true, data: { ok: true } });
    expect(fs.existsSync(path.join(tmpDir, json.path))).toBe(false);
  });

  it("attachments.delete denies deleting outside attachments dir", async () => {
    const res = await project.call("attachments.delete", { path: ".spherse/attachments" });
    expect(res).toMatchObject({
      type: "result",
      ok: false,
      error: { code: RpcErrorCode.AppAccessDenied },
    });
  });

  it("images.export copyFileWithin: copies via real facade with policy", async () => {
    fs.mkdirSync(path.join(tmpDir, ".spherse/generated-images"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".spherse/generated-images/x.png"), Buffer.from([1, 2, 3]));
    const frame = await project.call("images.export", {
      src: ".spherse/generated-images/x.png",
      dest: path.join(tmpDir, "export/x.png"),
    });
    expect(frame).toMatchObject({ type: "result", ok: true, data: { ok: true } });
    expect(fs.readFileSync(path.join(tmpDir, "export/x.png"))).toEqual(Buffer.from([1, 2, 3]));
  });

  it("images.export copyFileWithin denies escaping the project root (AppAccessDenied)", async () => {
    const escape = path.join(os.tmpdir(), "spherse-facade-escape.png");
    const frame = await project.call("images.export", {
      src: ".spherse/generated-images/x.png",
      dest: escape,
    });
    expect(frame).toMatchObject({
      type: "result",
      ok: false,
      error: { code: RpcErrorCode.AppAccessDenied },
    });
    expect(fs.existsSync(escape)).toBe(false);
  });

  it("settings.getBasicInfo / updateBasicInfo update real project.yaml and project.getName()", async () => {
    const initial = await project.call("settings.getBasicInfo", {});
    expect(initial).toMatchObject({ type: "result", ok: true, data: { ok: true, name: "Contract" } });

    const updated = await project.call("settings.updateBasicInfo", { name: "  Contract Renamed  " });
    expect(updated).toMatchObject({
      type: "result",
      ok: true,
      data: { ok: true, name: "Contract Renamed" },
    });
    expect(project.handle.project.getName()).toBe("Contract Renamed");
    expect(fs.readFileSync(path.join(tmpDir, ".spherse/project.yaml"), "utf-8")).toContain(
      "name: Contract Renamed",
    );

    const invalid = await project.call("settings.updateBasicInfo", { name: "   " });
    expect(invalid).toMatchObject({
      type: "result",
      ok: false,
      error: { code: RpcErrorCode.InvalidParams },
    });
  });
});
