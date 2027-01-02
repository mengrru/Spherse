import { createHash, randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { installMiniRpcHook, rpcCall, setupMiniRpc } from "./helpers/mini-rpc";

const __dirname = dirname(fileURLToPath(import.meta.url));
const BROWSER_PKG_DIR = resolve(__dirname, "..");
const browserRequire = createRequire(resolve(BROWSER_PKG_DIR, "package.json"));

interface MockFileRecord {
  path: string;
  deleted: boolean;
  sha256?: string;
  sizeBytes: number;
  revision: number;
  updatedBy: string;
  updatedAt: string;
}

interface MockSpace {
  id: string;
  name: string;
  role: "owner" | "editor" | "viewer";
  headRevision: number;
  createdAt: string;
  updatedAt: string;
  files: Map<string, MockFileRecord>;
  blobs: Map<string, { state: "pending" | "ready"; bytes?: Buffer; sizeBytes: number }>;
}

interface MockCloudServer {
  readonly baseUrl: string;
  readonly spaces: Map<string, MockSpace>;
  pushRemoteFile(spaceId: string, path: string, content: string): void;
  close(): Promise<void>;
}

function sha256Hex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolveBody(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function startMockCloudServer(): Promise<MockCloudServer> {
  const spaces = new Map<string, MockSpace>();
  const userId = "22222222-2222-4222-8222-222222222222";
  let baseUrl = "";

  const summaryOf = (sp: MockSpace) => {
    let storageBytes = 0;
    let activeFileCount = 0;
    for (const f of sp.files.values()) {
      if (!f.deleted) {
        storageBytes += f.sizeBytes;
        activeFileCount += 1;
      }
    }
    return {
      id: sp.id,
      name: sp.name,
      role: sp.role,
      headRevision: sp.headRevision,
      storageBytes,
      activeFileCount,
      createdAt: sp.createdAt,
      updatedAt: sp.updatedAt,
    };
  };

  const quotaOf = () => {
    let usedBytes = 0;
    for (const sp of spaces.values()) {
      usedBytes += summaryOf(sp).storageBytes;
    }
    return {
      usedBytes,
      maxUserBytes: 1_073_741_824,
      maxSpaceBytes: 524_288_000,
      maxFileBytes: 20_971_520,
      spaceCount: spaces.size,
      maxSpacesPerUser: 20,
    };
  };

  const sendJson = (res: http.ServerResponse, status: number, payload: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(payload));
  };

  const server = http.createServer((req, res) => {
    void (async () => {
      const origin = req.headers.origin ?? "*";
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Content-Type, Accept, Authorization, X-Spherse-Client, x-amz-checksum-sha256",
      );
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");

      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const pathname = url.pathname;

      if (req.method === "GET" && pathname === "/v1/auth/me") {
        sendJson(res, 200, {
          authenticated: true,
          user: {
            id: userId,
            email: "e2e@example.com",
            displayName: "E2E User",
            avatarUrl: null,
            provider: "github",
          },
        });
        return;
      }

      if (req.method === "GET" && pathname === "/v1/credits/balance") {
        sendJson(res, 200, {
          balanceMicro: 1_000_000,
          reservedMicro: 0,
          initialGrantMicro: 1_000_000,
          scale: 1_000_000,
          currency: "credits",
        });
        return;
      }

    if (req.method === "GET" && pathname === "/v1/spaces") {
      sendJson(res, 200, {
        spaces: [...spaces.values()].map(summaryOf),
        quota: quotaOf(),
      });
      return;
    }

    if (req.method === "POST" && pathname === "/v1/spaces") {
      const body = JSON.parse((await readBody(req)).toString("utf8")) as { name: string };
      const now = new Date().toISOString();
      const sp: MockSpace = {
        id: randomUUID(),
        name: body.name || "Space",
        role: "owner",
        headRevision: 0,
        createdAt: now,
        updatedAt: now,
        files: new Map(),
        blobs: new Map(),
      };
      spaces.set(sp.id, sp);
      sendJson(res, 201, { space: summaryOf(sp) });
      return;
    }

    const blobMatch = /^\/r2\/([^/]+)\/([0-9a-f]{64})$/.exec(pathname);
    if (blobMatch) {
      const [, spaceId, sha] = blobMatch;
      const sp = spaces.get(spaceId);
      if (!sp) {
        res.writeHead(404);
        res.end();
        return;
      }
      if (req.method === "PUT") {
        const bytes = await readBody(req);
        sp.blobs.set(sha, { state: "pending", bytes, sizeBytes: bytes.byteLength });
        res.writeHead(200);
        res.end();
        return;
      }
      if (req.method === "GET") {
        const rec = sp.blobs.get(sha);
        if (!rec?.bytes) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        res.end(rec.bytes);
        return;
      }
    }

    const spaceMatch = /^\/v1\/spaces\/([^/]+)(?:\/(.*))?$/.exec(pathname);
    if (spaceMatch) {
      const [, spaceId, tail = ""] = spaceMatch;
      const sp = spaces.get(spaceId);
      if (!sp) {
        sendJson(res, 404, { error: { code: "space_not_found", message: "Space not found" } });
        return;
      }

      if (req.method === "GET" && tail === "") {
        sendJson(res, 200, { space: summaryOf(sp), quota: quotaOf() });
        return;
      }
      if (req.method === "DELETE" && tail === "") {
        spaces.delete(spaceId);
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.method === "GET" && tail === "changes") {
        const since = Number.parseInt(url.searchParams.get("since") ?? "0", 10) || 0;
        const entries = [...sp.files.values()].filter((f) => f.revision > since);
        sendJson(res, 200, {
          headRevision: sp.headRevision,
          role: sp.role,
          resetRequired: false,
          entries,
          hasMore: false,
        });
        return;
      }
      if (req.method === "POST" && tail === "blobs/presign-upload") {
        const body = JSON.parse((await readBody(req)).toString("utf8")) as {
          blobs: Array<{ sha256: string; sizeBytes: number }>;
        };
        const results = body.blobs.map((b) => {
          const existing = sp.blobs.get(b.sha256);
          if (existing?.state === "ready") {
            return { sha256: b.sha256, status: "exists" as const };
          }
          sp.blobs.set(b.sha256, { state: "pending", sizeBytes: b.sizeBytes });
          return {
            sha256: b.sha256,
            status: "upload" as const,
            uploadUrl: `${baseUrl}/r2/${spaceId}/${b.sha256}`,
            method: "PUT" as const,
            headers: { "Content-Type": "application/octet-stream" },
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
          };
        });
        sendJson(res, 200, { results });
        return;
      }
      if (req.method === "POST" && tail === "blobs/presign-download") {
        const body = JSON.parse((await readBody(req)).toString("utf8")) as {
          sha256s: string[];
        };
        const urls: Record<string, { downloadUrl: string; sizeBytes: number; expiresAt: string }> =
          {};
        for (const sha of body.sha256s) {
          const rec = sp.blobs.get(sha);
          if (!rec?.bytes) {
            sendJson(res, 404, { error: { code: "blob_not_found", message: "Blob not found" } });
            return;
          }
          urls[sha] = {
            downloadUrl: `${baseUrl}/r2/${spaceId}/${sha}`,
            sizeBytes: rec.sizeBytes,
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
          };
        }
        sendJson(res, 200, { urls });
        return;
      }
      if (req.method === "POST" && tail === "commits") {
        const body = JSON.parse((await readBody(req)).toString("utf8")) as {
          baseRevision: number;
          spaceName?: string;
          ops: Array<
            | { op: "upsert"; path: string; sha256: string; sizeBytes: number }
            | { op: "delete"; path: string }
          >;
        };
        if (body.baseRevision !== sp.headRevision) {
          sendJson(res, 409, {
            error: { code: "revision_conflict", message: "Revision conflict" },
            headRevision: sp.headRevision,
          });
          return;
        }
        const nextRev = sp.headRevision + 1;
        const now = new Date().toISOString();
        for (const op of body.ops) {
          if (op.op === "delete") {
            sp.files.set(op.path, {
              path: op.path,
              deleted: true,
              sizeBytes: 0,
              revision: nextRev,
              updatedBy: userId,
              updatedAt: now,
            });
          } else {
            if (op.sizeBytes > 0) {
              const b = sp.blobs.get(op.sha256);
              if (b) b.state = "ready";
            }
            sp.files.set(op.path, {
              path: op.path,
              deleted: false,
              sha256: op.sha256,
              sizeBytes: op.sizeBytes,
              revision: nextRev,
              updatedBy: userId,
              updatedAt: now,
            });
          }
        }
        sp.headRevision = nextRev;
        if (body.spaceName) sp.name = body.spaceName;
        sp.updatedAt = now;
        sendJson(res, 200, {
          revision: nextRev,
          headRevision: nextRev,
          storageBytes: summaryOf(sp).storageBytes,
          idempotentReplay: false,
        });
        return;
      }
    }

      res.writeHead(404);
      res.end();
    })().catch((err) => {
      if (!res.headersSent) {
        sendJson(res, 500, {
          error: {
            code: "internal_error",
            message: err instanceof Error ? err.message : String(err),
          },
        });
      } else {
        res.end();
      }
    });
  });

  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    spaces,
    pushRemoteFile(spaceId: string, path: string, content: string) {
      const sp = spaces.get(spaceId);
      if (!sp) throw new Error(`Space ${spaceId} not found`);
      const bytes = Buffer.from(content, "utf8");
      const sha = sha256Hex(bytes);
      sp.blobs.set(sha, { state: "ready", bytes, sizeBytes: bytes.byteLength });
      sp.headRevision += 1;
      sp.files.set(path, {
        path,
        deleted: false,
        sha256: sha,
        sizeBytes: bytes.byteLength,
        revision: sp.headRevision,
        updatedBy: userId,
        updatedAt: new Date().toISOString(),
      });
    },
    close: () =>
      new Promise<void>((resolveClose) => {
        server.closeAllConnections?.();
        server.close(() => resolveClose());
      }),
  };
}

function killChildProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      void 0;
    }
  }
  try {
    child.kill(signal);
  } catch {
    void 0;
  }
}

async function stopViteChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolveExit) => {
    child.once("exit", () => resolveExit());
  });
  killChildProcessGroup(child, "SIGTERM");
  const timedOut = await Promise.race([
    exited.then(() => false),
    new Promise<boolean>((r) => setTimeout(() => r(true), 5_000)),
  ]);
  if (timedOut && child.exitCode === null && child.signalCode === null) {
    killChildProcessGroup(child, "SIGKILL");
    await Promise.race([exited, new Promise<void>((r) => setTimeout(r, 2_000))]);
  }
}

async function startViteWithCloudUrl(
  cloudApiBaseUrl: string,
): Promise<{ url: string; close: () => Promise<void> }> {
  const probe = http.createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((r) => probe.close(() => r()));

  const viteBin = resolve(dirname(browserRequire.resolve("vite/package.json")), "bin/vite.js");
  const child: ChildProcess = spawn(
    process.execPath,
    [viteBin, "--port", String(port), "--strictPort", "--host", "127.0.0.1"],
    {
      cwd: BROWSER_PKG_DIR,
      env: { ...process.env, VITE_CLOUD_API_BASE_URL: cloudApiBaseUrl },
      stdio: "pipe",
      detached: true,
    },
  );

  let outputTail = "";
  const appendTail = (chunk: Buffer | string) => {
    outputTail = (outputTail + String(chunk)).slice(-4096);
  };
  child.stdout?.on("data", appendTail);
  child.stderr?.on("data", appendTail);

  const exitState: { info: { code: number | null; signal: NodeJS.Signals | null } | null } = {
    info: null,
  };
  child.once("exit", (code, signal) => {
    exitState.info = { code, signal };
  });

  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (exitState.info !== null) {
      throw new Error(
        `Vite server exited prematurely (code=${exitState.info.code}, signal=${exitState.info.signal}):\n${outputTail}`,
      );
    }
    try {
      const res = await fetch(url);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      void 0;
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  if (!ready) {
    await stopViteChild(child);
    throw new Error(`Timed out waiting for Vite server at ${url}:\n${outputTail}`);
  }

  return {
    url,
    close: () => stopViteChild(child),
  };
}

test.describe("Browser Space Cloud Sync E2E", () => {
  test("enables cloud sync on Device A, pulls space from cloud on Device B, and resolves concurrent conflict with one click", async ({
    browser,
  }) => {
    let cloud: MockCloudServer | null = null;
    let appServer: { url: string; close: () => Promise<void> } | null = null;

    try {
      cloud = await startMockCloudServer();
      appServer = await startViteWithCloudUrl(cloud.baseUrl);
      const ctxA = await browser.newContext({ locale: "en-US" });
      const pageA = await ctxA.newPage();
      await pageA.addInitScript(() => {
        localStorage.setItem("spherse:prefs", JSON.stringify({ locale: "en", tabsEnabled: false, theme: "system" }));
      });
      await pageA.goto(appServer.url);

      await pageA.getByRole("button", { name: /Quick Start/i }).click();
      await expect(pageA).toHaveURL(/#\/project\/[^/]+/, { timeout: 20_000 });

      await pageA.locator("[data-project-switcher]").click();
      await pageA.getByRole("menuitem", { name: /Space Settings|Project Settings|Settings/i }).hover();
      await pageA.getByRole("menuitem", { name: /Cloud Sync/i }).click();

      await pageA.getByRole("button", { name: /Enable Cloud Sync/i }).click();
      await expect(pageA.getByText(/Synced/i).first()).toBeVisible({ timeout: 15_000 });
      await expect(pageA.getByText(/Revision r1/i)).toBeVisible();

      expect(cloud.spaces.size).toBe(1);
      const [cloudSpaceId] = [...cloud.spaces.keys()];
      cloud.pushRemoteFile(cloudSpaceId, "shared-note.md", "Initial remote note");

      await ctxA.close();

      const ctxB = await browser.newContext({ locale: "en-US" });
      const pageB = await ctxB.newPage();
      await installMiniRpcHook(pageB);
      await pageB.addInitScript(() => {
        localStorage.setItem("spherse:prefs", JSON.stringify({ locale: "en", tabsEnabled: false, theme: "system" }));
      });
      await pageB.goto(appServer.url);
      await setupMiniRpc(pageB);

      await pageB.getByRole("button", { name: /Open from Cloud/i }).click();
      await pageB.getByRole("button", { name: /Pull & Open/i }).click();
      await expect(pageB).toHaveURL(/#\/project\/[^/]+/, { timeout: 20_000 });
      const projectIdMatch = /#\/project\/([^/?#]+)/.exec(pageB.url());
      expect(projectIdMatch).not.toBeNull();
      const projectIdB = projectIdMatch![1];

      await pageB.locator("[data-project-switcher]").click();
      await pageB.getByRole("menuitem", { name: /Space Settings|Project Settings|Settings/i }).hover();
      await pageB.getByRole("menuitem", { name: /Cloud Sync/i }).click();
      await expect(pageB.getByText(/Revision r2/i)).toBeVisible({ timeout: 15_000 });

      cloud.pushRemoteFile(
        cloudSpaceId,
        ".spherse/project.yaml",
        "created: 1\nname: Cloud Renamed World\n",
      );
      cloud.pushRemoteFile(cloudSpaceId, "shared-note.md", "Remote conflicting edit");
      await rpcCall(pageB, "content.save", {
        projectId: projectIdB,
        path: "shared-note.md",
        content: "Local Device B edit",
      });

      await pageB.getByRole("button", { name: /Sync Now/i }).click();
      await expect(pageB.getByText(/Pending Sync Conflicts \(1\)/i)).toBeVisible({
        timeout: 15_000,
      });
      await expect(pageB.getByRole("dialog").getByText("shared-note.md")).toBeVisible();

      await pageB.getByRole("button", { name: /Keep Local/i }).click();
      await expect(pageB.getByText(/Pending Sync Conflicts/i)).not.toBeVisible({ timeout: 15_000 });

      const finalContent = await rpcCall<{ content: string }>(pageB, "content.read", {
        projectId: projectIdB,
        path: "shared-note.md",
      });
      expect(finalContent.content).toBe("Local Device B edit");

      await pageB.keyboard.press("Escape");
      await expect(pageB.locator("[data-project-switcher]")).toContainText("Cloud Renamed World", {
        timeout: 10_000,
      });

      await ctxB.close();
    } finally {
      await appServer?.close();
      await cloud?.close();
    }
  });
});
