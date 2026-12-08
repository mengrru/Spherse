# 移除项目内 CHANGELOG.md 特殊机制与 `append_changelog` 工具

## 背景

`CHANGELOG.md` 与 `append_changelog` 源自 2026-05-03 MVP 阶段的「无 Git 自动变更审计」构想，但实际演进后产生了明显的结构性失配：

1. **只写不读的信息黑洞**：`CHANGELOG.md` 从未注入任何 Agent 的 system prompt，也没有内置模板或 skill 引导 Agent 读取它；由 LLM 自愿调用追加既不可靠，也缺乏多 Agent 协同闭环。
2. **目录污染与文件名劫持**：每个新项目根目录被强塞空文件 `CHANGELOG.md`；更严重的是 `path-category.ts` 将根目录 `CHANGELOG.md` 划为保留类别 `changelog`，导致用户打开已有项目（本身有 `CHANGELOG.md`）时，Agent 无法经 `write_file` / `edit_file` 编辑它，用户也无法将其加入 AI 读取黑名单（`aiAccess.deniedPaths`），上下文搜索器还硬编码隐藏了 `CHANGELOG.md` / `changelog.md`。
3. **持续成本与风险**：新建 Agent 默认模板与内置「小助手」默认启用 `append_changelog`，持续消耗 tool schema token 与选择注意力；在 `path-category` / `access-policy` 中留下大小写绕过与 `move_file` 特例债；单文件 append-only 文本在未来多端云同步下构成热点冲突源。
4. **已有更优机制覆盖**：操作追溯由分片 `SessionEventLog`（JSONL）与 Chat `FileViewerCard` 完整自动记录；文件变更感知由统一 `fs/changed` 事件总线负责；跨会话状态有 `MemoryService`、`AGENTS.md` 与 `*.data.json`。

已与用户确认方案：**彻底移除项目内 `CHANGELOG.md` 特殊文件机制与 `append_changelog` 工具，`CHANGELOG.md` 回归普通 `userFiles`；`ProjectService.appendFile` 保留为 `project` 写门面的通用追加原语。**

> 注意：产品发版更新日志链路（`scripts/build-changelog.mjs`、`.github/workflows/build-and-release.yml`、`packages/desktop` updater、`packages/landing` `changelog.json`）与本项目内机制完全独立，本次不涉及。

## 目标形态与改动清单

### 1. `@spherse/core`

- **删除插件与工具**：
  - 删除 `packages/core/src/plugins/changelog/` 整个目录（`index.ts`、`tools/append-changelog.ts`）
  - 从 `packages/core/src/plugins/group-tools.ts` 的 `TOOL_PLUGINS` 移除 `changelogPlugin`
  - 从 `packages/core/src/types.ts` 移除内部类型 `ChangelogEntry`（未从 `core/index.ts` 导出，导出面不变）
- **项目初始化与写门面（`packages/core/src/services/project/project-service.ts`）**：
  - `createSkeleton()` 不再创建空 `CHANGELOG.md`
  - 移除 `ProjectService.appendChangelog()` 方法
  - **保留** `ProjectService.appendFile(relativePath, content)` 作为 `project` 写门面的通用追加原语
- **路径分类与访问策略**：
  - `packages/core/src/services/access/path-category.ts`：从 `PathCategory` 联合类型与 `PATH_PATTERNS` 移除 `"changelog"`
  - `packages/core/src/services/access/access-policy.ts`：从 `LLM_READ`、`LLM_MOVE_SOURCE`、`SRV_READ`、`SRV_WRITE` 移除 `"changelog"`
  - `denied-paths.ts` 依赖 `categorizePath(p) !== "userFiles"`，无需改动即自动解除对 `CHANGELOG.md` 的保留限制
  - 移除后，任何项目根目录的 `CHANGELOG.md` 均落入 `userFiles`（LLM 与 server 均可读写/搬移，并可由用户加入 `aiAccess.deniedPaths`）

### 2. `@spherse/rpc`

- `packages/rpc/src/bus/fs-watch-channel.ts`：从 `WATCHED_CATEGORIES` 移除 `"changelog"`（`CHANGELOG.md` 落入 `userFiles` 后继续受 watch，行为无损）

### 3. `@spherse/presets`

- `packages/presets/templates/agent-template.md`：移除 `append_changelog`
- `packages/presets/templates/preset-agents/assistant.md`：移除 `append_changelog`
- `packages/presets/skills/spherse-guide/SKILL.md`：移除项目目录树与说明中的 `CHANGELOG.md`、移除工具表中的 `append_changelog`
- 运行 `npm run build --workspace=packages/presets` 重新生成 `src/generated/*`

### 4. `@spherse/app` 与 `@spherse/i18n`

- `packages/app/src/features/agent-dialog/tool-registry.ts`：从 `TOOL_GROUPS` 移除 `{ label: "tool.append_log", hint: "tool.append_log_hint", toolIds: ["append_changelog"] }`
- `packages/app/src/features/agent-dialog/SearchFileField.tsx`：`FILE_TREE_EXCLUDE` 仅保留 `"AGENTS.md"`，不再排除 `"CHANGELOG.md"` / `"changelog.md"`
- `packages/app/src/features/user-file-panel/useAiReadDenylist.ts`：`normalizeAiDeniedPath` 移除 `normalized === "CHANGELOG.md"` 特判
- `packages/i18n/src/locales/{zh-CN,zh-TW,en}.ts`：删除 `tool.append_log` 与 `tool.append_log_hint`（三语同步，过 `npm run check:i18n`）

## 兼容与迁移边界

1. **存量项目磁盘上的 `CHANGELOG.md`**：不删除、不改写用户既有文件；仅新项目初始化不再创建。既有文件自动变为普通 `userFiles`，在文件树可见、`fs-watch` 继续生效，用户可自由编辑/删除/配置 AI 禁读，Agent 也可按普通文件读写。
2. **存量 Agent `profile.md`（frontmatter `tools` 含 `append_changelog`）**：
   - 运行时 `assembly.ts` 的 `mountTools()` 按注册表查找，未知工具名静默忽略，零报错、不暴露给模型；
   - UI `AgentDialogForm` / `ToolPicker` 不展示已移除按钮，编辑保存不受影响，也不盲目剥离未知工具名以免影响外部插件自定义工具；
   - `manage_agent` 若收到含 `append_changelog` 的 `tools` 列表会按 `validateTools` 返回明确的 `ValidationError` 并列出可用工具，LLM 可自愈修正。
3. **历史会话 JSONL 中的 `append_changelog` tool_call / tool_result**：
   - Chat UI 从未为 `append_changelog` 定义专用卡片，仅在 `ThoughtBlock` 内由通用 `ToolItemView` 渲染 `tool.toolName` 与参数键值表，不依赖 `TOOL_GROUPS`、i18n 或插件注册；历史回放与续聊均零异常。

## 测试与验证策略

- **删除过时专测**：
  - `packages/core/src/__tests__/plugins/changelog/changelog-plugin.test.ts`
  - `packages/core/src/__tests__/plugins/tools/append-changelog.test.ts`
- **更新既有单测并保住覆盖率**：
  - `packages/core/src/__tests__/plugins/group-tools.test.ts` & `group-tools.browser.test.ts`：更新插件清单与白名单断言（11 → 10 个共享工具插件）
  - `packages/core/src/__tests__/host/open-project.test.ts` & `project-service.test.ts`：新项目骨架断言改为「不再创建 `CHANGELOG.md`」；保留对已有 `CHANGELOG.md` 不覆写的验证（现作为普通用户文件原样保留）；删除 `it("appends changelog entries", ...)` 并重命名 `describe("ProjectService updateIndex / appendFile write facade", ...)`；将原 `appendChangelog` 并发串行 / 与 `write_file` 共享互斥锁（保留 `./<path>` 写法以继续验证规范形锁 key 共享）/ 经 `serverAccessPolicy` 裁决的测试等价迁移为直接测 `project.appendFile()`（server policy 差异测试改用 `LLM_WRITE` 拒绝而 `SRV_WRITE` 允许的 `.spherse/attachments/...`）
  - `packages/core/src/__tests__/host/project-service.browser.test.ts`：OPFS 并发追加不丢行测试由 `project.appendChangelog` 改为 `project.appendFile`
  - `packages/core/src/__tests__/host/access-service.test.ts`：保留 `SAMPLE_PATHS` 中的 `CHANGELOG.md`，并在 `forAgent` 测试补充断言 `CHANGELOG.md` 默认可写且可经 `updateAiAccessSettings(["CHANGELOG.md"])` 拦截
  - `packages/core/src/__tests__/services/access/path-category.test.ts`：移除 `changelog` 精确匹配与大小写敏感用例中会退化为空断言的 `CHANGELOG.MD` / `changelog.md`（保留 `.SPHERSE/project.yaml` 并可补 `.spherse/PROJECT.YAML`），在 `userFiles` 用例中显式断言 `categorizePath("CHANGELOG.md") === "userFiles"`
  - `packages/core/src/__tests__/services/access/access-policy.test.ts`：更新矩阵与断言，将 `CHANGELOG.md` 归入 `userFiles`（transferDest / moveSource / absolute write 均允许）；原用 `CHANGELOG.md` 充当「LLM 不可写类别」与「非 userFiles 可读 moveSource」的用例分别替换为 `.spherse/agents/bot-abc123/profile.md`（`agentProfile`）与 `.spherse/project.yaml`（`projectConfig`）
  - `packages/core/src/__tests__/services/access/denied-paths.test.ts` & `plugins/tools/write-file.test.ts`：断言 `CHANGELOG.md` 不再是保留拒绝路径且 LLM `write_file` 可正常写入；`write-file.test.ts` 反例换用 `.spherse/project.yaml`
  - `packages/rpc/src/__tests__/groups/project/content-group.test.ts` & `method-result-samples.ts`：移除新项目默认 `CHANGELOG.md` 期望
  - `packages/app/src/features/user-file-panel/useAiReadDenylist.test.ts`：断言 `normalizeAiDeniedPath("CHANGELOG.md")` 返回 `"CHANGELOG.md"`
  - `packages/app/src/features/agent-dialog/SearchFileField.test.tsx`：补一条用例断言 `CHANGELOG.md` 不再被搜索选择器隐藏
- **验证链**：
  - 运行全量 `npm run verify`（lint + build + typecheck + 全部单测 + i18n check）
  - 运行 core browser-mode 测试验证 OPFS `appendFile` 并发用例
  - E2E 按影响面选择：`packages/desktop/e2e/file-tree.spec.ts`、`packages/desktop/e2e/agent-dialog.spec.ts`（如有）

## 文档同步计划

- `docs/official/glossary.md`：能力插件计数（15 → 14）、`category（PATH_PATTERNS）` 类别计数（19 → 18）
- `docs/official/architecture/capabilities.md`：插件表移除 `changelog` 行
- `docs/official/architecture/core.md`：`ProjectService` 职责与写门面描述移除 `CHANGELOG` / `appendChangelog`（保留 `appendFile`）
- `docs/official/architecture/security.md`：路径分类表、白名单（LLM read 17→16、move source 16→15）与「已知边界与例外」中可读类别计数（16→15）移除 `changelog`
- `docs/official/architecture/server.md`：`fs-watch` / server read / write 类别列表移除 `changelog`
- `docs/official/data-conventions.md`：项目目录树、`PATH_PATTERNS` 类别计数（19→18）、`welcomePage.path` 说明、以及文末文件锁说明（`appendChangelog`）移除 `CHANGELOG.md`
- `docs/official/project-structure.md`：`packages/core/src/services/project/` 描述（移除 `CHANGELOG`）、`plugins/` 计数（15→14）及目录树移除 `changelog/`
- `packages/core/README.md`：`plugins/` 计数（15→14）、写门面与测试清单移除 `appendChangelog` 引用（保留 `appendFile`）
- `docs/dev/backlog.md`：更新「路径保护存量缺口」条目，移除其中已自然消除的 `CHANGELOG.MD` / `changelog` 示例
