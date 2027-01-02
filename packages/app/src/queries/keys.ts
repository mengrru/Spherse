export const projectQueryKeys = {
  all: (projectId: string) => ["projects", projectId] as const,
  agents: (projectId: string) => ["projects", projectId, "agents"] as const,
  agentProfiles: (projectId: string) => ["projects", projectId, "agent"] as const,
  agent: (projectId: string, agentId: string) =>
    ["projects", projectId, "agent", agentId] as const,
  sessions: (projectId: string) => ["projects", projectId, "sessions"] as const,
  session: (projectId: string, sessionId: string) =>
    ["projects", projectId, "session", sessionId] as const,
  sessionSearch: (projectId: string, q: string) =>
    ["projects", projectId, "session-search", q] as const,
  content: (projectId: string, filePath: string) =>
    ["projects", projectId, "content", filePath] as const,
  directories: (projectId: string) => ["projects", projectId, "directories"] as const,
  directory: (projectId: string, dirPath: string) =>
    ["projects", projectId, "directories", dirPath] as const,
  fileTree: (projectId: string) => ["projects", projectId, "file-tree"] as const,
  skills: (projectId: string) => ["projects", projectId, "skills"] as const,
  marketplaceSkills: (projectId: string) =>
    ["projects", projectId, "marketplace", "skills"] as const,
  basicInfo: (projectId: string) => ["projects", projectId, "basic-info"] as const,
  welcomePage: (projectId: string) => ["projects", projectId, "welcome-page"] as const,
  customSidePanel: (projectId: string) => ["projects", projectId, "custom-side-panel"] as const,
  floatingPanels: (projectId: string) => ["projects", projectId, "floating-panels"] as const,
  themeSettings: (projectId: string) => ["projects", projectId, "theme-settings"] as const,
  triggers: (projectId: string) => ["projects", projectId, "triggers"] as const,
  cloudSync: (projectId: string) => ["projects", projectId, "cloud-sync"] as const,
};

export const cloudSyncQueryKeys = {
  spaces: () => ["cloud-sync", "spaces"] as const,
};

export const marketplaceQueryKeys = {
  projects: () => ["marketplace", "projects"] as const,
  prompts: (language: string) => ["marketplace", "prompts", language] as const,
};

export const connectionQueryKeys = {
  capabilities: () => ["connection", "capabilities"] as const,
};
