import { expect, test } from "@playwright/test";
import { closeApp } from "./helpers/electron";
import type { Page } from "@playwright/test";
import {
  createChatProject,
  launchChatApp,
  getServerPort,
  navigateToSession,
  navigateToProjectRoot,
  openProjectInApp,
  createStreamingSequence,
  isTurnEndEvent,
  mockRpcChat,
  turnEndEvent,
  type MockEvent,
} from "./helpers/chat";
import { createSessionViaRpc } from "./helpers/rpc-real";

interface ChatSubscriptionTracking {
  opened: number;
  closed: number;
}

async function routeStreamingWithTracking(
  page: Page,
  port: number,
  events: MockEvent[],
): Promise<ChatSubscriptionTracking> {
  const tracking: ChatSubscriptionTracking = { opened: 0, closed: 0 };
  await mockRpcChat(page, port, (chat) => {
    chat.onChatSubscribe((channel) => {
      tracking.opened += 1;
      channel.send({ type: "session_ready", lastSeq: -1, replay: true, running: false });
      if (channel.since !== undefined) channel.send({ type: "replay_done" });
    });
    chat.onChatUnsubscribe(() => {
      tracking.closed += 1;
    });
    chat.onMessage((message) => {
      if (message.type === "message") {
        for (const event of events) {
          chat.send(event);
        }
      } else if (message.type === "abort") {
        chat.send(turnEndEvent(5, "aborted"));
      }
    });
  });
  return tracking;
}

async function goOnboarding(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.location.hash = "#/";
  });
}

async function closeProjectViaProjectSwitcher(page: Page): Promise<void> {
  const switcher = page.locator("[data-project-switcher]").first();
  await expect(switcher).toBeVisible();
  await switcher.click();
  await page.getByRole("menuitem", { name: "关闭空间", exact: true }).click();
}

test("closing a streaming project disconnects its chat runtime", async () => {
  const project = await createChatProject();
  const { app, page } = await launchChatApp(project);

  try {
    const port = await getServerPort(page);
    const sessionId = await createSessionViaRpc(page, project.projectId, "assistant-1");

    const eventsBeforeEnd = createStreamingSequence().filter((e) => !isTurnEndEvent(e));
    const sockets = await routeStreamingWithTracking(page, port, eventsBeforeEnd);

    await navigateToSession(page, project.projectId, sessionId);
    await page.waitForSelector("[data-chat-composer]");

    const textarea = page.locator("[data-chat-composer] textarea");
    await textarea.fill("test message");
    await textarea.press("Enter");

    await page.waitForSelector("[data-chat-composer] button svg.lucide-square", { timeout: 5000 });

    await goOnboarding(page);
    const openedBeforeClose = sockets.opened;
    await closeProjectViaProjectSwitcher(page);

    await expect(page.getByText("搭建属于你自己的世界")).toBeVisible({ timeout: 10_000 });
    await expect(page.locator("[data-project-switcher]")).toHaveCount(0);

    await expect.poll(() => sockets.closed, { timeout: 5000 }).toBeGreaterThanOrEqual(1);
    await page.waitForTimeout(2000);
    expect(sockets.opened).toBe(openedBeforeClose);
  } finally {
    await closeApp(app);
  }
});

test("reopening a closed project after restart starts clean", async () => {
  const project = await createChatProject();
  const { app, page } = await launchChatApp(project);

  try {
    const sessionId = await createSessionViaRpc(page, project.projectId, "assistant-1");
    await navigateToSession(page, project.projectId, sessionId);
    await page.waitForSelector("[data-chat-composer]");

    await goOnboarding(page);
    await closeProjectViaProjectSwitcher(page);
    await expect(page.getByText("搭建属于你自己的世界")).toBeVisible({ timeout: 10_000 });

    await page.reload();
    await page.waitForLoadState("domcontentloaded");
    await page.waitForSelector("text=搭建属于你自己的世界", { timeout: 30_000 });
    await expect(page.locator("[data-project-switcher]")).toHaveCount(0);

    const lastRoute = await page.evaluate(
      (id: string) => localStorage.getItem(`spherse:last-route:${id}`),
      project.projectId,
    );
    expect(lastRoute).toBeNull();

    await openProjectInApp(page, project);
    await navigateToProjectRoot(page, project.projectId);

    await expect(page.getByText("空间不存在")).toHaveCount(0);
    await expect(page.locator("[data-chat-composer]")).toHaveCount(0);
    await expect(page.getByText("Spherse", { exact: true }).first()).toBeVisible({ timeout: 10_000 });
  } finally {
    await closeApp(app);
  }
});
