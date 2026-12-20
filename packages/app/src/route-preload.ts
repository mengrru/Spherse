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
const inflightPromises = new Map<ModuleLoader, Promise<void>>();

function preloadOncePromise(loader: ModuleLoader): Promise<void> {
  if (preloaded.has(loader)) return Promise.resolve();
  const existing = inflightPromises.get(loader);
  if (existing) return existing;
  const pending = loader()
    .then(() => {
      preloaded.add(loader);
    })
    .catch(() => {})
    .finally(() => {
      inflightPromises.delete(loader);
    });
  inflightPromises.set(loader, pending);
  return pending;
}

export function preloadProjectScope(): void {
  void preloadOncePromise(loadProjectScope);
}

export function preloadProjectRoutes(): void {
  void preloadOncePromise(loadWelcomePage);
  void preloadOncePromise(loadContentBrowserPage);
  void preloadOncePromise(loadBrowserPage);
}

export function preloadRouteForPath(route: string): Promise<void> {
  const pathname = route.split(/[?#]/, 1)[0].replace(/\/+$/, "") || "/";
  const match = pathname.match(/^\/project\/[^/]+(?:\/([^/]+))?/);
  if (!match) return Promise.resolve();
  const tasks: Promise<void>[] = [preloadOncePromise(loadProjectScope)];
  const child = match[1];
  if (!child) {
    tasks.push(preloadOncePromise(loadWelcomePage));
  } else if (child === "content") {
    tasks.push(preloadOncePromise(loadContentBrowserPage));
  } else if (child === "browser") {
    tasks.push(preloadOncePromise(loadBrowserPage));
  }
  return Promise.all(tasks).then(() => undefined);
}
