import { expect, test } from "@playwright/test";
import { closeApp } from "./helpers/electron";
import {
  createChatProject,
  launchChatApp,
  getServerPort,
  navigateToSession,
  assistantTextMessage,
  mockRpcChat,
} from "./helpers/chat";
import { createSessionViaRpc } from "./helpers/rpc-real";

test("withdraw button removes the last user turn after server confirms", async () => {
  const project = await createChatProject();
  const { app, page } = await launchChatApp(project);

  try {
    const port = await getServerPort(page);
    const sessionId = await createSessionViaRpc(page, project.projectId, "assistant-1");

    const received: string[] = [];
    await mockRpcChat(page, port, (chat) => {
      chat.onMessage((message) => {
        if (message.type === "message") {
          for (const event of assistantTextMessage("Answer", {
            userText: message.content,
            clientId: message.clientId,
          })) {
            chat.send(event);
          }
          return;
        }
        if (message.type === "withdraw") {
          received.push("withdraw");
          chat.send({
            type: "session_event",
            event: {
              type: "turn/withdrawn",
              seq: 4,
              time: 4,
              data: { seq: 1 },
            },
          });
        }
      });
    });

    await navigateToSession(page, project.projectId, sessionId);
    await page.waitForSelector("[data-chat-composer]");

    const textarea = page.locator("[data-chat-composer] textarea");
    await textarea.fill("first question");
    await textarea.press("Enter");
    await page.waitForSelector("text=Answer", { timeout: 5000 });

    const withdrawButton = page.locator("[data-chat-message][data-role='user'] [data-chat-withdraw]");
    await expect(withdrawButton).toBeVisible();

    await withdrawButton.click();
    await page.locator("[data-chat-withdraw-confirm]").click();

    await expect(page.locator("text=first question")).toHaveCount(0, { timeout: 5000 });
    await expect(page.locator("text=Answer")).toHaveCount(0);
    expect(received).toEqual(["withdraw"]);
  } finally {
    await closeApp(app);
  }
});

test("withdraw failure shows error without retry affordance", async () => {
  const project = await createChatProject();
  const { app, page } = await launchChatApp(project);

  try {
    const port = await getServerPort(page);
    const sessionId = await createSessionViaRpc(page, project.projectId, "assistant-1");

    await mockRpcChat(page, port, (chat) => {
      chat.onMessage((message) => {
        if (message.type === "message") {
          for (const event of assistantTextMessage("Answer", {
            userText: message.content,
            clientId: message.clientId,
          })) {
            chat.send(event);
          }
          return;
        }
        if (message.type === "withdraw") {
          chat.send({
            type: "error",
            message: "Session last turn is already compacted",
            code: "PERMANENT",
          });
        }
      });
    });

    await navigateToSession(page, project.projectId, sessionId);
    await page.waitForSelector("[data-chat-composer]");

    const textarea = page.locator("[data-chat-composer] textarea");
    await textarea.fill("question");
    await textarea.press("Enter");
    await page.waitForSelector("text=Answer", { timeout: 5000 });

    await page.locator("[data-chat-message][data-role='user'] [data-chat-withdraw]").click();
    await page.locator("[data-chat-withdraw-confirm]").click();

    await page.waitForSelector("[data-chat-error]", { timeout: 5000 });
    await expect(page.locator("[data-chat-retry]")).toHaveCount(0);
    await expect(page.locator("text=question")).toBeVisible();
  } finally {
    await closeApp(app);
  }
});
