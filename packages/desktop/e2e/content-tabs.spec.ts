import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { createFileTreeProject, launchFileTreeApp } from "./helpers/file-tree";
import { closeApp } from "./helpers/electron";

test.setTimeout(60_000);

function tabBar(page: Page) {
  return page.locator("[data-tab-bar]");
}

function tabs(page: Page) {
  return tabBar(page).getByRole("tab");
}

function treeButton(page: Page, name: string) {
  return page.locator("aside").locator("button").filter({ hasText: new RegExp(`^${name}$`) });
}

test("opening files creates tabs once, switching and closing tabs navigates", async () => {
  const project = await createFileTreeProject();
  const { app, page } = await launchFileTreeApp(project);

  try {
    await expect(tabs(page)).toHaveText(["首页", "README"]);
    await expect(tabBar(page).getByRole("tab", { name: "首页" })).toBeVisible();
    await expect(tabBar(page).getByRole("button", { name: "关闭 首页" })).toHaveCount(0);

    await treeButton(page, "docs").click();
    await treeButton(page, "guide.md").click();
    await expect(tabs(page)).toHaveText(["首页", "README", "guide"]);
    await expect(tabBar(page).getByRole("tab", { name: "guide" })).toHaveAttribute("aria-selected", "true");

    await treeButton(page, "README.md").click();
    await expect(tabs(page)).toHaveText(["首页", "README", "guide"]);
    await expect(tabBar(page).getByRole("tab", { name: "README" })).toHaveAttribute("aria-selected", "true");

    await tabBar(page).getByRole("tab", { name: "guide" }).click();
    await expect(page.locator("[data-content-browser]")).toContainText("Guide");

    await tabBar(page).getByRole("button", { name: "关闭 guide" }).click();
    await expect(tabs(page)).toHaveText(["首页", "README"]);
    await expect(tabBar(page).getByRole("tab", { name: "README" })).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("[data-content-browser]")).toContainText("Test Project");

    await tabBar(page).getByRole("tab", { name: "首页" }).click();
    await expect(page.locator("[data-content-browser]")).toHaveCount(0);
  } finally {
    await closeApp(app);
  }
});

test("tabs are restored after reload", async () => {
  const project = await createFileTreeProject();
  const { app, page } = await launchFileTreeApp(project);

  try {
    await treeButton(page, "docs").click();
    await treeButton(page, "guide.md").click();
    await expect(tabs(page)).toHaveText(["首页", "README", "guide"]);

    await page.reload();
    await page.waitForSelector("[data-tab-bar]", { timeout: 30_000 });
    await expect(tabs(page)).toHaveText(["首页", "README", "guide"]);
  } finally {
    await closeApp(app);
  }
});

test("deleting an open file closes its tab", async () => {
  const project = await createFileTreeProject();
  const { app, page } = await launchFileTreeApp(project);

  try {
    await treeButton(page, "docs").click();
    await treeButton(page, "guide.md").click();
    await expect(tabs(page)).toHaveText(["首页", "README", "guide"]);

    await treeButton(page, "guide.md").click({ button: "right" });
    await page.getByRole("menuitem", { name: "删除" }).click();
    await page.locator('[role="alertdialog"]').getByRole("button", { name: "删除" }).click();

    await expect(tabs(page)).toHaveText(["首页", "README"]);
    await expect(tabBar(page).getByRole("tab", { name: "README" })).toHaveAttribute("aria-selected", "true");
  } finally {
    await closeApp(app);
  }
});

test("unsaved edits prompt before switching tabs", async () => {
  const project = await createFileTreeProject();
  const { app, page } = await launchFileTreeApp(project);

  try {
    await treeButton(page, "docs").click();
    await treeButton(page, "guide.md").click();
    await tabBar(page).getByRole("tab", { name: "README" }).click();

    await page.getByRole("button", { name: "编辑" }).click();
    await page.locator("[data-content-browser] textarea").fill("# Changed\n");
    await tabBar(page).getByRole("tab", { name: "guide" }).click();

    const dialog = page.locator('[role="alertdialog"]');
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "继续编辑" }).click();
    await expect(tabBar(page).getByRole("tab", { name: "README" })).toHaveAttribute("aria-selected", "true");

    await tabBar(page).getByRole("button", { name: "关闭 README" }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "放弃修改" }).click();
    await expect(tabs(page)).toHaveText(["首页", "guide"]);
  } finally {
    await closeApp(app);
  }
});

test("closing other tabs keeps the right-clicked tab and navigates to it", async () => {
  const project = await createFileTreeProject();
  const { app, page } = await launchFileTreeApp(project);

  try {
    await treeButton(page, "docs").click();
    await treeButton(page, "guide.md").click();
    await expect(tabs(page)).toHaveText(["首页", "README", "guide"]);

    await tabBar(page).getByRole("tab", { name: "README" }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "关闭其他标签页" }).click();
    await expect(tabs(page)).toHaveText(["首页", "README"]);
    await expect(tabBar(page).getByRole("tab", { name: "README" })).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("[data-content-browser]")).toContainText("Test Project");

    await treeButton(page, "guide.md").click();
    await expect(tabs(page)).toHaveText(["首页", "README", "guide"]);
    await tabBar(page).getByRole("tab", { name: "首页" }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "关闭其他标签页" }).click();
    await expect(tabs(page)).toHaveText(["首页"]);
    await expect(page.locator("[data-content-browser]")).toHaveCount(0);
  } finally {
    await closeApp(app);
  }
});

test("closing other tabs prompts for unsaved edits of the active tab", async () => {
  const project = await createFileTreeProject();
  await writeFile(path.join(project.root, "extra.md"), "# Extra\n");
  const { app, page } = await launchFileTreeApp(project);

  try {
    await treeButton(page, "docs").click();
    await treeButton(page, "guide.md").click();
    await treeButton(page, "extra.md").click();
    await tabBar(page).getByRole("tab", { name: "README" }).click();

    await page.getByRole("button", { name: "编辑" }).click();
    await page.locator("[data-content-browser] textarea").fill("# Changed\n");

    await tabBar(page).getByRole("tab", { name: "guide" }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "关闭其他标签页" }).click();
    const dialog = page.locator('[role="alertdialog"]');
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "继续编辑" }).click();
    await expect(tabs(page)).toHaveText(["首页", "README", "guide"]);
    await expect(tabBar(page).getByRole("tab", { name: "README" })).toHaveAttribute("aria-selected", "true");

    await tabBar(page).getByRole("tab", { name: "guide" }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "关闭其他标签页" }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "放弃修改" }).click();
    await expect(tabs(page)).toHaveText(["首页", "guide"]);
    await expect(tabBar(page).getByRole("tab", { name: "guide" })).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("[data-content-browser]")).toContainText("Guide");
  } finally {
    await closeApp(app);
  }
});

test("mobile simplifies non-html header and hides html header with floating close only when tabs are disabled", async () => {
  const project = await createFileTreeProject();
  await writeFile(path.join(project.root, "page.html"), "<!doctype html><h1>Hello page</h1>\n");
  const { app, page } = await launchFileTreeApp(project);

  try {
    await expect(page.getByRole("button", { name: "复制路径" })).toBeVisible();

    await page.setViewportSize({ width: 390, height: 780 });
    await expect(tabs(page)).toHaveText(["首页", "README"]);
    await expect(page.getByRole("button", { name: "返回" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "复制路径" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "更多操作" })).toBeVisible();
    await expect(page.locator("[data-content-browser]").getByRole("button", { name: "关闭" })).toBeVisible();

    await page.getByRole("button", { name: "更多操作" }).click();
    await expect(page.getByRole("menuitem", { name: "编辑" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "复制路径" })).toBeVisible();
    await page.keyboard.press("Escape");

    await page.evaluate((id) => {
      window.location.hash = `#/project/${id}/content?path=page.html`;
    }, project.projectId);
    await expect(tabs(page)).toHaveText(["首页", "README", "page"]);
    await expect(page.locator("[data-content-browser] iframe")).toBeVisible();
    await expect(page.getByRole("button", { name: "更多操作" })).toHaveCount(0);
    await expect(page.locator("[data-content-browser-float-close]")).toHaveCount(0);

    await page.getByRole("button", { name: "打开空间面板" }).click();
    await page.getByRole("button", { name: "设置", exact: true }).click();
    const settingsDialog = page.locator('[role="dialog"]');
    await expect(settingsDialog).toBeVisible();
    await settingsDialog.getByRole("tab", { name: "通用" }).click();
    await settingsDialog.getByRole("switch", { name: "多标签页" }).click();
    await page.keyboard.press("Escape");
    await expect(settingsDialog).toHaveCount(0);
    await page.mouse.click(360, 100);
    await expect
      .poll(() => page.locator("[data-side-panel-drawer]").evaluate((el) => el.hasAttribute("inert")))
      .toBe(true);

    await expect(tabBar(page)).toHaveCount(0);
    await expect(page.locator("[data-content-browser] iframe")).toBeVisible();
    const floatClose = page.locator("[data-content-browser-float-close]");
    await expect(floatClose).toBeVisible();
    await floatClose.click();
    await expect(page.locator("[data-content-browser]")).toHaveCount(0);

    await page.evaluate((id) => {
      window.location.hash = `#/project/${id}/content?path=page.html`;
    }, project.projectId);
    await page.setViewportSize({ width: 1200, height: 800 });
    await expect(page.getByRole("button", { name: "复制路径" })).toBeVisible();
    await expect(page.locator("[data-content-browser-float-close]")).toHaveCount(0);
  } finally {
    await closeApp(app);
  }
});

test("page below the tab bar fits the content area even when its content is long", async () => {
  const project = await createFileTreeProject();
  const lines = Array.from({ length: 400 }, (_, i) => `Line ${i + 1}\n`).join("\n");
  await writeFile(path.join(project.root, "long.md"), `# Long\n\n${lines}`);
  const { app, page } = await launchFileTreeApp(project);

  try {
    await treeButton(page, "long.md").click();
    await expect(tabs(page)).toHaveText(["首页", "README", "long"]);
    await expect(page.locator("[data-content-browser]")).toContainText("Line 400");

    const mainBox = (await page.locator("main").boundingBox())!;
    const tabBarBox = (await tabBar(page).boundingBox())!;
    const browserBox = (await page.locator("[data-content-browser]").boundingBox())!;
    expect(Math.abs(browserBox.y - (tabBarBox.y + tabBarBox.height))).toBeLessThan(1);
    expect(browserBox.y + browserBox.height).toBeLessThanOrEqual(mainBox.y + mainBox.height + 0.5);
  } finally {
    await closeApp(app);
  }
});
