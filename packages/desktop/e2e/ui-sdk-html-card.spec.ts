import { expect, test } from "@playwright/test";
import { _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { closeApp, electronLaunchArgs } from "./helpers/electron";
import {
  assistantMessageEvent,
  mockRpcChat,
  toolResultEvent,
  turnEndEvent,
  turnStartEvent,
  userMessageEvent,
  type MockEvent,
} from "./helpers/chat";
import { createSessionViaRpc } from "./helpers/rpc-real";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, "..");
const mainEntry = path.join(appRoot, "dist", "main", "index.js");
const rendererEntry = path.join(appRoot, "dist", "renderer", "index.html");
const navToken = Date.now();

const CARD_HTML = [
  "<!DOCTYPE html>",
  '<html><head><meta charset="UTF-8"></head><body>',
  '<div id="out">waiting</div>',
  "<script>",
  "function show(){var r=window.__SPHERSE__;if(r&&r.sessionId)document.getElementById('out').textContent='sid:'+r.sessionId;}",
  "window.addEventListener('message',function(e){if(e.data&&e.data.type==='spherse:runtime'){window.__SPHERSE__=e.data;show();}});",
  "show();",
  "</script>",
  "</body></html>",
].join("\n");

async function createCardProject() {
  const root = await mkdtemp(path.join(tmpdir(), "spherse-e2e-card-"));
  await mkdir(path.join(root, ".spherse", "agents", "assistant"), { recursive: true });
  const projectId = Math.random().toString(36).slice(2, 10);
  await writeFile(
    path.join(root, ".spherse", "project.yaml"),
    `id: ${projectId}\nname: Test\ncreated: ${Date.now()}\ndefaultModel: gemini-2.5-pro\n`,
  );
  await writeFile(path.join(root, "AGENTS.md"), "# Test\n");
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
      "You help with everything.",
      "",
    ].join("\n"),
  );
  return { root, projectId };
}

async function launchApp(project: { root: string; projectId: string }): Promise<{ app: ElectronApplication; page: Page }> {
  const userDataDir = await mkdtemp(path.join(tmpdir(), "spherse-e2e-card-user-"));
  const app = await electron.launch({
    args: electronLaunchArgs(mainEntry, userDataDir),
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

function createCardSequence(mode: "content" | "file" = "content", clientId?: string): MockEvent[] {
  const args = mode === "file"
    ? { type: "html", file_path: "card.html" }
    : { type: "html", content: CARD_HTML };
  const updateDetails = mode === "file"
    ? { type: "html", html: CARD_HTML, file_path: "card.html" }
    : { type: "html", html: CARD_HTML };
  const resultDetails = mode === "file"
    ? { cardType: "html", html: CARD_HTML, file_path: "card.html" }
    : { cardType: "html", html: CARD_HTML };
  return [
    turnStartEvent(0),
    userMessageEvent(1, "show card", clientId),
    { type: "assistant_stream", streamId: "s1", text: "Here is a card" },
    assistantMessageEvent(2, [
      { type: "text", text: "Here is a card" },
      { type: "toolCall", id: "card1", name: "render_card", arguments: args },
    ]),
    {
      type: "tool_start",
      toolCallId: "card1",
      toolName: "render_card",
      args,
    },
    {
      type: "tool_update",
      toolCallId: "card1",
      toolName: "render_card",
      args,
      partialResult: {
        content: [{ type: "text", text: "rendering..." }],
        details: updateDetails,
      },
    },
    toolResultEvent(3, "card1", "render_card", "HTML card rendered successfully", {
      details: resultDetails,
    }),
    { type: "assistant_stream", streamId: "s2", text: "Done" },
    assistantMessageEvent(4, [{ type: "text", text: "Done" }]),
    turnEndEvent(5, "completed"),
  ];
}

async function assertCardReceivesRuntime(
  project: { root: string; projectId: string },
  mode: "content" | "file",
) {
  const { app, page } = await launchApp(project);
  try {
    const port: number = await page.evaluate(() => window.electronAPI.getServerPort());
    const sessionId = await createSessionViaRpc(page, project.projectId, "assistant-1");

    await mockRpcChat(page, port, (chat) => {
      chat.onMessage((message) => {
        if (message.type === "message") {
          for (const event of createCardSequence(mode, message.clientId)) {
            chat.send(event);
          }
        }
      });
    });

    await page.goto(`file://${rendererEntry}?e2e=${navToken}#/project/${project.projectId}/chat/${sessionId}`);
    await page.waitForSelector("[data-chat-composer]");

    const textarea = page.locator("[data-chat-composer] textarea");
    await textarea.fill("show card");
    await textarea.press("Enter");

    const frame = page.frameLocator("[data-chat-cards] iframe").first();
    await expect(frame.locator("#out")).toHaveText(`sid:${sessionId}`, { timeout: 15_000 });
  } finally {
    await closeApp(app);
  }
}

test("HtmlCard iframe receives runtime context with current sessionId (inline content)", async () => {
  const project = await createCardProject();
  await assertCardReceivesRuntime(project, "content");
});

test("HtmlCard iframe receives runtime context with current sessionId (file_path)", async () => {
  const project = await createCardProject();
  await writeFile(path.join(project.root, "card.html"), CARD_HTML);
  await assertCardReceivesRuntime(project, "file");
});
