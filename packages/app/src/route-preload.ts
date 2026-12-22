import type { ComponentType } from "react";
import { matchPath, parsePath } from "react-router";

export type ModuleLoader = () => Promise<{ default: ComponentType }>;

export const loadProjectScope: ModuleLoader = () =>
  import("./layouts/ProjectScope").then((m) => ({ default: m.ProjectScope }));

export const loadWelcomePage: ModuleLoader = () =>
  import("./pages/WelcomePagePage").then((m) => ({ default: m.WelcomePagePage }));

export const loadContentBrowserPage: ModuleLoader = () =>
  import("./pages/ContentBrowserPage").then((m) => ({ default: m.ContentBrowserPage }));

export const loadBrowserPage: ModuleLoader = () =>
  import("./pages/BrowserPage").then((m) => ({ default: m.BrowserPage }));

const resolved = new Map<ModuleLoader, ComponentType>();
const inflight = new Map<ModuleLoader, Promise<void>>();

export function getPreloadedComponent(loader: ModuleLoader): ComponentType | null {
  return resolved.get(loader) ?? null;
}

export function preloadModule(loader: ModuleLoader): Promise<void> {
  if (resolved.has(loader)) return Promise.resolve();
  const existing = inflight.get(loader);
  if (existing) return existing;
  const promise = loader()
    .then((mod) => {
      resolved.set(loader, mod.default);
    })
    .catch(() => {})
    .finally(() => {
      inflight.delete(loader);
    });
  inflight.set(loader, promise);
  return promise;
}

export function preloadProjectScope(): void {
  void preloadModule(loadProjectScope);
}

export function preloadProjectRoutes(): void {
  void preloadModule(loadWelcomePage);
  void preloadModule(loadContentBrowserPage);
  void preloadModule(loadBrowserPage);
}

export function preloadRouteForPath(routePath: string): Promise<void> {
  const pathname = parsePath(routePath).pathname ?? "/";
  if (matchPath({ path: "/project/:projectId", end: true }, pathname)) {
    return Promise.all([
      preloadModule(loadProjectScope),
      preloadModule(loadWelcomePage),
    ]).then(() => undefined);
  }
  if (matchPath({ path: "/project/:projectId/chat/:sessionId", end: true }, pathname)) {
    return preloadModule(loadProjectScope);
  }
  if (matchPath({ path: "/project/:projectId/content", end: true }, pathname)) {
    return Promise.all([
      preloadModule(loadProjectScope),
      preloadModule(loadContentBrowserPage),
    ]).then(() => undefined);
  }
  if (matchPath({ path: "/project/:projectId/browser", end: true }, pathname)) {
    return Promise.all([
      preloadModule(loadProjectScope),
      preloadModule(loadBrowserPage),
    ]).then(() => undefined);
  }
  return Promise.resolve();
}
