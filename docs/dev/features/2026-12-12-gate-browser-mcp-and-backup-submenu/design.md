# Design: Browser 端门控关闭 MCP 与项目备份模式子菜单

- 日期：2026-12-12
- 状态：implemented（已完成全部实现、subagent code review 及反馈修复、doc-sync 与全量 verify + Browser Playwright E2E 验证）
- 分支：`feat/gate-browser-mcp-and-backup-submenu-4d7e`（基于 `origin/dev` `8ac95f76`）
- 关联：
  - [ADR-0018](../../decisions/0018-rpc-method-group-components.md)（RPC 可选方法组与能力服务注入）
  - [ADR-0020](../../decisions/0020-unified-surface-feature-gate.md)（三端 `Surface` 与四维 Feature Gate）
  - [2026-12-08-browser-project-import-export](../2026-12-08-browser-project-import-export/design.md)（Browser 项目 ZIP 导入/导出）
  - [docs/dev/backlog.md](../../backlog.md)（「阻止项目 ZIP 导出静默泄露明文 MCP 凭据、聊天记录与记忆」「Browser 壳已通过 Feature Gate 隐藏的待补功能清单」）

---

## 1. 背景与目标

本期交付两项相互配合的 Browser 体验与安全隐私收口：

1. **Browser Surface 完整关闭 MCP**：
   - 浏览器沙箱既无法运行本地 `stdio` MCP，直接请求远端 `http` MCP 也普遍受限于浏览器 CORS / 混合内容与无代理环境；同时若用户在 Browser 端导入了包含 `mcp.json` 的桌面项目，当前 SharedWorker 仍会挂载 `mcpPlugin`，导致每 turn 在后台静默尝试连接与退避重试。
   - 目标：在 `browser` surface 下从 **Core 插件装配 → RPC 能力宣告 → 前端四维 Feature Gate 与 UI 守卫** 全链路一致关闭 MCP；保持 `desktop` / `web` 完全不受影响。

2. **项目菜单「备份当前项目」升级为双模式子菜单（完整备份 / 仅备份分享模板）**：
   - 当前「备份当前项目」每次导出都把所有 `.spherse/` 运行期与个人数据一并打进 ZIP，用户分享项目给他人时会静默泄露聊天记录、长期记忆、私人聊天附件、MCP 明文凭据、触发器执行日志与聊天生图。
   - 目标：
     - 将 `ProjectSwitcher` 中的「备份当前项目」改为子菜单，提供「完整备份」与「仅备份分享模板」两项（兼顾桌面悬停与移动端窄屏触屏交互）；
     - 完整备份前弹出二次确认 `AlertDialog`，清晰警示包含个人隐私与敏感凭据、请勿公开分享；
     - 仅备份分享模板直接导出并彻底排除一切用户在使用过程中产生的运行期/个人隐私数据（仅保留静态项目文件、Agent profile/theme/skills/assets、触发器定义、项目技能/插件/配置与主题等非隐私静态资产）；
     - 导出 ZIP 文件名统一带 `spherse项目备份-` 前缀，并区分模式（完整：`spherse项目备份-{name}.zip`，分享模板：`spherse项目备份-{name}-template.zip`），ZIP 内部顶层目录保持干净的 `{name}/` 不污染二次导入项目名。

### 非目标（明确不做）

- 不在 `desktop` / `web` surface 开放 `project-export`（维持 `BROWSER_ONLY`，但导出模式契约沉淀到 `@spherse/contracts` 与 `@spherse/core`，便于后续扩展）。
- 不改造 `openProject` 的默认 `BUILTIN_PROJECT_PLUGINS` 集合，也不破坏 `AgentsService.getMcp` / `updateMcp` 既有签名（保持向后兼容与核心单测稳定）。
- 不在「仅备份分享模板」中引入 ZIP 文件内容改写管线（`mcp.json` 直接排除而非生成脱敏骨架，杜绝 URL query token / CLI args / 本机 `cwd` 残留泄密）。

---

## 2. 功能一：Browser Surface 门控关闭 MCP（全链路对齐）

### 2.1 Core 层（`@spherse/core`）

- 文件：`packages/core/src/plugins/mcp/mcp-service.ts`
- `McpService` 已声明 `static inject = ["agents", "project"]`，将其保存为实例字段 `private readonly agents: AgentsService;`（同 `MemoryService`），并新增两个薄代理方法：
  - `getConfig(agentId: string): Promise<AgentMcpConfig>` → 委托 `this.agents.getMcp(agentId)`
  - `updateConfig(agentId: string, config: { servers: ReadonlyArray<Record<string, unknown>> }): Promise<AgentMcpConfig>` → 委托 `this.agents.updateMcp(agentId, config)`
- 这样 RPC 可选组只需 `inject: ["mcp"]` 即可完成配置读写，无需额外注入 `agents`，且完全复用了 `AgentsService` 的规范化、落盘、`agent/updated` 观察事件与 `agent/config-changed` 广播（使连接缓存失效）。
- `packages/core/src/index.ts` 已有 `export type { McpService }`，无需新增根入口值导出。

### 2.2 RPC 层（`@spherse/rpc`）

1. **`packages/rpc/src/registry/define.ts`**：
   - 将 `"mcp"` 加入 `CAPABILITY_SERVICES`：`new Set(["memory", "triggers", "data", "mcp"])`。
   - 同步更新 `packages/rpc/src/__tests__/registry-define.test.ts` 与 `registry-attach.test.ts`：
     - `registry-define.test.ts` 与 `registry-attach.test.ts` 的 `smuggled` 非能力服务反例改用 `"agents"` 并更新断言正则为 `(memory, triggers, data, mcp); got agents`；
     - `registry-attach.test.ts` 的 PENDING 必需组测试（`open({ plugins: [] })` 仍会装配 `AgentsService`）改用未提供的非能力服务名 `"missingService"`，确保其保持 PENDING。
2. **新增 `packages/rpc/src/methods/mcp-group.ts`**：
   - 定义可选方法组 `mcpGroup`：
     - `name: "rpc-mcp"`
     - `inject: ["mcp"]`
     - `optional: true`
     - `methods`: `"agents.getMcp"`、`"agents.updateMcp"`（均调用 `ctx.mcp.getConfig` / `ctx.mcp.updateConfig` 并经 `parseContract(schemas.agentMcpResponse, ...)` 校验返回）。
   - 从 `packages/rpc/src/methods/agents-group.ts` 移除 `"agents.getMcp"` 与 `"agents.updateMcp"`。
   - 在 `packages/rpc/src/methods/index.ts` 导出 `mcpGroup`。
3. **测试对齐**：
   - 新增 `packages/rpc/src/__tests__/groups/project/mcp-group.test.ts`（覆盖注册顺序、读写持久化、`mcp` 插件缺省时返回 `-32601`、未知 agent 映为 100）。
   - 同步更新 `agents-group.test.ts`（7 个方法）、`project-groups.test.ts`（10 个项目级基础组、4 个可选组 `rpc-memory` / `rpc-triggers` / `rpc-data` / `rpc-mcp`，总计仍 60 个方法；移除 `memory` / `trigger` / `data` / `mcp` 四个插件时剩余 39 个必需方法）、`method-schema-map.test.ts`（`BASE_GROUPS` 补入 `mcpGroup`）以及 `exports.test.ts`（`/methods` 快照补入 `"mcpGroup"`）。

### 2.3 Server 与 Browser 装配对齐

1. **`packages/server/src/rpc/groups.ts`**：
   - 在 `projectRpcGroups` 加入 `mcpGroup`，保证 Desktop 与 Web（server-backed）在 `mcpPlugin` 装载时完整提供 `agents.getMcp` / `agents.updateMcp`，并自动具备「服务端禁用 `mcpPlugin` 时 `connection.capabilities` 自动隐藏」能力。
   - 既有 `packages/server/src/__tests__/rpc-agent-mcp.test.ts` 保持原样通过（契约测试自动验证新组接线）。
2. **`packages/browser/src/worker/registry.ts`**：
   - 在 `BrowserProjectRegistry.doOpen()` 调用 `openProject(...)` 时显式传入：
     ```ts
     plugins: (builtin) => builtin.filter((plugin) => plugin.name !== "mcp"),
     ```
   - 效果：Browser 项目永不启动 `mcpPlugin` / `McpService`，导入含 `mcp.json` 的桌面项目时 `agent/turn/before` 零触发、零后台重连、零动态加载 `@modelcontextprotocol/client`。
3. **`packages/browser/src/worker/rpc-app.ts`**：
   - `PROJECT_GROUPS` 不注册 `mcpGroup`。
   - 效果：`connection.capabilities` 的项目方法表中不含 `agents.getMcp` / `agents.updateMcp`；客户端若误调用直接返回 `-32601`；`app.projectMethods` 与活项目的 `record.rpc.methods` 保持完全一致。
   - 同步更新 `packages/browser/src/__tests__/worker-rpc.browser.test.ts`（项目方法数 `64 → 62`，`served.size` 从 `78 + 6` 更新为 `76 + 6`，未服务方法集更新为 `["agents.getMcp", "agents.updateMcp", "skills.install"]`，新增断言验证 `mcp` 服务未挂载且调用 `agents.getMcp` 返回 `-32601`）。

### 2.4 前端四维 Feature Gate 与 UI 守卫（`@spherse/app`）

1. **`packages/app/src/lib/feature-registry.ts`**：
   - `"agent-mcp"` 规则改为：
     ```ts
     "agent-mcp": { surfaces: SERVER_BACKED, requiresRuntime: ["agents.getMcp"] },
     ```
   - `"agent-mcp-stdio"` 保持 `{ surfaces: SERVER_BACKED }`（暂不删除，避免无关破坏及便于 `McpDialog` 既有单测/未来扩展）。
2. **`packages/app/src/features/agent-session-list/AgentSessionDialogs.tsx`**：
   - 读取 `const mcpEnabled = useFeature("agent-mcp")`。
   - 在降级关闭 `useEffect` 中补齐 `(dialog.kind === "mcp" && !mcpEnabled)` 自动调用 `onCloseRef.current()`。
   - 渲染处补齐 `{dialog.kind === "mcp" && mcpEnabled && (...)}` 守卫，与 `trigger` / `memory` 完全一致。
3. **`packages/app/src/test/capabilities.ts` & 测试更新**：
   - `ALL_PROJECT_CAPABILITIES` 补充 `"agents.getMcp"`。
   - `packages/app/src/lib/feature-registry.test.ts`：从 `BROWSER_ENABLED` 移除 `"agent-mcp"`，补充 `agent-mcp` 的 `requiresRuntime` 能力门控断言。
   - `packages/app/src/features/agent-session-list/AgentRow.capabilities.test.tsx`：补充验证 `browser` surface 隐藏 MCP 菜单项，以及 `desktop` surface 缺失 `agents.getMcp` 时隐藏菜单项并自动关闭已打开的 `McpDialog`。

---

## 3. 功能二：项目备份双模式与「备份当前项目」子菜单

### 3.1 类型归属（遵守 `@spherse/contracts` 边界）

- 当前项目导出走进程内 `HostBridge.project.exportProjectZip` → `@spherse/browser` → `@spherse/core`，无跨进程 RPC/HTTP wire 传输。遵守 `packages/contracts/README.md`（「只放跨进程传输的数据契约，in-process API 不属于本包，不放孤儿 schema」），不向 `@spherse/contracts` 添加未绑定的 schema。
- `export type ProjectExportMode = "full" | "template";` 单一定义在 `packages/core/src/store/project-zip.ts`，由 `packages/core/src/index.ts` 通过 `export type { ProjectExportMode }` 导出（同步更新 `packages/core/src/__tests__/exports.test.ts`），并在 `packages/app/src/lib/host-bridge.ts` 经 `export type { ProjectExportMode } from "@spherse/core"` 透传给壳与前端。

### 3.2 核心层排除规则与导出 API（`@spherse/core`）

- 文件：`packages/core/src/store/project-zip.ts`、`packages/core/src/index.ts`
- 扩展 `isProjectExportSkippedEntry(relPath: string, isDirectory: boolean, mode: ProjectExportMode = "full"): boolean`：
  - 先规范化路径：`relPath.replace(/\\/g, "/").replace(/^(\.\/)+/, "").replace(/\/+$/, "")`。
  - **两模式公共跳过（瞬时运行期临时文件/目录）**：
    - 临时 skill 目录及其下任意路径（不依赖 `isDirectory`）：`/^\.spherse\/\.tmp-skill-(?:install|backup)-[^/]*(?:\/|$)/i`
    - 临时文件（`!isDirectory`）：后缀匹配 `.spdata.tmp` / `.spmeta.tmp` / `.sptrim.tmp` / `.spmem.tmp`（大小写不敏感）
  - **`mode === "template"` 额外排除（全部 `.spherse/` 下用户使用过程产生的运行期数据与凭据，均大小写不敏感 `/i` 匹配，同时覆盖目录本身与子路径）**：
    1. **Agent 会话与旧 SQLite**：
       - `/^\.spherse\/agents\/[^/]+\/sessions(?:\.migrating)?(?:\/|$)/i`
       - `/^\.spherse\/agents\/[^/]+\/sessions\.db/i`（覆盖 `sessions.db`、`-wal`、`-shm`、`.corrupt-*`）
    2. **Agent 记忆与旧 SQLite**：
       - `/^\.spherse\/agents\/[^/]+\/memory(?:\/|$)/i`（覆盖 `core.md`、`entries.jsonl`、`entries.jsonl.corrupt-*`、`entries.jsonl.migrating`、`memory.db*`）
    3. **MCP 配置与明文凭据**：
       - `/^\.spherse\/agents\/[^/]+\/mcp\.json$/i`（直接排除）
    4. **触发器运行历史日志**：
       - `/^\.spherse\/agents\/[^/]+\/triggers\/logs\.jsonl$/i`（保留 `triggers/index.yml` 静态定义，仅排除运行日志；已知边界：`reusable_session` 的 `boundSessionId` 在导入后首次触发会自动重绑，`existing_session` 指向已排除会话的 `targetSessionId` 属于既有语义取舍，不在本期引入 YAML 改写管线）
    5. **聊天上传附件**：
       - `/^\.spherse\/attachments(?:\/|$)/i`
    6. **聊天生成图片**：
       - `/^\.spherse\/generated-images(?:\/|$)/i`
    7. **内部运行时卡片数据目录**：
       - `/^\.spherse\/data(?:\/|$)/i`（覆盖 `DataStore` 允许写入的 `.spherse/data/cards/*.data.json` 运行期数据）
  - **保留的静态非隐私项目资产**：
    - `.spherse/project.yaml`、`.spherse/theme.css`、`.spherse/skills/**`、`.spherse/plugins/**`
    - `.spherse/agents/*/profile.md`、`.spherse/agents/*/theme.css`、`.spherse/agents/*/skills/**`、`.spherse/agents/*/assets/**`、`.spherse/agents/*/triggers/index.yml`
    - `.agents/skills/**`、`AGENTS.md`、所有用户内容文件与静态网页/数据文件。
- 扩展 `exportProjectZip`：
  ```ts
  export async function exportProjectZip(
    fsPort: FsPort,
    options: { readonly rootFolderName: string; readonly mode?: ProjectExportMode },
  ): Promise<Uint8Array>
  ```
  `mode` 缺省为 `"full"`（向后兼容既有调用方与单测），内部将 `(relPath, isDir) => isProjectExportSkippedEntry(relPath, isDir, mode)` 传给 `packFsPortToZip`。

### 3.3 Browser 导出与文件名规范（`@spherse/browser`）

- 文件：`packages/browser/src/project-export.ts`、`packages/browser/src/host-bridge-browser.tsx`
- 文件名格式与 255 UTF-8 字节上限防护：
  - `PROJECT_EXPORT_FILENAME_PREFIX = "spherse项目备份-"`（20 UTF-8 字节）
  - `suffix = mode === "template" ? "-template.zip" : ".zip"`（13 或 4 UTF-8 字节）
  - 按码点裁剪文件名中的 `{name}` 段（确保 `UTF8Bytes(prefix + trimmedName + suffix) <= 255`，兼容 macOS APFS / Linux ext4 的 255 字节 `NAME_MAX` 限制，裁剪后清空尾随空白/点，为空回退 `"project"`）；
  - ZIP 内部顶层目录名保持干净的 `rootFolderName`（不含前缀与 `-template` 后缀），确保导入时项目名不受下载文件名影响。
- `exportBrowserProjectZip` 签名扩展：
  ```ts
  export async function exportBrowserProjectZip(
    projectId: string,
    getProjectInfo: (projectId: string) => Promise<ExportProjectInfo>,
    options?: { readonly mode?: ProjectExportMode },
  ): Promise<BrowserProjectExportResult>
  ```
- `BrowserHostBridge.project.exportProjectZip(projectId, mode?)` 透传 `{ mode }` 给 `exportBrowserProjectZip`。

### 3.4 HostBridge、菜单子菜单、二次确认与移动端适配（`@spherse/app`）

1. **`packages/app/src/lib/host-bridge.ts`**：
   - `export type { ProjectExportMode } from "@spherse/core";`
   - `ProjectHostApi.exportProjectZip?(projectId: string, mode?: ProjectExportMode): Promise<{ filename: string }>;`
2. **`packages/app/src/components/ui/dropdown-menu.tsx`**：
   - 为 `DropdownMenuSubTrigger` 补齐 `data-disabled:pointer-events-none data-disabled:opacity-50`（对齐 `DropdownMenuItem`），使导出进行中禁用态可见。
3. **`packages/app/src/features/project-panel/use-project-zip-actions.ts`**：
   - `handleExportProject(projectId: string, mode: ProjectExportMode = "full")`，传参给 `bridge.project.exportProjectZip(projectId, mode)`。
   - 按 `mode` 区分 loading / success toast 文案。
4. **`packages/app/src/features/project-panel/FullBackupConfirmDialog.tsx`（新增展示子组件）**：
   - 从 `ProjectSwitcher.tsx` 抽出独立展示组件控制文件行数，props 为 `{ open: boolean; onOpenChange: (open: boolean) => void; onConfirm: () => void; disabled?: boolean }`（注意：`ProjectSwitcher.structure.test.tsx` 禁止出现 `onClose` 标识符）。
   - 保持始终挂载（`open={fullBackupProjectId !== null}`，保障关闭过渡动画与 portal 行为），导出进行中禁用确认按钮。
5. **`packages/app/src/features/project-panel/ProjectSwitcher.tsx`**：
   - 使用 `useViewport()` 判断窄屏（`const isNarrow = useViewport() === "narrow"`）。
   - 将原单个 `<DropdownMenuItem>`「备份当前项目」改为 `<DropdownMenuSub>`：
     - `<DropdownMenuSubTrigger disabled={exporting}>{t("project-panel.exportProject")}</DropdownMenuSubTrigger>`
     - `<DropdownMenuSubContent side={isNarrow ? "bottom" : "right"} sideOffset={isNarrow ? 4 : 0} alignOffset={isNarrow ? 0 : -3}>`：
       - `<DropdownMenuItem disabled={exporting} onClick={() => setFullBackupProjectId(activeProjectId)}>{t("project-panel.exportProject.full")}</DropdownMenuItem>`
       - `<DropdownMenuItem disabled={exporting} onClick={() => void handleExportProject(activeProjectId, "template")}>{t("project-panel.exportProject.template")}</DropdownMenuItem>`
     - 同步给上方「设置」子菜单的 `<DropdownMenuSubContent>` 加上同样的窄屏 `side={isNarrow ? "bottom" : "right"}` 适配，确保移动端 375px 屏宽下不会向右溢出裁剪。

### 3.5 三语 i18n 目录（`@spherse/i18n`）

同步更新 `packages/i18n/src/locales/{zh-CN,zh-TW,en}.ts`（以 `zh-CN.ts` 为基准，补齐位置/上下文注释）：

| Key | `zh-CN` | `zh-TW` | `en` |
|---|---|---|---|
| `project-panel.exportProject`（已有） | `备份当前项目` | `備份目前專案` | `Back Up Current Project` |
| `project-panel.exportProject.full`（新增） | `完整备份` | `完整備份` | `Full Backup` |
| `project-panel.exportProject.template`（新增） | `仅备份分享模板` | `僅備份分享範本` | `Shareable Template Only` |
| `project-panel.exportProject.fullConfirmTitle`（新增） | `确认完整备份` | `確認完整備份` | `Confirm Full Backup` |
| `project-panel.exportProject.fullConfirmDescription`（新增） | `完整备份会包含全部项目文件、聊天记录、智能体记忆、聊天附件与连接器配置，可能含有个人隐私或敏感凭据，仅适合个人备份迁移，请勿公开分享。如需分享给他人，请选择「仅备份分享模板」。` | `完整備份會包含全部專案檔案、聊天紀錄、智能體記憶、聊天附件與連接器設定，可能含有個人隱私或敏感憑證，僅適合個人備份遷移，請勿公開分享。如需分享給他人，請選擇「僅備份分享範本」。` | `A full backup includes all project files, chat history, agent memory, chat attachments, and connector configurations. It may contain personal data or sensitive credentials—keep it private for personal backup and migration only. To share with others, choose "Shareable Template Only".` |
| `project-panel.exportProject.fullConfirmAction`（新增） | `确认完整备份` | `確認完整備份` | `Back Up Full Project` |
| `project-panel.exportProjectTemplateLoading`（新增） | `正在备份分享模板…` | `正在備份分享範本…` | `Backing up shareable template…` |
| `project-panel.exportProjectTemplateSuccess`（新增） | `分享模板已备份：{filename}` | `分享範本已備份：{filename}` | `Shareable template backed up: {filename}` |

---

## 4. 测试与验证计划

1. **Core 单测（`packages/core/src/__tests__/utils/zip.test.ts` + `exports.test.ts` + `plugins/mcp/`）**：
   - `isProjectExportSkippedEntry` 在 `full` 与 `template` 模式下对所有排除/保留路径及大小写变体（`.Spherse/...`、`MCP.JSON`）的纯逻辑单测；
   - `exportProjectZip(..., { mode: "template" })` 端到端断言：排除 `sessions/`、`sessions.migrating/`、`sessions.db*`、`memory/`、`mcp.json`、`triggers/logs.jsonl`、`attachments/`、`generated-images/`，完整保留 `project.yaml`、`theme.css`、`AGENTS.md`、`profile.md`、`agent theme.css`、`skills/`、`assets/`、`triggers/index.yml`、`plugins/`、`.agents/skills/`、用户文件；
   - `McpService.getConfig` / `updateConfig` 行为测试；
   - `exports.test.ts` 更新 `ProjectExportMode` 类型快照。
2. **RPC 契约测试（`packages/rpc`）**：
   - 新增 `mcp-group.test.ts`（含 `mcp` 插件装载与缺省双路径）；
   - 更新 `agents-group.test.ts`、`project-groups.test.ts`、`registry-define.test.ts`、`registry-attach.test.ts`。
3. **Browser 集成测试（`packages/browser`）**：
   - `worker-rpc.browser.test.ts`：断言 `mcpPlugin` 未挂载、`connection.capabilities` 不含 `agents.getMcp` / `agents.updateMcp`、直调 `agents.getMcp` 返回 `-32601`；
   - `project-import-export.browser.test.ts`：
     - 验证完整备份文件名 `spherse项目备份-我的魔法世界.zip` 且无损包含会话与记忆；
     - 验证分享模板备份文件名 `spherse项目备份-我的魔法世界-template.zip`，排除会话、记忆、`mcp.json`、附件、生图、触发器日志，保留 `profile.md`、技能、触发器定义与内容文件，且重新导入后可正常打开且项目名干净不含前缀/后缀；
     - 验证导入含 `mcp.json`（含 `http` / `stdio` server）的桌面项目后，Browser 运行时不启动 `mcpPlugin` 且 `connection.capabilities` 仍无 MCP 方法。
4. **App 组件与 Feature Gate 单测（`packages/app`）**：
   - `feature-registry.test.ts`、`AgentRow.capabilities.test.tsx`、`ProjectSwitcher.test.tsx`（覆盖子菜单打开、点击「完整备份」弹二次确认→取消不导出/确认后调 `exportProjectZip("p1", "full")`、点击「仅备份分享模板」直接调 `exportProjectZip("p1", "template")`、窄屏下子菜单渲染正常）。
5. **Browser Playwright E2E（`packages/browser/e2e/browser-runtime.spec.ts`）**：
   - 更新现有备份导入 E2E 覆盖子菜单「完整备份」（含确认弹窗）+ `spherse项目备份-{name}.zip` 与「仅备份分享模板」+ `spherse项目备份-{name}-template.zip`；
   - 验证 Browser 下 Agent 右键菜单不显示 MCP 入口。
6. **全量验证链**：
   - `npm run verify`（lint + build + typecheck + unit tests + i18n check）
   - `npm run check:bundle`
   - `npm run test:e2e -w @spherse/browser`
