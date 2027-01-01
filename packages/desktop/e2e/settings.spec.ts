import { expect, test } from "@playwright/test";
import { _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { closeApp, electronLaunchArgs } from "./helpers/electron";
import { rpcCall } from "./helpers/rpc-real";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, "..");
const mainEntry = path.join(appRoot, "dist", "main", "index.js");

test.setTimeout(60_000);

async function launch(): Promise<{ app: ElectronApplication; page: Page; userDataDir: string }> {
  const userDataDir = await mkdtemp(path.join(tmpdir(), "spherse-e2e-settings-user-"));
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
  return { app, page, userDataDir };
}

async function openSettings(page: Page) {
  await page.getByRole("button", { name: "设置" }).click();
  await page.getByRole("dialog").waitFor({ timeout: 10_000 });
}

interface ModelSettings {
  models: {
    text: { defaultModel: string; providers: Record<string, { configured: boolean }> };
    image: { defaultModel: string; providers: Record<string, { configured: boolean }> };
  };
  customProviders: unknown[];
}

function fetchModelSettings(page: Page): Promise<ModelSettings> {
  return rpcCall<ModelSettings>(page, "settings.getModels");
}

test("connecting a second provider through the connect button keeps both keys configured", async () => {
  const { app, page } = await launch();
  try {
    await openSettings(page);

    const deepseekRow = page.locator("div.rounded-lg", { hasText: "DeepSeek" }).first();
    await deepseekRow.getByPlaceholder("API密钥").fill("sk-e2e-first-key");
    await deepseekRow.getByPlaceholder("API密钥").blur();

    await expect
      .poll(async () => {
        const current = await fetchModelSettings(page);
        return current.models.text.providers["deepseek"]?.configured ?? false;
      })
      .toBe(true);

    const openaiRow = page.locator("div.rounded-lg", { hasText: "OpenAI" }).first();
    await openaiRow.getByPlaceholder("API密钥").fill("sk-e2e-second-key");
    await openaiRow.getByRole("button", { name: "连接" }).click();

    await expect
      .poll(async () => {
        const current = await fetchModelSettings(page);
        return (
          current.models.text.providers["deepseek"]?.configured === true &&
          current.models.text.providers["openai"]?.configured === true
        );
      })
      .toBe(true);
  } finally {
    await closeApp(app);
  }
});

test("settings modal saves a provider key through the server api and it survives restart", async () => {
  const { app, page, userDataDir } = await launch();
  try {
    await openSettings(page);

    const initial = await fetchModelSettings(page);
    expect(initial.models.text.providers["deepseek"]?.configured ?? false).toBe(false);

    const deepseekRow = page.locator("div.rounded-lg", { hasText: "DeepSeek" }).first();
    const keyInput = deepseekRow.getByPlaceholder("API密钥");
    await keyInput.fill("sk-e2e-test-key");
    await keyInput.blur();

    await expect
      .poll(async () => {
        const current = await fetchModelSettings(page);
        return current.models.text.providers["deepseek"]?.configured ?? false;
      })
      .toBe(true);

    const persisted = await fetchModelSettings(page);
    expect(JSON.stringify(persisted)).not.toContain("sk-e2e-test-key");

    await closeApp(app);

    const second = await electron.launch({
      args: electronLaunchArgs(mainEntry, userDataDir),
      cwd: appRoot,
      env: {
        ...process.env,
        NODE_ENV: "test",
        ELECTRON_ENABLE_LOGGING: "1",
        XDG_CONFIG_HOME: userDataDir,
      },
    });
    try {
      const secondPage = await second.firstWindow();
      await secondPage.waitForLoadState("domcontentloaded");
      const reloaded = await fetchModelSettings(secondPage);
      expect(reloaded.models.text.providers["deepseek"]?.configured ?? false).toBe(true);
    } finally {
      await closeApp(second);
    }
  } finally {
    await closeApp(app);
  }
});

test("settings tab strip keeps its height and avoids start-edge clipping across viewport sizes", async () => {
  const { app, page } = await launch();
  try {
    await openSettings(page);
    const dialog = page.getByRole("dialog");
    const tablist = dialog.getByRole("tablist");

    await expect(dialog.getByText("DeepSeek")).toBeVisible();
    await dialog.evaluate((el) =>
      Promise.all(el.getAnimations({ subtree: true }).map((animation) => animation.finished)),
    );

    const measureTabStrip = () =>
      tablist.evaluate((el) => {
        const wrapper = el.parentElement!;
        const firstTab = el.querySelector('[role="tab"]')!;
        const allTabs = [...el.querySelectorAll('[role="tab"]')];
        const panel = el.closest('[data-slot="tabs"]')?.querySelector('[role="tabpanel"]');
        const providerScroller = panel?.querySelector(".overflow-y-auto");
        const wr = wrapper.getBoundingClientRect();
        const lr = el.getBoundingClientRect();
        const fr = firstTab.getBoundingClientRect();
        return {
          wrapper: {
            left: wr.left,
            width: wr.width,
            height: wr.height,
            scrollWidth: wrapper.scrollWidth,
            clientWidth: wrapper.clientWidth,
            clientHeight: wrapper.clientHeight,
          },
          tablist: { left: lr.left, width: lr.width, height: lr.height },
          firstTab: { left: fr.left, width: fr.width, height: fr.height },
          minTabHeight: Math.min(...allTabs.map((t) => t.getBoundingClientRect().height)),
          tabCount: allTabs.length,
          providerListOverflows: providerScroller
            ? providerScroller.scrollHeight > providerScroller.clientHeight
            : false,
        };
      });

    for (const viewport of [
      { width: 1200, height: 800 },
      { width: 1200, height: 550 },
      { width: 375, height: 667 },
      { width: 320, height: 568 },
    ]) {
      await page.setViewportSize(viewport);
      const metrics = await measureTabStrip();
      expect(metrics.providerListOverflows).toBe(true);
      expect(metrics.tablist.height).toBeGreaterThanOrEqual(30);
      expect(metrics.wrapper.clientHeight).toBeGreaterThanOrEqual(metrics.tablist.height - 0.5);
      expect(metrics.tabCount).toBeGreaterThanOrEqual(5);
      expect(metrics.minTabHeight).toBeGreaterThanOrEqual(24);
      expect(metrics.firstTab.left, JSON.stringify({ viewport, metrics })).toBeGreaterThanOrEqual(
        metrics.wrapper.left - 0.5,
      );
    }

    await page.setViewportSize({ width: 1200, height: 800 });
    await tablist.getByRole("tab", { name: "通用" }).click();
    await dialog.locator('[data-slot="field"]', { hasText: "语言" }).locator("select").selectOption("en");
    const textModelsTab = tablist.getByRole("tab", { name: "Text Models" });
    await expect(textModelsTab).toBeVisible();
    await textModelsTab.click();

    await page.setViewportSize({ width: 375, height: 667 });
    const enNarrow = await measureTabStrip();
    expect(enNarrow.providerListOverflows).toBe(true);
    expect(enNarrow.wrapper.scrollWidth).toBeGreaterThan(enNarrow.wrapper.clientWidth);
    expect(enNarrow.tablist.height).toBeGreaterThanOrEqual(30);
    expect(enNarrow.wrapper.clientHeight).toBeGreaterThanOrEqual(enNarrow.tablist.height - 0.5);
    expect(enNarrow.minTabHeight).toBeGreaterThanOrEqual(24);
    expect(enNarrow.firstTab.left).toBeGreaterThanOrEqual(enNarrow.wrapper.left - 0.5);

    const aboutTab = tablist.getByRole("tab", { name: "About" });
    await aboutTab.scrollIntoViewIfNeeded();
    await aboutTab.click();
    await expect(aboutTab).toHaveAttribute("aria-selected", "true");
  } finally {
    await closeApp(app);
  }
});
