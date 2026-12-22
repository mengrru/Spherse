import type { ComponentType } from "react";

type ModuleLoader = () => Promise<{ default: ComponentType }>;

export const loadProjectScope: ModuleLoader = () =>
  import("./layouts/ProjectScope").then((m) => ({ default: m.ProjectScope }));

export const loadWelcomePage: ModuleLoader = () =>
  import("./pages/WelcomePagePage").then((m) => ({ default: m.WelcomePagePage }));

export const loadContentBrowserPage: ModuleLoader = () =>
  import("./pages/ContentBrowserPage").then((m) => ({ default: m.ContentBrowserPage }));

export const loadBrowserPage: ModuleLoader = () =>
  import("./pages/BrowserPage").then((m) => ({ default: m.BrowserPage }));

const preloaded = new Set<ModuleLoader>();
const inflight = new Set<ModuleLoader>();

function preloadOnce(loader: ModuleLoader): void {
  if (preloaded.has(loader) || inflight.has(loader)) return;
  inflight.add(loader);
  void loader()
    .then(() => {
      preloaded.add(loader);
    })
    .catch(() => {})
    .finally(() => {
      inflight.delete(loader);
    });
}

export function preloadProjectScope(): void {
  preloadOnce(loadProjectScope);
}

export function preloadProjectRoutes(): void {
  preloadOnce(loadWelcomePage);
  preloadOnce(loadContentBrowserPage);
  preloadOnce(loadBrowserPage);
}
