import { matchPath } from "react-router";
import { stripMessageId } from "./route-params";

export function resolveAppTransitionKey(pathname: string): "project" | "root" {
  return matchPath("/project/:projectId/*", pathname) ? "project" : "root";
}

export function resolveProjectTransitionKey(pathname: string, search: string): string {
  const browserMatch = matchPath("/project/:projectId/browser", pathname);
  if (browserMatch?.params.projectId) {
    return `/project/${browserMatch.params.projectId}/browser`;
  }
  return stripMessageId(pathname, search);
}
