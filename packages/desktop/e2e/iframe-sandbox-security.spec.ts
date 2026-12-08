import { expect, test } from "@playwright/test";
import { _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { closeApp } from "./helpers/electron";
import { mockRpcChat, type MockEvent } from "./helpers/chat";
import { createSessionViaRpc } from "./helpers/rpc-real";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, "..");
const mainEntry = path.join(appRoot, "dist", "main", "index.js");
const rendererEntry = path.join(appRoot, "dist", "renderer", "index.html");

const SECURITY_PROBE_HTML = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"></head><body>
<pre id="report">running</pre>
<script>
(async function () {
  const result = {
    origin: window.origin,
    syncRuntime: window.__SPHERSE__ ? window.__SPHERSE__.sessionId : null,
    parentBlocked: false,
    localStorageBlocked: false,
    baseHasTicket: false,
    baseHasAuth: false,
    relativeFetchOk: false,
    apiWithTicketBlocked: false,
  };
  try {
    void window.parent.electronAPI;
    void window.parent.document.title;
  } catch {
    result.parentBlocked = true;
  }
  try {
    void window.localStorage.length;
  } catch {
    result.localStorageBlocked = true;
  }
  const base = document.baseURI || "";
  result.baseHasTicket = base.includes("/__ticket/");
  result.baseHasAuth = base.includes("/__auth/");
  try {
    const res = await fetch("./companion.json");
    if (res.ok) {
      const data = await res.json();
      result.relativeFetchOk = data && data.ok === true;
    }
  } catch {
    result.relativeFetchOk = false;
  }
  const m = base.match(/^(https?:\\/\\/[^/]+)\\/api\\/projects\\/([^/]+)\\/preview\\/__ticket\\/([^/]+)\\//);
  if (m) {
    try {
      const apiRes = await fetch(m[1] + "/api/projects/" + m[2] + "/download/companion.json", {
        headers: { Authorization: "Bearer " + decodeURIComponent(m[3]) },
      });
      result.apiWithTicketBlocked = !apiRes.ok;
    } catch {
      result.apiWithTicketBlocked = true;
    }
  }
  document.getElementById("report").textContent = JSON.stringify(result);
})();
</script>
</body></html>`;

async function createSecurityProject() {
  const root = await mkdtemp(path.join(tmpdir(), "spherse-e2e-sandbox-"));
  await mkdir(path.join(root, ".spherse", "agents", "assistant"), { recursive: true });
  const projectId = Math.random().toString(36).slice(2, 10);
  await writeFile(
    path.join(root, ".spherse", "project.yaml"),
    `id: ${projectId}\nname: SecurityTest\ncreated: ${Date.now()}\ndefaultModel: gemini-2.5-pro\n`,
  );
  await writeFile(path.join(root, "AGENTS.md"), "# Security\n");
  await writeFile(
    path.join(root, ".spherse", "agents", "assistant", "profile.md"),
    [
      "---",
      "id: assistant-1",
      "name: Assistant",
      "type: assistant",
      "model: deepseek-v4-flash",
      "tools: []",
      "---",
      "Test agent.",
      "",
    ].join("\n"),
  );
  await writeFile(path.join(root, "probe.html"), SECURITY_PROBE_HTML);
  await writeFile(path.join(root, "companion.json"), JSON.stringify({ ok: true }));
  return { root, projectId };
}

async function launchApp(project: { root: string; projectId: string }): Promise<{ app: ElectronApplication; page: Page }> {
  const userDataDir = await mkdtemp(path.join(tmpdir(), "spherse-e2e-sandbox-user-"));
  const app = await electron.launch({
    args: [mainEntry, `--user-data-dir=${userDataDir}`],
    cwd: appRoot,
    env: {
      ...process.env,
      NODE_ENV: "test",
      ELECTRON_ENABLE_LOGGING: "1",
      XDG_CONFIG_HOME: userDataDir,
    },
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.waitForLoadState("domcontentloaded");
  await page.evaluate(async ({ id, projectRoot }) => {
    await window.electronAPI.openProject(projectRoot);
    await window.electronAPI.addOpenProject(id, projectRoot);
    await window.electronAPI.setLastActiveProject(id);
  }, { id: project.projectId, projectRoot: project.root });
  return { app, page };
}

function createProbeCardSequence(): MockEvent[] {
  return [
    { type: "agent_start" },
    { type: "turn_start" },
    { type: "message_start", message: { role: "user", content: [{ type: "text", text: "probe" }] } },
    { type: "message_end", message: { role: "user", content: [{ type: "text", text: "probe" }] } },
    {
      type: "tool_execution_start",
      toolCallId: "card-sec-1",
      toolName: "render_card",
      args: { type: "html", file_path: "probe.html" },
    },
    {
      type: "tool_execution_update",
      toolCallId: "card-sec-1",
      toolName: "render_card",
      args: { type: "html", file_path: "probe.html" },
      partialResult: {
        content: [{ type: "text", text: "rendering..." }],
        details: { type: "html", html: SECURITY_PROBE_HTML, file_path: "probe.html" },
      },
    },
    {
      type: "tool_execution_end",
      toolCallId: "card-sec-1",
      toolName: "render_card",
      result: "ok",
      isError: false,
    },
    { type: "message_start", message: { role: "assistant", content: [] } },
    { type: "message_update", message: { role: "assistant", content: [{ type: "text", text: "Done" }] } },
    { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Done" }] } },
    { type: "turn_end", message: { role: "assistant", content: [{ type: "text", text: "Done" }] }, toolResults: [] },
    { type: "agent_end", messages: [] },
  ];
}

test("HtmlCard runs in opaque sandbox without parent/IPC/token escape while keeping sync runtime and relative fetch", async () => {
  const project = await createSecurityProject();
  const { app, page } = await launchApp(project);
  try {
    const port: number = await page.evaluate(() => window.electronAPI.getServerPort());
    const sessionId = await createSessionViaRpc(page, project.projectId, "assistant-1");

    await mockRpcChat(page, port, (chat) => {
      chat.onMessage((message) => {
        if (message.type === "message") {
          for (const event of createProbeCardSequence()) {
            chat.send(event);
          }
        }
      });
    });

    await page.goto(`file://${rendererEntry}?e2e=${Date.now()}#/project/${project.projectId}/chat/${sessionId}`);
    await page.waitForSelector("[data-chat-composer]");
    const textarea = page.locator("[data-chat-composer] textarea");
    await textarea.fill("probe");
    await textarea.press("Enter");

    const iframe = page.locator("[data-chat-cards] iframe").first();
    await expect(iframe).toBeVisible({ timeout: 15_000 });
    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts allow-forms");

    const frame = page.frameLocator("[data-chat-cards] iframe").first();
    await expect(frame.locator("#report")).not.toHaveText("running", { timeout: 15_000 });
    const raw = (await frame.locator("#report").textContent()) ?? "{}";
    const report = JSON.parse(raw) as Record<string, unknown>;

    expect(report).toEqual({
      origin: "null",
      syncRuntime: sessionId,
      parentBlocked: true,
      localStorageBlocked: true,
      baseHasTicket: true,
      baseHasAuth: false,
      relativeFetchOk: true,
      apiWithTicketBlocked: true,
    });
  } finally {
    await closeApp(app);
  }
});

test("ContentView HTML preview enforces opaque sandbox and scoped preview ticket", async () => {
  const project = await createSecurityProject();
  const { app, page } = await launchApp(project);
  try {
    await page.goto(
      `file://${rendererEntry}?e2e=${Date.now()}#/project/${project.projectId}/content?path=probe.html`,
    );
    const iframe = page.locator('iframe[title="HTML Preview"]');
    await expect(iframe).toBeVisible({ timeout: 15_000 });
    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts allow-forms");
    const src = (await iframe.getAttribute("src")) ?? "";
    expect(src).toContain("/__ticket/");
    expect(src).not.toContain("/__auth/");

    const frame = page.frameLocator('iframe[title="HTML Preview"]');
    await expect(frame.locator("#report")).not.toHaveText("running", { timeout: 15_000 });
    const report = JSON.parse((await frame.locator("#report").textContent()) ?? "{}") as Record<string, unknown>;

    expect(report).toEqual({
      origin: "null",
      syncRuntime: null,
      parentBlocked: true,
      localStorageBlocked: true,
      baseHasTicket: true,
      baseHasAuth: false,
      relativeFetchOk: true,
      apiWithTicketBlocked: true,
    });
  } finally {
    await closeApp(app);
  }
});
