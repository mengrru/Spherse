# Browser 端新用户上手「快速开始（Quick Start）」与浮动面板默认布局配置

- 日期：2026-12-20
- 状态：已确认（已通过 design review 并吸收审查意见）

## 背景与目标

当前 Browser 端 Onboarding 页面的第一张卡片是「创建空项目」（需弹窗输入项目名），创建出的项目主视图为空白、左侧为普通文件树与空会话列表，新用户首次进入缺乏直观的上手引导，也不容易感知 Spherse 的核心差异化能力（Agent 改主题、造交互页面、建本地数据应用与悬浮挂件）。

本次变更包含两个互相支撑的能力：

1. **浮动面板默认尺寸与默认位置配置（三端通用能力增强）**：
   - 在 `FloatingPanelConfig`（`.spherse/project.yaml`）中新增可选的 `defaultSize`（`{ width, height }`）与 `defaultPosition`（`{ anchor, offsetX?, offsetY? }`），当本地 `localStorage` 无该面板用户拖拽/缩放记录（或点击「重置位置」）时优先按配置计算初始矩形，而非一律落回 `320×240` 右下角。
   - 同步打通 `@spherse/core`、`@spherse/contracts`、`@spherse/rpc`、`@spherse/app`、`manage_project_config` 工具与 `spherse-guide` 技能，使快速开始小助手以及用户让 Agent 创建的「番茄钟」等小巧浮动挂件均可声明紧凑默认尺寸与合适位置。
2. **Browser 端「快速开始（Quick Start）」Onboarding 体验（严格 Browser-Only）**：
   - Browser 端 Onboarding 页面的第一张卡片改为「快速开始」，点击后**一键直接创建项目并进入**（无需弹窗输项目名，按当前界面语言使用默认名并自动递增去重，不保留底部空项目小字入口；项目内 `ProjectSwitcher → 新建项目` 保留原有弹窗建空项目能力）。
   - 由「快速开始」创建的项目在标准默认项目基座（`.spherse/project.yaml`、`AGENTS.md`、`.spherse/skills/`、预置 `小助手` agent）之上叠加：
     - 引导性自定义侧边面板 `quick-start/side-panel.html`（配入 `project.yaml.sidePanel`），参考 `onboarding-sidepanel-example.html` 的极简结构，内含主 CTA、5 条预制 prompt 与底部静态提示（引导在左下角设置中登录账号或手动添加 API Key）；
     - 悬浮小助手 `quick-start/floating-assistant.html`（配入 `project.yaml.floatingPanels`，紧凑默认尺寸 `280×176` 含完整阴影安全边距、右下角避让聊天发送区 `anchor: "bottom-right", offsetX: 20, offsetY: 96`），带自动切换 Action 气泡（点击气泡发送对应 prompt，点击小助手本体打开对话）；
     - 共享状态文件 `quick-start/state.data.json`（单顶层键 `binding: { agentId, sessionId }`），与预建的唯一初始会话绑定，确保无论是侧边面板还是悬浮小助手、点击主入口还是任意预制 prompt/气泡，均稳定复用**同一个对话**并在主视图打开。

## 决策

| 决策点 | 结论 |
|---|---|
| Feature Gate 与 Browser-Only 边界 | 在 `packages/app/src/lib/feature-registry.ts` 新增 `browser-quick-start`（`surfaces: BROWSER_ONLY`，`requiresRuntime: ["browser.createProject"]`），同步更新 `packages/app/src/test/capabilities.ts` 与 `feature-registry.test.ts`。`OnboardingPage` 仅经 `useFeature("browser-quick-start")` 控制，遵守禁直访 `bridge.surface` 规范；Desktop / Web 端零视觉与行为变化。 |
| Onboarding 交互与重名策略 | Browser 端第一张卡由「创建空项目」改为「快速开始」，无弹窗一键创建，带 `creatingQuickStart` 禁用反馈、`busyRef` 重入防连点与 `mountedRef` 卸载守卫；创建后调用 `refreshProjects` + `setActiveProject` 再跳转 `/project/:projectId`。不添加底部空项目小字入口。默认项目名按当前 locale 选用（`第一个spherse项目` / `第一個spherse專案` / `First Spherse Project`），再次点击自动递增去重（如 `第一个spherse项目-2`）。Browser 端 `tabsEnabled` 默认关闭。项目内 `ProjectSwitcher → 新建项目` 仍调用 `BrowserCreateProjectDialog` 创建空白项目。 |
| `FloatingPanelConfig` 默认尺寸与默认位置 | 新增可选字段 `defaultSize?: { width: number; height: number }` 与 `defaultPosition?: { anchor: "top-left" \| "top-right" \| "bottom-left" \| "bottom-right"; offsetX?: number; offsetY?: number }`。选用四角 `anchor` + 非负边距而非绝对像素 `(x, y)`，保证桌面与移动端不同分辨率下均准确定位。`offsetX` / `offsetY` 省略时默认取 `PANEL_MARGIN`（`20`），显式传 `0` 允许贴边；显式配置 `defaultPosition` 时不叠加 `CASCADE_STEP` 级联偏移。 |
| 默认布局与 `localStorage` 优先级及钳制顺序 | `localStorage`（`useFloatingPanelsStore`）仅保存用户手动拖拽/缩放提交后的布局；无本地记录或点击「重置位置」时按 `panel.defaultSize`（缺省 `320×240`）与 `panel.defaultPosition`（缺省右下角级联公式）计算。计算顺序：**先**按视口钳制 `size` 得 `effectiveSize`，**再**基于 `effectiveSize` 与 `anchor`/`offset` 计算坐标，**最后**将 `(x, y)` 钳制至 `[0, safeVw - effectiveSize.width]` × `[0, safeVh - effectiveSize.height]`，避免窄屏下面板超宽导致右对齐退化为贴左。 |
| 浮动面板新字段校验、拷贝与常量单一真相 | `packages/contracts/src/settings.ts` 导出边界常量 `MIN_FLOATING_PANEL_WIDTH = 120`、`MIN_FLOATING_PANEL_HEIGHT = 80`、`MAX_FLOATING_PANEL_DEFAULT_WIDTH = 2400`、`MAX_FLOATING_PANEL_DEFAULT_HEIGHT = 1800`、`MAX_FLOATING_PANEL_OFFSET = 4000`；`packages/core` 内部保留同值常量并经 `FLOATING_PANEL_LIMITS` 导出；在同时依赖两者的下游包（`packages/rpc`）做交叉一致性断言，避免 `core → contracts` 循环依赖。`packages/app/src/features/floating-panels/defaults.ts` 直接复用 `@spherse/contracts` 最小宽高常量。写端严格校验有限正数/非负数与范围（写入时 `Math.round` 取整，仅保留白名单键，支持 `null` 清除）；`updateFloatingPanel` 空 patch 守卫覆盖全部 5 个字段（`path`/`name`/`hidden`/`defaultSize`/`defaultPosition`）；`cloneFloatingPanel` 深拷贝 `defaultSize`/`defaultPosition` 防外部修改污染缓存；读端 `sanitizeFloatingPanels` 遇到 `defaultSize` 或 `defaultPosition` 内任一字段非法即丢弃该顶层字段而不丢弃整个 panel。 |
| `browser.createProject` RPC 扩展与兼容性 | 向后兼容增加可选参数 `template?: "empty" \| "quickstart"` 与 `locale?: string`（`minLength: 1, maxLength: 32`，不设 `additionalProperties: false`），不新增 RPC 方法名。`browser-projects-group.ts` 仅在 `template !== undefined \|\| locale !== undefined` 时向 `config.createProject` 传递第二参数 `options`，保持既有单参数调用与单测完全兼容。`ProjectHostApi` 新增可选 `createQuickStartProject?(options: { name: string; locale: string }): Promise<{ projectId: string }>`。 |
| 快速开始项目落盘、并发隔离与原子回滚 | `BrowserProjectRegistry`：① `reserveInstallTarget(displayBaseName, dirBaseName = displayBaseName)` 支持展示名用本地化名称、目录基名固定 `"quick-start"`；② `quickstart` 分支入口先检查 `this.closing`；③ 内部打开方法支持传入预创建 `fsPort` 与 `deferPublish: true`，在 `applyQuickStartTemplate` 与 `persistUpdate` 全部完成前保持 `projectId` 留在 `reservedProjectIds`、`dirName` 留在 `reservedDirs` 且**不发布到 `this.records`**，并将整个创建 Promise 纳入 `closeAll()` 等待集合；④ 若 `initPresets` 后无可用 agent 则显式抛错回滚；⑤ 失败回滚严格按序：`records.delete` → `closeProject(handle, chatHub, logger)`（先释放 OPFS SyncAccessHandle / SQLite 句柄）→ `fsPort.destroy()`，并映射 `QuotaExceededError`；测试桩 `ProjectFsPort` 同步补齐 `destroy()`。 |
| 模板资源托管与包体预算 | 两个 100% 自包含 HTML（纯内联 CSS、SVG、JS，零外部相对资源，兼容跨域 sandbox 与降级 opaque `srcdoc`）放在 `packages/presets/templates/quickstart/`，经 `scripts/sync-templates.mjs` 同步生成 `src/generated/quickstart.ts`，**仅**通过 `@spherse/presets/quickstart` 子路径导出（**不得**在 `packages/presets/src/index.ts` 中 re-export）。`packages/browser/package.json` 新增 `"@spherse/presets": "*"` 并在 Worker 创建 quickstart 项目时按需 `import("@spherse/presets/quickstart")`，不进入 renderer 主包与 worker 入口首屏预算。 |
| 双入口绑定同一对话（Session） | 创建快速开始项目时立即为预置「小助手」调用 `handle.sessions.createSession(agent.id, "manual", localizedTitle)` 预建 1 个唯一会话，并将 `{ "binding": { "agentId": ..., "sessionId": ... } }`（单顶层键保证原子读写、单次限流消耗）写入 `quick-start/state.data.json`。两面板均订阅 `file:update`（`quick-start/state.data.json`）同步绑定、`session:update`（`deleted` 仅清本地缓存，绝不自动重建，避免双 iframe 竞态双建与“删不掉”问题）。所有点击走统一的点击期懒自愈 `ensureBoundSession()`（带单帧 `inFlight` 护盾）：读最新 `binding` → 用静默的 `spherse.api.sessions.get(agentId, sessionId)` 校验会话存在（不弹宿主错误 toast）→ 失效时先校验 `agentId`（若小助手已被用户删除则回退 `agents.list()` 首个可用 agent，无 agent 时弹 toast 中止）→ 调 `spherse.createSession({ agentId, name, open: false })` 并写回 `binding`。之后：点主 CTA / 小助手本体调 `spherse.openSession(sessionId)`（主视图打开，不传 `float`）；点建议 prompt / 气泡调 `spherse.sendMessage({ sessionId, message, open: true })`（遇 `session_busy` 时宿主已自动打开该会话，仅弹 toast 提示、不新建第二会话；遇 `session_not_found` 时再走重建+发送兜底）。 |
| 沙箱主题与三语动态适配 | 两个 HTML 严禁访问 `window.parent.document`。初始化读取 `<html data-initial-locale>` 消除首帧闪烁，再通过 `spherse.events.on("host:change", applyHost)` 与 `spherse.getHost().then(applyHost)` 实时同步 `colorScheme`（映射 Spherse 明暗色阶）与 `locale`（归一化 `zh-CN` / `zh-TW` / `en`）。兼容 `window.spherse` 同步存在或 `load` 后就绪。 |
| 登录 / API Key 提示策略 | 采用静态文案提示，零 UI SDK 扩面：在 `side-panel.html` 底部明确提示首次对话前先点左下角「设置」登录账号或手动添加 API Key。 |
| 悬浮小助手尺寸、位置与已知取舍 | 默认尺寸 `280×176`（内部留出 16–22px 阴影安全边距防阴影裁切）、位置 `anchor: "bottom-right", offsetX: 20, offsetY: 96`（避开底部聊天输入框与发送按钮）。透明背景纵向右下对齐：上方为圆角 Action 气泡（每 5.5 秒平滑轮播 5 条精简短文案，悬停/聚焦暂停，带关闭按钮可收起，点击触发对应 prompt），右下为圆形小助手 SVG 按钮（点击打开同一对话；收起气泡后提供轻入口重新展开）。保持 PR #256 现有桌面 hover 外框与移动端 tap-shield 机制不变；透明 iframe 矩形盒在未隐藏时不可点击穿透属于浏览器 iframe 固有取舍（用户可拖拽移位或通过外框隐藏面板）。 |

## 预制 Prompt 与气泡短文案定稿（5 条，三语同步）

| # | 悬浮气泡短文案（zh-CN） | Side Panel 展示文案（zh-CN） | 实际发送给小助手的 Prompt（zh-CN） |
|---|---|---|---|
| 1 | ✨ 换个赛博朋克主题？ | 帮我换一个赛博朋克风格的主题 | 帮我给当前项目换一套赛博朋克风格的 UI 主题，直接应用生效。 |
| 2 | ✅ 建个本地待办清单 | 帮我做一个本地待办清单小应用 | 帮我在项目里做一个简洁好用的待办清单页面（支持勾选、增删和持久化数据），做好后帮我打开。 |
| 3 | 🍅 加个小巧的番茄钟挂件 | 做一个小巧的番茄钟放到悬浮挂件 | 帮我做一个小巧简洁的番茄钟 HTML 页面（界面尽量紧凑、尺寸小一点，建议约 220×140），做好后添加到项目的浮动面板（floatingPanels）里并设置紧凑的默认尺寸（defaultSize）。 |
| 4 | 🎨 给小助手换个新造型 | 给右下角的悬浮小助手换个造型 | 帮我把项目里的悬浮小助手（quick-start/floating-assistant.html）换一个更有创意的可爱造型和气泡样式，保留它原有的点击对话和气泡切换功能。 |
| 5 | 🏠 做一个好看的首页 | 给这个项目做一个好看的首页 | 帮我给这个项目创建一个好看的交互式首页，并设为项目首页（welcomePage），放上几个常用快捷入口。 |

（`zh-TW` 与 `en` 提供自然地道对等译文。）

## 契约与类型变更

### 1. `@spherse/core`

- `packages/core/src/types.ts`：新增 `FloatingPanelAnchor`、`FloatingPanelDefaultSize`、`FloatingPanelDefaultPosition`，扩展 `FloatingPanelConfig`。
- `packages/core/src/store/project-config.ts` & `packages/core/src/index.ts`：
  - 导出 `FLOATING_PANEL_LIMITS`（`maxPanels`、`minWidth`、`minHeight`、`maxDefaultWidth`、`maxDefaultHeight`、`maxOffset`）。
  - 扩展 `addFloatingPanel` / `updateFloatingPanel` 支持 `defaultSize` / `defaultPosition` 校验、白名单构造、深拷贝、`null` 清除与 `sanitizeFloatingPanels` 脏字段隔离。
- `packages/core/src/services/project/project-service.ts`：透传扩展签名。
- `packages/core/src/plugins/project-config/tools/manage-project-config.ts`：
  - 新增可选参数 `floating_panel_default_size`（`{ width, height } | null`）与 `floating_panel_default_position`（`{ anchor, offsetX?, offsetY? } | null`），同步更新工具 `description` 与 `ProjectConfigSettings` 接口。

### 2. `@spherse/contracts` & `@spherse/rpc`

- `packages/contracts/src/settings.ts` & `packages/contracts/src/index.ts`：
  - 导出常量：`MIN_FLOATING_PANEL_WIDTH`、`MIN_FLOATING_PANEL_HEIGHT`、`MAX_FLOATING_PANEL_DEFAULT_WIDTH`、`MAX_FLOATING_PANEL_DEFAULT_HEIGHT`、`MAX_FLOATING_PANEL_OFFSET`。
  - 导出 schema 与派生类型：`floatingPanelAnchor`、`floatingPanelDefaultSize`、`floatingPanelDefaultPosition` 及更新后的 `floatingPanelConfig`、`floatingPanelAddRequest`、`floatingPanelUpdateRequest`。
- `packages/contracts/src/rpc-methods.ts`：扩展 `"browser.createProject".params`：`template?: "empty" | "quickstart"`、`locale?: string`（`minLength: 1, maxLength: 32`）。
- `packages/rpc/src/methods/settings-project-group.ts`：`settings.addFloatingPanel` 与 `settings.updateFloatingPanel` 透传 `defaultSize` / `defaultPosition`。

### 3. `@spherse/presets`

- 新增 `templates/quickstart/side-panel.html` 与 `templates/quickstart/floating-assistant.html`。
- `scripts/sync-templates.mjs` 校验并生成 `src/generated/quickstart.ts`。
- `package.json` `exports` 新增 `"./quickstart"` 子路径（不在 `src/index.ts` 导出）。
- `skills/spherse-guide/SKILL.md` 补充 `floatingPanels` 默认尺寸与位置参数说明。

### 4. `@spherse/browser`

- `package.json`：新增 `"@spherse/presets": "*"`。
- `src/worker/quickstart.ts`：实现 `applyQuickStartTemplate(handle, locale)` 与初始 locale 注入辅助函数。
- `src/worker/registry.ts`：支持 `create(name, options?)` 的 `quickstart` 模式、`reserveInstallTarget(displayBaseName, dirBaseName)`、延迟发布、`closeAll()` 纳管与严格有序回滚。
- `src/worker/methods/browser-projects-group.ts`：按需透传 `options` 保持单参数兼容。
- `src/host-bridge-browser.tsx`：实现 `projectApi.createQuickStartProject({ name, locale })`。

### 5. `@spherse/app` & `@spherse/i18n`

- `packages/app/src/lib/types.ts`、`lib/api.ts`、`lib/rpc/api-adapter.ts`、`queries/floating-panels.ts`：同步 `FloatingPanelAnchor` / `FloatingPanelDefaultSize` / `FloatingPanelDefaultPosition` 与透传。
- `packages/app/src/features/floating-panels/defaults.ts` & `FloatingPanelsManager.tsx`：引用 `@spherse/contracts` 最小宽高常量；`getDefaultFloatingPanelRect` 按「先钳尺寸 → 再算锚点坐标 → 最后钳坐标」支持 `defaultSize` / `defaultPosition`。
- `packages/app/src/lib/feature-registry.ts`、`lib/host-bridge.ts`、`test/capabilities.ts`、`lib/feature-registry.test.ts`：新增 `browser-quick-start` 与 `createQuickStartProject`。
- `packages/app/src/features/onboarding/OnboardingPage.tsx`：Browser 端第一张卡改为「快速开始」一键创建（带 `creatingQuickStart`、`busyRef`、`mountedRef`、`refreshProjects` + `setActiveProject` + 导航）。
- `packages/app/src/queries/custom-side-panel.ts`：探活方式由依赖 SW 的 `fetch(getPreviewUrl)` 迁至 RPC `client.stat`（仅对 `ApiError` 404/403/400 返回 `{ path: null }`，瞬态错误继续抛出不永久缓存），保证无 ServiceWorker 降级环境下自定义侧边面板依然可用。
- `packages/i18n/src/locales/{zh-CN,zh-TW,en}.ts`：新增快速开始卡片标题、描述与默认项目名三语文案。

## 影响面与验证计划

- **受影响单测与契约测试**：
  - `packages/core`：`project-config.test.ts`、`manage-project-config.test.ts`。
  - `packages/rpc`：`settings-project-group.test.ts`（含 `FLOATING_PANEL_LIMITS` 与 `@spherse/contracts` 常量一致性交叉断言）。
  - `packages/server`：`rpc-settings-floating-panels.test.ts`（真实项目契约测试覆盖 `defaultSize` / `defaultPosition`）。
  - `packages/presets`：`sync-templates.test.ts`（quickstart 模板构建产物与自包含性检查）。
  - `packages/browser`：`project-registry-test-support.ts`（补 `destroy()`）、`project-registry.node.test.ts`（quickstart 完整落盘、递增去重、并发关闭保护、失败原子回滚）、`host-groups.node.test.ts`（兼容单参数与带 options 参数调用）。
  - `packages/app`：`feature-registry.test.ts`、`defaults.test.ts`、`FloatingPanelsManager.test.tsx`、`OnboardingPage.test.tsx`。
- **Browser Playwright E2E（`packages/browser/e2e/browser-runtime.spec.ts`）迁移策略**：
  1. 仅检测 Onboarding 渲染就绪的用例（SW 导航缓存、narrow fine-pointer、wide coarse-pointer）改为等待 `text=快速开始`；
  2. 需要命名空白项目及默认侧边栏的用例（zip 备份恢复、文件上传、多标签页接管、DedicatedWorker 降级、mobile rem 缩放），改为通过 `mini-rpc` 调 `browser.createProject({ name })` 直接建空项目并跳转；
  3. 新增 Quick Start 专项 E2E 用例：验证无弹窗一键创建 → 自定义侧边面板与悬浮小助手均渲染且位置尺寸正确 → 点击预制 prompt 与悬浮小助手/气泡复用同一会话 → `ProjectSwitcher → 新建项目` 保留原弹窗建空项目能力。
- **正式文档同步清单**：
  - `packages/presets/README.md`
  - `docs/official/project-structure.md`
  - `docs/official/data-conventions.md`
  - `docs/official/architecture/desktop.md`
  - `docs/official/architecture/frontend.md`
- **全量校验**：`npm run verify`、`npm run check:bundle` 及 Browser Playwright E2E（`npm run test:e2e --workspace=packages/browser`）。
