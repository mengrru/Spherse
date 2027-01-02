# Desktop（Electron）层架构

> 覆盖：main 进程启动与退出、关闭至托盘、IPC 面、settings 分区与模型传播、mobile access、App 更新、debug 工具与 browser 本地版组合根。
> server 生命周期见 [server.md](server.md)；HostBridge 与 renderer 消费见 [frontend.md](frontend.md)。
> 打包与发版流水线见 `.github/workflows/build-and-release.yml` 与 `packages/desktop/electron-builder.yml`。

## 进程结构与启动

- 入口 `electron/bootstrap.ts`：dev（`!app.isPackaged` 且非 test）将 userData 重定向至 `Spherse-Dev/`，与 prod 存储隔离
  - E2E 经 `--user-data-dir` + `NODE_ENV=test` 跳过重定向；随后按 userData 调 `requestSingleInstanceLock()`，未获锁即 `app.exit(0)`，主实例 `second-instance` 唤回主窗口
- `app.whenReady` 顺序：`fixPath` → `migrateLegacySettings()` → `ensureServer()` → 创建窗口/菜单与托盘拦截 → 注册 IPC → `syncTray()` → quick 模式启动 tunnel
  - 自动更新首查以 `setTimeout` 5s 独立调度，与 tunnel 无先后依赖；`fixPath` 仅 packaged + darwin/linux 从登录 shell 合并 `$PATH`
- **BrowserWindow 与导航守卫**（见 [ADR-0023](../../dev/decisions/0023-html-iframe-sandbox-isolation.md)）：1200×800、`contextIsolation: true`、`nodeIntegration: false`、preload 白名单桥
  - `will-navigate` 仅放行 dev renderer origin 或 prod 精确 `renderer/index.html`；`will-attach-webview` 一律阻止
  - `setWindowOpenHandler` 一律返回 `deny`，且对合法外部 URL（`http:`/`https:`/`mailto:`/`tel:`）调 `shell.openExternal`
- **优雅退出**：`window-all-closed` / `before-quit` → tunnel stop → `stopServer()` → quit；唯一退出标志在 `electron/lifecycle.ts`（`beginQuit()` / `isQuitting()`）
  - `will-quit` 停更新定时器、`updater.dispose()` 解绑监听并销毁托盘；`stopServer` / `restartServer` 委托 `MultiProjectServer.close()`（注入 10s 阶段超时）
  - 看门狗（`gracefulShutdownWatchdogMs()`）= 隧道 5s + `serverCloseBudgetMs()`（阶段数 × 10s）+ 2s 余量
- `ensureServer()` 内部传 `rpcDebug: !app.isPackaged` 给 `createMultiProjectServer`，仅未打包运行时开放 `/api/rpc-debug`

## 关闭至托盘

由 `electron/tray.ts` 与 `hostPrefs.closeToTray`（缺省 true；dev 运行缺省 false）控制：

- 开关启用时托盘常驻，启动及每次 `save-desktop-prefs`/`save-general-prefs` 后 `syncTray()` 按 locale 重建菜单（「打开 Spherse」「退出」）
  - 左键 `click` 唤回窗口；macOS 右键 `popUpContextMenu`，Windows/Linux 用 `setContextMenu`；图标自 `resources/tray/` 经 `extraResources` 打包
- 主窗口 `close`：`isQuitting()` 放行；已收至托盘后收到 close 走 `app.quit()`；开关启用则隐藏窗口（全屏先退，macOS 同时 `dock.hide()`）；关闭则直接退出
- 唤回（托盘 / macOS `activate` / `second-instance`）：macOS 先 `await app.dock.show()` 再 restore/show/focus；退出中或窗口销毁时 no-op

## IPC 面

`electron/ipc/` 六域全为 `ipcMain.handle`，统一经 `handleMainFrameIpc` 校验主帧身份；事件流仅 updater（6 事件）与 `mobile-access:event`；右键菜单由 main 直接监听 `webContents` `context-menu` 弹出：

| 域 | channel 概要 |
|---|---|
| project | 目录选择、项目打开/关闭/恢复（打开前走 `unsafe-location.ts`）、lastActive、`get-server-port`、`open-project-folder`（仅已开项目根）、`open-file`（已开项目内）、`download-file`（`fs.copyFile` 另存）、`open-external`、save dialog |
| host-prefs | `get/save-general-prefs`（`locale` / `tabsEnabled` / `theme`，同步 `nativeTheme` 与 `syncTray()`）、`get/save-desktop-prefs`（`debugToolsEnabled` / `closeToTray`，同步 `syncTray()`） |
| debug | is-dev、DevTools 开关、electron-store 查看、reload renderer、reset app data（同时删除 `model-settings.json`） |
| skill | zip 文件选择（本地安装用） |
| updater | check / download / install / cancel / get-state / get-version |
| mobile | get-state / enable / disable / regenerate-token / restart-tunnel / set-mode / set-public-domain |

- preload 经 `contextBridge` 暴露 `window.electronAPI`，由 `createElectronHostBridge()` 包装为 `HostBridge`；mobile 变更经 `mutationChain` 串行化
  - 跨进程 IPC payload 类型统一在 `@spherse/contracts`（`host.ts`），ESLint 禁 `electron/` 反向 import `@spherse/app`
- `unsafe-location.ts` 与 `open-file-path.ts` 统一使用 `@spherse/core/node` 的 OS 语义 `isPathInside`（支持注入 `OsPathImpl` 测试）

## settings 分区与模型传播

分区持久化决策见 [ADR-0015](../../dev/decisions/0015-settings-partitioned-persistence.md)，desktop `settings.json` 仅存 host 侧分区：

- **模型配置归 server**：`text`/`image` + `customProviders` 存于 `model-settings.json`（由 `getModelSettingsPath()` 传给 server），desktop 不读写；API key write-only（见 [server.md](server.md)）
- **`hostPrefs`**（顶层 key）：共享 `GeneralPrefs`（`locale`、`tabsEnabled` 缺省 true、`theme` 缺省 `"system"`）+ 桌面专属 `DesktopPrefs`（`debugToolsEnabled`、`closeToTray`）；main 进程全部 `getLocale()` 读此分区
- **`mobileAccess` 与 `serverToken`**（顶层 key）：`getServerToken()` 按 `serverToken` → `mobileAccess.token` → 新建持久化读取，为 server 鉴权唯一来源
- **legacy 迁移**（`migrate-legacy-settings.ts`，async，在 `ensureServer()` 前 `await`）：幂等拆分旧顶层 `settings` 至 `model-settings.json`/`hostPrefs`/`mobileAccess`；失败保留旧 key 供下次重试
- **模型/采样传播**（全在 server 侧执行）：
  - PUT 链：始终向已打开项目下发 `defaultModel || undefined`、`sampling`、`thinkingLevel` 并记为新开项目默认值（清空 `defaultModel` 清除项目级默认，仅已存活会话无可解析模型时暂留旧 `agent.state.model`）
  - 热替换：`setDefaultModel` 仅在解析变化时改 `agent.state.model`（profile 指定优先，过期回退全局）；`setThinkingLevel` 经 pi-ai `clampThinkingLevel` 就近取档（下一轮生效）
  - `setSampling` 重赋 `streamFn`：`temperature` 走 typed 字段，`topP` 按 `model.api` 经 `onPayload` 注入（openai/anthropic 根级 `top_p`，google `config.topP`）
  - 模型解析延迟至 send 路径：`ensureModel` 抛 `ModelNotConfiguredError` → `MODEL_NOT_CONFIGURED` 事件（不关连接）
- **provider catalog**：进程唯一 `models` 服务由 `createAgentHost()` 创建，内置文本 17 家、图片 5 家（`openrouter` / `zhipu` / `openai` / `google` / `seedream`）
- **外观模式**：`GeneralPrefs.theme` 在 desktop 驱动 `nativeTheme.themeSource`，在 web / browser 落 `localStorage` 并由 renderer 同步 `data-theme`（见 [theming.md](theming.md)）

## mobile access / tunnel

- 两模式：`quick`（Cloudflare Quick Tunnel）/ `manual`（自建公网域名，不启隧道）
- `CloudflareTunnelProvider`：`cloudflared tunnel --no-autoupdate --url ...`，正则抓 `*.trycloudflare.com`（30s 超时）；stop 为 SIGTERM → 3s → SIGKILL；`TunnelManager` 防重入
- 二进制查找三级：`resources/cloudflared/<platform-arch>/` → 常见安装路径 → PATH（安装包不内置 `cloudflared`，缺失提示安装）
- token 为 `randomBytes(32)` hex（即 `serverToken`），仅 regenerate 轮换并 `restartServer()`；`syncAllowedHosts()` 在启动与每次状态变更时重放动态 host
- MobileAccessPanel 生成 deeplink 与二维码：dev 模式指向 `https://web-dev.spherse.app/#/?...`，打包构建指向 `https://web.spherse.app/#/?...`

## App 更新机制

- **OSS 统一清单**（mac/win/linux 同路径）：10s `AbortController` 超时拉取 `latest.json`，`downloadUrl` 须过 `https:` + 无凭据 + `OSS_BUCKET_BASE_URL` origin + `/spherse/` 路径白名单校验（fail-closed）
  - 手动检查发现新版后以 3s 超时拉取同源 `changelog.json` 解析 `releaseNotes`（失败/无匹配隐藏日志区；静默/无新版不拉；过期结果不覆盖新检查）
- **平台动作**：macOS/Linux 引导 `openExternal` 下载安装包；Windows `inAppUpdate: true` 支持应用内后台下载与 `quitAndInstall(true, true)` 静默安装重启
- **Windows feed 下载链**：`downloadUpdate` 裸拉最新 manifest → 从 URL dirname 派生 generic feed（`releases/{ver}/`，arm64 用 `channel = "latest-arm64"`）→ 核对 feed 版本 === manifest 版本 → 下载
  - electron-updater 的 `update-available`/`not-available` 不转发，仅转发 progress/downloaded/error（附 `phase`）
  - 取消下载中止在途请求与 `CancellationToken`、屏蔽迟到事件、回 `available` 并广播 `update-cancelled`；下载中/已下载抑制重复触发与静默提示
- **安装快路径**：`before-quit-for-update`（挂在 Electron 内置 `autoUpdater`）→ 1s 内停隧道、跳过 server 优雅关闭（依赖 JSONL 崩溃安全）、毁托盘并 `app.exit(0)`，避免被 NSIS 截断
- **自动检测与状态机**：关闭 `autoDownload` / `autoInstallOnAppQuit`；启动 5s 首查，之后每小时 tick 且距上次 ≥24h、空闲 <5min 静默检测（不改主进程交互态）；`createUpdater().dispose()` 退出清理
  - IPC 以 6 事件为真相源；`useUpdateChecker` 状态机按 `phase` 区分错误、忽略 silent 事件、重载仅保留 `available`/`downloading`/`downloaded`
  - `UpdateNoticeBridge` 消费 silent 事件弹 toast（至多每天一条），下载完成弹「安装并重启」
- **发版 CI**（git tag 触发，mac arm64/x64、win x64/arm64、linux x64 并行 `--publish never`）：
  - 统一 `executableName: Spherse`；win job 上传本 arch `latest.yml`（arm64 为 `latest-arm64.yml`）与 blockmap
  - `publish-oss` 按序上传：① 安装包与 blockmap（`releases/{ver}/`）→ ② `latest*.yml` → ③ `latest.json`（闸门最后翻），随后 `publish-changelog` 重建 `changelog.json`
  - 末尾 `deploy-web` 同时触发 `deploy-web-prod.yml`（Cloudflare Pages `web.spherse.app`）与 `deploy-browser-prod.yml`（Cloudflare Pages + HTML Sandbox）
  - 官网介绍页独立经 `.github/workflows/deploy-landing.yml` 发布至 Cloudflare Pages（`about.spherse.app`）

## debug 工具

- 门控 `isDev || debugToolsEnabled`（项目侧栏底部 / onboarding 右上角）；菜单含 DevTools / Reload / App Data / Streaming Log / Turn Context / Reset
- Streaming Log 订阅 bus `debug` 通道（1000 行环形缓冲）；Turn Context 展示完整事件日志并导出经 `convertToLlm` + `previewTransforms` 投影后的真实 LLM 请求上下文

## browser 本地版组合根

browser 壳无 server 进程：先经 Web Locks 单实例门禁（`client/instance-lock.ts`，dev/prod 分别部署于 `dev.spherse.app/` 与 `spherse.app/` 独立 Origin，子路径部署仍经 `storageKeyScope()` 隔离，400ms 宽限 + `BroadcastChannel` 接管），获锁后在 DedicatedWorker（`packages/browser/src/worker/`）运行完整 runtime，解锁 OPFS `createSyncAccessHandle()` 原地追加。

- **入口与启动**（`worker/index.ts` + `worker/bootstrap.ts` + `worker/protocol.ts` + `worker/worker-lock.ts`）：统一 `{ ch: "ctrl" | "rpc" | "bin" }` 通道信封，顶层同步监听 `ctrl/shutdown` 与 `ctrl/ping`
  - `vite.config.ts` 将非入口共享依赖拆入 `worker-shared-*.js` 避免动态 chunk 反向 import 入口触发 WebKit 重评估，且 `bootstrap.ts` 以 `globalThis[Symbol.for(...)]` 守卫单次启动
  - 访问 OPFS 前先获 Worker 级独占锁（`spherse:worker-runtime${scope}`）：正常等待 5s，超时后以 `steal: true` 接管僵尸锁；被抢占旧 Worker 经 `onStolen` 优雅退出并 `self.close()`
  - 顺序：`createAgentHost()` → 读 OPFS `${storageScope()}spherse-model-settings.json` 并 `applyModelSettings` → 配置 `VITE_CLOUD_API_BASE_URL` 时 `configureCloudProvider`
  - 随后依次：`ChatSessionHub` → `createRunConfigFanout` → `BrowserProjectRegistry` → `fanout.onRunConfigChange`
  - 宿主级 RPC：`attachAppRpc` 挂载 5 个基座宿主组 + `rpc-browser-projects`（配置云同步时追加 `rpc-sync-app`）→ `assertDisjointMethodNames` → `await registry.load()`
  - 每连接一个 `RpcConnectionHandler`，共享单 `RpcDispatcher`；JSONL store 按需异步读取
- **优雅关停、接管与后台恢复**：主线程拆分为 6 态 FSM `worker-lifecycle.ts`（单一 `stop()`）、`worker-binary-channel.ts` 与薄 `runtime-transport.ts`；接管发 `ctrl/shutdown` 并切 `<SingleInstanceGate mode="taken-over" />`
  - Worker 执行 `BrowserRpcApp.dispose()`（关连接 → `registry.closeAll()` 刷盘 `meta.json` 不改注册表 → `flushOpfsJsonWrites()` → `host.dispose()`）并释放 Worker 级 Web Lock 后回 ack；主线程收 ack 或 3s 超时后终止 Worker 并释锁
  - 唯一 `lifecycle-coordinator.ts` 编排主线程生命周期：`pagehide` 停预览桥、`suspend()` 并释锁；OAuth 前停桥并 `gracefulStop()`（≤1s）；前台恢复按序重获锁、`probe()`、同步 `cloud-auth`、触发 `sync.onForegroundResume` 并查 SW 更新
- **项目生命周期**（`BrowserProjectRegistry`）：
  - `doOpen`：`openProject`（`OpfsFsPort` 经 `createStoragePlugin` 注入 + JSONL，过滤 `mcp`）→ `attachProjectRpc`（10 基座组 + `rpc-attachments` / `rpc-content-upload`，配置云同步时追加 `rpc-sync-project` 与 `busSyncChannel`）
  - 云空间拉取与同步（`BrowserSyncManager` + `OpfsSyncStateStore`）：`sync.pullCloudSpace` 原子暂存 OPFS 目录并回滚失败，`OpfsSyncStateStore` 以 A/B 双槽持久化基线，删项目同步清理基线
  - 接续：`projectId` 冲突或非法（`!isValidProjectId`）时重生成 → 串行回写注册表；任一步失败先销毁 fiber
  - `remove`：摘 record → 写注册表 → `closeProject(handle, chatHub)`；写失败仍关闭项目并抛错；快路径要求 id 与目录名双匹配
  - 快速开始：`create(name, { template: "quickstart", locale })` 自动递增去重，延迟发布期叠加 `@spherse/presets/quickstart`、写初始 `agentId` 绑定并配 `sidePanel` / `floatingPanels`，失败先关句柄再毁 OPFS 目录
  - 单 OPFS 网关与 ZIP（[ADR-0024](../../dev/decisions/0024-storage-package-opfs-gateway.md)）：导入/导出、沙盒预览与主站 SW 非文档子资源均经 Worker 单一 `OpfsDriver` 通道，主线程与 SW 零 OPFS 调用
  - SW 预览仅放行 `GET`/`HEAD`（其余 405），OPFS Range 单片上限 4 MiB 且 `HEAD` 零字节读取
- **宿主差异**：不提供 `debug` 通道（-32000）；`fs-watch` 复用 `@spherse/rpc/bus` `busFsWatchChannel`
- **独立沙箱预览**（[ADR-0023](../../dev/decisions/0023-html-iframe-sandbox-isolation.md)）：`vite.config.ts` 独立产出 `dist/sandbox/bridge.html` 与 `sandbox-sw.js`
  - `createBrowserPreviewSandbox()` 经 `MessagePort` + `bridgeSecret` 握手（5s 超时降级 Opaque `srcDoc` + `fetch-proxy`）；宿主 `sw/index.ts` 对文档类预览请求一律回 403
- **SW 入口导航与 HTML 缓存防线**（`sw/index.ts` + `sw/navigation.ts`）：仅拦截 `base` 与 `${base}index.html` 的同源 `GET` 导航，强制 `cache: "no-store"` 网络优先并脱敏重包（消 `redirected` 与编码头）
  - 仅 200 非空 HTML 写入 `spherse-nav-v1:${base}` 作断网/5xx/读体异常兜底，激活清理同 base 旧版
  - `main.tsx` 注册 `updateViaCache: "none"` 并前台 `update()`；Dev / Prod Cloudflare Pages `_headers` 对 HTML 均用 `no-cache, must-revalidate`（去 `no-store` 以便 WebKit 覆写旧槽）
