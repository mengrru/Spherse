import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { createMultiProjectServer, redactPreviewUrl, type MultiProjectServer } from "../index.js";
import { PreviewTicketManager } from "../preview-tickets.js";

describe("PreviewTicketManager", () => {
  it("issues per-project tickets, enforces TTL and max cap, and revokes by project", () => {
    let clock = 1_000_000;
    const mgr = new PreviewTicketManager({ ttlMs: 1_000, maxPerProject: 2, now: () => clock });
    const t1 = mgr.issue("p1");
    const t2 = mgr.issue("p1");
    const tOther = mgr.issue("p2");

    expect(mgr.verify(t1.ticket, "p1")).toBe(true);
    expect(mgr.verify(t1.ticket, "p2")).toBe(false);
    expect(mgr.verify(t2.ticket, "p1")).toBe(true);
    expect(mgr.verify(tOther.ticket, "p2")).toBe(true);

    const t3 = mgr.issue("p1");
    expect(mgr.verify(t1.ticket, "p1")).toBe(false);
    expect(mgr.verify(t2.ticket, "p1")).toBe(true);
    expect(mgr.verify(t3.ticket, "p1")).toBe(true);

    clock += 1_001;
    expect(mgr.verify(t2.ticket, "p1")).toBe(false);
    expect(mgr.verify(t3.ticket, "p1")).toBe(false);

    const t4 = mgr.issue("p2");
    expect(mgr.verify(t4.ticket, "p2")).toBe(true);
    mgr.revokeProject("p2");
    expect(mgr.verify(t4.ticket, "p2")).toBe(false);
  });
});

describe("redactPreviewUrl", () => {
  it("redacts query strings, __auth tokens, and __ticket tokens", () => {
    expect(redactPreviewUrl("/api/projects/p1/preview/__auth/secret123/index.html?v=1")).toBe(
      "/api/projects/p1/preview/__auth/<redacted>/index.html?<redacted>",
    );
    expect(redactPreviewUrl("/api/projects/p1/preview/__ticket/tkt999/a/b.json")).toBe(
      "/api/projects/p1/preview/__ticket/<redacted>/a/b.json",
    );
  });
});

describe("scoped preview ticket end-to-end security", () => {
  const MASTER_TOKEN = "master-secret-token-xyz";
  let server: MultiProjectServer;
  let baseUrl: string;
  let wsBaseUrl: string;
  let tmpRoot1: string;
  let tmpRoot2: string;
  let project1Id: string;
  let project2Id: string;

  beforeAll(async () => {
    tmpRoot1 = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-tkt-p1-"));
    tmpRoot2 = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-tkt-p2-"));
    fs.writeFileSync(path.join(tmpRoot1, "card.html"), "<html><head></head><body>ok</body></html>");
    fs.writeFileSync(path.join(tmpRoot1, "data.json"), '{"hello":"world"}');
    fs.writeFileSync(path.join(tmpRoot1, "icon.svg"), "<svg></svg>");
    fs.writeFileSync(path.join(tmpRoot2, "secret.json"), '{"other":"project"}');

    server = await createMultiProjectServer({ auth: { accessToken: MASTER_TOKEN }, port: 0 });
    const addr = server.fastify.server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsBaseUrl = `ws://127.0.0.1:${addr.port}`;

    project1Id = (await server.registry.register(tmpRoot1)).projectId;
    project2Id = (await server.registry.register(tmpRoot2)).projectId;
  });

  afterAll(async () => {
    await server.close();
    fs.rmSync(tmpRoot1, { recursive: true, force: true });
    fs.rmSync(tmpRoot2, { recursive: true, force: true });
  });

  it("requires master token for POST /preview-ticket and accepts bodyless POST", async () => {
    const unauth = await fetch(`${baseUrl}/api/projects/${project1Id}/preview-ticket`, {
      method: "POST",
    });
    expect(unauth.status).toBe(401);

    const ok = await fetch(`${baseUrl}/api/projects/${project1Id}/preview-ticket`, {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER_TOKEN}` },
    });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { ticket: string; expiresAt: number };
    expect(typeof body.ticket).toBe("string");
    expect(body.ticket.length).toBeGreaterThan(20);
    expect(body.expiresAt).toBeGreaterThan(Date.now());
  });

  it("allows scoped preview reads with CORS * and sandbox CSP, but blocks cross-project, API, and WS RPC", async () => {
    const issued = await fetch(`${baseUrl}/api/projects/${project1Id}/preview-ticket`, {
      method: "POST",
      headers: { Authorization: `Bearer ${MASTER_TOKEN}` },
    });
    const { ticket } = (await issued.json()) as { ticket: string };

    const htmlRes = await fetch(
      `${baseUrl}/api/projects/${project1Id}/preview/__ticket/${encodeURIComponent(ticket)}/card.html`,
      { headers: { Origin: "null" } },
    );
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("access-control-allow-origin")).toBe("*");
    expect(htmlRes.headers.get("content-security-policy")).toBe("sandbox allow-scripts allow-forms");
    expect(htmlRes.headers.get("x-content-type-options")).toBe("nosniff");

    const svgRes = await fetch(
      `${baseUrl}/api/projects/${project1Id}/preview/__ticket/${encodeURIComponent(ticket)}/icon.svg`,
      { headers: { Origin: "null" } },
    );
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get("content-security-policy")).toBe("sandbox");
    expect(svgRes.headers.get("x-content-type-options")).toBe("nosniff");

    const jsonRes = await fetch(
      `${baseUrl}/api/projects/${project1Id}/preview/__ticket/${encodeURIComponent(ticket)}/data.json`,
      { headers: { Origin: "null" } },
    );
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.headers.get("access-control-allow-origin")).toBe("*");
    expect(await jsonRes.json()).toEqual({ hello: "world" });

    const crossProject = await fetch(
      `${baseUrl}/api/projects/${project2Id}/preview/__ticket/${encodeURIComponent(ticket)}/secret.json`,
      { headers: { Origin: "null" } },
    );
    expect(crossProject.status).toBe(401);
    expect(crossProject.headers.get("access-control-allow-origin")).toBeNull();

    const apiBearer = await fetch(`${baseUrl}/api/projects/${project1Id}/download/data.json`, {
      headers: { Authorization: `Bearer ${ticket}`, Origin: "null" },
    });
    expect(apiBearer.status).toBe(401);
    expect(apiBearer.headers.get("access-control-allow-origin")).toBeNull();

    const apiQuery = await fetch(
      `${baseUrl}/api/projects/${project1Id}/download/data.json?token=${encodeURIComponent(ticket)}`,
      { headers: { Origin: "null" } },
    );
    expect(apiQuery.status).toBe(401);

    const reissueWithTicket = await fetch(`${baseUrl}/api/projects/${project1Id}/preview-ticket`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ticket}` },
    });
    expect(reissueWithTicket.status).toBe(401);

    const wsRejected = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`${wsBaseUrl}/ws/rpc?token=${encodeURIComponent(ticket)}`);
      ws.on("unexpected-response", (_req, res) => {
        resolve(res.statusCode === 401);
      });
      ws.on("open", () => {
        ws.close();
        resolve(false);
      });
      ws.on("error", () => resolve(true));
    });
    expect(wsRejected).toBe(true);
  });

  it("revokes tickets when a project is removed from the registry", async () => {
    const tmpRoot3 = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-tkt-p3-"));
    fs.writeFileSync(path.join(tmpRoot3, "a.json"), "{}");
    try {
      const { projectId } = await server.registry.register(tmpRoot3);
      const issued = await fetch(`${baseUrl}/api/projects/${projectId}/preview-ticket`, {
        method: "POST",
        headers: { Authorization: `Bearer ${MASTER_TOKEN}` },
      });
      const { ticket } = (await issued.json()) as { ticket: string };

      const before = await fetch(
        `${baseUrl}/api/projects/${projectId}/preview/__ticket/${encodeURIComponent(ticket)}/a.json`,
      );
      expect(before.status).toBe(200);

      await server.registry.remove(projectId);

      const after = await fetch(
        `${baseUrl}/api/projects/${projectId}/preview/__ticket/${encodeURIComponent(ticket)}/a.json`,
      );
      expect(after.status).toBe(401);
    } finally {
      fs.rmSync(tmpRoot3, { recursive: true, force: true });
    }
  });
});
