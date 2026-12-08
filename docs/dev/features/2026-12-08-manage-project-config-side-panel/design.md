# `manage_project_config` 侧边面板配置 + 「欢迎页 → 首页」文案统一

- 日期：2026-12-08
- 状态：已确认

## 背景与目标

1. **补齐 Agent 配置自定义侧边面板的能力**：`sidePanel.path` 与 `welcomePage.path` 同属项目级 `.spherse/project.yaml` 配置（见 `docs/official/data-conventions.md`），核心存储与服务门面（`ProjectConfigStore` / `ProjectService`）已具备 `getSidePanelSettings()` / `updateSidePanelSettings(path)`，前端也已挂载 `CustomSidePanelQueryBridge` 监听 `project.yaml` 变更自动刷新。当前负责管理 `project.yaml` 的内置工具 `manage_project_config` 仅覆盖 `welcomePage`，本次扩展其支持读取与更新 `sidePanel`。
2. **统一用户可见文案「欢迎页」→「首页」**：项目根路由是工作台的常驻主入口（默认回退项目根 `index.html`，Tab 栏首标签已使用 `<HouseIcon />` 且不可关闭），并非一次性新手引导页；与「侧边面板」并列时「首页 + 侧边面板」心智模型更一致。本次统一三语用户可见文案、内建 Skill 与官方文档，同时严守持久化格式与对外协议兼容边界。
3. **顺带清理与加固**：
   - `normalizeProjectPagePath`（core 与 app 镜像两处）修复归一化顺序绕过（`.//abs.html`、`./C:/a.html`、`././.spherse/a.html`、`sub/./a.html`），并补上 Windows 盘符路径（`/^[a-zA-Z]:/`，覆盖 `C:/...` 与 `C:...`）与 `.spherse` 大小写不敏感拦截。
   - `ProjectConfigStore` 写路径接入共享 `FileWriteMutex` 并改为写盘成功后再更新内存快照，消除并发调用 `update_welcome_page` / `update_side_panel`（或 UI 与 Agent 并发保存）时的 YAML 写撕裂与丢字段风险。
   - `WelcomePage` 中硬编码的 `title="Welcome Page"` / `alt="Welcome Page"` 改走 `@spherse/i18n`（与 `CustomSidePanel` 对齐）。

## 决策

| 决策点 | 结论 |
|---|---|
| 工具归属 | 扩展 **`manage_project_config`**（`packages/core/src/plugins/project-config/tools/manage-project-config.ts`），不改动 `manage_agent`（后者管理 Agent 级 `profile.md`）。Agent 配置 UI 的「管理项目」复合选项已包含 `manage_project_config`，勾选用户（含内置「小助手」）自动获得。 |
| Action 与参数 | `action` 扩展为 `"read" \| "update_welcome_page" \| "update_side_panel"`；新增可选参数 `side_panel_path?: string \| null`（`update_side_panel` 时必填，`null` 清除配置并删除 `project.yaml` 中的 `sidePanel` 键，空串 `""` 按非法路径拒绝，与 `update_welcome_page` 语义完全对称）。 |
| 返回值与 `details` | `read` 返回 `JSON.stringify({ welcomePage, sidePanel }, null, 2)`，`details` 含 `welcomePagePath` 与 `sidePanelPath`；`update_side_panel` 返回 `Side panel set to "<path>".` 或 `Side panel setting cleared.`，`details` 含 `sidePanelPath`。 |
| 依赖接口 | `ProjectWelcomePageSettings` 更名为 `ProjectConfigSettings`（补充 `getSidePanelSettings` / `updateSidePanelSettings`，两者均已在 `ProjectService` 存在；该接口仅工具内部使用，不属包顶层公开导出）。 |
| 审批策略 | 与 `update_welcome_page` 保持一致：**不包 `withApproval`**（写配置风险与 `write_file` 同级；用户已明确确认，同步更新 `docs/official/architecture/security.md` 并清理 `docs/dev/backlog.md` 对应待决项）。 |
| 路径规范化与安全校验 | 委托 `ProjectService.updateSidePanelSettings` → `normalizeSidePanelPath`（仅允许 `html` / `htm`、非 `.spherse/**`、`userFiles` 类别、拒绝绝对路径与 `..`）。两端 `normalizeProjectPagePath`（`packages/core/src/store/project-config.ts`、`packages/app/src/lib/project-page-paths.ts`）统一按段规范化（先拒前导 `/`、`..`、`/^[a-zA-Z]:/`，再过滤空段与 `.` 段重建相对路径，并再次校验盘符、大小写不敏感 `.spherse` 前缀与扩展名）。 |
| 并发写安全 | `ProjectConfigStore` 必填注入 `FileWriteMutex`（`ProjectService.open()` 注入共享 `this.fileWriteMutex`），所有写与读-改-写方法（`write`、`regenerateProjectId`、`updateAiAccessSettings`、`updateWelcomePageSettings`、`updateSidePanelSettings`）在 `this.fileWriteMutex.run(this.relConfigPath, ...)` 内执行，且仅在 `fsPort.writeFile` 成功后再更新 `this.config`。 |
| 实时刷新 | `ProjectConfigStore.write()` 写 `.spherse/project.yaml`，Node（`NodeFsPort` fs-watch）与 Browser（`OpfsFsPort` `emitWatch`）均触发 `fs/changed` → bus `fs-watch` → `CustomSidePanelQueryBridge` 失效 `customSidePanel` 查询 → UI 自动刷新。工具 `description` 对 `update_welcome_page` 与 `update_side_panel` 统一提示先创建/确保目标文件存在再更新配置，避免首次探活 404 缓存 `path: null`。 |
| 「欢迎页 → 首页」三语文案 | `zh-CN`：**首页**（设置弹窗：`设置首页` / `项目首页`，Tab：`首页`）；`zh-TW`：**首頁**（`設定首頁` / `專案首頁`，Tab：`首頁`）；`en`：**Home Page**（`Set Home Page` / `home page`，Tab：**Home**）。新增 `welcome-page.title` 供 `WelcomePage` 的 iframe `title` 与 img `alt` 使用（`首页` / `首頁` / `Home Page`）；`welcome-page-settings.pathPlaceholder` 示例路径从 `welcome.html` 调整为 `index.html`（贴合默认回退）。 |
| 兼容边界（绝不改动） | `.spherse/project.yaml` 字段 `welcomePage.path`；RPC 方法 `settings.getWelcomePage` / `settings.updateWelcomePage` 与 `@spherse/contracts` schema；既有错误消息前缀 `"Invalid welcome page path:"` / `"Invalid side panel path:"`；UI SDK `navigate` 事件载荷 `{ kind: "welcome" }`；主题 CSS 选择器 `[data-tab="welcome"]`；`manage_project_config` 既有 action `update_welcome_page` 与参数名 `welcome_page_path`；内部文件/组件/query/i18n key 名（如 `features/welcome-page/`、`tabs.welcome`、`welcome-page-settings.*`）。 |

## 契约变更

```ts
// manage_project_config parameters (TypeBoxAgentTool)
{
  action: "read" | "update_welcome_page" | "update_side_panel";
  welcome_page_path?: string | null;
  side_panel_path?: string | null;
}

// ManageProjectConfigDetails
export interface ManageProjectConfigDetails {
  cardType: "manage_project_config";
  action: string;
  welcomePagePath?: string | null;
  sidePanelPath?: string | null;
  error?: boolean;
}
```

无 HTTP/RPC/WS 契约变更，无持久化文件格式变更。

## 影响面

- `packages/core`：
  - `src/store/project-config.ts`：`normalizeProjectPagePath` 修复归一化顺序并补盘符与大小写不敏感 `.spherse` 拦截；`ProjectConfigStore` 接入 `FileWriteMutex` 且写盘成功后再更新内存
  - `src/services/project/project-service.ts`：`open()` 向 `ProjectConfigStore` 注入 `this.fileWriteMutex`
  - `src/plugins/project-config/tools/manage-project-config.ts`：扩展 `read` 返回 `sidePanel`、新增 `update_side_panel` action 与 `side_panel_path` 参数、补 `switch` 的 `default` 防御分支、更新工具 description（含先确保文件存在再更新配置提示，并注明 `update_welcome_page` 对应项目首页 / home page）
  - `src/__tests__/store/project-config.test.ts`：补充盘符/UNC/`.//`/`././`/大小写 `.SPHERSE` 拒绝用例与并发写用例
  - `src/__tests__/plugins/tools/manage-project-config.test.ts`：补充 `read` 返回 `sidePanel`、`update_side_panel` 设置/清除/缺参/非法路径/拒绝图片扩展名/保留其他字段用例
  - `src/__tests__/plugins/project-config/project-config-plugin.test.ts`：补充经真实 `ProjectService` 读写 `sidePanel` 的插件集成用例
- `packages/i18n`：
  - `src/locales/{zh-CN,zh-TW,en}.ts`：更新 9 个既有欢迎页文案 key 为「首页 / 首頁 / Home Page（Tab 为 Home）」，新增 `welcome-page.title`；同步更新 `zh-CN.ts` 相关注释（含 `tool.manage_project` 审批注释）
- `packages/app`：
  - `src/lib/project-page-paths.ts` & `src/lib/project-page-paths.test.ts`：与 core 对齐修复 `normalizeProjectPagePath` 与补充边界单测
  - `src/features/welcome-page/index.tsx` & `WelcomePage.test.tsx`：`title` / `alt` 改走 `t("welcome-page.title")`
  - `src/features/tabs/TabBar.test.tsx`：更新可见 Tab 文案断言 `"Welcome"` → `"Home"`
- `packages/desktop`：
  - `e2e/content-tabs.spec.ts`、`e2e/content-split-pane.spec.ts`：更新可见 Tab 文案断言 `"欢迎页"` → `"首页"`
- `packages/presets`：
  - `README.md`：修正内置「小助手」工具审批描述（注明 `manage_project_config` 豁免审批）
  - `skills/spherse-guide/SKILL.md`：更新「项目首页」与「自定义侧边面板」两节（补充 `manage_project_config` 支持配置侧边面板、移除「仅桌面端有此入口」与「项目头像右键菜单」过时表述、统一为左下角项目切换菜单）、全文产品词「欢迎页」→「首页」
  - `skills/spherse-use-ui-sdk/SKILL.md`、`skills/spherse-write-html/SKILL.md`、`skills/spherse-create-ui-theme/SKILL.md`：中英文产品文案「欢迎页 / Welcome Page / welcome tab」→「首页」，保留 `{ kind: "welcome" }` 与 `[data-tab="welcome"]` 等协议字面量
  - 执行 `npm run build --workspace=packages/presets` 同步生成产物
- `docs/official/` & `docs/dev/backlog.md`：
  - `data-conventions.md`、`architecture/frontend.md`、`architecture/security.md`、`architecture/ui-sdk.md`、`architecture/theming.md`、`project-structure.md`、`glossary.md`
  - `docs/dev/backlog.md`：更新「安全语义对齐」条目（移除已明确决策的 `manage_project_config` 审批待决子项，保留 `spherseOther` 子项）及第 40 行「欢迎页」措辞

## 验证计划

1. `npm run verify`（覆盖全仓 lint、拓扑序 build、全包 typecheck、全包单测与 `check:i18n`）
2. 受影响 E2E 验证（Desktop Electron）：运行 `content-tabs.spec.ts` 与 `content-split-pane.spec.ts`（验证首页标签文案与分窗交互回归）
