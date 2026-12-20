import type { ComponentType } from "react";
import { matchPath } from "react-router";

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

export function resolveRoutePreloadLoaders(route: string): ModuleLoader[] {
  const pathname = route.split(/[?#]/, 1)[0].replace(/\/+$/, "") || "/";
  if (matchPath("/project/:projectId", pathname)) {
    return [loadProjectScope, loadWelcomePage];
  }
  if (matchPath("/project/:projectId/chat/:sessionId", pathname)) {
    return [loadProjectScope];
  }
  if (matchPath("/project/:projectId/content", pathname)) {
    return [loadProjectScope, loadContentBrowserPage];
  }
  if (matchPath("/project/:projectId/browser", pathname)) {
    return [loadProjectScope, loadBrowserPage];
  }
  return [];
}

export function preloadRouteForPath(route: string): Promise<void> {
  const loaders = resolveRoutePreloadLoaders(route);
  if (loaders.length === 0) return Promise.resolve();
  return Promise.all(loaders.map((loader) => preloadOncePromise(loader))).then(() => undefined);
}
