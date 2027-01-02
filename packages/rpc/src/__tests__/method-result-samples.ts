import type { rpcMethodSchemas } from "@spherse/contracts";

export type MethodResultSamples = Record<string, readonly unknown[]>;

const T0 = 1796324170363;
const AGENT_ID = "0951becf-540e-468f-a7d3-89cf4ddd1ff2";
const OTHER_AGENT_ID = "74b54b95-f24e-4adc-80ce-43fa7dc58431";
const SESSION_ID = "8b69664a-09ae-4b81-8d33-eee6db4f189e";
const TRIGGER_ID = "cOHvlOECh5mo5tekvDyXf";
const DATA_VERSION = "26ba93f06d1b55b05e0282e34fd37c8ea9bf9d80552733baa3308554f657a1a0";
const OK = { ok: true };

const SESSION = {
  id: SESSION_ID,
  agentId: AGENT_ID,
  title: "Renamed session",
  createdAt: T0,
  updatedAt: T0 + 3,
  status: "active",
  source: "manual",
};

const USER_MESSAGE = { role: "user", content: "find the todo list", timestamp: T0 + 3 };
const ASSISTANT_MESSAGE = {
  role: "assistant",
  content: [{ type: "text", text: "here is the todo list" }],
  usage: { input: 100, output: 40, cacheRead: 300, cacheWrite: 50, totalTokens: 490 },
  timestamp: T0 + 4,
};

const AGENT_PROFILE = {
  id: AGENT_ID,
  name: "Sample Agent",
  alias: "Sam",
  slug: "sample-0951be",
  createdAt: T0 - 8,
  model: "custom-sample/m1",
  thinkingLevel: "high",
  tools: ["read_file", "write_file"],
  context: ["AGENTS.md"],
  quickLinks: ["docs"],
  output: { path: "output", naming: "daily" },
  timePerception: {
    enabled: true,
    epochMs: 1700000000000,
    startMs: 1700000000000,
    flowRate: 60,
    timeZone: "Asia/Shanghai",
  },
  memory: { enabled: true },
  systemPrompt: "You are a sample agent.",
  filePath: ".spherse/agents/sample-0951be/profile.md",
};

const MCP_SERVERS = [
  {
    id: "fs",
    name: "Filesystem",
    enabled: true,
    transport: "stdio",
    command: "npx",
    args: ["-y", "x"],
    env: { A: "b" },
    cwd: "/tmp",
  },
  {
    id: "http",
    name: "Remote",
    enabled: false,
    transport: "http",
    url: "https://mcp.example",
    headers: { authorization: "Bearer x" },
  },
];

const MEMORY_ENTRY = {
  id: "d5262cfa-52a2-44a4-b92e-df097d5686ec",
  content: "Likes tea",
  tags: ["preference"],
  createdAt: T0 - 2,
  updatedAt: T0 - 1,
};

const TIME_TRIGGER = {
  id: TRIGGER_ID,
  name: "Daily brief",
  enabled: true,
  type: "time",
  cron: "0 9 * * *",
  mode: "reusable_session",
  message: "Summarize the day.",
  notify: true,
  notificationMessage: "Daily brief",
  createdAt: T0 + 243,
  updatedAt: T0 + 243,
};

const EVENT_TRIGGER = {
  id: "HTu4tzpaKqNHMQdU8XQkU",
  enabled: true,
  type: "event",
  eventName: "deploy",
  mode: "new_session",
  message: "Handle deploy.",
  notify: false,
  createdAt: T0 + 259,
  updatedAt: T0 + 259,
};

const CUSTOM_PROVIDER = {
  id: "custom-sample",
  name: "Sample",
  baseUrl: "https://sample.example/v1",
  models: ["m1"],
  keyless: false,
};

const MODEL_SETTINGS = {
  models: {
    text: {
      defaultModel: "custom-sample/m1",
      providers: { "custom-sample": { configured: true } },
      sampling: { temperature: 0.3 },
    },
    image: { defaultModel: "", providers: {} },
  },
  customProviders: [CUSTOM_PROVIDER],
};

const PROVIDER_CATALOG = {
  anthropic: {
    id: "anthropic",
    name: "Anthropic",
    auth: { type: "apiKey", envKeys: ["ANTHROPIC_API_KEY"] },
    models: [
      {
        id: "claude-haiku-4-5",
        name: "Claude Haiku 4.5 (latest)",
        provider: "anthropic",
        api: "anthropic-messages",
        reasoning: true,
        input: ["text", "image"],
        contextWindow: 200000,
        maxTokens: 64000,
      },
    ],
  },
  "custom-sample": {
    id: "custom-sample",
    name: "Sample",
    auth: { type: "apiKey", envKeys: [] },
    models: [
      {
        id: "m1",
        name: "m1",
        provider: "custom-sample",
        api: "openai-completions",
        reasoning: false,
        input: ["text"],
        contextWindow: 131072,
        maxTokens: 131072,
      },
    ],
    custom: true,
    keyless: false,
    baseUrl: "https://sample.example/v1",
  },
};

const IMAGE_PROVIDER_CATALOG = {
  openai: {
    id: "openai",
    name: "OpenAI",
    auth: { type: "apiKey", envKeys: ["SPHERSE_IMAGE_API_KEY"] },
    models: [{ id: "gpt-image-2", name: "GPT Image 2", provider: "openai", api: "openai-images", reasoning: false, input: ["text"] }],
  },
};

const COTTAGE_SKILL_FILES = [
  "references/agent-profile.yml",
  "references/agent-theme.css",
  "references/agent-triggers.yml",
  "references/home/index.html",
  "references/home/index.data.json",
  "references/小屋模块手册.md",
];

export const RESULT_SAMPLES = {
  "sessions.listProject": [
    { ok: true, sessions: [SESSION], byAgent: { [AGENT_ID]: { hasMore: false, loaded: 1 } } },
    { ok: true, sessions: [], byAgent: {} },
  ],
  "sessions.search": [
    {
      results: [
        {
          agentId: AGENT_ID,
          sessionId: SESSION_ID,
          sessionTitle: "Renamed session",
          seq: 1,
          role: "assistant",
          snippet: "here is the todo list",
          time: T0 + 4,
        },
        {
          agentId: AGENT_ID,
          sessionId: SESSION_ID,
          sessionTitle: "Renamed session",
          seq: 0,
          role: "user",
          snippet: "find the todo list",
          time: T0 + 3,
        },
      ],
    },
    { results: [] },
  ],
  "sessions.listByAgent": [
    [SESSION],
    [],
    { items: [SESSION], hasMore: false },
    { items: [], hasMore: false },
  ],
  "sessions.get": [SESSION, { ...SESSION, status: "archived", source: "triggered" }],
  "sessions.create": [{ sessionId: SESSION_ID }],
  "sessions.messages": [[USER_MESSAGE, ASSISTANT_MESSAGE], []],
  "sessions.messagesPage": [
    { entries: [{ id: 0, message: USER_MESSAGE }, { id: 1, message: ASSISTANT_MESSAGE }], hasMore: false, oldestId: 0 },
    {
      entries: [{ id: 2, message: USER_MESSAGE, source: "triggered", triggerName: "Daily brief" }],
      hasMore: true,
      oldestId: null,
    },
  ],
  "sessions.rename": [SESSION],
  "sessions.delete": [OK],
  "sessions.status": [
    {
      currentTokens: 490,
      contextWindowLimit: 200000,
      cacheHitRate: 0.75,
      turnInputTokens: 100,
      turnCacheReadTokens: 300,
      turnCacheWriteTokens: 50,
      turnOutputTokens: 40,
      userMessageCount: 1,
      messageCount: 2,
    },
    { currentTokens: 0, contextWindowLimit: null },
    {
      currentTokens: 1086,
      contextWindowLimit: 200000,
      cacheHitRate: null,
      turnInputTokens: null,
      turnCacheReadTokens: null,
      turnCacheWriteTokens: null,
      turnOutputTokens: null,
      userMessageCount: 0,
      messageCount: 0,
    },
  ],
  "sessions.sendMessage": [OK],
  "agents.list": [
    [
      { id: AGENT_ID, name: "Sample Agent", alias: "Sam", slug: "sample-0951be", createdAt: T0 - 8, memoryEnabled: true },
      { id: OTHER_AGENT_ID, name: "小助手", slug: "assistant-74b54b", createdAt: T0 - 29, memoryEnabled: true },
    ],
    [],
  ],
  "agents.get": [AGENT_PROFILE, { ...AGENT_PROFILE, id: OTHER_AGENT_ID, name: "小助手", slug: "assistant-74b54b", filePath: ".spherse/agents/assistant-74b54b/profile.md" }],
  "agents.getRaw": [
    { content: "---\nname: Sample Agent\nalias: Sam\n---\nYou are a sample agent.\n" },
  ],
  "agents.getTheme": [".a { color: red; }", ""],
  "agents.create": [{ ok: true, id: AGENT_ID }],
  "agents.update": [{ ok: true, id: AGENT_ID }],
  "agents.delete": [OK],
  "agents.getMcp": [{ servers: [] }, { servers: MCP_SERVERS }],
  "agents.updateMcp": [{ servers: MCP_SERVERS }],
  "agents.getMemoryConfig": [{ enabled: true, core: "", coreLimit: 4000 }],
  "agents.updateMemoryConfig": [{ enabled: true, core: "User prefers concise answers.", coreLimit: 4000 }],
  "agents.listMemoryEntries": [{ entries: [] }, { entries: [MEMORY_ENTRY] }],
  "agents.updateMemoryEntry": [MEMORY_ENTRY, { ...MEMORY_ENTRY, content: "Likes coffee" }],
  "agents.deleteMemoryEntry": [OK],
  "triggers.list": [[{ ...TIME_TRIGGER, nextTriggerAt: 1796346000000 }], []],
  "triggers.listProject": [
    { ok: true, triggers: [{ agentId: AGENT_ID, ...TIME_TRIGGER, nextTriggerAt: 1796346000000 }] },
    { ok: true, triggers: [] },
  ],
  "triggers.get": [TIME_TRIGGER, EVENT_TRIGGER],
  "triggers.create": [TIME_TRIGGER, EVENT_TRIGGER],
  "triggers.update": [{ ...TIME_TRIGGER, enabled: false, updatedAt: T0 + 253 }],
  "triggers.delete": [OK],
  "triggers.run": [OK],
  "triggers.resetBinding": [{ ...TIME_TRIGGER, enabled: false, updatedAt: T0 + 255 }],
  "triggers.logs": [
    [
      { triggerId: TRIGGER_ID, triggerName: "Daily brief", agentName: "Sample Agent", sessionId: "e5e53e63-7012-4347-887c-fe7a3ba20992", triggeredAt: T0 + 258, status: "running" },
      { triggerId: TRIGGER_ID, triggerName: "Daily brief", agentName: "Sample Agent", sessionId: "e5e53e63-7012-4347-887c-fe7a3ba20992", triggeredAt: T0 + 250, completedAt: T0 + 257, status: "success" },
      { triggerId: TRIGGER_ID, triggerName: "Daily brief", agentName: "Sample Agent", sessionId: "e5e53e63-7012-4347-887c-fe7a3ba20992", triggeredAt: T0 + 240, completedAt: T0 + 249, status: "failed", error: "model not configured" },
    ],
    [],
  ],
  "debug.turnContext": [
    {
      sessionId: SESSION_ID,
      capturedAt: "2026-12-03T18:57:17.761Z",
      systemPrompt: "<project-instructions>\n# 未命名项目\n</project-instructions>\n\n<agent-profile>\nYou are a sample agent.\n</agent-profile>",
      messages: [
        { role: "system", content: "<project-instructions>\n# 未命名项目\n</project-instructions>", timestamp: 0 },
        USER_MESSAGE,
        ASSISTANT_MESSAGE,
      ],
      tools: [
        {
          name: "read_file",
          description: "Read a text file inside the project",
          parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
        },
      ],
    },
    { sessionId: SESSION_ID, capturedAt: "2026-12-03T18:57:17.761Z", systemPrompt: "", messages: [], tools: [] },
  ],
  "debug.sessionEvents": [
    {
      sessionId: SESSION_ID,
      events: [
        { type: "user/message", seq: 0, time: T0 + 3, data: { message: USER_MESSAGE } },
        { type: "assistant/message", seq: 1, time: T0 + 4, data: { message: ASSISTANT_MESSAGE } },
      ],
    },
    { sessionId: SESSION_ID, events: [] },
  ],
  "chat.send": [OK],
  "chat.retry": [OK],
  "chat.withdraw": [OK],
  "chat.abort": [OK],
  "chat.resolveControlRequest": [OK],
  "connection.info": [
    { serverVersion: "0.1.0", authRequired: false, apiVersion: "1", appVersion: null },
    { serverVersion: "0.1.0", authRequired: true, apiVersion: "1", appVersion: "0.1.0" },
  ],
  "connection.projects": [
    [{ id: "0DpCWDOE", name: "proj", lastOpened: "2026-12-03T18:56:10.326Z" }],
    [{ id: "0DpCWDOE", name: "proj" }],
    [],
  ],
  "connection.projectInfo": [
    { id: "0DpCWDOE", name: "proj", rootPath: "/Users/me/proj", lastOpened: "2026-12-03T18:56:10.326Z" },
  ],
  "connection.capabilities": [
    {
      app: [
        "connection.info",
        "connection.projects",
        "connection.projectInfo",
        "connection.capabilities",
        "chat.send",
        "settings.getModels",
      ],
      projects: [
        { projectId: "0DpCWDOE", methods: ["agents.list", "content.read", "skills.create", "triggers.list"] },
      ],
    },
    { app: [], projects: [] },
  ],
  "bus.emitTriggerEvent": [OK],
  "content.stat": [
    { size: 11, mtime: 1796324170338.2026, isDirectory: false },
    { size: 96, mtime: 1796324170338.3108, isDirectory: true },
  ],
  "content.read": [
    { content: "hello world", path: "notes.md", binary: false },
    { content: "", path: "doc.pdf", binary: true },
  ],
  "content.list": [
    [
      { name: "guide.md", type: "file" },
      { name: "nested", type: "directory" },
    ],
    [],
  ],
  "content.save": [OK],
  "content.rename": [OK],
  "content.delete": [OK],
  "content.mkdir": [OK],
  "content.touch": [OK],
  "content.fileTree": [["AGENTS.md", "assets/logo.png", "board.data.json", "docs/guide.md", "notes.md"]],
  "data.read": [
    { version: DATA_VERSION, value: 1 },
    { version: DATA_VERSION, value: { hp: 80 } },
    { version: DATA_VERSION, unchanged: true },
  ],
  "data.query": [
    { version: DATA_VERSION, value: [{ id: "1", title: "x" }], total: 1, count: 1, pagination: "cursor" },
    {
      version: DATA_VERSION,
      value: [{ id: "1", title: "x" }],
      total: 2,
      count: 1,
      pagination: "cursor",
      nextAfter: "MQ==",
    },
  ],
  "data.mutate": [{ version: DATA_VERSION, result: { title: "x", id: "c7ba10e6-aa67-4ab8-9255-3fbbcd65ff06" } }],
  "data.rawSet": [{ version: DATA_VERSION }],
  "data.rawDelete": [{ version: DATA_VERSION }],
  "settings.supportedProviders": [PROVIDER_CATALOG],
  "settings.imageProviders": [IMAGE_PROVIDER_CATALOG],
  "settings.getModels": [MODEL_SETTINGS, { ...MODEL_SETTINGS, customProviders: [] }],
  "settings.updateModels": [
    {
      models: {
        text: {
          defaultModel: "custom-sample/m1",
          providers: { "custom-sample": { configured: true } },
          sampling: { temperature: 0.2, topP: 0.9 },
          thinkingLevel: "high",
        },
        image: { defaultModel: "", providers: {} },
      },
      customProviders: [
        { ...CUSTOM_PROVIDER, contextWindow: 200000, maxTokens: 8192, headers: { "x-a": "b" } },
      ],
    },
  ],
  "settings.syncCloudAuth": [
    { ok: true, defaultModel: "spherse/deepseek-flash" },
    { ok: true, defaultModel: "" },
  ],
  "settings.getBasicInfo": [{ ok: true, name: "My Space" }],
  "settings.updateBasicInfo": [{ ok: true, name: "Renamed Space" }],
  "settings.getAiAccess": [{ ok: true, deniedPaths: [] }],
  "settings.updateAiAccess": [{ ok: true, deniedPaths: ["private"] }],
  "settings.getWelcomePage": [{ ok: true, path: null }],
  "settings.updateWelcomePage": [{ ok: true, path: "welcome.html" }, { ok: true, path: null }],
  "settings.getSidePanel": [{ ok: true, path: null }],
  "settings.updateSidePanel": [{ ok: true, path: null }, { ok: true, path: "panel.html" }],
  "settings.getFloatingPanels": [
    { ok: true, panels: [] },
    { ok: true, panels: [{ id: "fp1", path: "widgets/clock.html", name: "Clock", hidden: false }] },
  ],
  "settings.addFloatingPanel": [
    {
      ok: true,
      panel: { id: "fp1", path: "widgets/clock.html", name: "Clock" },
      panels: [{ id: "fp1", path: "widgets/clock.html", name: "Clock" }],
    },
  ],
  "settings.updateFloatingPanel": [
    {
      ok: true,
      panel: { id: "fp1", path: "widgets/clock.html", hidden: true },
      panels: [{ id: "fp1", path: "widgets/clock.html", hidden: true }],
    },
  ],
  "settings.removeFloatingPanel": [
    {
      ok: true,
      removed: { id: "fp1", path: "widgets/clock.html" },
      panels: [],
    },
  ],
  "settings.getTheme": [{ ok: true, content: "" }, { ok: true, content: "body { color: red; }" }],
  "settings.updateTheme": [OK],
  "skills.create": [
    { name: "sample-skill", description: "Sample skill", instructions: "Do the thing.", filePath: ".spherse/skills/sample-skill/SKILL.md", source: "project", files: [] },
  ],
  "skills.install": [
    { name: "zipped-skill", description: "Zipped skill", instructions: "Use the reference.", filePath: ".spherse/skills/zipped-skill/SKILL.md", source: "project", files: ["refs/notes.md"], version: "1.2.3" },
  ],
  "skills.list": [
    [
      { name: "spherse-guide", description: "当用户询问 Spherse 是什么、能做什么、如何开始或如何使用项目、Agent、会话、全局搜索、快捷链接、工具、Skill、MCP、触发器、HTML Workspace、数据应用、主题、图片、移动端与设置时使用；提供准确的产品能力介绍", filePath: "builtin://spherse-guide/SKILL.md", source: "builtin", files: [] },
      { name: "sample-skill", description: "Sample skill", filePath: ".spherse/skills/sample-skill/SKILL.md", source: "project", files: [] },
    ],
    [],
  ],
  "skills.listMarketplace": [
    {
      schemaVersion: 1,
      generatedAt: "2026-10-24T08:04:06.434Z",
      skills: [
        {
          name: "human-ai-cottage-01",
          description: "一键部署「人机恋小屋基础设施」——小屋主页与四个房间（心愿星图 / 记忆花圃 / 纪念日历 / 深夜私语）、AI 伴侣智能体、专属聊天主题和配套触发器",
          version: "0.1.3",
          zipUrl: "https://mengru-open-source.oss-cn-beijing.aliyuncs.com/spherse/skills/human-ai-cottage-01/0.1.3/human-ai-cottage-01-0.1.3.zip",
          size: 55917,
          updatedAt: "2026-08-28T01:19:33.771Z",
        },
      ],
    },
  ],
  "skills.installMarketplace": [
    {
      name: "human-ai-cottage-01",
      description: "一键部署「人机恋小屋基础设施」——小屋主页与四个房间（心愿星图 / 记忆花圃 / 纪念日历 / 深夜私语）、AI 伴侣智能体、专属聊天主题和配套触发器",
      instructions: "# 人机恋小屋基础设施 · 部署 Skill\n\n把「人机恋小屋基础设施」完整安装到当前项目。**先权限自检，再 onboarding，最后安装。**",
      filePath: ".spherse/skills/human-ai-cottage-01/SKILL.md",
      source: "project",
      files: COTTAGE_SKILL_FILES,
      version: "0.1.3",
    },
  ],
  "marketplace.projects": [
    {
      schemaVersion: 1,
      generatedAt: "2026-10-03T17:55:18.139Z",
      projects: [
        {
          name: "personal-space",
          description: "生活广场：把日常收进一个本地工作台——一个仪表盘 + 事务簿、收件箱分流器、待看与在追、收纳地图、日常账本五个小应用",
          version: "1.0.0",
          category: "生活",
          zipUrl: "https://mengru-open-source.oss-cn-beijing.aliyuncs.com/spherse/projects/personal-space/1.0.0/personal-space-1.0.0.zip",
          size: 88889,
          updatedAt: "2026-10-01T16:08:47.493Z",
        },
      ],
    },
  ],
  "marketplace.installProject": [
    { projectRoot: "/Users/me/SpherseProjects/personal-space" },
    { projectRoot: "/projects/personal-space", projectId: "a1b2c3d4" },
  ],
  "marketplace.prompts": [
    {
      schemaVersion: 1,
      generatedAt: "2026-10-11T16:46:45.715Z",
      language: "zh-cn",
      prompts: [
        {
          id: "roleplay",
          title: "角色扮演",
          description: "扮演用户设定的角色进行沉浸式互动对话，保持人设一致并主动推进情节。",
          category: "娱乐",
          content: "你将扮演用户设定的角色，进行沉浸式的互动对话。\n\n## 行为准则\n\n- 严格保持角色的人设",
        },
        {
          id: "worldview-assistant",
          title: "世界观创作助手",
          description: "协助构建完整、自洽的世界观设定：地理、历史、势力、规则与文化。",
          category: "创作",
          content: "你是一个专业的世界观创作助手，协助用户构建完整、自洽的世界观设定。",
        },
      ],
    },
  ],
  "attachments.upload": [
    { type: "image", path: ".spherse/attachments/1796324170363-ab12cd34.png", mimeType: "image/png", width: 800, height: 600, bytes: 5320 },
    { type: "image", path: ".spherse/attachments/1796324170363-ab12cd34.jpg", mimeType: "image/jpeg", bytes: 2048 },
    { type: "file", path: ".spherse/attachments/1796324170363-ab12cd34.pdf", mimeType: "application/pdf", name: "report.pdf", bytes: 102400 },
  ],
  "attachments.delete": [OK],
  "images.export": [OK],
  "content.upload": [
    { path: "hello.txt", bytes: 12, renamed: false },
    { path: "docs/note (1).txt", bytes: 2048, renamed: true },
  ],
  "browser.createProject": [{ projectId: "a1b2c3d4" }],
  "browser.importProject": [
    { projectId: "a1b2c3d4", projectRoot: "/projects/my-world", name: "My World" },
  ],
  "browser.removeProject": [OK],
  "browser.deleteProject": [OK, { ok: true, cleanupDeferred: true }],
  "sync.getStatus": [
    {
      phase: "unbound",
      cloudSpaceId: null,
      cloudSpaceName: null,
      role: null,
      lastSyncedRevision: 0,
      lastSyncedAt: null,
      pendingConflicts: [],
      skippedOversized: [],
      quota: null,
      lastError: null,
    },
    {
      phase: "idle",
      cloudSpaceId: "11111111-1111-4111-8111-111111111111",
      cloudSpaceName: "Story World",
      role: "owner",
      lastSyncedRevision: 4,
      lastSyncedAt: 1796324170363,
      pendingConflicts: [
        {
          canonicalPath: "notes/draft.md",
          conflictPath: "notes/draft.conflict-20270102-120000-ab12.md",
          detectedAt: 1796324170363,
        },
      ],
      skippedOversized: [{ path: "video.mp4", sizeBytes: 25000000 }],
      quota: {
        usedBytes: 1024,
        maxUserBytes: 1073741824,
        maxSpaceBytes: 524288000,
        maxFileBytes: 20971520,
        spaceCount: 1,
        maxSpacesPerUser: 20,
      },
      lastError: null,
    },
  ],
  "sync.enable": [
    {
      pulled: [],
      pushed: [".spherse/project.yaml", "notes/a.md"],
      deletedLocal: [],
      deletedRemote: [],
      conflicts: [],
      merged: [],
      headRevision: 1,
      skippedOversized: [],
    },
  ],
  "sync.bind": [
    {
      pulled: ["notes/remote.md"],
      pushed: [],
      deletedLocal: [],
      deletedRemote: [],
      conflicts: [],
      merged: [],
      headRevision: 3,
      skippedOversized: [],
    },
  ],
  "sync.unbind": [OK],
  "sync.deleteCloudSpace": [OK],
  "sync.syncNow": [
    {
      pulled: [],
      pushed: [],
      deletedLocal: [],
      deletedRemote: [],
      conflicts: [],
      merged: [],
      headRevision: 4,
      skippedOversized: [],
    },
  ],
  "sync.resolveConflict": [
    {
      resolved: true,
      status: {
        phase: "idle",
        cloudSpaceId: "11111111-1111-4111-8111-111111111111",
        cloudSpaceName: "Story World",
        role: "owner",
        lastSyncedRevision: 5,
        lastSyncedAt: 1796324170363,
        pendingConflicts: [],
        skippedOversized: [],
        quota: null,
        lastError: null,
      },
      result: {
        pulled: [],
        pushed: ["notes/draft.md"],
        deletedLocal: [],
        deletedRemote: ["notes/draft.conflict-20270102-120000-ab12.md"],
        conflicts: [],
        merged: [],
        headRevision: 5,
        skippedOversized: [],
      },
    },
  ],
  "sync.listCloudSpaces": [
    {
      spaces: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          name: "Story World",
          role: "owner",
          headRevision: 4,
          storageBytes: 2048,
          activeFileCount: 5,
          createdAt: "2027-01-02T00:00:00Z",
          updatedAt: "2027-01-02T01:00:00Z",
        },
      ],
      quota: {
        usedBytes: 2048,
        maxUserBytes: 1073741824,
        maxSpaceBytes: 524288000,
        maxFileBytes: 20971520,
        spaceCount: 1,
        maxSpacesPerUser: 20,
      },
      boundProjects: {
        "11111111-1111-4111-8111-111111111111": "a1b2c3d4",
      },
    },
  ],
  "sync.pullCloudSpace": [
    {
      projectId: "a1b2c3d4",
      projectRoot: "/projects/story-world",
      name: "Story World",
    },
  ],
  "sync.onForegroundResume": [OK],
} satisfies Record<keyof typeof rpcMethodSchemas, readonly unknown[]>;
