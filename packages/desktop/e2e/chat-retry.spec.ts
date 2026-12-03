import { expect, test } from "@playwright/test";
import { closeApp } from "./helpers/electron";
import {
  createChatProject,
  launchChatApp,
  getServerPort,
  navigateToSession,
  assistantTextMessage,
  assistantFailedMessage,
  mockRpcChat,
  type MockEvent,
} from "./helpers/chat";
import { createSessionViaRpc } from "./helpers/rpc-real";

test("failed assistant response shows error with retry button; retry produces a new response", async () => {
  const project = await createChatProject();
  const { app, page } = await launchChatApp(project);

  try {
    const port = await getServerPort(page);
    const sessionId = await createSessionViaRpc(page, project.projectId, "assistant-1");

    let attempt = 0;
    await mockRpcChat(page, port, (chat) => {
      chat.onMessage((message) => {
        if (message.type === "message" || message.type === "retry") {
          attempt += 1;
          const events: MockEvent[] = attempt === 1
            ? assistantFailedMessage("Something went wrong")
            : assistantTextMessage("Retried successfully");
          for (const event of events) chat.send(event);
        }
      });
    });

    await navigateToSession(page, project.projectId, sessionId);
    await page.waitForSelector("[data-chat-composer]");

    const textarea = page.locator("[data-chat-composer] textarea");
    await textarea.fill("test message");
    await textarea.press("Enter");

    await page.waitForSelector("[data-chat-error]", { timeout: 5000 });
    await expect(page.locator("[data-chat-retry]")).toBeVisible();

    await page.locator("[data-chat-retry]").click();

    await page.waitForSelector("text=Retried successfully", { timeout: 5000 });
    await expect(page.locator("[data-chat-error]")).toHaveCount(0);
  } finally {
    await closeApp(app);
  }
});

test("error event (pre-prompt failure) shows error UI; retry resends the message", async () => {
  const project = await createChatProject();
  const { app, page } = await launchChatApp(project);

  try {
    const port = await getServerPort(page);
    const sessionId = await createSessionViaRpc(page, project.projectId, "assistant-1");

    let attempt = 0;
    await mockRpcChat(page, port, (chat) => {
      chat.onMessage((message) => {
        if (message.type === "message") {
          attempt += 1;
          if (attempt === 1) {
            chat.send({
              type: "error",
              message: "No model configured",
              code: "MODEL_NOT_CONFIGURED",
            });
          } else {
            for (const event of assistantTextMessage("Recovered")) chat.send(event);
          }
        }
      });
    });

    await navigateToSession(page, project.projectId, sessionId);
    await page.waitForSelector("[data-chat-composer]");

    const textarea = page.locator("[data-chat-composer] textarea");
    await textarea.fill("test message");
    await textarea.press("Enter");

    await page.waitForSelector("[data-chat-error]", { timeout: 5000 });
    await expect(page.locator("[data-chat-retry]")).toBeVisible();

    await page.locator("[data-chat-retry]").click();

    await page.waitForSelector("text=Recovered", { timeout: 5000 });
    await expect(page.locator("[data-chat-error]")).toHaveCount(0);
  } finally {
    await closeApp(app);
  }
});
