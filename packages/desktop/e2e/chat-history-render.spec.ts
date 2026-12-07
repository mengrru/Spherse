import { existsSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { closeApp } from "./helpers/electron";
import {
  createChatProject,
  launchChatApp,
  navigateToSession,
} from "./helpers/chat";
import {
  newHistoryFixture,
  seedHistorySession,
  seedLegacySqliteHistorySession,
} from "./helpers/chat-history";

test("history rendering covers message, tool, trigger and error events; retried/withdrawn turns stay hidden", async () => {
  const project = await createChatProject();
  const fixture = newHistoryFixture();
  seedHistorySession(project, fixture);
  const { app, page } = await launchChatApp(project);

  try {
    await navigateToSession(page, project.projectId, fixture.sessionId);
    await page.waitForSelector("[data-chat-composer]");
    await page.waitForSelector("[data-chat-messages]");

    await expect(page.getByText("普通用户消息")).toBeVisible();
    await expect(page.getByText("第一条助手回复")).toBeVisible();
    await expect(page.locator('img[src*="uploads/pic.png"]')).toHaveCount(1);

    await expect(page.getByText("printf history-ok")).toBeVisible();

    const thought = page.locator("[data-chat-thought]");
    await expect(thought).toHaveCount(1);
    await expect(thought).toContainText("思考过程");
    await expect(page.getByText("read_file")).toHaveCount(0);
    await thought.getByRole("button", { name: /思考过程/ }).click();
    await expect(page.getByText("read_file")).toBeVisible();

    await expect(page.locator("iframe")).toHaveCount(1);

    await expect(page.getByText("继续执行吗？")).toBeVisible();
    await expect(page.getByText("继续执行", { exact: true })).toBeVisible();

    await expect(page.locator('img[alt="一只猫"]')).toHaveCount(1);

    const error = page.locator("[data-chat-error]");
    await expect(error).toHaveCount(1);
    await error.getByRole("button").first().click();
    await expect(error.getByText(/历史错误/)).toBeVisible();

    const trigger = page.locator("[data-chat-turn-collapse]");
    await expect(trigger).toContainText("每日汇总");
    await trigger.click();
    await expect(page.getByText("触发器回复")).toBeVisible();

    await expect(page.getByText("已被重试淘汰的问题")).toHaveCount(0);
    await expect(page.getByText("淘汰回复")).toHaveCount(0);
    await expect(page.getByText("被撤回的问题")).toHaveCount(0);
    await expect(page.getByText("撤回回复")).toHaveCount(0);

    await expect(page.getByText("工具总结文本")).toBeVisible();
    await expect(page.getByText("重试后的回复")).toBeVisible();
  } finally {
    await closeApp(app);
  }
});

test("legacy sessions.db automatically migrates to JSONL on Desktop open and renders history", async () => {
  const project = await createChatProject();
  const fixture = newHistoryFixture();
  seedLegacySqliteHistorySession(project, fixture);
  const { app, page } = await launchChatApp(project);

  try {
    await navigateToSession(page, project.projectId, fixture.sessionId);
    await page.waitForSelector("[data-chat-messages]");

    await expect(page.getByText("普通用户消息")).toBeVisible();
    await expect(page.getByText("第一条助手回复")).toBeVisible();
    await expect(page.getByText("重试后的回复")).toBeVisible();

    const agentDir = path.join(project.root, ".spherse", "agents", "assistant");
    expect(existsSync(path.join(agentDir, "sessions", fixture.sessionId, "meta.json"))).toBe(true);
    expect(existsSync(path.join(agentDir, "sessions", fixture.sessionId, "00000000.jsonl"))).toBe(true);
    expect(existsSync(path.join(agentDir, "sessions.db"))).toBe(true);
  } finally {
    await closeApp(app);
  }
});
