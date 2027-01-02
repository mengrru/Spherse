# 前端架构

> 覆盖：`@spherse/app` 的 Provider 栈、HostBridge 与五维 Feature Gate、路由模型、状态分层、失效桥、项目生命周期与 feature 组织。
> 包级编码守则（状态归属、组件/effect/样式/i18n 与测试清单）见 `packages/app/README.md`，本文不重复。
> chat 流式运行时见 [chat.md](chat.md)，主题机制见 [theming.md](theming.md)，UI SDK host 侧见 [ui-sdk.md](ui-sdk.md)。

## Provider 栈与壳复用

- `createAppRoot(bridge)` 构建渲染树：`QueryClientProvider → HostBridgeProvider → RouterProvider`
- 三壳共用单份 renderer（决策见 [ADR-0020](../../dev/decisions/0020-unified-surface-feature-gate.md)）：
  - desktop 注入 `createElectronHostBridge()`（`surface: "desktop"`，提供 `desktopProject`）
  - web 注入 `createWebHostBridge()`（`surface: "web"`），另挂恢复探针与版本守卫
  - browser 经 Web Locks 单实例门禁（`SingleInstanceGate`）注入 `createBrowserHostBridge()`（`surface: "browser"`，提供 `browserProject`，RPC 走 DedicatedWorker）
- browser 首页复用 OnboardingPage：经 `browser-quick-start` 在首页与设置→帮助提供「快速开始」（`browser.createProject` `template: "quickstart"`），项目菜单保留命名建空项目，支持市场与 `.zip` 导入导出；`agent-mcp` 关闭
- 壳只经 `@spherse/app` `package.json` `exports` 白名单导入（[ADR-0009](../../dev/decisions/0009-app-exports-whitelist.md)，含 `@spherse/app/shell-utils` 共享壳工具），ESLint 禁三壳源码深度 import `@/`
- **web 壳连接引导**：index 路由渲染 `bridge.renderConnectPage()`（扫码 / 二维码图片 / 手动输入，`lib/connect-payload.ts`）
  - URL 校验仅放行 `https://` 与 loopback `http://`（拒内嵌凭据），先经内存候选桥验证连通与鉴权后再落 `localStorage` `spherse:connection`（读端同校验 fail-closed）；断开清除并整页重载
  - 启动恢复失败或无项目时非 index 路由回退连接页（深链 `?base=&token=` 确认后剥离，`targetPath` 仅放行 `/project/<id>...`）；dev/prod 分别部署于 `web-dev.spherse.app/` 与 `web.spherse.app/`，通道由 `__SPHERSE_WEB_ENV__` 解析
- **TanStack Query 全局配置**（`queries/client.ts`）：`staleTime: Infinity`、`retry: 1`；仅三个市场域（`marketplace-skills`/`projects`/`prompts`）设 `staleTime: 0`，后两者为全局 key（零项目可用）

## HostBridge、Surface 与五维 Feature Gate

三壳抽象与 Feature Gate 决策见 [ADR-0006](../../dev/decisions/0006-host-bridge-shells.md) 与 [ADR-0020](../../dev/decisions/0020-unified-surface-feature-gate.md)。

- **`HostBridge` 仅承载宿主身份、通道与实现策略**：
  - 身份与策略：`surface`（`"desktop" | "web" | "browser"`）、可选 `channel?: ReleaseChannel`（`"local" | "dev" | "prod"`，缺省按 `"prod"` fail-closed）、可选 `startup?: StartupPolicy`
  - 必需通道：server 连接、`getAppVersion()`、`openExternal`、`prefs`、`project`（`ProjectSessionHostApi`）；可选方法：`saveBlob`/`showSaveDialog`/`clearConnection`/`renderConnectPage`
  - 可选子 API：`desktopPrefs` / `desktopProject`（OS 目录与原生文件操作）/ `browserProject`（命名新建、快速开始、`.zip` 导入导出与彻底删除）/ `updater` / `devTools` / `mobile`
  - 云端与沙箱子 API：`auth`（[ADR-0021](../../dev/decisions/0021-go-cloud-platform-supabase-bff.md)）与 `previewSandbox`（[ADR-0023](../../dev/decisions/0023-html-iframe-sandbox-isolation.md)）
  - 模型配置不走 bridge，统一经 RPC `settings.getModels` / `settings.updateModels`（[ADR-0015](../../dev/decisions/0015-settings-partitioned-persistence.md)）
- **响应式与输入原语**（`hooks/media-query-store.ts` 单例 `matchMedia`，首帧同步无闪烁，并在 `pageshow` / `visibilitychange` 主动复核防后台漏事件）：
  - `hooks/use-viewport.ts`：`Viewport = "wide" | "narrow"`（768px 断点）；`hooks/use-pointer.ts`：`Pointer = "fine" | "coarse"`
- **五维 Feature Gate**（`lib/feature-registry.ts` + `lib/use-feature.ts` + `queries/capabilities.ts`）：
  - `FEATURE_RULES` 统一声明 37 项 `FeatureName`，按五维 `FeatureEnv` 求值：`surface × viewport × pointer × channels × runtimeCapabilities`（静态 `surfaces` 为下界，`requiresRuntime` 叠加收窄）
  - 运行期能力缓存（`["connection", "capabilities"]`，`gcTime: Infinity`）经 `WeakMap` 预合并 `app ∪ project.methods`，呈四态 **Fail-Closed**：
    - 未加载/断连/`-32601` → `null`（false）；`ProjectProvider` 外或新项目未入快照 → `app`；命中快照 → `app ∪ project.methods`
  - 启动期经 `prefetchConnectionCapabilities`（1.5s 超时兜底）预拉；`ConnectionCapabilitiesBridge` 覆盖连接/项目变更与重连刷新（同 `baseUrl` 换 token 保留缓存），瞬态退避 `[1,2,4,8,16]s`（5 次），`-32601` 停试，按递增序号丢乱序
  - `useFeature(feature)` 按规则所需维度按需订阅（非运行期与结果未翻转项零重渲染）；可选子 API 通道遵循 `useFeature(...) && Boolean(bridge.xxx)` 双守
  - `lib/feature-gate.structure.test.ts` 守卫两条不变量：① 零死 Feature Flag；② 禁业务代码直接访问 `bridge.surface`（仅 7 个门控/外链基建文件在白名单）
  - `content` 编辑三端开放（窄屏非编辑态 HTML 隐藏 Header 留给预览，非 HTML 顶栏保留关闭按钮、其余操作收进更多菜单；UI gate 只做交互约束，非安全边界）

## 路由模型

- Hash Router（`router.tsx`）：`/` → App shell（`GlobalErrorBoundary`）与同步的 `OnboardingPage`、`ChatPage`；`*` 重定向 `/`；其余子路由与重弹窗走 `lazy-with-retry`（路由 chunk 空闲预热 + `DelayedFallback`）
  - `project/:projectId` → `ProjectScope` → index（首页）/ `chat/:sessionId` / `content` / `browser`；顶层、主内容区与分窗经 `PageTransition` + `lib/route-transition.ts` 做纯淡入过渡（遵守 `prefers-reduced-motion`）
- Settings（App 级）与全局搜索（ProjectScope 级，Cmd/Ctrl+P）均为 `app-ui-store` 控制的 modal，非路由；`pages/` 仅做薄 route adapter，remount key 下放至各 page
- chat `?messageId=<seq>` 由 `useLocateMessage` 加载历史并高亮后 replace 清除；nav 栈与 `lastRoute` 经 `lib/route-params.ts` 剥离该参防循环
- **内容区标签页**（`features/tabs/`，`tabsEnabled` 桌面/Web 开、browser 关）：路由派生，导出 `TabBar`/`TabRouteBridge` 与 `useCloseActiveTab`/`useCloseDeletedFileTabs`/`useTabsEnabled`/`useTabsDisabled`/`useRouteTabTarget`
  - 首页为不可关闭虚拟首 tab，活跃 tab 由路由计算；关闭活跃 tab 先带 `state.closeTab` 导航，到达后才移出 store 与 nav 栈（守卫拦截不丢 tab）
  - 浏览器内链带 `replaceTab` 原位替换；浮窗与被拒 URL 不建 tab；会话/文件删除自动清对应 tab；右键「关闭其他」对活跃 tab 仍走离开守卫
  - 窄屏非编辑态 HTML 统一隐藏 ContentBrowser header（标签页关闭时仅展示右上角悬浮关闭按钮，开启时由标签页承担关闭）
- **内容区分窗**（`features/split-pane/`，`viewport: "wide"` 门控）：`SplitLayout` 保持左栏 `data-split-main` 恒在防重挂，右栏与路由解耦，复用 `TabTarget`（当前支持 `file` 的 `ReadOnlyContentBrowser`）
  - feature-local store 按项目存 `{ target, ratio }`，外部经 `useOpenSplit`/`useCloseSplit`/`useSplitTarget`/`useCloseDeletedSplit`/`useSplitPaneAvailable` 访问
  - 「移动」与「回到主窗口」均通过路由 state + `SplitRouteBridge` 经离开守卫提交；文件删除或 `file_not_found` 自动关闭分窗；分隔条支持 pointer capture / 键盘 / 双击复位
- **Cmd+F / 离开守卫 / lastRoute**：查找快捷键由最近交互的 `FindScopeRoot` 响应；未保存编辑走 `useBlocker`（`state.skipLeaveGuard` 可放行）；`spherse:last-route:<projectId>` 仅在 hash 为 `/` 时恢复

## 状态分层与失效桥

| 层 | 内容 | 持久化 |
|---|---|---|
| app-store | connection、打开项目集合、activeProjectId、`restoreError` | desktop 落 electron settings；web 经 WS RPC 恢复并落 `localStorage`；browser 项目落 OPFS `spherse-registry.json`、`lastActive` 落 `localStorage`（带 scope 后缀） |
| settings-store | `locale` / `tabsEnabled` / `theme`（`bridge.prefs`）与桌面专属项（`bridge.desktopPrefs`，`loaded` 区分未加载与默认） | desktop 落 `hostPrefs`；web 落 `localStorage` `spherse:prefs`（独立 Origin 隔离）；browser 落 `localStorage` `spherse:prefs${scope}` |
| TanStack Query | 项目数据（agents/sessions/content/fileTree/skills/triggers/basic-info/welcome-page/custom-side-panel/floating-panels/theme-settings）与全局 key（marketplace-projects/prompts、connection-capabilities） | 内存 cache，项目级随关项目清除 |
| preview-ticket-store / agent-theme-store | 按 `projectId` 缓存 Scoped Preview Ticket 与 `readyEpoch`（静默续签不递增）/ 按 `projectId` 缓存 agent 主题单调版本号（`initialMessage` 归 `lib/pending-initial-messages.ts`） | 纯内存（关项目即清） |
| feature stores | 折叠、浮窗、tabs、split-pane、trigger 运行态、chat 运行时 | 浮窗/browser/tabs/split-pane 落 `localStorage`；折叠/trigger/chat 纯内存 |

- `side-panel-store`（`spherse:side-panel:pinned`）与 `custom-side-panel-store`（`spherse:custom-side-panel:active-by-project`）独立于 `app-store`
- **query key** 统一 `["projects", projectId, ...]`（`queries/keys.ts`）；`clearProjectQueries` 按 `generation++ → cancelQueries → removeQueries` 防迟到写入
- **总线 `bus-store`**：经共享 RPC client（`lib/rpc/shared.ts`，按 `baseUrl` 管理连接与动态 token）订阅 `bus:{projectId}:{channel}`（`trigger`/`agent`/`session`/`fs-watch`/`sync` 及全局 `bus:__global__:debug`）
  - `init(bridge)` 经串行链与代次守卫防竞态；status 覆及 `idle`/`connecting`/`open`/`closed`/`failed`/`fatal`；browser 端无 `debug` 通道（-32000 静默吞掉），`fs-watch` 桌面与 browser 均可用

| 失效桥 | 通道 | 动作 |
|---|---|---|
| ContentQueryBridge | fs-watch | 按 `changedPath` 失效 content、全量失效 directories / fileTree（300ms 防抖，重连全量） |
| Theme / ProjectConfig Bridge | fs-watch | `theme.css` / `project.yaml` 变更失效对应 query（welcome/sidePanel/floatingPanels）并同步 `basicInfo` 与 `app-store` 名称；`ThemeQueryBridge` 按 agent `theme.css` 递增版本 |
| TriggerEventBridge | trigger | 更新 running 态、失效 triggers，completed 通知并刷会话历史 |
| `useAgentBusRefresh` / `useSessionBusRefresh` | agent / session | 跨端同步 agents 与 sessions 缓存 |
| PreviewTicketBridge | 重连 + 定时器 | 签发 / 半 TTL 静默续签 / 重连补签 Scoped Preview Ticket |
| ProjectSyncBridge | sync | 更新 `cloudSync` 查询缓存、冲突/暂停提醒，并按拉取路径定向失效文件/配置/技能/主题/Agent 查询与项目列表 |
| UiSdkBridge | fs-watch | 校验 `iframe-registry.ts` 分发 action / preview-fetch，300ms 防抖定向转发事件（见 [ui-sdk.md](ui-sdk.md)） |

- 项目级桥统一挂 `ProjectRuntimeBridges`；App 级挂 `ApprovalNoticeBridge`、`UpdateNoticeBridge`、`AuthNoticeBridge` 与 `ConnectionCapabilitiesBridge`
- 启动恢复由 `useStartupRestore` 编排：释放 `initializing` 前先经 Location 身份门禁跳转防首页闪烁并预热 `ProjectScope`；`runtime-recovery` 失败进 `<StartupRecoveryView />` 并延迟 `AuthNoticeBridge`
- 重连置 `resumedAt`，各桥经 `useReconnectedSync` 批量失效重拉；App 级重连按需恢复 `restoreError` 或刷项目列表并对消失项目重定向

## 项目生命周期

- 统一清理入口 `closeProjectCascade` / `deleteProjectCascade`（`layouts/project-lifecycle.ts`）：共用 per-project 清理链（chat `disconnectProject` → `clearProjectQueries` → 全部 `clearProject` store）
  - 随后清 `pendingInitialMessages`、`projectNavHistory` 与 `lastRoute`；删除空间额外按代次清理聊天草稿防卸载/防抖回写，并在最后一个空间删除时清空 `lastActiveProject`
- `project-lifecycle.structure.test.ts` 递归扫描全部含 `clearProject` 的 store 强制纳入该清单；`projectId` 在 URL / `ProjectContext` / query key / storage key / bus key 全链路一致

## feature 组织

- `features/` 按业务域组织，当前 28 个，按组：
  - 工作区：`side-panel`、`project-panel`、`custom-side-panel`、`user-file-panel`、`skill-panel`、`agent-session-list`、`agent-dialog`、`agent-mcp`、`agent-memory`、`agent-trigger`
  - 内容与浏览：`content-browser`、`browser`、`welcome-page`、`floating-panels`、`text-selection-session`、`tabs`、`split-pane`、`global-search`
  - 会话：`chat`、`floating-chat`、`floating-content-browser`
  - 应用与连接：`settings`、`project-settings`、`project-market`、`cloud-sync`、`onboarding`、`debug-tools`、`web-disconnect`
- `layouts/`：`ProjectScope`、`ProjectRuntimeBridges`、`ConnectionCapabilitiesBridge`、`PreviewTicketBridge` 与 `project-lifecycle.ts`
- `components/` 含 shadcn/ui、`SandboxedHtmlFrame` 及两套复用子系统：
  - `file-tree/`：`user-file-panel` 与 `skill-panel` 共用，目录节点自持 `useProjectDirectory`（`enabled: expanded`），controller 仅存展开/编辑交互态
  - `floating-frame/`：拖拽/缩放 chrome，`hookPrefix` 产出 `data-{prefix}-float-*` 主题钩子，三浮窗复用
- `side-panel` 双形态：宽屏 pinned 或 hover 展开；窄屏（768px）浮动按钮 + 滑出抽屉 + backdrop（关闭态 `inert`）
- Composer 草稿缓存 `spherse:draft:<sessionId>`（300ms 防抖、卸载 flush、发后清除）；项目内 back 走内存栈 `useProjectNavHistory`（到达后出栈，关 tab/删文件同步剔除）
