# Design: Feature Gate、Surface 术语统一与响应式基建收口

- 日期：2026-12-06
- 状态：implemented（已完成实现、code review 修复、doc-sync 与全量验证）
- 分支：`feat/feature-gate-surface-c4a9`（基于 `origin/dev` `f1e9d06e`）
- 关联：
  - [ADR-0006](../../decisions/0006-host-bridge-shells.md)（三壳共享 renderer，HostBridge 抽象）
  - [2026-08-28-web-disabled-features](../../investigation/2026-08-28-web-disabled-features/investigation.md)（历史 web 禁用项调研）
  - [2026-12-06-chat-ui-polish](../../features/2026-12-06-chat-ui-polish/design.md)（Chat `@container/chat` 与同步 `useIsCoarsePointer`）
  - [2026-12-06-unified-fs-watch-events](../../features/2026-12-06-unified-fs-watch-events/design.md)（Node/Browser 统一 `fs-watch`）

## 1. 背景与目标

### 1.1 问题现状（基于 `origin/dev` `f1e9d06e`）

项目已演进为三个前端壳形态（`desktop` / `web` / `browser`），每个形态同时覆盖宽屏与窄屏、鼠标与触屏。rebase 至最新 `origin/dev` 后，近期合入的 `#198`（`fs-watch` 跨 Node/Browser 统一）与 `#199`（Chat 内部 `@container/chat` 560px 容器适配与同步 `useIsCoarsePointer`）已消除了部分历史缺口，但应用级门控与跨端基础设施仍存在 6 类结构性问题：

1. **四个正交维度混杂，surface 与屏幕宽度/输入方式耦合**：
   - `feature-registry.ts` 仅建了一张静态 `FeatureName × HostKind` 布尔表；
   - `web` 被隐含等同于「手机窄屏」，`floating-chat`、`floating-content-browser`、`content-split-pane`、`text-selection-session` 全部按 `HostKind` 对 `web` 硬禁；
   - `browser` 被归入 `DESKTOP_LIKE`，窄屏打开 `browser` 或桌面窗口缩窄时，浮窗与划词（仅 `mouseup`）不会收起或降级；
   - `TabBar` 用 `!isMobile`（视口宽度）而非指针类型禁拖拽。
2. **门控机制分散在 6 处，缺乏单一真相源**：
   - `feature-registry.ts`（13 项）、`HostCapabilities`（4 字段，其中 `content.editable` 三端全 `true` 已退化为常量，其余 3 项皆为 electron 独占布尔开关）、`HostBridge` 可选子 API 判空、`bridge.kind === ...` 散落硬判断（约 9 处）、`useIsMobile`/`useIsCoarsePointer`、未接前端的 `connection.capabilities`。
3. **术语不统一**：
   - 代码内 `HostKind = "electron" | "web" | "browser"` 混用了实现技术名（`electron`）与产品形态名（`web`/`browser`），而 package 名（`@spherse/desktop`）、官方文档（`architecture/desktop.md`）与 `desktopPrefs` 均称 `desktop`。
4. **「同功能不同实现」污染业务组件**：
   - 创建/打开项目在 `OnboardingPage` 与 `use-project-actions` 两处手写 `if (bridge.kind === "browser")`；启动空态与错误恢复在 `App.tsx` 硬判 `bridge.kind`；关于页在 `UpdateChecker.tsx` 混判 `bridge.updater` 与 `bridge.kind`。
5. **`browser`（及 `web`）存在多处「UI 未门控、底层未实现」的静默缺口**：
   - `browser`：`skill-marketplace`（列表可看，安装调 `skills.installMarketplace` 报 `-32601`）、`prompt-marketplace`（调 `marketplace.prompts` 报 `-32601`）、`file-upload` / `file-download`（SW 仅拦截 `/preview/`）、`close-project`（bridge 空实现）、`agent-dialog` 显示 Node 专属 `run_command`、`agent-mcp` 默认并允许 `stdio` transport；
   - `web`：`close-project` 同样为 bridge 空实现（点关闭仅删内存 map，刷新/重连即恢复）。
6. **`useIsMobile` 语义与首帧闪烁缺陷**：
   - `hooks/use-mobile.ts` 初始值为 `undefined`（首帧恒返 `false` 再于 `useEffect` 翻转），且每处调用独立注册 `matchMedia` 监听；无非 React 同步读入口供 UI SDK / 纯函数使用。

### 1.2 本期目标（Scope 1：纯基建收口 + 准确门控）

1. **统一术语为 `Surface`**：`HostKind` 改名 `Surface = "desktop" | "web" | "browser"`，`HostBridge.kind` 改名 `HostBridge.surface`，与 `packages/{desktop,web,browser}` 三壳严格对齐。
2. **退场 `HostCapabilities`，建立单一声明式 Feature Gate 体系**：`feature-registry.ts` 统一声明全部门控功能，正交支持 `surfaces`、`viewport`、`pointer` 三个现行维度，并预留 `runtimeCapabilities` / `requiresRuntime` 接入点供后续接入 `connection.capabilities`。
3. **空间与输入类功能与 Surface 解耦（方案 A）**：`floating-chat`、`floating-content-browser`、`content-split-pane` 改为「全 surface + `viewport: "wide"`」；`floating-browser` 改为「`desktop` + `viewport: "wide"`」；`text-selection-session` 改为「全 surface + `pointer: "fine"`」；`TabBar` 拖拽改按 `pointer === "fine"`。
4. **同功能不同实现收口到 `HostBridge` 语义策略**：消除业务代码（`App.tsx`、`pages/**`、`layouts/**`、`features/**`、`components/**`）中散落的 `bridge.surface === ...` 判断，以结构测试守卫。
5. **升级响应式/输入原语**：用基于 `useSyncExternalStore` 的共享单例 `useViewport()`（`"wide" | "narrow"`）+ `getViewport()` 取代 `useIsMobile()`；将 `use-coarse-pointer.ts` 升级为 `use-pointer.ts`（`usePointer(): "fine" | "coarse"` + `getPointer()`），零首帧闪烁。
6. **补齐三端门控并登记隐藏缺口**：按已确认策略对 `browser`（及 `web`）干净隐藏缺失实现的功能，并在 `docs/dev/backlog.md` 登记完整待补清单。

### 1.3 非目标（明确不做）

- **不接入 `connection.capabilities` 动态 RPC 查询**：仅预留 `FeatureEnv.runtimeCapabilities` 与 `FeatureRule.requiresRuntime` 接口与求值逻辑，不发额外 RPC。
- **不补齐 `browser` 侧缺失的后端/SW 实现**：如 browser skill zip 安装、`marketplace.prompts` 挂载、SW `/upload` `/download`、`browser.removeProject` 接线均留待后续逐项解决（写入 backlog）。
- **不改 Chat 内部已完成 `@container/chat` 适配的组件**：仅更新 `Chat` 顶层对 `useViewport` 的调用及 `QuickLinkPanel` 接线，`Composer` 仅替换 `useIsCoarsePointer()` 为 `usePointer() === "coarse"`。
- **不修复 `BrowserPage` render 期 `navigate` bug**：该问题已登记在 `docs/dev/backlog.md` 第 38 行（「BrowserPage render 期 navigate 重定向疑似失效」），本轮保持不动。

---

## 2. 核心类型与架构设计

### 2.1 四维环境模型与响应式原语

#### A. `Surface`（`packages/app/src/lib/host-bridge.ts`）

```ts
export type Surface = "desktop" | "web" | "browser";
```

- 仅存在内存 TS 代码中，不落盘、不进 wire 协议，无持久化兼容负担。
- 三壳对应：`packages/desktop` → `"desktop"`、`packages/web` → `"web"`、`packages/browser` → `"browser"`。

#### B. 共享媒体查询 store（`packages/app/src/hooks/media-query-store.ts`，包内私有）

- 提供 `createMediaQueryStore<T>(query: string, mapMatches: (matches: boolean) => T, fallback: T)`，返回 `{ subscribe, getSnapshot }`：
  - 模块级单例 `matchMedia` 监听，配合 `React.useSyncExternalStore(subscribe, getSnapshot, () => fallback)` 消除首帧闪烁、全局至多 1 个 listener（订阅数归零自动解绑）；
  - **测试 mock 隔离不变量**：记录当前绑定的 `boundMatchMedia = window.matchMedia`；每次 `subscribe` / `getSnapshot` 若检测到 `window.matchMedia !== boundMatchMedia`（例如单测中重新 `vi.stubGlobal("matchMedia", ...)` 或 `vi.spyOn`），立即解绑旧 `mql` 并用新 `window.matchMedia(query)` 重建；无 `window` / 无 `matchMedia` 安全返回 `fallback`；
  - 监听绑定与移除均采用可选调用 `mql.addEventListener?.("change", onChange)` / `mql.removeEventListener?.("change", onChange)`，兼容精简测试桩；
  - 快照值恒为原始字符串（`"wide" | "narrow"` 或 `"fine" | "coarse"`），引用绝对稳定。

#### C. `Viewport`（`packages/app/src/hooks/use-viewport.ts`，取代 `hooks/use-mobile.ts`）

```ts
export type Viewport = "wide" | "narrow";
export const VIEWPORT_NARROW_BREAKPOINT = 768;

export function getViewport(): Viewport;
export function subscribeViewport(listener: () => void): () => void;
export function useViewport(): Viewport;
```

- 判定条件：`window.matchMedia("(max-width: 767px)").matches ? "narrow" : "wide"`，回退 `"wide"`。
- 删除旧 `packages/app/src/hooks/use-mobile.ts`，所有消费点（含 `components/ui/sidebar.tsx`）迁移至 `useViewport()`。

#### D. `Pointer`（`packages/app/src/hooks/use-pointer.ts`，取代 `hooks/use-coarse-pointer.ts`）

```ts
export type Pointer = "fine" | "coarse";

export function getPointer(): Pointer;
export function subscribePointer(listener: () => void): () => void;
export function usePointer(): Pointer;
```

- 判定条件：`window.matchMedia("(pointer: coarse)").matches ? "coarse" : "fine"`，回退 `"fine"`。
- 删除旧 `packages/app/src/hooks/use-coarse-pointer.ts`，唯一消费方 `Composer.tsx` 迁移至 `usePointer() === "coarse"`。

### 2.2 统一 Feature Gate 模型（`packages/app/src/lib/feature-registry.ts` & `use-feature.ts`）

```ts
import type { Surface } from "./host-bridge";
import type { Viewport } from "../hooks/use-viewport";
import type { Pointer } from "../hooks/use-pointer";

export interface FeatureEnv {
  surface: Surface;
  viewport: Viewport;
  pointer: Pointer;
  /** 预留：后端动态能力集（如 connection.capabilities 返回的 RPC method 集合）；未提供时不做运行时裁剪。 */
  runtimeCapabilities?: ReadonlySet<string> | null;
}

export interface FeatureRule {
  readonly surfaces: ReadonlySet<Surface>;
  readonly viewport?: Viewport;
  readonly pointer?: Pointer;
  /** 预留：当 env.runtimeCapabilities 非空时，列表内所有能力标识均须存在。 */
  readonly requiresRuntime?: readonly string[];
}
```

求值纯函数（唯一真相源）：

```ts
export function isFeatureEnabled(feature: FeatureName, env: FeatureEnv): boolean {
  const rule = FEATURE_RULES[feature];
  if (!rule.surfaces.has(env.surface)) return false;
  if (rule.viewport !== undefined && env.viewport !== rule.viewport) return false;
  if (rule.pointer !== undefined && env.pointer !== rule.pointer) return false;
  if (env.runtimeCapabilities != null && rule.requiresRuntime) {
    for (const cap of rule.requiresRuntime) {
      if (!env.runtimeCapabilities.has(cap)) return false;
    }
  }
  return true;
}

export function getFeatureEnv(
  surface: Surface,
  runtimeCapabilities?: ReadonlySet<string> | null,
): FeatureEnv {
  return {
    surface,
    viewport: getViewport(),
    pointer: getPointer(),
    ...(runtimeCapabilities !== undefined ? { runtimeCapabilities } : {}),
  };
}
```

React 消费层（`packages/app/src/lib/use-feature.ts`）——**按 rule 按需订阅，避免全树重渲染**：

```ts
const NOOP_SUBSCRIBE = () => () => {};
const DEFAULT_VIEWPORT = (): Viewport => "wide";
const DEFAULT_POINTER = (): Pointer => "fine";

export function useFeature(feature: FeatureName): boolean {
  const { surface } = useHostBridge();
  const rule = FEATURE_RULES[feature];
  const viewport = useSyncExternalStore(
    rule.viewport !== undefined ? subscribeViewport : NOOP_SUBSCRIBE,
    rule.viewport !== undefined ? getViewport : DEFAULT_VIEWPORT,
    DEFAULT_VIEWPORT,
  );
  const pointer = useSyncExternalStore(
    rule.pointer !== undefined ? subscribePointer : NOOP_SUBSCRIBE,
    rule.pointer !== undefined ? getPointer : DEFAULT_POINTER,
    DEFAULT_POINTER,
  );
  return isFeatureEnabled(feature, { surface, viewport, pointer });
}
```

- 严格遵守 Rules of Hooks（固定调用 2 次 `useSyncExternalStore`），同时 24 个纯 surface 特征（如 `App`、`ProjectScope`、`AgentRow`、`ProjectSwitcher`）传入 `NOOP_SUBSCRIBE`，窗口跨 768px 或切换指针时**零多余重渲染**；
- 未来接入 `connection.capabilities`（1.2）时，仅需在 `useFeature` 内读取只读 `RuntimeCapabilitiesContext` 并仅在 `rule.requiresRuntime` 存在时参与求值，所有业务消费方零改动；
- `<FeatureGate feature="..." fallback={...}>` 保持既有薄包装 API，自动获得四维响应能力；
- 非 React 边界（UI SDK `ActionContext`、`openExternalUrl`）直接接收 `FeatureEnv`（在派发/点击回调时通过 `getFeatureEnv(bridge.surface)` 懒取值，不让消费 hook 订阅 resize；单测可直接传入构造好的 `FeatureEnv` 无需 stub 全局 `matchMedia`）。

### 2.3 `HostCapabilities` 退场与 `HostBridge` 策略收敛

#### 退场项
- 删除 `HostCapabilities` 接口与 `HostBridge.capabilities` 字段；
- 删除 `ELECTRON_CAPABILITIES` / `WEB_CAPABILITIES` / `BROWSER_CAPABILITIES` 与 `host-capabilities.structure.test.ts`；
- 原 4 个字段去向：
  - `filePicker` → `FeatureName` `"skill-local-install"`（`desktop` only）
  - `mobileAccess` → `FeatureName` `"mobile-access"`（`desktop` only）
  - `openFileExternal` → `FeatureName` `"open-file-external"`（`desktop` only）
  - `content.editable` → **移除**（三端已全为 `true`，不再保留死常量；`UserFilePanel` 的 `uploadsEnabled` 改由 `useFeature("file-upload")` 独立门控）

#### `HostBridge` 可选子 API 与 Feature Gate 的职责分工

- **`useFeature(...)` 是产品能力是否启用的单一真相源**；
- **`Boolean(bridge.xxx)` 仅作为底层通道存在性的类型收窄与测试夹具守卫**（例如 `createMockHostBridge()` 默认 `surface: "desktop"` 但按需注入可选子 API）。
- 凡同时受 feature 门控且消费可选子 API 的 5 个点（`mobile-access` + `bridge.mobile`、`desktop-prefs` + `bridge.desktopPrefs`、`debug-tools` + `bridge.devTools`、`app-updater` + `bridge.updater`、`remote-connection` + `bridge.clearConnection`/`renderConnectPage`），统一采用 `useFeature("...") && Boolean(bridge.xxx)` 双重守卫，保证生产语义单一、测试夹具安全。

#### `HostBridge` 语义策略收敛（1.3：同功能不同实现）

```ts
export type OpenProjectMode = "directory" | "create-name";

export interface StartupPolicy {
  /** 启动 restore 无项目或失败且当前非 index 路由时，是否回退至 `/`（避免 web/browser 卡死在失效项目路由）。 */
  readonly redirectMissingProjectToIndex?: boolean;
  /** 启动 restore 抛错时的 toast 提示语义。 */
  readonly restoreFailureNotice?: "connect-failed" | "unexpected";
}

export interface ProjectHostApi {
  readonly openMode?: OpenProjectMode;
  // ...其余方法保持不变
}

export interface HostBridge {
  readonly surface: Surface;
  readonly startup?: StartupPolicy;
  // ...其余方法保持不变，移除 capabilities
}
```

三壳声明对照：

| 策略字段 | `desktop` | `web` | `browser` |
|---|---|---|---|
| `surface` | `"desktop"` | `"web"` | `"browser"` |
| `project.openMode` | `"directory"` | `undefined` | `"create-name"` |
| `startup` | `undefined` | `{ redirectMissingProjectToIndex: true, restoreFailureNotice: "connect-failed" }` | `{ redirectMissingProjectToIndex: true, restoreFailureNotice: "unexpected" }` |
| `renderConnectPage` | `undefined` | `() => <MobileConnectPage />` | `undefined` |
| `clearConnection` | `undefined` | 清除 localStorage 连接 | `undefined` |
| `showSaveDialog` / `saveBlob` | `showSaveDialog` + `project.downloadFile` | `saveBlob` | `saveBlob` |
| `desktopPrefs` / `updater` / `devTools` / `mobile` | 提供 | `undefined` | `undefined` |

原 9 处 `bridge.kind` 散落判断的精确收敛去向（所有 Hook 均在组件顶层无条件调用，禁止置入条件/早退分支）：

| 原位置 | 原写法 | 新写法 |
|---|---|---|
| `App.tsx:70,84,91` | `bridge.kind !== "electron"` / `=== "web"` / `=== "browser"` | 读取 `bridge.startup?.redirectMissingProjectToIndex` 与 `bridge.startup?.restoreFailureNotice` |
| `pages/OnboardingPage.tsx:7` | `bridge.kind === "web" && bridge.renderConnectPage` | 顶层 `const remoteConnection = useFeature("remote-connection")`，分支判断 `remoteConnection && bridge.renderConnectPage` |
| `features/onboarding/OnboardingPage.tsx:32` | `if (bridge.kind === "browser")` | `if (bridge.project?.openMode === "create-name")` |
| `features/project-panel/use-project-actions.ts:23` | `if (bridge.kind === "browser")` | `if (bridge.project?.openMode === "create-name")` |
| `features/web-disconnect/index.tsx:28` | `if (bridge.kind !== "web") return null` | 顶层 `const enabled = useFeature("remote-connection")`，分支判断 `if (!enabled || !bridge.clearConnection) return null` |
| `layouts/ProjectScope.tsx:81` | `bridge.kind === "web"` | 顶层 `const remoteConnection = useFeature("remote-connection")`，早退分支内消费 `remoteConnection` |
| `features/settings/UpdateChecker.tsx:36,43,56,61` | `Boolean(bridge.updater)` + `bridge.kind === "browser"` / `"web"` | 顶层分别取 `appUpdaterEnabled = useFeature("app-updater") && Boolean(bridge.updater)`、`pwaCacheUpdateEnabled = useFeature("pwa-cache-update")`、`remoteConnectionEnabled = useFeature("remote-connection")`；`getConnectionInfo` effect 改为 `if (!remoteConnectionEnabled) return;`；远程桌面版本行仅 `remoteConnectionEnabled` 渲染（同步清理无引用的 `settings.browserVersion` 三语 i18n key） |

---

## 3. 完整三端 Feature Matrix（单一真相源）

表面集合常量：
- `DESKTOP_ONLY = new Set<Surface>(["desktop"])`
- `WEB_ONLY = new Set<Surface>(["web"])`
- `LOCAL_HOST = new Set<Surface>(["desktop", "browser"])`（自带本地运行时组合根）
- `SERVER_BACKED = new Set<Surface>(["desktop", "web"])`（后端为 Node Fastify server）
- `ALL_SURFACES = new Set<Surface>(["desktop", "web", "browser"])`

| FeatureName | desktop | web | browser | viewport | pointer | requiresRuntime（预留） | 消费点与语义说明 |
|---|:---:|:---:|:---:|:---:|:---:|---|---|
| `settings` | ✅ | ✅ | ✅ | — | — | — | `App.tsx` SettingsModal、`OnboardingPage` & `ProjectPanelFooter` 设置入口 |
| `agent-dialog` | ✅ | ✅ | ✅ | — | — | — | `AgentSessionList` 新建、`AgentRow` 编辑/删除 |
| `agent-trigger` | ✅ | ✅ | ✅ | — | — | `["triggers.listProject"]` | `AgentRow` 触发器菜单 |
| `agent-mcp` | ✅ | ✅ | ✅ | — | — | — | `AgentRow` MCP 菜单 |
| `agent-mcp-stdio` | ✅ | ✅ | ❌ | — | — | — | `McpDialog` / `McpServerForm`：`browser` 隐藏新建 stdio 且默认 `"http"` |
| `agent-memory` | ✅ | ✅ | ✅ | — | — | `["agents.getMemoryConfig"]` | `AgentRow` 记忆菜单 |
| `agent-tool-run-command` | ✅ | ✅ | ❌ | — | — | — | `ToolPicker` / `AgentDialogForm`：`browser` 隐藏 `run_command` 工具组 |
| `floating-chat` | ✅ | ✅ | ✅ | `wide` | — | — | `ProjectRuntimeBridges`、`SessionRow`、`useFloatingSessionId`、UI SDK `openChat` |
| `floating-content-browser` | ✅ | ✅ | ✅ | `wide` | — | — | `ProjectRuntimeBridges`、`UserFilePanel`、`Chat` QuickLinks、`useFloatedFilePaths`、UI SDK `openFile`/`floatContent` |
| `content-split-pane` | ✅ | ✅ | ✅ | `wide` | — | — | `ProjectRuntimeBridges` `SplitRouteBridge`、`split-pane/hooks` `useSplitPaneAvailable` |
| `text-selection-session` | ✅ | ✅ | ✅ | — | `fine` | — | `ContentBody` 划词发起会话（精细指针可用，触屏关闭） |
| `browser` | ✅ | ❌ | ❌ | — | — | — | `BrowserPage`、`tabs`（`use-visible-tabs` / `use-route-tab`）、`openExternalUrl` 回环链接拦截 |
| `floating-browser` | ✅ | ❌ | ❌ | `wide` | — | — | `ProjectRuntimeBridges` `BrowserManager`、`BrowserPageView` 收起浮窗按钮、`openExternalUrl`（宽屏浮窗，窄屏直跳 `BrowserPage`） |
| `open-project` | ✅ | ❌ | ✅ | — | — | — | `pages/OnboardingPage`、`ProjectSwitcher` 添加项目组 |
| `close-project` | ✅ | ❌ | ❌ | — | — | — | `ProjectSwitcher` 关闭项目菜单项（`web` 与 `browser` 隐藏） |
| `open-project-folder` | ✅ | ❌ | ❌ | — | — | — | `ProjectSwitcher` 打开项目目录 |
| `project-marketplace` | ✅ | ❌ | ❌ | — | — | `["marketplace.projects", "marketplace.installProject"]` | `OnboardingPage`、`ProjectSwitcher` 项目市场入口 |
| `skill-marketplace` | ✅ | ✅ | ❌ | — | — | `["skills.listMarketplace", "skills.installMarketplace"]` | `SkillPanel` 技能市场菜单与 `<MarketplaceDialog />`（`browser` 隐藏） |
| `skill-local-install` | ✅ | ❌ | ❌ | — | — | `["skills.install"]` | `SkillPanel` 本地 Zip 安装（替代 `capabilities.filePicker`） |
| `prompt-marketplace` | ✅ | ✅ | ❌ | — | — | `["marketplace.prompts"]` | `AgentDialogForm` 浏览提示词模板按钮与弹窗（`browser` 隐藏） |
| `file-upload` | ✅ | ✅ | ❌ | — | — | — | `UserFilePanel` `FileTree` 上传入口与拖拽、UI SDK `uploadFile`（`browser` 隐藏/拒绝） |
| `file-download` | ✅ | ✅ | ❌ | — | — | — | `UnsupportedFileCard` 下载按钮（`browser` 隐藏） |
| `open-file-external` | ✅ | ❌ | ❌ | — | — | — | `UnsupportedFileCard` 外部程序打开按钮（替代 `capabilities.openFileExternal`） |
| `mobile-access` | ✅ | ❌ | ❌ | — | — | — | `SettingsTabs` 移动端 tab（替代 `capabilities.mobileAccess`） |
| `desktop-prefs` | ✅ | ❌ | ❌ | — | — | — | `SettingsTabs` 外观/调试工具开关/关闭至托盘（与 `Boolean(bridge.desktopPrefs)` 同守） |
| `debug-tools` | ✅ | ❌ | ❌ | — | — | — | `DebugTools` 挂载守卫（与 `Boolean(bridge.devTools)` 同守，未启用时跳过 `isDev()`） |
| `app-updater` | ✅ | ❌ | ❌ | — | — | — | `UpdateChecker`、`useUpdateChecker` 与 `UpdateNoticeBridge` 自动更新 |
| `pwa-cache-update` | ❌ | ✅ | ❌ | — | — | — | `UpdateChecker` 清除静态缓存并重载按钮 |
| `remote-connection` | ❌ | ✅ | ❌ | — | — | — | `pages/OnboardingPage` 连接页、`WebDisconnectButton`、`ProjectScope` 返回连接页、`UpdateChecker` 远程桌面版本 |

> 共 29 个 `FeatureName`，每项均有明确生产消费点，并由结构测试强制保证「零死 flag」。

---

## 4. 关键交互不变量与边界处理

### 4.1 浮窗在宽 ↔ 窄视口切换时的状态一致性

当浮窗变为 `viewport: "wide"` 响应式门控后，用户可能在宽屏打开了浮窗，再把窗口拉窄（或平板旋转）：

1. **`useFloatingSessionId(projectId)`**（`features/floating-chat/use-floating-session-id.ts`）：
   - 内部检查 `const enabled = useFeature("floating-chat")`，未启用时返回 `null`。
   - 效果：窗口变窄卸载 `FloatingChatManager` 时，
     - `AgentSessionList` 不再阻止点击该 session 导航到主区；
     - `TabRouteBridge` 允许在主区为该 session 打开 tab 且不再自动关闭其 tab；
     - `ApprovalNoticeBridge` 不再静默吞掉该 session 的审批/问答 toast；
     - 窗口拉宽重新挂载 `FloatingChatManager` 后，其既有 `useEffect`（当 `routeSessionId === floatingChat.sessionId` 时跳回项目首页）自动避免主区与浮窗双开同一会话。
2. **`useFloatedFilePaths(projectId)`**（`features/floating-content-browser/use-floated-file-paths.ts`）：
   - 当 `!useFeature("floating-content-browser")` 时返回稳定 `EMPTY_SET`。
3. **UI SDK `useDispatchAction` 与 `ActionContext`**：
   - `ActionContext` 的 `hostKind: HostKind` 升级为 `featureEnv: FeatureEnv`；
   - 在 `ui-sdk/` 提供薄 hook `useDispatchAction()`（内部读 `useHostBridge()`、`useNavigate()`、`useProjectCtx()`、`useApiClient()`，在调用时经 `getFeatureEnv(bridge.surface)` 懒拼装 `ActionContext`，不让调用方组件订阅 resize 或触碰 `bridge.surface`），收敛 `StartSessionPopover`、`AgentSessionList`、`UserFilePanel` 三处手拼 `ctx`；
   - `use-spherse-message-listener.ts` 每次收到 postMessage 时经 `getFeatureEnv(bridge.surface)` 实时构造 `featureEnv`，确保窗口缩放后立刻生效；
   - `openChat` 仅在 `floatingEnabled === true` 时读取 `currentFloating`，避免窄屏时因 store 中留存旧浮窗 id 而跳过主区导航；
   - `openFile({ float: true })`、`floatContent` 在窄屏下自动降级为路由导航至 `/project/:id/content?path=...`。
4. **内建回环浏览器 `openExternalUrl` 与 `BrowserPageView`**（`features/browser/`）：
   - `OpenExternalUrlOptions` 接收 `featureEnv: FeatureEnv` 与**必填** `navigate: NavigateFunction`：
     - `isFeatureEnabled("floating-browser", env)` 为真（`desktop` 宽屏）→ 浮窗打开；
     - 否则若 `isFeatureEnabled("browser", env)` 为真（`desktop` 窄屏）→ `navigate(\`/project/${projectId}/browser?url=${encodeURIComponent(url)}\`)`；
     - 否则（`web` / `browser`）→ `opts.openExternal(url)`。
   - `useOpenExternalLink()` 接入 `useNavigate()` 并在点击回调内懒调 `getFeatureEnv(bridge.surface)`（避免消息气泡订阅 resize）；`ui-sdk/handlers/open-external-link.ts` 传入 `navigate: ctx.navigate` 与 `featureEnv: ctx.featureEnv`；
   - `ProjectRuntimeBridges` 中 `<BrowserManager />` 改用 `<FeatureGate feature="floating-browser">` 包裹；
   - `BrowserToolbarProps.onToggleMode` 改为可选（仅传入时渲染「收起到浮窗」按钮），`BrowserPageView` 仅当 `useFeature("floating-browser")` 为真时传入 `onToggleMode`，彻底杜绝 desktop 窄屏点击收起后浏览器视图凭空消失的问题；
   - 零外部消费方的 `features/browser/use-browsed-urls.ts` 顺手清理导出或同步按 `floating-browser` 门控（核对无测试依赖则移除死导出）。

### 4.2 面板与表单边界细节

1. **`SidePanel`**：`useIsMobile()` → `useViewport() === "narrow"`，行为不变，消除首帧闪烁。
2. **`ContentBrowser`**：`hideHeader = viewport === "narrow" && tabsEnabled && view.isHtml`，行为不变。
3. **`Chat` QuickLinks**：`resolveQuickLinkAction(viewport: Viewport, floatEnabled: boolean)`：`"narrow"` 走下拉 `QuickLinkPanel`，`"wide"` + `floatEnabled` 走浮窗，否则导航。
4. **`TabBar` 拖拽**：`useTabDrag(projectId, pointer === "fine")`——触屏平板（宽屏 + coarse pointer）禁用原生 HTML5 拖拽，桌面鼠标窄屏仍可拖拽。
5. **`OnboardingPage` 卡片网格**：
   - 以 `const showMarket = Boolean(globalClient && marketEnabled)` 决定列数与最大宽：
     - `showMarket === true`：`grid-cols-1 sm:grid-cols-2 max-w-3xl`；
     - `showMarket === false`：`grid-cols-1 max-w-md`。
6. **`AgentDialog` (`ToolPicker` & `AgentDialogForm`)**：
   - `ToolPicker` 当 `!useFeature("agent-tool-run-command")` 时过滤掉含 `"run_command"` 的工具组；
   - `AgentDialogForm` 区分两个派生量，避免编辑含历史 `run_command` 的 agent 时孤立显示 YOLO 或保存时静默清 `yolo: true`：
     - `hasAnyAdvancedTool`（全量 `ADVANCED_TOOL_IDS`）：用于 `toggleGroup` 与 `handleSubmit` 的 `yolo` 保留/复位判断；
     - `hasVisibleAdvancedTool`（排除 `!runCommandEnabled` 时的 `"run_command"`）：控制 YOLO 开关 UI 显隐；
   - `prompt-marketplace` 关闭时，连同外层按钮容器 `<div className="flex flex-wrap ...">` 与 `<PromptTemplatesDialog />` 一并隐藏，不留多余空白节点。
7. **`AgentMcp` (`McpDialog` & `McpServerForm`)**：
   - `McpDialog` 读取 `const stdioEnabled = useFeature("agent-mcp-stdio")`；
   - `emptyMcpDraft(stdioEnabled ? "stdio" : "http")` 保证在 `browser` 新建 MCP server 默认选中 `"http"`；
   - `McpServerForm` 计算 `const visibleOptions = allowStdio || draft.transport === "stdio" ? TRANSPORT_OPTIONS : TRANSPORT_OPTIONS.filter((opt) => opt !== "stdio")`：
     - 新建或编辑 `http` server（`browser` 下 `visibleOptions` 仅 `["http"]`）：隐藏 `"stdio"` 按钮（单选项时仍清晰展示当前 HTTP 或省略无意义切换组）；
     - 编辑已有历史 `stdio` server（`draft.transport === "stdio"`）：保留 `"stdio"` 选中态按钮，避免状态错位或误点后无法切回。
8. **`SkillPanel`**：
   - 技能市场菜单项与 `<MarketplaceDialog />` 均由 `useFeature("skill-marketplace")` 门控；
   - 本地安装菜单项由 `useFeature("skill-local-install")` 门控；
   - 「新建 Skill」三端常开，确保 `...` 下拉菜单永不为空。
9. **`ProjectSwitcher`**：
   - 「关闭项目」由 `useFeature("close-project")` 门控；
   - 项目设置子菜单不再依赖已删除的 `content.editable`，三端均可用（`close-project` / `open-project-folder` 隐藏后仍保留自定义侧栏与项目设置项，无孤立分隔线）。
10. **`UnsupportedFileCard`**：
    - `canDownload = useFeature("file-download") && Boolean(desktopDownload ?? bridge.saveBlob)`；
    - `openExternalEnabled = useFeature("open-file-external")`；
    - 用 `{(canDownload || openExternalEnabled) && (<div className="flex items-center gap-2">...</div>)}` 包裹按钮组，避免 `browser` 端渲染空容器。
11. **`DebugTools` & `UpdateNoticeBridge` / `useUpdateChecker`**：
    - `DebugTools` 顶层读 `const debugToolsFeature = useFeature("debug-tools")`，未启用或 `!bridge.devTools` 时在 `useEffect`（依赖 `[bridge, debugToolsFeature]`）跳过 `isDev()` 并直接返回 `null`；
    - `UpdateNoticeBridge` 与 `useUpdateChecker` 同步以 `useFeature("app-updater") && Boolean(bridge.updater)` 为守卫。
12. **UI SDK `uploadFile` handler**：
    - 入口首行校验 `if (!isFeatureEnabled("file-upload", ctx.featureEnv)) return fail("not_supported");`（在 `browser` 上明确拒绝而非触发必然失败的 HTTP 请求）。

---

## 5. 测试与结构守卫计划

### 5.1 单元测试
1. **`hooks/use-viewport.test.ts` & `hooks/use-pointer.test.ts`**：
   - 首帧同步读取 `matchMedia`（不依赖二次 render）、`change` 事件驱动更新、多组件共享单一 listener 与卸载清理、同测试内替换 `window.matchMedia` 自动重绑、无 `matchMedia` / 无 `addEventListener` 环境安全回退、`getViewport()`/`getPointer()` 非 React 读取。
   - 在 `packages/app/src/test/` 提供 `stubMatchMedia` 测试辅助工具，并把 `features/split-pane/SplitLayout.test.tsx:167`（原改写 `window.innerWidth = 500`）迁移至 `stubMatchMedia`。
2. **`lib/feature-registry.test.ts`**：
   - 覆盖 29 个 `FeatureName` 的完整规则矩阵断言：
     - `surface` 维度（`desktop` / `web` / `browser` 完整对照）；
     - `viewport` 维度（`floating-chat` / `floating-content-browser` / `content-split-pane` / `floating-browser` 在 wide vs narrow 切换）；
     - `pointer` 维度（`text-selection-session` 在 fine vs coarse 切换）；
     - 预留 `runtimeCapabilities` 维度（未传/null 放行、传入缺失方法拒绝、传入齐全放行）；
     - `useFeature` 按需订阅测试（纯 surface 特征在 `matchMedia` 触发 `change` 时不引发重渲染）。
3. **行为回归测试**：
   - `SidePanel.test.tsx`、`Composer.test.tsx`、`TabBar`、`SplitLayout.test.tsx`、`SkillPanel`、`UserFilePanel`、`AgentDialogForm.test.tsx`（含 `browser` 隐藏提示词模板与 `run_command`，以及编辑含 `run_command` + `yolo: true` 的 agent 不显示孤立 YOLO 且保存保留 `yolo: true`）、`McpDialog`（`browser` 新建默认 `http` 隐藏 `stdio` + 编辑历史 `stdio` 保留选中态）、`ProjectSwitcher`（`web`/`browser` 隐藏关闭项目）、`UnsupportedFileCard`（`browser` 隐藏下载且无空按钮容器）、`BrowserPageView`（desktop 窄屏隐藏「收起到浮窗」）、`UpdateChecker`（三端展示差异且 `browser` 不发 `getConnectionInfo`）、`ui-sdk/handlers/*`（`open-file`、`open-chat`、`float-content`、`float-session`、`open-external-link`、`upload-file` 在不同 `featureEnv` 下的行为与降级）。
   - `useFloatingSessionId` 在 narrow viewport 返回 `null`（连带 `ApprovalNoticeBridge`、`TabRouteBridge`、`AgentSessionList` 回归）。

### 5.2 架构结构测试（`lib/feature-gate.structure.test.ts`，替代 `host-capabilities.structure.test.ts`）

扫描范围：递归扫描 `packages/app/src` 下所有 `.ts`/`.tsx` 生产源码，**显式排除 `.test.` 文件与 `src/test/**` 夹具目录**，路径分隔符统一归一化为 `/`（兼容 Windows）。

两条硬不变量：
1. **零死 Feature Flag**：`FEATURE_RULES` 中声明的每一个 `FeatureName`，在生产源码（排除 `lib/feature-registry.ts`、`lib/use-feature.ts`）中必须存在至少一处消费（`useFeature("...")` / `isFeatureEnabled("...")` / `feature="..."`）。
2. **禁止散落 `surface` 访问与硬判断**：生产源码中，除以下极简基建白名单（6 个文件）外，禁止匹配 `/(?:\b\w+|\))\??\.surface\b|\[["']surface["']\]/` 或 `/\{\s*[^}]*\bsurface\b[^}]*\}\s*=/`：
   - `lib/host-bridge.ts`（类型定义）
   - `lib/feature-registry.ts`（规则求值）
   - `lib/use-feature.ts`（React 消费）
   - `ui-sdk/use-spherse-message-listener.ts` + `ui-sdk/use-dispatch-action.ts`（构造 `FeatureEnv`）
   - `features/browser/open-external-url.ts`（点击回调内构造 `FeatureEnv`）

### 5.3 验证链
- `npm run verify`（lint + build + typecheck + 全量单测 + i18n check）
- 按影响面跑受影响的 Electron E2E（实查 `packages/desktop/e2e/`）：
  - `app-launch.spec.ts`、`project-close.spec.ts`、`agent-dialog.spec.ts`、`agent-quick-links.spec.ts`、`content-split-pane.spec.ts`、`content-tabs.spec.ts`、`floating-chat.spec.ts`、`floating-content-browser.spec.ts`、`project-marketplace.spec.ts`、`prompts-marketplace.spec.ts`、`settings.spec.ts`、`text-selection-session.spec.ts`、`ui-sdk-bridge.spec.ts`、`unsupported-file-download.spec.ts`。

---

## 6. 文档同步与 Backlog 登记清单

实施完成 commit 后按 `doc-sync` skill 逐项同步：
1. `docs/official/architecture/frontend.md`：更新 `HostBridge`（去 `HostCapabilities`、引入 `Surface` / `openMode` / `startup`）、统一 `feature-registry` 四维模型与 `useFeature` 按需订阅、响应式原语 `useViewport`/`usePointer`。
2. `docs/official/architecture/index.md`、`docs/official/glossary.md`、`docs/official/project-structure.md`、`packages/app/README.md`：术语统一为 `desktop` / `web` / `browser`（`Surface`），更新目录变更（`use-mobile.ts` → `use-viewport.ts`，`use-coarse-pointer.ts` → `use-pointer.ts`，新增 `media-query-store.ts` 与 `ui-sdk/use-dispatch-action.ts`，`host-capabilities.structure.test.ts` → `feature-gate.structure.test.ts`）。
3. `docs/official/architecture/ui-sdk.md`：更新 `hostKind` → `featureEnv`、`uploadFile` 门控与 `not_supported` 错误码、`float` 降级规则改为 `viewport: "wide"`。
4. `packages/presets/skills/spherse-use-ui-sdk/SKILL.md`：补入 `spherse.uploadFile` 的 `not_supported` 错误码，并执行 `npm run build --workspace=@spherse/presets` 同步生成常量。
5. `docs/official/data-conventions.md`：更新原 `HostCapabilities.openFileExternal` 与「全端提供下载」描述，对齐 `open-file-external` 与 `file-download` 门控现状。
6. `docs/official/architecture/chat.md`：将 `useIsCoarsePointer` 引用更新为 `usePointer`。
7. `docs/dev/decisions/0020-unified-surface-feature-gate.md` 与 `docs/dev/decisions/README.md`：新增薄 ADR 记录 `HostCapabilities` 退场、四维 Feature Gate 收口与 `Surface` 术语统一决策（并标注与 ADR-0006 的演进关系），同步更新索引。
8. `docs/dev/backlog.md`：新增**「Browser 壳已通过 Feature Gate 隐藏的待补功能清单」**（逐项登记，方便后续按项解决）：
   - `skill-marketplace`：在 browser worker 补齐纯浏览器 zip 解压与 OPFS 安装，替代 Node 侧 `skillsInstallGroup`；
   - `prompt-marketplace`：在 browser worker 挂载 `marketplace.prompts`（纯 OSS JSON fetch，无 Node 依赖）；
   - `file-upload` & `file-download`：补齐 browser SW 虚拟路由或改走 RPC/OPFS 通道；
   - `close-project`：在 `BrowserHostBridge` 接入已有 `browser.removeProject`（带本地项目删除确认语义）；
   - `agent-mcp-stdio` & `agent-tool-run-command`：记录为 browser 平台架构边界（本地进程能力为桌面专属，长期关闭或后续视需求补说明）；
   - 同时更新既有 `connection.capabilities` 接入前端条目，指向新预留的 `FeatureEnv.runtimeCapabilities` / `FeatureRule.requiresRuntime` 接入点。

---

## 7. 风险与取舍

1. **三壳 `@spherse/app/host-bridge` 类型变更**：`HostKind` → `Surface`、`kind` → `surface`、删除 `HostCapabilities` 属于跨包内部契约变更，同步更新 `packages/desktop`、`packages/web`、`packages/browser` 及 `packages/app` 测试夹具；通过 `npm run verify` 一次性验证。
2. **宽屏 `web` 开放浮窗与分窗**：按方案 A，`web` 在宽屏 PC 浏览器下现在可使用 `floating-chat`、`floating-content-browser`、`content-split-pane`、`text-selection-session`。这些 feature 均无 Electron IPC 依赖，仅依赖既有 RPC / Query / localStorage。
3. **保留既有 `BrowserPage` render 期 `navigate` 与 `FloatingChatManager` 回跳不带 `replace`**：两者均为基线既有行为，本轮严格恪守 Scope 1 不扩大改动面。

---

## 8. Design review 处理记录

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| I1 | important | Desktop 窄屏下 `BrowserPageView` 的「收起到浮窗」按钮未门控，点击后浏览器视图静默消失 | 采纳：`BrowserToolbarProps.onToggleMode` 改可选，`BrowserPageView` 仅在 `useFeature("floating-browser")` 为真时传入（§4.1） |
| I2 | important | `useFeature` 经 `useFeatureEnv()` 无条件订阅 `viewport`/`pointer`，导致 24 个纯 surface 消费点在跨 768px 时全树重渲染 | 采纳：`useFeature` 按 `rule.viewport`/`rule.pointer` 静态按需传 `subscribe` 或 `NOOP_SUBSCRIBE`，去掉多余 `useFeatureEnv()` React 导出（§2.2） |
| I3 | important | `AgentDialogForm` 在 `browser` 编辑含历史 `run_command` 的 Agent 时，`hasAdvancedTool` 会导致孤立 YOLO 开关或保存时静默清 `yolo: true` | 采纳：拆分 `hasAnyAdvancedTool`（保留/复位 `yolo`）与 `hasVisibleAdvancedTool`（控制 UI 显隐）（§4.2） |
| I4 | important | `McpServerForm` 在 `browser` 编辑历史 `stdio` server 时隐藏 `"stdio"` 按钮导致状态错位且不可逆切换 | 采纳：`visibleOptions` 改为 `allowStdio \|\| draft.transport === "stdio"` 时保留 `"stdio"`（§4.2） |
| I5 | important | `openExternalUrl` 的 `navigate` 设为可选易漏传，且 `useOpenExternalLink` 不得订阅 resize | 采纳：`navigate` 设为必填；`useOpenExternalLink` 接入 `useNavigate` 并在点击回调内懒调 `getFeatureEnv`；`open-external-link.ts` 补传 `ctx.navigate`（§4.1） |
| I6 | important | `media-query-store` 同测试内替换 `window.matchMedia` 需自动重绑；`SplitLayout.test.tsx:167` 依赖 `window.innerWidth` 迁移会失败 | 采纳：记录 `boundMatchMedia` 变更检测重绑 + 可选调用 `addEventListener?.`；补充 `stubMatchMedia` 工具并迁移 `SplitLayout.test.tsx:167`（§2.1、§5.1） |
| I7 | important | `ProjectScope.tsx:81` 早退分支与 `WebDisconnectButton` 写法存在 Rules of Hooks 陷阱 | 采纳：§2.3 明确要求在组件顶层无条件调用 `useFeature` |
| M1 | medium | `feature-gate.structure.test.ts` 漏排 `src/test/**`，且无法拦住解构 `{ surface } = useHostBridge()` 绕过 | 采纳：排除 `src/test/**`、收紧双正则守卫，并直接采纳 `ui-sdk/use-dispatch-action.ts` 收窄白名单至 5 个基建文件（§4.1、§5.2） |
| M2 | medium | 5 个与可选子 API 对应的 feature 在 `createMockHostBridge` 下存在通道空缺风险；`UpdateChecker` 的 `getConnectionInfo` effect 仍判 `!hasUpdater` | 采纳：明确 `useFeature && Boolean(bridge.xxx)` 双守契约；`UpdateChecker` effect 改判 `!remoteConnectionEnabled`；`useUpdateChecker` / `UpdateNoticeBridge` 补 `app-updater` 门控（§2.3、§4.2） |
| M3 | medium | §6 文档同步清单遗漏 `ui-sdk.md`、`spherse-use-ui-sdk/SKILL.md`、`data-conventions.md`、`chat.md`、`decisions/README.md` | 采纳：全部补齐至 §6 |
| M4 | medium | `UnsupportedFileCard` 在 `browser` 隐藏两按钮后留下空容器 | 采纳：仅在 `canDownload \|\| openExternalEnabled` 时渲染按钮容器，并保留 `canDownload` 通道存在性检查（§4.2） |
| m1–m5 | minor | §1.2 与 §2.1 `useIsCoarsePointer` 矛盾、移除死 i18n key `settings.browserVersion`、修正 E2E spec 真实文件名、4 处消费细节（`showMarket`、`AgentDialogForm` 外壳、`DebugTools` effect 依赖、`use-browsed-urls.ts`、`SkillPanel` 条件渲染弹窗） | 采纳：全部同步修订至对应章节 |

---

## 9. Code review 处理记录（commit `55606564` → `219061f6`）

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| I1 | important | `McpServerForm` 在 `browser` 编辑历史 `stdio` server 时误点 HTTP 会导致传输类型切换栏消失、无法切回 | 已修：`McpDialog` 计算 `editingStdio` 并传 `allowStdio={stdioEnabled \|\| editingStdio}`，补充往返切换单测 |
| M1 | medium | `feature-gate.structure.test.ts` 的正则可被 `useHostBridge().surface`、二次解构、下标访问绕过 | 已修：收紧为 `/(?:\b\w+\|\))\??\.surface\b\|\[["']surface["']\]/` 与 `/\{\s*[^}]*\bsurface\b[^}]*\}\s*=/` |
| M2 | medium | `App.tsx` 将恢复失败重定向耦合在 `if (notice)` 块内 | 已修：将 `redirectMissingProjectToIndex` 判断移出 `if (notice)`，保持策略正交 |
| M3 | medium | `useUpdateChecker` 操作回调未统一受 `app-updater` 门控 | 已修：顶层派生 `const updater = appUpdaterEnabled ? bridge.updater : undefined` 并在 effect 与全部回调复用 |
| m1 | minor | `create-session.test.ts:293,304` 遗留旧 `hostKind: "electron"` 与缺失 `featureEnv` | 已修：改为传入合法 `featureEnv` |
| m2 | minor | `ui-sdk/index.ts` 残留零消费 `dispatchAction` 导出、`StartSessionPopoverProps.projectId` 废弃透传 | 已修：移除多余导出与 prop 透传 |
| m3 | minor | `TabBar` 指针切换、`UserFilePanel` 隐藏上传、`useFloatedFilePaths`/`floatContent` 窄屏降级缺独立单测 | 已修：补充对应 4 项行为回归测试 |
