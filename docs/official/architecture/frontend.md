# 前端架构

> 覆盖：`@spherse/app` 的 Provider 栈、HostBridge 抽象、路由模型、状态分层、失效桥与项目生命周期机制。
> 包级编码守则（状态归属判断表、组件/effect/样式/i18n 规则、测试清单）见 `packages/app/README.md`，本文不重复。
> chat 流式运行时见 [chat.md](chat.md)，主题机制见 [theming.md](theming.md)，UI SDK host 侧见 [ui-sdk.md](ui-sdk.md)。

## Provider 栈与壳复用

- `createAppRoot(bridge)` 构建渲染树：QueryClientProvider → HostBridgeProvider → RouterProvider
- desktop 壳注入 `createElectronHostBridge()`（surface `"desktop"`，`project.openMode: "directory"`）；web 壳注入 `createWebHostBridge()`（surface `"web"`）外加恢复探针与版本守卫；browser 壳（本地版，无 server）经 Web Locks 单实例门禁（多开拦截与接管 UI `SingleInstanceGate`）后注入 `createBrowserHostBridge()`（surface `"browser"`，`project.openMode: "create-name"`，baseUrl=origin，RPC 统一走 DedicatedWorker）——renderer 代码单份复用，宿主差异全部收敛在 bridge 与 Feature Gate（决策见 [ADR-0020](../../dev/decisions/0020-unified-surface-feature-gate.md)）
- browser 本地版首页复用桌面版 OnboardingPage（`open-project`、`project-marketplace` 与 browser 专属 `project-zip-import` 开放：`project.openMode === "create-name"` 驱动展示「创建空项目」卡片替代桌面端「打开或创建项目」并唤起名称输入对话框 → RPC `browser.createProject`，项目市场支持一键下载解压至 OPFS 并打开，支持「导入备份」卡片/「从备份导入」菜单导入本地 `.zip` 备份与经项目菜单 `project-export`「备份当前项目」二级子菜单导出「完整备份（含二次隐私/凭据警示确认）」或「仅备份分享模板」；`agent-mcp` 按 `SERVER_BACKED` + `requiresRuntime: ["agents.getMcp"]` 在 browser 端全链路关闭；`file-upload`、`skill-marketplace` 与 `prompt-marketplace` 全端开放；`floating-chat` / `floating-content-browser` / `content-split-pane` 与 `text-selection-session` 按视口与指针维度全端开放）
- 壳只经 `@spherse/app` package.json `exports` 白名单入口导入（决策见 [ADR-0009](../../dev/decisions/0009-app-exports-whitelist.md)）；ESLint 禁止壳源码经 `@/` alias 深度导入 app 内部模块
- web 壳首启的连接引导：index 路由经 `bridge.renderConnectPage()` 渲染连接页（应用内扫码 / 二维码图片识别 / 手动输入；扫码 payload 编解码在 `app/src/lib/connect-payload.ts`），服务器地址统一校验（仅允许 `https://` 与本地回环 `http://`，拒绝内嵌凭据），连接先经内存候选桥验证连通性与鉴权成功后才持久化至 localStorage `spherse:connection`（存储异常时内存兜底），`getServerBaseUrl` / token 从它读取（读取端同样执行 URL 校验 fail-closed）；断开连接（项目面板底部工具条与连接页入口，`clearConnection` + reload）清除该 key 并整页重载清空内存态；启动 restore 失败或无恢复项目时，非 index 路由回退连接页（`isIndexRoute` 判定，index 路由携带的 `?base=&token=` 深链参数保留给连接页即时剥离后进入显式确认卡片，`targetPath` 仅放行 `/project/<id>...` 站内路径），项目路由 not-found 时提供返回连接页按钮，防止失效连接下卡死无出口；`/web/` 与 `/dev/web/` 同 origin，web 壳三个持久化 key（connection / prefs / last-active-project）在 `/dev/web` 前缀下加 `:dev` 后缀隔离，避免 dev/prod 连接互踩
- TanStack Query 全局配置（`queries/client.ts`）：`staleTime: Infinity`、`retry: 1`，模块级单例；个别域显式覆盖 gcTime，marketplace-skills、marketplace-projects 与 marketplace-prompts 是仅有的三个 `staleTime: 0` 域（每次打开市场拉新）；marketplace-projects 挂全局 key `["marketplace", "projects"]`、marketplace-prompts 挂 `["marketplace", "prompts", language]`（非 project-scoped，零项目可用）

## HostBridge、Surface 与四维 Feature Gate

renderer 单份代码、宿主差异经 `HostBridge` 抽象的决策见 [ADR-0006](../../dev/decisions/0006-host-bridge-shells.md)；三端术语统一为 `Surface`、退役 `HostCapabilities` 并收口为四维 Feature Gate 的演进见 [ADR-0020](../../dev/decisions/0020-unified-surface-feature-gate.md)。

- **`HostBridge` 职责（仅承载宿主通道与同功能实现策略，不再声明能力布尔表）**：
  - 宿主身份 `surface: Surface`（`"desktop" | "web" | "browser"`，与 `packages/{desktop,web,browser}` 一一对齐）、可选发布通道 `channel?: ReleaseChannel`（`"local" | "dev" | "prod"`，缺省按 `"prod"` fail-closed）与可选启动策略 `startup?: StartupPolicy`（`redirectMissingProjectToIndex` / `restoreFailureNotice`，收敛 `App.tsx` 启动恢复差异）
  - 宿主通道：server 连接信息、`getAppVersion()`、`openExternal`、偏好分区 `prefs`（必需，locale 与 tabsEnabled）/ `desktopPrefs`（可选，theme/debugToolsEnabled/closeToTray）、可选方法 `saveBlob` / `showSaveDialog` / `clearConnection` / `renderConnectPage`，以及可选子 API 对象 `project`（含 `openMode?: "directory" | "create-name"` 与可选 `downloadFile` / `importProjectZip` / `exportProjectZip`）/ `updater` / `devTools` / `mobile` / `auth`（云端账号 BFF 通道，browser 壳按 `VITE_CLOUD_API_BASE_URL` 可选装配，决策见 [ADR-0021](../../dev/decisions/0021-go-cloud-platform-supabase-bff.md)）/ `previewSandbox`（browser 壳独立沙箱预览通道，决策见 [ADR-0023](../../dev/decisions/0023-html-iframe-sandbox-isolation.md)）；模型配置不走 bridge——renderer 经 RPC `settings.getModels` / `settings.updateModels` 读写（见 [ADR-0015](../../dev/decisions/0015-settings-partitioned-persistence.md)）
- **统一响应式与输入原语**（基于 `hooks/media-query-store.ts` 单例 `matchMedia` 订阅，首帧同步读取无闪烁）：
  - `hooks/use-viewport.ts`：`Viewport = "wide" | "narrow"`（`VIEWPORT_NARROW_BREAKPOINT = 768`），暴露 `useViewport()`、`getViewport()`、`subscribeViewport()`
  - `hooks/use-pointer.ts`：`Pointer = "fine" | "coarse"`（`(pointer: coarse)`），暴露 `usePointer()`、`getPointer()`、`subscribePointer()`
- **四维 Feature Gate（`lib/feature-registry.ts` + `lib/use-feature.ts` + `queries/capabilities.ts`）**：
  - 所有功能开关统一声明在 `FEATURE_RULES`（当前 32 项 `FeatureName`，含 `browser` 专属的 `project-zip-import` / `project-export` / `cloud-auth`），按四维 `FeatureEnv` 求值：`surface`（静态运行形态）× `viewport`（空间类如浮窗/分窗要求 `"wide"`）× `pointer`（交互类如划词会话要求 `"fine"`）× `runtimeCapabilities?`（运行期能力集，由宿主级 RPC `connection.capabilities` 驱动，规则以 `requiresRuntime` 声明所需方法名；静态 `surfaces` 作为下界、`requiresRuntime` 叠加收窄），并支持可选 `channels`（按 `ReleaseChannel` 限制未上线生产的功能）
  - 运行期能力缓存与两级合并（`queries/capabilities.ts` + App 级 `layouts/ConnectionCapabilitiesBridge.tsx`）：全局 key `["connection", "capabilities"]`（`gcTime: Infinity`），仅由 `setConnectionCapabilities` / `clearConnectionCapabilities` 写清；响应经 `WeakMap` 预合并 `app` 与各项目 `app ∪ project.methods`。四态 **Fail-Closed** 语义：未加载 / 断连 / 旧 server（`-32601`）→ `null`（`matchesRuntimeCapabilities` 返回 `false`）；`ProjectProvider` 外 → `app`；项目命中快照 → `app ∪ project.methods`；新开项目尚未进快照 → 回落 `app`（app 级特征零闪烁，项目级特征保持 Fail-Closed 直到 1-RTT 刷新落地）。启动期由 `App.tsx` 经 `restoreProjects(..., { onBeforeReady })` 并行预拉 `prefetchConnectionCapabilities`（1.5s 超时兜底不阻断启动）消除首屏跳变；刷新由单互斥 effect 覆盖连接切换（断连或切换 `baseUrl` 清缓存，同 `baseUrl` 仅换 `accessToken` 保留既有缓存防误关弹窗）、项目集合变更、兜底缺失 `activeProjectId`，另以独立 effect 覆盖断线重连及离线重试耗尽后的首次连上；瞬态失败按指数退避重试（`1s→2s→4s→8s→16s`，上限 5 次），命中 `RpcErrorCode.MethodNotFound`（`-32601`）立即停止重试，乱序响应按递增请求序号丢弃
  - `useFeature(feature)` 按 `rule.viewport` / `rule.pointer` / `rule.requiresRuntime` 按需向 `useSyncExternalStore` 传真实订阅或 `NOOP_SUBSCRIBE`——运行期维度仅对声明 `requiresRuntime` 的特征经 `QueryCache` 按 queryHash 精准过滤订阅并返回原始 `boolean` 快照，非运行期特征及结果未翻转的运行期特征均零无效重渲染；非 React 边界经 `getFeatureEnv(surface, runtimeCapabilities, channel)` + `isFeatureEnabled(feature, env)` 求值；对可选子 API 通道（`updater`/`devTools`/`desktopPrefs`/`mobile`/`auth`/`clearConnection`/`downloadFile`）遵循 `useFeature(...) && Boolean(bridge.xxx)` 双守
  - 架构守卫 `lib/feature-gate.structure.test.ts` 强制两条不变量：① **零死 Feature Flag**（每项 `FeatureName` 必有生产消费点）；② **禁止业务代码直接访问或解构 `bridge.surface`**（仅 6 个门控基建文件在白名单内）
  - `content` 编辑能力在三端均开放（移动端视口下 HTML 文件的 Header 连同 Edit 入口按 `hideHeader` 隐藏，为预览腾空间；server 写 API 本就对所有持 token 客户端开放，UI gate 仅做交互约束不做安全边界）

## 路由模型

- Hash Router（Electron 本地页面刷新不依赖服务端 history fallback），路由表（`router.tsx`）：
  - `/` → App shell（`errorElement` 为 `GlobalErrorBoundary`，展示可折叠错误详情并以 `history.replaceState` + `location.reload` 恢复），index → OnboardingPage（同步加载）；`*` catch-all 重定向回 `/`（容忍外部容器附加的未知 hash 如 `#wechat_redirect`）
  - `project/:projectId` → `ProjectScope`（layout route，经 `<Outlet />` 渲染子页面；路由与重型弹窗懒加载统一经 `lib/lazy-with-retry.ts` 做单次重试与冷却保护刷新）
    - index → 项目首页；`chat/:sessionId` → ChatPage；`content` → ContentBrowserPage；`browser` → BrowserPage
- Settings 不是路由——是 App shell 级全局 modal（app-ui-store 控制开关与 tab 定位）；全局搜索（`features/global-search/`）同为 app-ui-store 控制的浮层 modal，但渲染挂 ProjectScope（项目级能力，Cmd/Ctrl+P 与 project panel 空白处右键唤出）
- chat 路由 `?messageId=<seq>` 为消息定位参数：ChatPage 解析后交 `useLocateMessage` 自动加载历史至目标 seq 并滚动高亮，完成后 replace 清参；nav 栈与 lastRoute 记录统一经 `lib/route-params.ts` 剥离该参数，避免 back 循环
- **remount 下放 page 级**：ProjectScope 作为 layout 不因项目/路由切换重挂；需要重建的视图由各 page 自持 key——`<Chat key={sessionId}>`、ContentBrowser 按 path、WelcomePage 按 projectId
- `pages/` 是薄 route adapter：参数解析与缺参重定向，不承载业务逻辑
- **内容区标签页**（`features/tabs/`，全局设置 `tabsEnabled` 开关，默认开）：tab 由路由派生——`TabRouteBridge` 把当前 chat / content / browser 路由 upsert 进 feature-local store（`features/tabs/store.ts`，外部只经 `useCloseActiveTab` / `useCloseDeletedFileTabs` / `useTabsEnabled` 访问），打开入口只管 `navigate`；非活跃 tab 不渲染，点击即导航到其 URL
  - 首页为虚拟首 tab（不入存储、不可关闭）；活跃 tab 不存储，由当前路由计算
  - 关闭活跃 tab = `navigate(邻居, { replace, state: { closeTab, closedUrl } })`，导航实际发生后 bridge 才移除 tab 并清出 nav 栈，被离开守卫拦截时 tab 不丢；bridge 处理后以 replace 清空 state
  - 浏览器页内导航带 `replaceTab` 原位替换；浮窗 session、被 BrowserPage 拒绝的 url 不建 tab
  - 失效清理：会话缺失 / 所属 agent 已删 → chat tab 自动移除；文件树删除 → `useCloseDeletedFileTabs` 按路径段匹配移除并跳邻居
  - 右键菜单「关闭其他标签页」（`TabContextMenu`，含首页）：保留目标 = 被右键的标签（首页菜单则保留目标为首页、关闭全部内容标签）；非活跃标签直接从 store 删除（按 store 全量，含 browser feature 隐藏标签），活跃标签属「其他」时经 `navigate(keepUrl, { state: { closeTab } })` 走离开守卫（取消不静默丢编辑、已关的非活跃标签不回滚）；完成后导航到保留目标（当前视图为浮窗 session 等非内容标签视图时不强制导航），被关标签的 URL 经 `sameNavUrl` 规范化匹配清出 nav 栈
  - 文件 tab 名为去扩展名的文件名（`lib/file-name.ts`，与 chat 快捷链接按钮同规则），`title` 为全路径
  - 移动端 + 标签页开启 + HTML 文件：ContentBrowser 隐藏 header，纵向空间留给预览，切换 / 关闭由 tab 承担
- **内容区分窗**（`features/split-pane/`，由 `content-split-pane` 门控：全端宽屏 `viewport: "wide"` 开放，窄屏不渲染）：`ProjectScope` 的 `<main>` 内容由 `SplitLayout` 包裹——左栏 `data-split-main`（TabBar + `<Outlet/>`）恒定存在，开关分窗只增减其后的分隔条与右栏，避免左侧页面重挂载；右栏与路由解耦，显示一个 target
  - target 复用内容区 tab 词汇 `TabTarget`（`lib/tab-target.ts`，同一套 key / 归一化 / 校验）；当前只支持 `file`（`ReadOnlyContentBrowser`：无返回 / 编辑，md 内链替换右栏文件，原分窗按钮位置为「回到主窗口」），可支持的 kind 集中在 `features/split-pane/target.ts`，`SplitPaneView` 按 kind 分发渲染
  - 状态：feature-local store（每项目 `{ target, ratio }`），外部只经 `useOpenSplit` / `useCloseSplit` / `useSplitTarget` / `useCloseDeletedSplit` / `useSplitPaneAvailable` 访问（`useReturnSplit` 仅为右栏视图内部使用）
  - 「移动」语义：分窗的 target 正是左侧当前路由 target（按 `tabKey` 比较）时，走关闭当前 tab 的导航并附 `state.openSplit`，导航实际到达后由 `SplitRouteBridge` 提交，离开守卫取消时分窗不打开
  - 「回到主窗口」：右栏 header 结束分窗并在左栏打开该文件；左栏正是该文件时直接结束，否则导航附 `state.closeSplit`、由 `SplitRouteBridge` 到达后提交，离开守卫取消时分窗保留
  - 失效：文件树删除按路径段匹配结束分窗；读取返回 `file_not_found` 错误码（仅文件不存在，不含项目级 404）时自动结束，其他错误保留
  - 分隔条 pointer capture 拖拽 / 方向键 / 双击复位，渲染时按左右最小宽度 clamp
- **Cmd+F 作用域**：`ContentView` 的查找快捷键只由最近交互（pointerdown / focusin）的 content 容器（`FindScopeRoot`：主内容区、分窗、浮窗）响应；焦点在所有容器之外时不响应
- **离开守卫**：ContentBrowser 有未保存编辑时经 `useBlocker` 拦截任意 pathname / search 变化并复用放弃确认框；非 POP 导航带 `state.skipLeaveGuard` 可放行（项目关闭、删除当前文件）
- **lastRoute**：项目内子页面路由持久化在 localStorage（`spherse:last-route:<projectId>`）
  - 启动仅 hash 为 `/` 时恢复（deep-link 优先）；项目切换/关闭后恢复下一项目的 lastRoute；closeProject 时清理

## 状态分层

| 层 | 内容 | 持久化 |
|---|---|---|
| app-store | connection、打开项目集合、activeProjectId | 项目集合与 lastActive 经 bridge.project 子 API（desktop 落 electron settings，web 走 HTTP + localStorage）；lastRoute 在 localStorage |
| settings-store | locale 与 tabsEnabled（bridge.prefs）/ theme / debugTools / closeToTray（bridge.desktopPrefs，仅 desktop；`loaded` 标记区分未加载与默认值） | desktop 落 electron-store hostPrefs，web 落 localStorage `spherse:prefs`（locale 与 tabsEnabled） |
| TanStack Query | agents / sessions / content / directories / fileTree / skills / marketplace-skills / marketplace-projects（全局 key，不随项目关闭清理）/ marketplace-prompts（全局 key，随 app 语言分桶）/ connection-capabilities（全局 key `["connection", "capabilities"]`，`gcTime: Infinity`，随连接变更清理、不随单项目关闭清理）/ triggers / welcome-page / custom-side-panel / theme-settings | 内存 cache，项目级随项目关闭清除 |
| project-data-store | 只保存 initialMessage 一个运行时投影 | 内存 |
| preview-ticket-store | 按 projectId 缓存 Scoped Preview Ticket 与 `readyEpoch`（静默续签不递增、首签/重连/过期替换递增，避免已打开 iframe 与主题闪烁） | 内存（关项目即清） |
| feature stores | 折叠、浮窗、内容区 tab 列表、分窗、trigger 运行态、chat 会话运行时（连接/entries/分页） | 见下 |

- side panel 偏好在 `side-panel-store`（localStorage `spherse:side-panel:pinned`），不在 app-store；自定义侧边面板激活态在 `custom-side-panel-store`（localStorage `spherse:custom-side-panel:active-by-project`，per-project，缺省显示、仅存显式关闭）
- feature store 持久化分布：
  - localStorage：floating-chat（`spherse:floating-chat:<projectId>`）、floating-content-browser、browser、tabs（`spherse:tabs`）与 split-pane（`spherse:content-split`）（后四者均为全局单 key；tabs / split-pane 按 projectId 分组，加载时逐项校验）
  - 纯内存（关项目即清）：agent-session-list 折叠、agent-trigger 运行态
- **query key 一律 `["projects", projectId, ...]`**（`queries/keys.ts` factory）；文件内容 query 定义在 `features/content-browser/hooks/useContentFile.ts`——域 key 统一，定义位置按消费方就近
- **项目关闭清缓存**：`clearProjectQueries` 三步——generation++ → cancelQueries → removeQueries；generation 递增使迟到异步结果拒绝写入已清缓存
- 总线层 `bus-store`：经共享 RPC client（`lib/rpc/shared.ts`，`/ws/rpc`；动态 token getter + 按 `baseUrl` 显式 dispose / token 变更或 `waiting-backoff`/`failed` 自动重连，local runtime 条目跳过释放）订阅 `bus:{projectId}:{channel}` scope（trigger / agent / session / fs-watch / debug；debug 固定为 `bus:__global__:debug`），按 `(projectId, channel)` 派发给 handler；用户事件触发经 RPC `bus.emitTriggerEvent`；`init(bridge)` 经绑定串行链与代次守卫防止并发/teardown 竞态，status 覆及 `idle`/`connecting`/`open`/`closed`/`failed`/`fatal`。browser 本地版不提供 `debug` 通道——订阅得 -32000，`bus-store` 对订阅失败一律吞掉（`.catch(() => {})`）；`fs-watch` 通道在 desktop 与 browser 两端均可用

## 失效桥（bus → query invalidation）

| 桥 | bus 通道 | 动作 |
|---|---|---|
| ContentQueryBridge | fs-watch | content 按 changedPath 精准失效；directories / fileTree 全量失效；300ms 防抖；重连全量失效 |
| ThemeQueryBridge | fs-watch | theme.css 变更失效 theme-settings |
| WelcomePageQueryBridge | fs-watch | project.yaml 变更失效 welcome-page |
| CustomSidePanelQueryBridge | fs-watch | project.yaml 变更失效 custom-side-panel |
| TriggerEventBridge | trigger | updated / completed / failed 失效 triggers 并增删 running；completed 通知 + 刷新会话历史 |
| useAgentBusRefresh（hook） | agent | agent_updated 刷 agents；created / deleted 加刷 sessions |
| useSessionBusRefresh（hook） | session | session_updated 刷 sessions（跨端同步：另一客户端建/删/改名 session 时失效本地列表缓存） |
| PreviewTicketBridge | bus 重连 + 定时器 | 经 `POST /api/projects/:id/preview-ticket` 签发/半 TTL 静默续签/退避重试/重连补签 Scoped Preview Ticket 写入 `preview-ticket-store` |
| UiSdkBridge（action / event / preview-fetch 桥） | fs-watch | 校验 `SdkIframeRegistry` 后分发 action/preview-fetch，并将 fs-watch 变更 debounce 后定向转发给订阅 iframe（见 [ui-sdk.md](ui-sdk.md)） |

- 项目级桥统一挂 `ProjectRuntimeBridges`（ProjectScope 内的纯挂载 fragment：3 个 FeatureGate manager + 9 个 bridge，其中 `SplitRouteBridge` 与 `TriggerEventBridge` 经 FeatureGate）；带运行态的域（trigger）用专属桥；跨会话 toast（ApprovalNoticeBridge，订阅 chat session store）、自动更新 toast（UpdateNoticeBridge，订阅 host-bridge updater 事件）、云端 OAuth 回调验真提示（AuthNoticeBridge，按 `cloud-auth` 与 `bridge.auth` 双守）与运行期能力同步桥（ConnectionCapabilitiesBridge，拉取 `connection.capabilities` 写入全局 QueryCache）挂 App 级
- **重连补偿**：bus 重连置 `resumedAt`，各桥经 `useReconnectedSync` 批量失效缓存——错过的事件不重放，靠失效重拉对齐
- App 级补偿：重连后 refreshProjects；路由指向已消失项目时重定向

## 项目生命周期

- 项目关闭级联清理单一入口 `closeProjectCascade`（`layouts/project-lifecycle.ts`，调用方 `use-project-actions.ts` 只保留导航/toast）：app-store `closeProject`（host 侧关闭，失败即抛、本地不动）→ chat session store `disconnectProject`（断开该项目全部 chat 连接与 TTL 清理）→ `clearProjectQueries` → 各 feature store `clearProject` → `clearProjectData` → `clearProjectNavHistory` → `clearLastRoute`
- 清理面为显式清单，`project-lifecycle.structure.test.ts` 递归扫描全部定义 `clearProject` action 的 store 强制其出现在 cascade 中——新增 per-project store 必须定义 `clearProject` 并纳入清单；不做注册表/事件总线
- projectId 全链路一致：URL param → ProjectContext（`useProjectCtx`）→ query key → localStorage key 后缀 → bus 订阅 key
- 依赖注入：`ProjectContext` 注入稳定只读的 projectId / projectRoot；`useConnection()` 返回 connection 本体，`useApiClient(projectId)` 从 connection 派生 ApiClient

## feature 组织

- `features/` 按业务域组织，当前 22 个，按组：
  - 工作区：side-panel、project-panel（含底部工具条与项目切换下拉）、custom-side-panel、user-file-panel、skill-panel、agent-session-list、agent-dialog、agent-mcp、agent-trigger
  - 内容与浏览：content-browser、browser、welcome-page、text-selection-session、tabs、split-pane
  - 会话：chat、floating-chat、floating-content-browser
  - 应用级：settings、project-settings、onboarding、debug-tools
- `layouts/`：`ProjectScope`（项目工作区 layout route）+ `ProjectRuntimeBridges`（项目级桥挂载）+ `ConnectionCapabilitiesBridge`（App 级运行期能力拉取桥）+ `project-lifecycle.ts`（项目关闭级联清理）；跨 feature 编排放 layout 或自治 bridge
- `components/` 收 shadcn/ui 与跨 feature 复用组件（含 `SandboxedHtmlFrame` 统一封装 WelcomePage / CustomSidePanel / ContentView 的隔离 iframe 渲染）；两个可复用子系统：
  - `file-tree/`：`FileTree` 支持 rootPath / emptyLabel，user-file-panel 与 skill-panel 共用；目录数据全走 directory query（每个目录节点组件自持 `useProjectDirectory`，`enabled: expanded`），controller 只保存交互状态（expandedPaths / creating / deleteTarget / renaming）
  - `floating-frame/`：拖拽 / resize chrome，`hookPrefix` 生成 `data-*-float-*` 主题钩子，三个浮窗 feature 复用
- side-panel 双形态：宽屏（`useViewport() === "wide"`）pinned 常驻或 hover 展开（clickAway 收起）；窄屏（`viewport === "narrow"`，768px 断点）浮动按钮 + transform 滑出面板 + backdrop，关闭态 `inert` 防焦点泄漏

## 杂项机制

- Composer 草稿按 session 缓存：`spherse:draft:<sessionId>`，300ms 防抖写、卸载 flush、发送成功清除；重新挂载恢复草稿时将光标置于文本末尾，后续 loading / streaming 状态变化不重置用户的光标或选区
- 项目内 back 是内存导航栈（`useProjectNavHistory`），不进 router history；`back()` 只记录 pending 目标，location 实际到达后才出栈（被守卫拦截取消不失步）；关闭 tab / 删除文件时对应 URL 经 `dropFromProjectNavHistory` 清出
