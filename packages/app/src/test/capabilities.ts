import type { QueryClient } from "@tanstack/react-query";
import { setConnectionCapabilities } from "../queries/capabilities";

export const ALL_APP_CAPABILITIES: readonly string[] = [
  "connection.capabilities",
  "marketplace.projects",
  "marketplace.installProject",
  "marketplace.prompts",
  "skills.listMarketplace",
  "browser.createProject",
  "browser.importProject",
  "browser.deleteProject",
  "sync.listCloudSpaces",
  "sync.pullCloudSpace",
  "sync.onForegroundResume",
];

export const ALL_PROJECT_CAPABILITIES: readonly string[] = [
  "triggers.listProject",
  "agents.getMcp",
  "agents.getMemoryConfig",
  "skills.installMarketplace",
  "skills.install",
  "sync.getStatus",
  "sync.enable",
  "sync.bind",
  "sync.unbind",
  "sync.deleteCloudSpace",
  "sync.syncNow",
  "sync.resolveConflict",
];

export const ALL_RUNTIME_CAPABILITIES: ReadonlySet<string> = new Set([
  ...ALL_APP_CAPABILITIES,
  ...ALL_PROJECT_CAPABILITIES,
]);

export function seedFullConnectionCapabilities(
  queryClient: QueryClient,
  projectIds: readonly string[] = ["p1"],
): QueryClient {
  setConnectionCapabilities(queryClient, {
    app: [...ALL_APP_CAPABILITIES],
    projects: projectIds.map((projectId) => ({
      projectId,
      methods: [...ALL_PROJECT_CAPABILITIES],
    })),
  });
  return queryClient;
}
