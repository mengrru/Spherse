# 产品术语统一：对外文案「项目（Project）」→「空间（Space）」

## 1. 背景与目标

将 Spherse 全端用户可见文案中的核心产品概念词「项目（Project）」统一迁移为「空间（Space）」，降低「项目」一词带来的工程/工作感，更贴合个人 Agent 运行时与数字世界/创意工作台的产品定位。

- **三语规范主词**：
  - `zh-CN`：空间
  - `zh-TW`：空間
  - `en`：Space（复数 Spaces）
- **严格分层红线（延续 PR #212「欢迎页→首页」原则）**：
  - **只改用户可见展示层与面向用户的说明文案**（App 三语 i18n、Browser 导出默认文件名前缀、Landing UI catalog、Presets 预置模板与 Builtin Skills、根目录 README 产品介绍、`docs/official/glossary.md` 术语映射）；
  - **绝不改动**任何持久化格式、文件名、目录约定、RPC/协议方法名、工具名、i18n key 名、路由路径、CSS `data-*` 钩子或内部代码符号（`.spherse/project.yaml`、`projectId`、`projects.*`、`marketplace.projects`、`manage_project_config`、所有 i18n key、`/project/:projectId`、`data-project-*`、组件/Store/Service 名称全部保持不变）。

## 2. 变更范围与细则

### 2.1 `@spherse/i18n`（61 条词条）

修改 `packages/i18n/src/locales/{zh-CN,zh-TW,en}.ts` 中涉及产品概念「项目 / 專案 / project」的 61 条词条，所有 key 保持不变。关键设计点：

1. **避开中文叠词**：「创建空项目」→ `新建空白空间` / `新增空白空間` / `New blank space`（对应 `onboarding.action.createEmpty`）；描述 `onboarding.desc.createEmpty` 同步使用「空白空间 / blank space」。
2. **撞词消歧**：`project-panel.importZipQuotaExceeded` 原文含「存储空间不足，无法导入该项目」，将「存储空间」改为「存储容量」：`浏览器本地存储容量不足，无法导入该空间` / `瀏覽器本機儲存容量不足，無法匯入該空間` / `Browser storage quota exceeded while importing space`。
3. **Desktop「本地目录作为空间」副文案**：
   - `onboarding.action.openOrCreate`：`打开或创建空间` / `開啟或建立空間` / `Open or create space`
   - `onboarding.desc.openOrCreate`：`选择一个本地文件夹作为空间——打开已有空间，或新建文件夹从零开始搭建` / `選擇一個本機資料夾作為空間——開啟已有空間，或新建資料夾從零開始搭建` / `Pick a local folder as a space — open an existing one, or create a new folder and build from scratch`
   - `project-panel.openProjectFolder`：`打开空间文件夹` / `開啟空間資料夾` / `Open Space Folder`
4. **空间市场与备份**：
   - `project-market.*`（7 条）与 `onboarding.action.openMarket` 统一改为「空间市场 / Space Market」与「市场空间 / marketplace spaces」；
   - `project-panel.exportProject*` 统一改为「空间」，并同步修正 `en.ts` 的 `project-panel.exportProject.fullConfirmAction`（`Back Up Full Project` → `Back Up Full Space`）。
5. **技术文件名原样保留**：`project-panel.importZipMissingConfig` 保留 `.spherse/project.yaml`，仅将末尾概念词改为「Spherse 空间 / Spherse space」。
6. **三语一致性与大小写规范**：
   - 同步补齐 `tool.generate_image_hint` 中 `zh-TW`/`en` 的「專案 / project」→「空間 / space」；
   - `ui-sdk.container.home`：`zh-CN` 空间首页 / `zh-TW` 空間首頁 / `en` 保持 `Home Page`；
   - 保持同组英文大小写规范（菜单项 Title Case，引导卡片与描述句首大写）。

### 2.2 前端与壳包硬编码

- `packages/browser/src/project-export.ts`：
  - `PROJECT_EXPORT_FILENAME_PREFIX`：`"spherse项目备份-"` → `"spherse空间备份-"`；
  - `buildProjectExportFilename` 空名兜底：`"project"` → `"space"`（注：`packages/core/src/utils/zip.ts` 的 `sanitizeZipRootFolderName` 与 `packages/browser/src/worker/registry.ts` 的内部目录 slug / 兜底名属于存储层，按红线保留 `"project"` 不动）。
  - 兼容性说明：ZIP 导入只校验包内 `.spherse/project.yaml`，不依赖外部文件名，旧版 `spherse项目备份-*.zip` 可无缝导入。
- 经全仓排查，`app`/`desktop`/`web`/`browser` 其余用户可见界面（含 Electron 原生弹窗、各壳 `index.html`）均已走 `@spherse/i18n` 或不涉及「项目」。

### 2.3 `@spherse/landing`

- 修改 `packages/landing/src/i18n/locales/{zh-CN,zh-TW,en}.ts` 中 5 条词条：`feature.workspace.desc`、`feature.apps.desc`、`feature.portable.desc`、`cases.pageSubtitle`、`cases.download`（其中 `en.ts` 的 `cases.download` 已是简洁的 `"Download sample"`，保持不变）。
- 保留 `Agent Workspace` / `Workspace` 品牌定位术语；`index.html` 与 `content/docs/tailscale.*.md` 无需修改。

### 2.4 `@spherse/presets`

- **QuickStart 模板**（`templates/quickstart/side-panel.html`、`floating-assistant.html`）：更新三语 `COPY` 中的 `noAgentToast`、Neo-Brutalist 主题 prompt、首页按钮 label 与 prompt。`onboarding.quickStart.defaultProjectName`（`你好，世界` / `Hello, World`）保持不变。
- **初始化模板**：
  - `templates/agents-index-template.md`：`# 未命名空间` 及「这里是你空间的说明文档，供你和 AI 一起阅读和编写。」
  - `templates/preset-agents/assistant.md`：正文改为「本空间 / 这个空间」，frontmatter 中工具名 `manage_project_config` 保持不变。
- **7 个 Builtin Skills**（`skills/*/SKILL.md`）：
  - 将面向用户的概念描述由「项目」更新为「空间」，并在 `spherse-guide`、`spherse-create-skill`、`spherse-create-ui-theme`、`spherse-use-ui-sdk` 中明确注明底层标识保留 `project`（如 DOM 钩子 `data-project-*`、SDK 字段/方法 `host.project`/`rt.projectId`/`sessions.listProject`、`SkillInfo.source` 枚举 `project`），防止 LLM 编造 `data-space-*` 或 `host.space`；同时将 `spherse-guide` 中引用的 UI 复选框名 `「管理项目」` 同步改为 `「管理空间」`；
  - **严格保留**所有技术标识符：`.spherse/project.yaml`、`.spherse/theme.css`、`.spherse/skills/`、`.agents/skills/`、`manage_project_config`、`host.project`、`rt.projectId`、`sessions.listProject`、`data-project-*`、`kind: "welcome"`；
  - **不误改**编程术语（如 `spherse-create-ui-theme` 中的「Spherse 自有命名空间」）。
- 修改后通过 `npm run build` 触发 `packages/presets/scripts/sync-templates.mjs` 重新生成 `src/generated/`。

### 2.5 文档

- `docs/official/glossary.md`：按「只写现状、单层括号」规范新增「空间（Space）」条目（对外产品称呼为「空间（Space）」，底层配置、RPC 与代码符号沿用 `project`），并同步「项目市场」「项目首页」条目的对外称呼说明；保持 `能力插件（Component）` 计数行不变。
- 根目录 `README.md` 与 `README.en.md`：同步产品介绍段（概念说明、核心能力）中的「项目 / project」→「空间 / space」（重述 L23 避免与「数据空间 / data space」叠词），不改动开源仓库结构说明（如 `项目采用 npm workspaces`）。

## 3. 明确不做的事（边界红线）

- 不重命名任何文件、目录、URL 路由、RPC 方法、工具名、i18n key、持久化字段或 TypeScript 符号；
- 不修改 `packages/core` / `packages/rpc` / `packages/server` 中的内部错误日志、LLM 工具定义 schema（如 `manage_project_config` 的内部 `label` / `description`）或 wire 契约；
- 不改动 `Agent Workspace` / `Workspace` 与引导页的「世界」品牌文案；
- 不大规模改写 `docs/official/architecture/*.md`、`data-conventions.md`、`project-structure.md` 等底层架构文档。

## 4. 测试与验证计划

1. **更新受影响单测与 E2E 断言**：
   - Vitest 单测：`packages/app`（10 个，含 `useContentFile.test.tsx` 等）、`packages/core`（`project-service.test.ts`）、`packages/browser`（`project-import-export.browser.test.ts`）；
   - Browser E2E：`packages/browser/e2e/browser-runtime.spec.ts`；
   - Desktop Electron E2E：`agent-list.spec.ts`、`content-tabs.spec.ts`、`project-close.spec.ts`、`project-marketplace.spec.ts`。
2. **验证命令**：
   - `npm run verify`（含 `lint`、`check:deps`、`check:docs`、`check:hygiene`、`test:scripts`、`build`、`typecheck`、`test`、`check:i18n`）；
   - `npm run build:landing`；
   - 运行上述受影响的 Browser E2E 与 Electron E2E 用例确保全绿。
