import { expect, test } from "@playwright/test";
import { closeApp } from "./helpers/electron";
import {
  createChatProject,
  launchChatApp,
  getServerPort,
  navigateToSession,
  assistantTextMessage,
  assistantFailedMessage,
  assistantMessageEvent,
  turnStartEvent,
  turnEndEvent,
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

    await mockRpcChat(page, port, (chat) => {
      chat.onMessage((message) => {
        if (message.type === "message") {
          const events: MockEvent[] = assistantFailedMessage("Something went wrong", {
            userText: message.content,
            clientId: message.clientId,
          });
          for (const event of events) chat.send(event);
          return;
        }
        if (message.type === "retry") {
          const events: MockEvent[] = [
            {
              type: "session_event",
              event: {
                type: "turn/retried",
                seq: 4,
                time: 4,
                data: { abandonedSeqs: [2] },
              },
            },
            turnStartEvent(5),
            { type: "assistant_stream", streamId: "s2", text: "Retried successfully" },
            assistantMessageEvent(6, [{ type: "text", text: "Retried successfully" }]),
            turnEndEvent(7, "completed"),
          ];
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
            for (const event of assistantTextMessage("Recovered", {
              userText: message.content,
              clientId: message.clientId,
            })) {
              chat.send(event);
            }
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
