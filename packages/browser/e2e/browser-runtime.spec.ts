import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { installMiniRpcHook, rpcCall, setupMiniRpc } from "./helpers/mini-rpc";

interface MockStreamingLlmServer {
  readonly baseUrl: string;
  readonly streamStarted: Promise<void>;
  releaseStream(): void;
  close(): Promise<void>;
}

async function startMockStreamingLlmServer(): Promise<MockStreamingLlmServer> {
  let requestCount = 0;
  let markStreamStarted!: () => void;
  const streamStarted = new Promise<void>((resolve) => {
    markStreamStarted = resolve;
  });
  let releaseGate!: () => void;
  const streamGate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });

  const server = http.createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
      res.writeHead(404);
      res.end();
      return;
    }
    req.resume();
    req.on("end", () => {
      requestCount += 1;
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      const writeChunk = (delta: Record<string, unknown>, finishReason: string | null = null) => {
        res.write(
          `data: ${JSON.stringify({
            id: `chatcmpl-e2e-${requestCount}`,
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "mock-stream",
            choices: [{ index: 0, delta, finish_reason: finishReason }],
          })}\n\n`,
        );
      };

      if (requestCount === 1) {
        writeChunk({
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call_e2e_write_1",
              type: "function",
              function: {
                name: "write_file",
                arguments: JSON.stringify({
                  path: "live/stream-output.md",
                  content: "# Live Tool Write\nPersisted during streaming.",
                }),
              },
            },
          ],
        });
        writeChunk({}, "tool_calls");
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      writeChunk({ role: "assistant", content: "STREAM_START " });
      markStreamStarted();
      let ticks = 0;
      const timer = setInterval(() => {
        ticks += 1;
        writeChunk({ content: `tick-${ticks} ` });
      }, 80);
      void streamGate.then(() => {
        clearInterval(timer);
        writeChunk({ content: "STREAM_DONE" });
        writeChunk({}, "stop");
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    streamStarted,
    releaseStream: () => releaseGate(),
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

test.describe("browser runtime e2e", () => {
  test("boots the shell, quick-starts a project with guided side panel, floating assistant, and shared session", async ({
    page,
  }) => {
    await page.goto("/");
    await page.waitForSelector("text=快速开始", { timeout: 20000 });
    await expect(page.getByRole("button", { name: /新建空白空间/ })).toHaveCount(0);
    await expect(page.getByText("登录或填写模型 API 密钥")).toBeVisible();

    await page.getByRole("button", { name: /快速开始/ }).click();
    await page.waitForURL(/#\/project\/.+/, { timeout: 30000 });
    await expect(page.locator("[data-project-switcher]")).toContainText("你好，世界", { timeout: 15000 });
    await expect(page.getByRole("tablist")).toHaveCount(0);

    const sideFrame = page.frameLocator('iframe[title="侧边面板"]');
    await expect(sideFrame.locator("#cta")).toContainText("和小助手对话", { timeout: 20000 });
    await expect(sideFrame.locator(".prompt")).toHaveCount(5, { timeout: 15000 });
    await expect(sideFrame.locator(".prompt").last()).toContainText("给这个空间做一个好看的首页");
    await expect(sideFrame.locator("#noteText")).toContainText("登录账号或手动添加 API Key");

    const floatingRoot = page.locator("[data-floating-panel-root]");
    await expect(floatingRoot).toBeVisible({ timeout: 20000 });
    const viewport = page.viewportSize();
    const floatingBox = await floatingRoot.boundingBox();
    expect(floatingBox).not.toBeNull();
    expect(Math.round(floatingBox!.width)).toBe(280);
    expect(Math.round(floatingBox!.height)).toBe(176);
    if (viewport) {
      expect(Math.round(floatingBox!.x)).toBe(viewport.width - 280 - 20);
      expect(Math.round(floatingBox!.y)).toBe(viewport.height - 176 - 96);
    }

    const floatingFrame = page.frameLocator('iframe[title="小助手"]');
    await expect(floatingFrame.locator("#bubbleAction")).toBeVisible({ timeout: 20000 });
    await expect(floatingFrame.locator("#avatarBtn")).toBeVisible({ timeout: 20000 });

    await sideFrame.locator(".prompt").first().click();
    await page.waitForURL(/#\/project\/[^/]+\/chat\/([^/?#]+)/, { timeout: 20000 });
    const firstSessionId = page.url().match(/#\/project\/[^/]+\/chat\/([^/?#]+)/)?.[1] ?? "";
    expect(firstSessionId).toBeTruthy();
    await expect(page.locator("main")).toContainText(
      "帮我给当前空间换一套新粗野主义风格的主题并直接应用，也顺便把左侧的快速开始侧边面板一起换成同样的风格。",
      { timeout: 15000 },
    );

    const projectId = page.url().match(/#\/project\/([^/?#]+)/)?.[1] ?? "";
    await page.goto(`/#/project/${projectId}`);
    await expect(page).toHaveURL(new RegExp(`#/project/${projectId}$`));

    await floatingFrame.locator("#avatarBtn").click();
    await page.waitForURL(/#\/project\/[^/]+\/chat\/([^/?#]+)/, { timeout: 20000 });
    const secondSessionId = page.url().match(/#\/project\/[^/]+\/chat\/([^/?#]+)/)?.[1] ?? "";
    expect(secondSessionId).toBe(firstSessionId);
  });

  test("redirects unknown hash fragments and boots via DedicatedWorker when SharedWorker and SW are unavailable", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, "SharedWorker", { value: undefined, configurable: true });
      Object.defineProperty(navigator, "serviceWorker", { value: undefined, configurable: true });
    });

    await page.goto("/#wechat_redirect");
    await page.waitForSelector("text=快速开始", { timeout: 20000 });
    await expect(page.locator("body")).not.toContainText("应用出现了问题");

    await page.getByRole("button", { name: /快速开始/ }).click();
    await page.waitForURL(/#\/project\/.+/, { timeout: 30000 });
    const sideFrame = page.frameLocator('iframe[title="侧边面板"]');
    await expect(sideFrame.locator("#cta")).toContainText("和小助手对话", { timeout: 20000 });
  });

  test("exports a project as zip and re-imports it from the project menu", async ({ page }) => {
    await page.goto("/");
    await page.waitForSelector("text=快速开始", { timeout: 20000 });
    await expect(page.getByRole("button", { name: /打开或创建空间/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /导入备份/ })).toBeVisible();

    await page.getByRole("button", { name: /快速开始/ }).click();
    await page.waitForURL(/#\/project\/.+/, { timeout: 30000 });

    const projectName = `zip-e2e-${Date.now()}`;
    await page.locator("[data-project-switcher]").click();
    await page.getByRole("menuitem", { name: "从本地创建" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("空间名称").fill(projectName);
    await dialog.getByRole("button", { name: "创建", exact: true }).click();
    await expect(page.locator("[data-project-switcher]")).toContainText(projectName, { timeout: 20000 });

    const originalId = page.url().match(/#\/project\/([^/?#]+)/)?.[1] ?? "";
    expect(originalId).toBeTruthy();

    const agentsRow = page.getByText("AGENTS.md", { exact: true });
    await expect(agentsRow).toBeVisible({ timeout: 20000 });
    await agentsRow.click({ button: "right" });
    const [uploadChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("menuitem", { name: "上传文件" }).click(),
    ]);
    await uploadChooser.setFiles([
      {
        name: "exported-note.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("Hello from exported zip!"),
      },
    ]);
    await expect(page.getByText("exported-note.md", { exact: true })).toBeVisible({ timeout: 15000 });

    const agentRow = page.locator("[data-agent-id]").first();
    await expect(agentRow).toBeVisible({ timeout: 15000 });
    await agentRow.click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "新建对话" })).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole("menuitem", { name: /连接器|MCP/i })).toHaveCount(0);
    await page.keyboard.press("Escape");

    await page.locator("[data-project-switcher]").click();
    await page.getByRole("menuitem", { name: "备份当前空间" }).hover();
    await page.getByRole("menuitem", { name: "完整备份" }).click();
    const confirmDialog = page.getByRole("alertdialog");
    await expect(confirmDialog).toBeVisible({ timeout: 10000 });
    const [fullDownload] = await Promise.all([
      page.waitForEvent("download"),
      confirmDialog.getByRole("button", { name: "确认完整备份" }).click(),
    ]);
    expect(fullDownload.suggestedFilename()).toBe(`spherse空间备份-${projectName}.zip`);
    const downloadedPath = await fullDownload.path();
    expect(downloadedPath).toBeTruthy();

    await page.locator("[data-project-switcher]").click();
    await page.getByRole("menuitem", { name: "备份当前空间" }).hover();
    const [templateDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("menuitem", { name: "仅备份分享模板" }).click(),
    ]);
    expect(templateDownload.suggestedFilename()).toBe(`spherse空间备份-${projectName}-template.zip`);
    expect(await templateDownload.path()).toBeTruthy();

    await page.locator("[data-project-switcher]").click();
    const [fileChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("menuitem", { name: "从备份导入" }).click(),
    ]);
    await fileChooser.setFiles(downloadedPath!);

    await expect
      .poll(
        () => {
          const currentId = page.url().match(/#\/project\/([^/?#]+)/)?.[1] ?? "";
          return currentId !== "" && currentId !== originalId ? currentId : "";
        },
        { timeout: 30000 },
      )
      .not.toBe("");

    await expect(page.locator("[data-project-switcher]")).toContainText(`${projectName}-2`, { timeout: 15000 });
    const importedNoteRow = page.getByText("exported-note.md", { exact: true });
    await expect(importedNoteRow).toBeVisible({ timeout: 15000 });
    await importedNoteRow.click();
    await expect(page.getByText("Hello from exported zip!")).toBeVisible({ timeout: 10000 });
  });

  test("requires full backup download before deleting a space, permanently removes it from OPFS across reload, and allows restoring from backup", async ({
    page,
  }) => {
    await page.goto("/");
    await page.waitForSelector("text=快速开始", { timeout: 20000 });

    await page.getByRole("button", { name: /快速开始/ }).click();
    await page.waitForURL(/#\/project\/.+/, { timeout: 30000 });
    await expect(page.locator("[data-project-switcher]")).toContainText("你好，世界", { timeout: 15000 });

    const spaceName = `delete-e2e-${Date.now()}`;
    await page.locator("[data-project-switcher]").click();
    await page.getByRole("menuitem", { name: "从本地创建" }).click();
    const createDialog = page.getByRole("dialog");
    await createDialog.getByLabel("空间名称").fill(spaceName);
    await createDialog.getByRole("button", { name: "创建", exact: true }).click();
    await expect(page.locator("[data-project-switcher]")).toContainText(spaceName, { timeout: 20000 });

    const doomedId = page.url().match(/#\/project\/([^/?#]+)/)?.[1] ?? "";
    expect(doomedId).toBeTruthy();

    const agentsRow = page.getByText("AGENTS.md", { exact: true });
    await expect(agentsRow).toBeVisible({ timeout: 20000 });
    await agentsRow.click({ button: "right" });
    const [uploadChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("menuitem", { name: "上传文件" }).click(),
    ]);
    await uploadChooser.setFiles([
      {
        name: "doomed-note.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("Backed up before permanent delete"),
      },
    ]);
    await expect(page.getByText("doomed-note.md", { exact: true })).toBeVisible({ timeout: 15000 });

    await page.locator("[data-project-switcher]").click();
    await expect(page.getByRole("menuitem", { name: "删除空间" })).toHaveCount(0);
    await page.getByRole("menuitem", { name: "更多" }).hover();
    await page.getByRole("menuitem", { name: "删除空间" }).click();

    const deleteDialog = page.getByRole("alertdialog");
    await expect(deleteDialog).toBeVisible({ timeout: 10000 });
    const confirmCheckbox = deleteDialog.getByRole("checkbox");
    const confirmDeleteButton = deleteDialog.getByRole("button", { name: "永久删除空间" });
    await expect(confirmCheckbox).toBeDisabled();
    await expect(confirmDeleteButton).toBeDisabled();

    const [backupDownload] = await Promise.all([
      page.waitForEvent("download"),
      deleteDialog.getByRole("button", { name: "下载完整备份" }).click(),
    ]);
    expect(backupDownload.suggestedFilename()).toBe(`spherse空间备份-${spaceName}.zip`);
    const backupPath = await backupDownload.path();
    expect(backupPath).toBeTruthy();

    await expect(deleteDialog.getByText(`已触发下载：spherse空间备份-${spaceName}.zip`)).toBeVisible({
      timeout: 10000,
    });
    await expect(confirmCheckbox).toBeEnabled();
    await expect(confirmDeleteButton).toBeDisabled();

    await confirmCheckbox.check();
    await expect(confirmDeleteButton).toBeEnabled();
    await confirmDeleteButton.click();

    await expect(deleteDialog).toHaveCount(0, { timeout: 15000 });
    await expect(page.locator("[data-project-switcher]")).toContainText("你好，世界", { timeout: 15000 });
    expect(page.url()).not.toContain(`/project/${doomedId}`);

    await page.reload();
    await expect(page.locator("[data-project-switcher]")).toContainText("你好，世界", { timeout: 20000 });

    const opfsProjectDirs = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const projectsDir = await root.getDirectoryHandle("projects");
      const names: string[] = [];
      for await (const handle of (projectsDir as unknown as { values(): AsyncIterable<{ name: string }> }).values()) {
        names.push(handle.name);
      }
      return names;
    });
    expect(opfsProjectDirs).not.toContain(spaceName);

    await page.locator("[data-project-switcher]").click();
    await expect(page.getByRole("menuitem", { name: "从备份导入" })).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole("menuitem", { name: spaceName })).toHaveCount(0);
    const [reimportChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("menuitem", { name: "从备份导入" }).click(),
    ]);
    await reimportChooser.setFiles(backupPath!);
    await expect(page.locator("[data-project-switcher]")).toContainText(spaceName, { timeout: 20000 });
    await expect(page.getByText("doomed-note.md", { exact: true })).toBeVisible({ timeout: 15000 });
  });

  test("enforces single-tab Web Lock gate and cleanly transfers ownership on takeover", async ({ context }) => {
    const page1 = await context.newPage();
    await page1.goto("/");
    await page1.waitForSelector("text=快速开始", { timeout: 20000 });

    await page1.getByRole("button", { name: /快速开始/ }).click();
    await page1.waitForURL(/#\/project\/.+/, { timeout: 30000 });

    const page2 = await context.newPage();
    await page2.goto("/");
    await expect(page2.getByText("Spherse 已在其他标签页打开")).toBeVisible({ timeout: 10000 });

    await page2.getByRole("button", { name: "在此标签页接管" }).click();

    await expect(page1.getByText("当前标签页已暂停")).toBeVisible({ timeout: 15000 });
    await page2.waitForURL(/#\/project\/.+/, { timeout: 30000 });
    await expect(page2.locator("[data-project-switcher]")).toContainText("你好，世界", { timeout: 15000 });

    await page2.close();
    await page1.close();
  });
});

test.describe("resource plane via SW", () => {
  test("serves preview assets with injection, ranges and policy parity", async ({ page }) => {
    await installMiniRpcHook(page);
    await page.goto("/");
    await page.waitForTimeout(2000);
    await setupMiniRpc(page);
    const rpc = (method: string, params: Record<string, unknown>) => rpcCall(page, method, params);
    const { projectId } = (await rpc("browser.createProject", {
      name: `res-${Date.now()}`,
    })) as { projectId: string };
    await rpc("content.save", {
      projectId,
      path: "cards/demo.html",
      content:
        '<!doctype html><html><head></head><body><h1>Card OK</h1><img src="assets/ok.svg"></body></html>',
    });
    await rpc("content.save", {
      projectId,
      path: "cards/assets/ok.svg",
      content: '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="red"/></svg>',
    });
    await rpc("content.save", {
      projectId,
      path: "cards/denied.exe",
      content: "binary-ish",
    });
    await rpc("content.save", {
      projectId,
      path: ".spherse/theme.css",
      content: ":root { --accent: rgb(11, 22, 33); }",
    });

    const results = await page.evaluate(async (projectId) => {
      const base = `/api/projects/${projectId}/preview`;
      const out: Record<string, unknown> = {};
      const html = await fetch(`${base}/cards/demo.html`);
      out.htmlStatus = html.status;
      out.htmlType = html.headers.get("content-type");
      out.htmlInjected = (await html.text()).includes("__spherse-sdk.js");
      const sdk = await fetch(`${base}/cards/__spherse-sdk.js`);
      out.sdkStatus = sdk.status;
      out.sdkType = sdk.headers.get("content-type");
      out.sdkBody = (await sdk.text()).length > 1000;
      const svg = await fetch(`${base}/cards/assets/ok.svg`);
      out.svgStatus = svg.status;
      out.svgType = svg.headers.get("content-type");
      const range = await fetch(`${base}/cards/assets/ok.svg`, { headers: { Range: "bytes=0-9" } });
      out.rangeStatus = range.status;
      out.rangeLen = (await range.arrayBuffer()).byteLength;
      out.rangeHeader = range.headers.get("content-range");
      const missing = await fetch(`${base}/cards/missing.html`);
      out.missingStatus = missing.status;
      const denied = await fetch(`${base}/cards/denied.exe`);
      out.deniedStatus = denied.status;
      const escaped = await fetch(`${base}/cards/%2e%2e%2f%2e%2e%2foutside.txt`);
      out.escapedStatus = escaped.status;
      const ticket = await fetch(`${base}/__ticket/whatever/cards/demo.html`);
      out.ticketStrippedStatus = ticket.status;
      const theme = await fetch(`${base}/.spherse/theme.css`);
      out.themeStatus = theme.status;
      out.themeType = theme.headers.get("content-type");
      return out;
    }, projectId);

    expect(results.htmlStatus).toBe(200);
    expect(results.htmlType).toContain("text/html");
    expect(results.htmlInjected).toBe(true);
    expect(results.sdkStatus).toBe(200);
    expect(results.sdkType).toContain("javascript");
    expect(results.sdkBody).toBe(true);
    expect(results.svgStatus).toBe(200);
    expect(results.svgType).toContain("svg");
    expect(results.rangeStatus).toBe(206);
    expect(results.rangeLen).toBe(10);
    expect(String(results.rangeHeader)).toMatch(/^bytes 0-9\//);
    expect(results.missingStatus).toBe(404);
    expect(results.deniedStatus).toBe(403);
    expect(results.escapedStatus).toBe(403);
    expect(results.ticketStrippedStatus).toBe(200);
    expect(results.themeStatus).toBe(200);
    expect(results.themeType).toContain("text/css");

    await page.goto(`/#/project/${projectId}`);
    await page.reload();
    await expect
      .poll(async () => page.evaluate(() => document.getElementById("custom-theme-link") !== null), {
        timeout: 20000,
        intervals: [500, 1000],
      })
      .toBe(true);
    const themeChain = await page.evaluate(async () => {
      const link = document.getElementById("custom-theme-link") as HTMLLinkElement | null;
      if (!link) return { link: "missing" };
      const href = link.getAttribute("href") ?? "";
      const validShape = /^\/dev\/browser\/api\/|^\/api\//.test(href) && !href.includes("http");
      const res = await fetch(href);
      return { link: "present", href, validShape, fetchStatus: res.status, type: res.headers.get("content-type") };
    });
    expect(themeChain.link).toBe("present");
    expect(themeChain.validShape).toBe(true);

    const sameOriginBlocked = await page.evaluate(async (projectId) => {
      const iframe = document.createElement("iframe");
      iframe.src = `/api/projects/${projectId}/preview/cards/demo.html`;
      document.body.appendChild(iframe);
      await new Promise<void>((resolve) => {
        iframe.addEventListener("load", () => resolve(), { once: true });
        setTimeout(() => resolve(), 5000);
      });
      const text = iframe.contentDocument?.body?.textContent ?? "";
      iframe.remove();
      return text;
    }, projectId);
    expect(sameOriginBlocked).toContain("isolated sandbox origin");

    await page.goto(`/#/project/${projectId}/content?path=${encodeURIComponent("cards/demo.html")}`);
    const sandboxIframe = page.locator('iframe[title="HTML Preview"]');
    await expect(sandboxIframe).toBeVisible({ timeout: 15000 });
    const iframeSrc = await sandboxIframe.getAttribute("src");
    expect(iframeSrc).toContain("http://127.0.0.1:5199/sandbox/__host/");

    const sandboxFrame = page.frameLocator('iframe[title="HTML Preview"]');
    await expect(sandboxFrame.locator("h1")).toHaveText("Card OK", { timeout: 15000 });
    await expect
      .poll(
        () =>
          sandboxFrame.locator("img").evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0),
        { timeout: 15000 },
      )
      .toBe(true);

    const isolation = await sandboxFrame.locator("body").evaluate(async () => {
      let parentDomBlocked = false;
      try {
        void window.parent.document.title;
      } catch {
        parentDomBlocked = true;
      }
      let hostOpfsIsolated = false;
      try {
        const root = await navigator.storage.getDirectory();
        const names: string[] = [];
        for await (const [name] of (root as unknown as { entries(): AsyncIterable<[string, unknown]> }).entries()) {
          names.push(name);
        }
        hostOpfsIsolated = !names.includes("spherse-registry.json");
      } catch {
        hostOpfsIsolated = true;
      }
      return { origin: window.location.origin, parentDomBlocked, hostOpfsIsolated };
    });
    expect(isolation.origin).toBe("http://127.0.0.1:5199");
    expect(isolation.parentDomBlocked).toBe(true);
    expect(isolation.hostOpfsIsolated).toBe(true);

  });

  test("intercepts SPA entry navigation network-first in SW and overwrites stale cache with canonical HTML", async ({ page }) => {
    await page.goto("/");
    await page.waitForSelector("text=快速开始", { timeout: 20000 });
    await expect
      .poll(async () => page.evaluate(() => navigator.serviceWorker.controller !== null), {
        timeout: 15000,
      })
      .toBe(true);

    await page.evaluate(async () => {
      const cache = await caches.open("spherse-nav-v1:/");
      await cache.put(
        new URL("/", window.location.origin).href,
        new Response("<!doctype html><html><body>stale-sentinel</body></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
      );
    });

    await page.goto("/?auth_check=1");
    await page.waitForSelector("text=快速开始", { timeout: 20000 });
    await expect(page.locator("body")).not.toContainText("stale-sentinel");
    expect(await page.evaluate(() => window.location.search)).toBe("?auth_check=1");

    await expect
      .poll(
        async () =>
          page.evaluate(async () => {
            const cache = await caches.open("spherse-nav-v1:/");
            const keys = (await cache.keys()).map((req) => new URL(req.url).pathname + new URL(req.url).search);
            const entry = await cache.match(new URL("/", window.location.origin).href);
            const html = entry ? await entry.text() : "";
            return {
              keys,
              hasRootDiv: html.includes('id="root"'),
              hasStaleSentinel: html.includes("stale-sentinel"),
              vary: entry?.headers.get("vary") ?? null,
            };
          }),
        { timeout: 15000 },
      )
      .toEqual({
        keys: ["/"],
        hasRootDiv: true,
        hasStaleSentinel: false,
        vary: null,
      });
  });

  test("uploads files from the file tree and UI SDK into OPFS and previews them", async ({ page }) => {
    await installMiniRpcHook(page);
    await page.goto("/");
    await page.waitForSelector("text=快速开始", { timeout: 20000 });
    await page.getByRole("button", { name: /快速开始/ }).click();
    await page.waitForURL(/#\/project\/.+/, { timeout: 30000 });

    const projectName = `upload-e2e-${Date.now()}`;
    await page.locator("[data-project-switcher]").click();
    await page.getByRole("menuitem", { name: "从本地创建" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("空间名称").fill(projectName);
    await dialog.getByRole("button", { name: "创建", exact: true }).click();
    await expect(page.locator("[data-project-switcher]")).toContainText(projectName, { timeout: 20000 });

    const agentsRow = page.getByText("AGENTS.md", { exact: true });
    await expect(agentsRow).toBeVisible({ timeout: 20000 });

    const tinyPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );

    await agentsRow.click({ button: "right" });
    const [rootChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("menuitem", { name: "上传文件" }).click(),
    ]);
    await rootChooser.setFiles([
      { name: "hello.txt", mimeType: "text/plain", buffer: Buffer.from("hello opfs upload") },
      { name: "pixel.png", mimeType: "image/png", buffer: tinyPng },
    ]);

    await expect(page.getByText("hello.txt", { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(page.getByText("pixel.png", { exact: true })).toBeVisible({ timeout: 15000 });

    await page.getByText("hello.txt", { exact: true }).click();
    await expect(page.getByText("hello opfs upload")).toBeVisible({ timeout: 10000 });

    await page.getByText("pixel.png", { exact: true }).click();
    const previewImg = page.locator('img[alt="pixel.png"]');
    await expect(previewImg).toBeVisible({ timeout: 10000 });
    await expect
      .poll(() => previewImg.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0), {
        timeout: 10000,
      })
      .toBe(true);

    await agentsRow.click({ button: "right" });
    const [dupChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("menuitem", { name: "上传文件" }).click(),
    ]);
    await dupChooser.setFiles([
      { name: "hello.txt", mimeType: "text/plain", buffer: Buffer.from("second copy") },
    ]);
    await expect(page.getByText("hello (1).txt", { exact: true })).toBeVisible({ timeout: 15000 });

    const projectId = page.url().match(/#\/project\/([^/?#]+)/)?.[1];
    expect(projectId).toBeTruthy();

    await setupMiniRpc(page);
    await rpcCall(page, "content.mkdir", { projectId, path: "assets" });
    const assetsDir = page.getByText("assets", { exact: true });
    await expect(assetsDir).toBeVisible({ timeout: 15000 });
    await assetsDir.click({ button: "right" });
    const [subChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("menuitem", { name: "上传文件" }).click(),
    ]);
    await subChooser.setFiles([
      { name: "nested.txt", mimeType: "text/plain", buffer: Buffer.from("nested payload") },
    ]);
    await expect(page.getByText("nested.txt", { exact: true })).toBeVisible({ timeout: 15000 });
    const nestedRead = await rpcCall<{ content: string }>(page, "content.read", {
      projectId,
      path: "assets/nested.txt",
    });
    expect(nestedRead.content).toBe("nested payload");
    await rpcCall(page, "content.save", {
      projectId,
      path: "sdk-upload.html",
      content: `<!doctype html><html><head></head><body>
        <button id="go">upload</button>
        <pre id="out">pending</pre>
        <script>
          function ready() {
            document.getElementById("go").addEventListener("click", async () => {
              try {
                const res = await window.spherse.uploadFile({
                  name: "from-card.txt",
                  data: new Blob(["card payload"], { type: "text/plain" }),
                });
                document.getElementById("out").textContent = JSON.stringify(res);
              } catch (err) {
                document.getElementById("out").textContent = "ERR:" + (err && err.message ? err.message : String(err));
              }
            });
          }
          if (window.spherse) ready();
          else window.addEventListener("load", ready);
        </script>
      </body></html>`,
    });

    await page.goto(`/#/project/${projectId}/content?path=sdk-upload.html`);
    const cardFrame = page.frameLocator('iframe[title="HTML Preview"]');
    await expect(cardFrame.locator("#go")).toBeVisible({ timeout: 15000 });
    await cardFrame.locator("#go").click();
    await expect(cardFrame.locator("#out")).toContainText('"path":"from-card.txt"', { timeout: 15000 });
    await expect(page.getByText("from-card.txt", { exact: true })).toBeVisible({ timeout: 15000 });

    await agentsRow.click();
    const renameTarget = page.getByText("from-card.txt", { exact: true });
    await renameTarget.click({ button: "right" });
    await page.getByRole("menuitem", { name: "重命名" }).click();

    const renameInput = page.locator("aside").getByRole("textbox");
    await expect(renameInput).toBeVisible({ timeout: 5000 });
    await expect(renameInput).toHaveValue("from-card.txt");
    await expect(renameInput).toBeFocused();

    await page.keyboard.type("renamed-card.txt");
    await page.keyboard.press("Enter");

    await expect(page.getByText("renamed-card.txt", { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(page.getByText("from-card.txt", { exact: true })).toHaveCount(0);
    const renamedRead = await rpcCall<{ content: string }>(page, "content.read", {
      projectId,
      path: "renamed-card.txt",
    });
    expect(renamedRead.content).toBe("card payload");
  });

  test("handles concurrent OPFS reads/writes without hanging when switching side panel, expanding folders, previewing HTML, and switching chat during active streaming", async ({
    page,
  }) => {
    const llm = await startMockStreamingLlmServer();
    try {
      await installMiniRpcHook(page);
      await page.goto("/");
      await page.waitForSelector("text=快速开始", { timeout: 20000 });
      await setupMiniRpc(page);
      const rpc = <T = unknown>(method: string, params?: Record<string, unknown>) =>
        rpcCall<T>(page, method, params);

      await rpc("settings.updateModels", {
        models: {
          text: {
            defaultModel: "local-e2e/mock-stream",
            providers: { "local-e2e": { apiKey: "sk-e2e" } },
          },
          image: { defaultModel: "", providers: {} },
        },
        customProviders: [
          {
            id: "local-e2e",
            name: "Local E2E",
            baseUrl: llm.baseUrl,
            models: ["mock-stream"],
            keyless: false,
          },
        ],
      });

      await page.getByRole("button", { name: /快速开始/ }).click();
      await page.waitForURL(/#\/project\/.+/, { timeout: 30000 });
      const projectId = page.url().match(/#\/project\/([^/?#]+)/)?.[1] ?? "";
      expect(projectId).toBeTruthy();
      await expect(page.locator("[data-project-switcher]")).toBeVisible({ timeout: 20000 });

      const customSideFrame = page.frameLocator('iframe[title="侧边面板"]');
      await expect(customSideFrame.locator("#cta")).toBeVisible({ timeout: 20000 });

      await rpc("content.save", {
        projectId,
        path: "stories/chapter-1/scene.md",
        content: "# Chapter One\nChapter One Content",
      });
      await rpc("content.save", {
        projectId,
        path: "cards/panel-a.html",
        content: "<!doctype html><html><head></head><body><h1>Panel A Ready</h1></body></html>",
      });
      await rpc("content.save", {
        projectId,
        path: "cards/panel-b.html",
        content: "<!doctype html><html><head></head><body><h1>Panel B Ready</h1></body></html>",
      });

      const createdAgent = await rpc<{ id: string }>("agents.create", {
        projectId,
        slugBase: "writer",
        content: "---\nname: 流式测试助手\ntools:\n  - write_file\n  - read_file\n---\n\n测试并发读写。",
      });
      const { sessionId: session1 } = await rpc<{ sessionId: string }>("sessions.create", {
        projectId,
        agentId: createdAgent.id,
        title: "流式会话一",
      });
      const { sessionId: session2 } = await rpc<{ sessionId: string }>("sessions.create", {
        projectId,
        agentId: createdAgent.id,
        title: "切换会话二",
      });

      await page.goto(`/#/project/${projectId}/chat/${session1}`);
      const composer = page.locator("textarea");
      await expect(composer).toBeVisible({ timeout: 15000 });
      await composer.fill("请写文件并持续流式输出");
      await composer.press("Enter");

      await llm.streamStarted;
      await expect(page.locator("main")).toContainText("STREAM_START", { timeout: 15000 });

      await page.locator("[data-project-switcher]").click();
      await page.getByRole("menuitem", { name: "显示默认侧边面板" }).click();

      const bgOps = Promise.all([
        rpc("content.save", { projectId, path: "stories/bg-write.md", content: "concurrent-ok" }),
        rpc("data.rawSet", { projectId, file: "stories/state.data.json", key: "tick", value: 42 }),
        rpc("content.list", { projectId, path: "stories" }),
      ]);

      const storiesFolder = page.getByText("stories", { exact: true });
      await expect(storiesFolder).toBeVisible({ timeout: 15000 });
      await storiesFolder.click();

      const chapterFolder = page.getByText("chapter-1", { exact: true });
      await expect(chapterFolder).toBeVisible({ timeout: 15000 });
      await chapterFolder.click();

      const sceneFile = page.getByText("scene.md", { exact: true });
      await expect(sceneFile).toBeVisible({ timeout: 15000 });
      await sceneFile.click();
      await expect(page.locator("main")).toContainText("Chapter One Content", { timeout: 15000 });

      await page.goto(`/#/project/${projectId}/content?path=${encodeURIComponent("cards/panel-a.html")}`);
      await expect(page.frameLocator('iframe[title="HTML Preview"]').locator("h1")).toHaveText("Panel A Ready", {
        timeout: 15000,
      });

      await page.goto(`/#/project/${projectId}/content?path=${encodeURIComponent("cards/panel-b.html")}`);
      await expect(page.frameLocator('iframe[title="HTML Preview"]').locator("h1")).toHaveText("Panel B Ready", {
        timeout: 15000,
      });

      await page.goto(`/#/project/${projectId}/chat/${session2}`);
      await expect(page.locator("textarea")).toBeVisible({ timeout: 15000 });
      await expect(page.getByText(/连接已断开|正在重连/)).toHaveCount(0);

      await bgOps;

      llm.releaseStream();
      await page.goto(`/#/project/${projectId}/chat/${session1}`);
      await expect(page.locator("main")).toContainText("STREAM_DONE", { timeout: 15000 });

      const toolFile = await rpc<{ content: string }>("content.read", {
        projectId,
        path: "live/stream-output.md",
      });
      expect(toolFile.content).toContain("Persisted during streaming.");

      await page.reload();
      await expect(page.locator("main")).toContainText("STREAM_DONE", { timeout: 20000 });
    } finally {
      llm.releaseStream();
      await llm.close();
    }
  });
});

test.describe("mobile root rem scaling", () => {
  test("scales root rem to 112.5% on narrow coarse-pointer viewports without horizontal overflow", async ({
    browser,
    baseURL,
  }) => {
    const mobileWidth = 390;
    const mobileCtx = await browser.newContext({
      baseURL,
      viewport: { width: mobileWidth, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    try {
      const mobilePage = await mobileCtx.newPage();
      await mobilePage.goto("/");
      await mobilePage.waitForSelector("text=快速开始", { timeout: 20000 });

      const mobileRootFontSize = await mobilePage.evaluate(
        () => window.getComputedStyle(document.documentElement).fontSize,
      );
      expect(mobileRootFontSize).toBe("18px");

      await mobilePage.getByRole("button", { name: /快速开始/ }).click();
      await mobilePage.waitForURL(/#\/project\/.+/, { timeout: 30000 });

      const overflow = await mobilePage.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);

      await mobilePage.getByRole("button", { name: "打开空间面板" }).click();
      const drawer = mobilePage.locator("[data-side-panel-drawer]");
      await expect(drawer).not.toHaveAttribute("inert", "");
      await expect
        .poll(async () => {
          const box = await drawer.boundingBox();
          return box ? Math.round(box.x) : -1;
        })
        .toBe(0);
      const drawerBox = await drawer.boundingBox();
      expect(drawerBox).not.toBeNull();
      expect(drawerBox!.x).toBeGreaterThanOrEqual(-0.5);
      expect(drawerBox!.x + drawerBox!.width).toBeLessThanOrEqual(mobileWidth + 0.5);

      await mobilePage.locator("[data-project-switcher]").click();
      await mobilePage.getByRole("menuitem", { name: "搜索", exact: true }).click();
      const searchDialog = mobilePage.locator("[data-global-search-dialog]");
      await expect(searchDialog).toBeVisible({ timeout: 10000 });
      await expect(searchDialog.locator("[data-global-search-input]")).toBeFocused();
    } finally {
      await mobileCtx.close();
    }
  });

  test("keeps root rem at 100% on narrow fine-pointer viewports", async ({ browser, baseURL }) => {
    const narrowDesktopCtx = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
      hasTouch: false,
      isMobile: false,
    });
    try {
      const narrowDesktopPage = await narrowDesktopCtx.newPage();
      await narrowDesktopPage.goto("/");
      await narrowDesktopPage.waitForSelector("text=快速开始", { timeout: 20000 });
      const fontSize = await narrowDesktopPage.evaluate(
        () => window.getComputedStyle(document.documentElement).fontSize,
      );
      expect(fontSize).toBe("16px");
    } finally {
      await narrowDesktopCtx.close();
    }
  });

  test("keeps root rem at 100% on wide coarse-pointer viewports", async ({ browser, baseURL }) => {
    const wideTouchCtx = await browser.newContext({
      baseURL,
      viewport: { width: 1024, height: 768 },
      hasTouch: true,
      isMobile: false,
    });
    try {
      const wideTouchPage = await wideTouchCtx.newPage();
      await wideTouchPage.goto("/");
      await wideTouchPage.waitForSelector("text=快速开始", { timeout: 20000 });
      const fontSize = await wideTouchPage.evaluate(
        () => window.getComputedStyle(document.documentElement).fontSize,
      );
      expect(fontSize).toBe("16px");
    } finally {
      await wideTouchCtx.close();
    }
  });
});

test.describe("appearance settings", () => {
  test("switches appearance in Browser General settings, syncs iframe color-scheme, and hydrates before React mount on reload", async ({
    page,
  }) => {
    await page.goto("/");
    await page.waitForSelector("text=快速开始", { timeout: 20000 });
    await page.getByRole("button", { name: /快速开始/ }).click();
    await page.waitForURL(/#\/project\/.+/, { timeout: 30000 });

    const sideFrame = page.frameLocator('iframe[title="侧边面板"]');
    await expect(sideFrame.locator("#cta")).toBeVisible({ timeout: 20000 });

    await page.getByRole("button", { name: "设置" }).click();
    await page.getByRole("tab", { name: "通用" }).click();
    const appearanceSelect = page.getByLabel("外观");
    await expect(appearanceSelect).toBeVisible();
    await appearanceSelect.selectOption("dark");

    await expect
      .poll(() =>
        page.evaluate(() => ({
          theme: document.documentElement.dataset.theme ?? null,
          colorScheme: getComputedStyle(document.documentElement).colorScheme,
          metaColors: Array.from(document.querySelectorAll('meta[name="theme-color"]')).map(
            (m) => m.getAttribute("content"),
          ),
        })),
      )
      .toEqual({
        theme: "dark",
        colorScheme: "dark",
        metaColors: ["#171717", "#171717"],
      });

    await expect
      .poll(() =>
        sideFrame.locator(":root").evaluate((el) => ({
          theme: (el as HTMLElement).dataset.theme ?? null,
          colorScheme: getComputedStyle(el).colorScheme,
        })),
      )
      .toEqual({
        theme: "dark",
        colorScheme: "dark",
      });

    await page.route("**/assets/main-*.js", (route) => route.abort());
    await page.reload({ waitUntil: "domcontentloaded" });
    expect(
      await page.evaluate(() => ({
        theme: document.documentElement.dataset.theme ?? null,
        colorScheme: document.documentElement.style.colorScheme,
        metaColors: Array.from(document.querySelectorAll('meta[name="theme-color"]')).map(
          (m) => m.getAttribute("content"),
        ),
        rootEmpty: document.getElementById("root")?.childElementCount === 0,
      })),
    ).toEqual({
      theme: "dark",
      colorScheme: "dark",
      metaColors: ["#171717", "#171717"],
      rootEmpty: true,
    });

    await page.unroute("**/assets/main-*.js");
    await page.reload();
    await expect(page.locator("[data-project-switcher]")).toBeVisible({ timeout: 20000 });
    expect(
      await page.evaluate(() => ({
        theme: document.documentElement.dataset.theme ?? null,
        colorScheme: getComputedStyle(document.documentElement).colorScheme,
      })),
    ).toEqual({
      theme: "dark",
      colorScheme: "dark",
    });
  });
});
