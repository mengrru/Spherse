# Desktop（Electron）层架构

> 覆盖：main 进程结构与启动、关闭至托盘、IPC 面、settings 持久化与模型/采样配置传播、mobile access / tunnel、app 更新与 debug 工具；以及同为本地宿主形态的 browser 本地版组合根（见文末）。
> server 生命周期（ensureServer / registry）见 [server.md](server.md)；HostBridge 抽象与 renderer 消费见 [frontend.md](frontend.md)。
> 打包与 CI 细节见 `.github/workflows/build-and-release.yml` 与 `electron-builder.yml`，本文只述要点。

## 进程结构与启动

- 入口 `electron/bootstrap.ts`：dev（`!app.isPackaged` 且非 test）将 userData 重定向 `Spherse-Dev/`
  - dev 与 prod 的 electron-store / localStorage 完全隔离，可同时运行
  - E2E 由 Playwright 传 `--user-data-dir` + `NODE_ENV=test` 跳过重定向
  - 随后 `requestSingleInstanceLock()`（按 userData 区分，须在重定向之后）：未拿到锁 `app.exit(0)` 且不加载 main；主实例 `second-instance` 唤回主窗口
- `app.whenReady` 顺序：`fixPath` → `migrateLegacySettings()`（幂等拆分旧 settings + 应用 theme）→ `ensureServer()`（恒带 server token）→ 创建窗口与右键菜单、挂关闭至托盘拦截 → 注册全部 IPC → `syncTray()` → quick 模式启动 tunnel；更新检查另以 `setTimeout` 5s 调度，与 tunnel 无先后依赖
- BrowserWindow：1200×800、`contextIsolation: true`、`nodeIntegration: false`、preload 白名单桥；主窗口挂载 `will-navigate`（仅放行 dev renderer origin 或 prod 打包目录内 `file:` URL）、`setWindowOpenHandler`（一律 `deny`）与 `will-attach-webview`（一律阻止）导航守卫（决策见 [ADR-0023](../../dev/decisions/0023-html-iframe-sandbox-isolation.md)）
- `fixPath` 仅 packaged + darwin/linux：spawn 登录 shell 取 `$PATH` 去重合并，保证 GUI 启动拿到 CLI 环境
- 优雅退出：`window-all-closed` / `before-quit` → tunnel stop → `stopServer()` → quit；唯一退出标志在 `electron/lifecycle.ts`（`gracefulShutdown` 首个 await 前 `beginQuit()` 置位，`before-quit` / 窗口 close 拦截读 `isQuitting()`），`will-quit` 停止自动更新定时器、调用 `updater.dispose()` 解绑全局 `autoUpdater` 监听并销毁托盘；`stopServer` / `restartServer` 委托 `MultiProjectServer.close()`（注入 10s 阶段超时与日志回调），不再手工编排 registry/fastify 顺序
  - 关闭看门狗由 server 关闭预算推导（`quit-handlers.ts` 的 `gracefulShutdownWatchdogMs()`）：隧道停止预算 5s + `serverCloseBudgetMs()`（关停阶段数 × 10s）+ 2s 余量，现为 37s
- server 选项：`ensureServer()` 给 `createMultiProjectServer` 传 `rpcDebug: !app.isPackaged`，`/api/rpc-debug` 调试网关只在未打包运行时注册（见 [server.md](server.md)）

## 关闭至托盘

`electron/tray.ts`，由 hostPrefs 的 `closeToTray`（缺省 true；未打包且非 `NODE_ENV=test` 的 dev 运行缺省 false）控制：

- 托盘在开关启用期间常驻，启动与每次 `save-desktop-prefs` / `save-general-prefs` 后 `syncTray()` 创建 / 销毁并按 locale 重建菜单（「打开 Spherse」「退出」）；左键 `click` 唤回窗口；macOS 用 `right-click` → `popUpContextMenu`（避免左键也弹菜单），Windows / Linux 用 `setContextMenu`
- 主窗口 `close`：`isQuitting()` 放行；已收至托盘的窗口再收到 close（安装器 `taskkill` 等非用户操作）→ `app.quit()` 优雅退出；开关启用 → 阻止并隐藏（全屏先退出全屏），macOS 同时 `app.dock.hide()`；开关关闭 → 放行，走 `window-all-closed` 退出（含 macOS）
- 唤回（托盘 / macOS `activate` / `second-instance`）：macOS 先 `await app.dock.show()`，再 restore / show / focus；退出中或窗口已销毁时 no-op
- 图标 `resources/tray/`（macOS `trayTemplate*.png` 模板图，其余 `tray*.png`），打包经 `extraResources` 落 `process.resourcesPath/tray`

## IPC 面

`electron/ipc/` 六域全为 `ipcMain.handle` invoke 模式，全部经 `handleMainFrameIpc`（`ipc/guard.ts`）校验 `event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame`（拒绝任何子 frame 调用）；事件流仅两条（updater 六事件、`mobile-access:event`）；context-menu 不走 IPC，是 main 监听 `webContents` 的 context-menu 事件后在可编辑目标弹 `Menu.popup`：

| 域 | channel 概要 |
|---|---|
| project | 目录选择、项目打开/关闭/恢复（`restore-projects` 重注册已打开项目；打开前经易失区守卫 `unsafe-location.ts`）、lastActive、`get-server-port`、`open-project-folder`（仅允许已打开项目根路径）、`open-file`（校验在已打开项目内）、`download-file`（同校验 + save dialog + 项目内文件流式另存，取消静默返回）、`open-external`（仅 http/https/mailto/tel）、save dialog |
| host-prefs | `get/save-general-prefs`（locale + tabsEnabled）、`get/save-desktop-prefs`（theme/debugToolsEnabled/closeToTray；save 后 `syncTray()`，desktopPrefs 另应用 `nativeTheme`） |
| debug | is-dev、DevTools 开关、electron-store 查看、reload renderer、reset app data（一并删除 model-settings.json） |
| skill | zip 文件选择（本地安装用） |
| updater | check / download / install / cancel / get-state / get-version |
| mobile | mobile-access 的 get-state / enable / disable / regenerate-token / restart-tunnel / set-mode / set-public-domain |

- preload 经 `contextBridge` 暴露 `window.electronAPI`（类型即 `ElectronAPI`），renderer 由 `createElectronHostBridge()` 包装为 HostBridge
- mobile 域变更经 `mutationChain` 串行化防并发
- 易失区守卫（`unsafe-location.ts` 的 `isInsideUnsafeZone`）与 `open-file` 的已打开项目校验（`ipc/open-file-path.ts` 的 `isInsideAnyOpenProject`）都经 `@spherse/core/node` 的 `isPathInside`（OS 语义，按平台选 `path.win32` / `path.posix`，可注入 `OsPathImpl` 测试）判断，不用 POSIX 版

## settings 持久化（应用级数据分区）

settings 按分区拆分持久化（决策见 [ADR-0015](../../dev/decisions/0015-settings-partitioned-persistence.md)），desktop electron-store（userData 下 `settings.json`）只承载 host 侧分区：

- **模型配置归 server**：`models.text/image` + `customProviders` 存 server-owned 的 `model-settings.json`（路径经 `getModelSettingsPath()` 注入 `CreateServerOptions.modelSettingsPath`），desktop 主进程不读不写；API key write-only（GET 只回 `configured` 布尔），传播链见 [server.md](server.md)
- **hostPrefs**（顶层 key）：`locale` + 桌面专属四项 `theme` / `tabsEnabled`（缺省 true）/ `debugToolsEnabled` / `closeToTray`（缺省 true，dev 运行 false）；save 副作用为 `applyThemeSource` + `syncTray()`；main 进程全部 `getLocale()` 消费点（tray / context-menu / project 对话框）读 hostPrefs
- **mobileAccess**（顶层 key）：`getMobileAccess` / `setMobileAccess` 读写，renderer 经 `bridge.mobile` API（不走 prefs 通道）
- **serverToken 是 settingsStore 顶层 key**：`getServerToken()` 迁移链：`serverToken` → 顶层 `mobileAccess.token` → 生成并持久化；它是 server 鉴权唯一凭据来源（见 [server.md](server.md)「鉴权模型」）
- **legacy 迁移**：启动时 `migrate-legacy-settings.ts` 先触发 serverToken 提升，再把旧顶层 `settings` key 拆分到 model-settings.json / hostPrefs / mobileAccess 后删除；目标已存在则跳过（幂等）
  - 迁移脚本是 async 的（`main.ts` 里 `await`，完成后才 `ensureServer()`）：模型配置经 `@spherse/server` 的 `createNodeModelSettingsStore({ filePath }).applyUpdate(...)` 异步落盘
  - 拆分中任一步失败则保留旧 `settings` key（记 error），下次启动重试；theme 照常应用

## 模型与采样配置传播

模型配置传播链全在 server 侧（RPC `settings.updateModels` → 模型配置 store 落盘 → `models.configure` → runConfig fan-out，实现见 [server.md](server.md)「模型配置」）；desktop 只负责把 `modelSettingsPath` 传给 server。运行时行为不变：

- PUT 链：`if (defaultModel)` 才向各项目下发 `defaultModel`；`setSampling()` / `setThinkingLevel()` 无条件（undefined 即「恢复默认」需要传播）→ `createRunConfigFanout` 扇出各项目的 `sessions` 服务，并把本次值记为后续新开项目 `runConfig` 的缺省
- 热替换：`setDefaultModel` 遍历活跃会话，仅在解析结果变化时重赋 `agent.state.model`（下一轮生效）；未配置的 agent 跳过不抛错；profile 显式指定 `model` 者优先，但所选模型已不可解析（过期）时回退全局默认（`model-resolver` 按候选序尝试）
- `setThinkingLevel` 重赋各 agent 的 `state.thinkingLevel`（下一轮生效），profile `thinkingLevel` 覆盖全局值（见 [`../data-conventions.md`](../data-conventions.md)「Agent 定义」）；`off` 即关闭思考，实际档位由 pi-ai 按模型 `clampThinkingLevel` 就近取档（不支持推理的模型忽略）
- `setSampling` 重赋各 agent 的 `streamFn`；注入点 `getChatStreamFn`：
  - `temperature` 走 pi-ai typed 字段直接进 options
  - `topP` 经 `onPayload` 按 `model.api` 分支——openai 系 / anthropic 根级 `top_p`，google 走 `config.topP`，未知 no-op
- 模型解析延迟到 send 路径：无模型时可打开会话存活，`sendMessage` 前 `ensureModel` 抛 `ModelNotConfiguredError`
  - 转为 `MODEL_NOT_CONFIGURED` error 事件，不关连接；空串 model 在 profile 解析层即归一为未配置
- 已知边界：清空 defaultModel 后运行时旧默认保留至重启（`if` 守卫）；fanout 记下的缺省值不再含 `defaultModel`，此后新开的项目没有默认模型
- **provider catalog**：core `models` 服务（内含 `ModelCatalog`）由 server 在 `createMultiProjectServer` 内经 `createAgentHost()` 创建，进程级唯一（desktop 不注入）；文本 17 个内置 provider，图片 4 家（openrouter / zhipu / openai / seedream）

## 外观模式

hostPrefs 的 `theme`（light / dark / system，默认 system）：启动 `migrateLegacySettings()` 与每次 `save-desktop-prefs` 时设 `nativeTheme.themeSource`——renderer 的 `prefers-color-scheme` 媒体查询与 `dark:` 工具类据此跟随应用选择。theme 为 desktop 专属偏好（web 端跟随系统，无手动切换）。

## mobile access / tunnel

- 两模式：`quick`（Cloudflare Quick Tunnel，免域名）/ `manual`（自建公网域名，不做隧道只提供 URL）
- `CloudflareTunnelProvider`：spawn `cloudflared tunnel --no-autoupdate --url ...`，stdout / stderr 正则抓 `*.trycloudflare.com`，30s 启动超时；stop 为 SIGTERM → 3s → SIGKILL；`TunnelManager` 以 promise 防重入
- 二进制解析三级：packaged 先找 `resources/cloudflared/<platform-arch>/`，再各平台常见安装位置，最后 PATH 裸命令（spawn env 附带常见 PATH 目录）——**安装包未内置 cloudflared**，缺失时给安装引导
- token：`randomBytes(32)` hex，即 server 鉴权的 always-on token（存 settingsStore 顶层 `serverToken`）；仅 regenerate 轮换（`setServerToken` → `restartServer` 重建 server 并重放项目与动态 host）；enable / set-mode 不生成或轮换 token
- 动态 host：`syncAllowedHosts()` 按当前 mobileAccess 状态计算期望集（enabled + quick → tunnel publicUrl；manual → publicDomain）重放到 server 实例；每次 `ensureServer()` 后必重放，tunnel `onStateChange` 与 mobile 各 handler 增量同步
- renderer 侧 MobileAccessPanel 提供 deeplink + 二维码（`.../web/#/?base=<url>&token=<t>`）；本地 dev 客户端（electron-vite dev，`import.meta.env.MODE === "development"`）指向 dev 环境 `.../dev/web/#/?...`，打包构建恒指 prod

## App 更新机制

- **检测源统一为 OSS 清单**（mac/win/linux 同路径）：`latest.json` 拉取统一受 10s `AbortController` 超时约束（覆盖响应头与 `res.json()` 响应体，校验根为非 null 对象）并经 `compareVersions` 版本比较；解析出的 `downloadUrl` 在下发给 renderer（`openExternal`）与派生 feed 基址前均须通过 `https:` 协议、无嵌入凭据、严格 `OSS_BUCKET_BASE_URL` origin 及 `/spherse/` 路径白名单（拒绝目录与路径穿越）校验，不合规则在检查/下载阶段 fail-closed 报错。手动检查发现新版后读取同源 `changelog.json`，精确匹配目标版本（trim 与可选 v 前缀归一），将 notes.text 转义为列表并同时写入状态与事件的 releaseNotes；3 秒超时覆盖请求和响应体，失败/无匹配/空日志隐藏日志区，不影响下载。静默与无新版不请求日志；过期手动结果不得覆盖较新的手动检查。更新弹窗的日志链接通过 host bridge 在系统浏览器打开。
- **macOS/Linux 引导浏览器下载**：toast「去更新」/ 弹窗「前往下载」→ `openExternal` 平台安装包直链；**Windows 走应用内更新**：`update-available` 事件与状态携带 `inAppUpdate: true`，toast「后台下载」/ 弹窗「后台下载」→ `downloadUpdate`，下载完成后 toast 与「关于」页提供「安装并重启」→ `quitAndInstall(true, true)`（NSIS 静默覆盖安装 + 自动重启）
- **Windows in-app 下载的 feed 机械层**：`downloadUpdate` 每次裸拉最新 manifest（不发事件、10s 超时，支持取消中止），从 manifest 下载 URL dirname 派生 generic feed 基址（`releases/{ver}/`，经白名单校验且抛错显式走下载阶段错误上报，与 exe 同目录无需改写 yml）→ `setFeedURL({provider:"generic"})` → `checkForUpdates`（校验 feed 版本 === manifest 版本，防半上传）→ `downloadUpdate(CancellationToken)`；arm64 进程设 `channel = "latest-arm64"`（Windows channel 文件名恒 `${channel}.yml`）并复位 `allowDowngrade`；electron-updater 的 `update-available`/`update-not-available`（内部 feed check 产物）不转发——版本发现权归 OSS 检测，仅转发 progress/downloaded/error（error 一律标下载阶段，事件带 `phase`）；取消下载中止在途 manifest 拉取与 `CancellationToken`、屏蔽旧下载迟到事件、回 `available`（保留版本信息）并向 renderer 广播 `update-cancelled`；下载中/已下载时重复触发与 silent 提醒均抑制；错过「下载完成」提示的兜底是「关于」页常驻安装按钮（重启应用后需重新下载，electron-updater 本地缓存命中会快速完成）
- **更新安装退走快路径**：`before-quit-for-update`（electron-updater 对 Electron **内置 autoUpdater 模块** emit，不在 `app` 上）→ 隧道停止收敛 1s 内、跳过 server 优雅关闭（JSONL 原子写入与末尾半行截断恢复崩溃安全）、销毁托盘后 `app.exit(0)`——NSIS `--updated` 安装器约 1-3.3s 即收进程，常规优雅关闭（37s 看门狗）必然被截断
- `autoDownload` / `autoInstallOnAppQuit` 均关闭，全程用户主动；`startAutoUpdateChecks` 调度自动检测（返回停止函数供 `will-quit` 清理）：启动 5s 后首查，之后每小时 tick、距上次 ≥24h 且系统空闲 <5min（用户活动期间）才静默检测；silent 检测不改写主进程交互状态（不污染 settings 挂载恢复），`update-available` 事件携带 `silent` 标志且不被抑制，`update-not-available` / `error` 静默吞掉；dev 模式直接 upToDate、`downloadUpdate` no-op；`createUpdater()` 暴露 `dispose()` 在退出时中止在途请求并移除全部 `autoUpdater` 监听器
- IPC 契约以事件流为唯一真相源：invoke 返回 void / state，`webContents.send` 推 6 个事件（含 `update-cancelled`）
  - renderer `useUpdateChecker` 用 `useReducer` 状态机：idle / checking / upToDate / available / downloading / downloaded / error（`errorPhase` 按 `update-error` 事件的 `phase` 区分检查与下载失败）；挂载恢复只保留 available/downloading/downloaded，终态归位 idle（重开 settings 按钮恢复可点击）；忽略 silent `update-available`（避免与 toast 双弹）；响应 `update-cancelled` 同步回 `available`，取消动作亦保留 `getUpdateState` 幂等兜底
  - 全局 `UpdateNoticeBridge`（App 根挂载）消费 silent `update-available`：Windows toast「后台下载」（点击即后台下载），mac/linux toast「去更新」→ `openExternal` 平台下载链接（缺失回退官网），至多每天一条；`update-downloaded` → toast「安装并重启」；下载阶段错误 → 「下载失败」toast
- CI：git tag 触发，mac（arm64/x64）、win（x64/arm64 交叉）与 linux（x64，AppImage + deb；smoke test 需 xvfb 虚拟显示 + `--no-sandbox`）并行 `--publish never` 构建。三平台可执行文件名统一 `executableName: Spherse`（Linux 默认取 scoped 包名 `@spherse/desktop`，产生 `@` 开头的非法二进制名；顶层配置须与 productName 一致，否则连带改变 mac .app / win exe 名）。`gh release upload`（win job 同传本 arch 的 `latest.yml`——arm64 job 重命名为 `latest-arm64.yml`——与 `.exe.blockmap`，均按 arch 限定防同名互踩）后 `publish-oss` 三段上传 OSS：① 安装包 + blockmap（versioned 路径 `releases/{ver}/`）→ ② `latest.yml` / `latest-arm64.yml`（同目录，供 electron-updater 相对解析；旧 tag 重发布无 yml 资产时跳过）→ ③ 生成 `latest.json`（`win.arm64` / `linux.x64` 为可选键，旧 release 缺失时省略，读取端回退）——版本发现闸门最后翻转；随后 `publish-changelog`（`scripts/build-changelog.mjs`）全量重建 `changelog.json` 上传 OSS（串行在 `publish-oss` 之后，避免与 `latest.json` 版本不一致窗口；landing `/download` 页消费），末尾联动部署 web 版

## debug 工具

- 入口门控 `isDev || debugToolsEnabled`（项目侧栏底部工具条的 Debug Tools 按钮；无项目时在 onboarding 页右上角工具条。生产用户在设置开启）
- 菜单项：DevTools / Reload / App Data（store JSON 弹窗）/ Streaming Log / Turn Context（弹窗查看器）/ Reset
- Streaming Log 经统一 bus 的 `debug` 通道订阅（1000 行环形缓冲，支持暂停/清空/自动滚动）
- Turn Context 弹窗展示完整 session 事件日志（每条标注类型、可展开完整 JSON、一键复制、按类型搜索、可刷新），头部按钮下载**当前 turn 的 context**
- Turn Context 导出的是 **LLM 投影后的真实请求上下文**（`convertToLlm` + `previewTransforms`，即 fold 之后下次会喂给模型的内容），非原始消息 buffer

## browser 本地版组合根

browser 壳没有 server 进程：启动前经 Web Locks 单实例门禁抢占排他锁（`client/instance-lock.ts`，按 `storageKeyScope()` 隔离 `/browser/` 与 `/dev/browser/`，400ms 宽限防 F5 误报，支持 `BroadcastChannel` 主动接管），获锁后 runtime 统一跑在 DedicatedWorker 里（`packages/browser/src/worker/`），解锁 OPFS `createSyncAccessHandle()` 原地 O(1) 追加；方法组、通道组件与模型配置实现和 server 共用同一份 `@spherse/rpc`。

- 入口 `worker/index.ts`：单 tab 独享 DedicatedWorker；模块顶层同步注册 `spherse-worker-shutdown` 控制帧监听（支持启动中途接管优雅收口），启动即 `BrowserRpcApp.create()`（`worker/rpc-app.ts`，每 worker 一个）并接入 `self`
  - 启动顺序：`createAgentHost()` → 模型配置（`await` 读 OPFS `spherse-model-settings.json` → `createModelSettingsStore({ initial, save })` → `applyModelSettings`）→ `ChatSessionHub` → `createRunConfigFanout` → `new BrowserProjectRegistry(...)`（hub 与 fanout 经构造参数传入）→ `fanout.onRunConfigChange(已存设置)`
    - hub 先于 registry 创建：registry 构造后的 `load()` 就会打开项目并挂载 RPC，届时需要 hub
  - 宿主级 RPC：`attachAppRpc(host.ctx, …)`（基座 5 个宿主级组（含 `rpc-marketplace`）+ `rpc-browser-projects`）→ `assertDisjointMethodNames` → `await registry.load()`（此时才打开项目）
  - 每个连接一个 `RpcConnectionHandler`，共享同一个 `RpcDispatcher`（会话与记忆均由 `OpfsFsPort` 承载的 JSONL store 按需惰性异步读取，无需 IDB 预热或 `beforeCall` store 屏障）
  - 优雅关停与接管：其他标签页触发接管时，旧标签页立即置 `RuntimeWorker` 终态栓（禁止卸载期间复活新 Worker）、断开共享 RPC 客户端、切换至暂停页 `<SingleInstanceGate mode="taken-over" />` 并向 Worker 发送 `spherse-worker-shutdown`；Worker 幂等执行 `BrowserRpcApp.dispose()`（关闭连接处理器 → `registry.closeAll()` 逐一 `closeProject` 刷盘待写 `meta.json` 且不改写磁盘 `spherse-registry.json` → `flushOpfsJsonWrites()` → `host.dispose()`）并回发 `spherse-worker-shutdown-ack`，主线程收到 ack（或 3s 超时）后终止 Worker 并释放 Web Lock；`pagehide`（非 bfcache）则直接终止 DedicatedWorker 再释放锁
- 打开项目（`BrowserProjectRegistry.doOpen`）：`openProject`（`OpfsFsPort` + 默认 JSONL store，`runConfig` 取 `fanout.defaults()`，显式过滤掉 `mcp` 插件以阻断导入桌面 `mcp.json` 时的后台静默重连）→ `attachProjectRpc`（基座 10 个项目级组（含 `rpc-skills-marketplace-install`，经 `BrowserProjectRegistryOptions.config` 透传配置；不注册 `rpc-mcp`，使 `connection.capabilities` 与前端门控真相一致）+ `rpc-attachments` + `rpc-content-upload`；通道 `agent` / `session` / `trigger` / `fs-watch`）→ projectId 冲突时重新生成（含与已打开项目及并发占位的冲突避让）→ 注册表条目串行回写（仅已持久化的条目），全部成功后才进 records
  - `attachProjectRpc` 及其之后的任一步失败（id 重生、注册表回写）都先销毁项目 fiber 再抛错：启动 `load()` 阶段记 warn 并跳过该项目，`create` 则向调用方拒绝
  - 注册表文件里两个条目 id 相同时不会被当成同一个项目：快路径要求 id 与目录名都相同，后打开的条目走完整流程；磁盘上的 project.yaml id 也重复时由冲突重生换新 id 并回写，否则只是把条目改回磁盘上的 id
- 移除项目（`BrowserProjectRegistry.remove`）：摘 record → 持久化注册表 → `closeProject(handle, chatHub)`（hub 关闭该项目全部 channel，再 dispose 项目 fiber），与 server 的 `ProjectRegistry.remove` 一致；持久化失败时项目照常关闭，错误照常抛给调用方（该条目下次启动还会出现），两者都失败时关闭的错误只记 error
- 宿主差异：不提供 `debug` 通道（订阅得 -32000）；`fs-watch` 经 `OpfsFsPort` 写原语拦截驱动 `fs/changed`，与 server 共用 `@spherse/rpc/bus` 的 `busFsWatchChannel`；`BrowserProjectRegistry` 透传项目级 RPC `config`（向 `rpc-skills-marketplace-install` 注入 `@spherse/rpc/marketplace` 客户端）并提供 `installFromZip` 支撑 `marketplace.installProject` 一键解压安装至 OPFS（跳过 `.spherse/agents/*/sessions.db*` 与 `memory/memory.db*`，同名/孤儿目录 `-2`.. 自动避让，失败完整回滚）；主线程导出（`project-export.ts`）与预览读取（`sandbox/opfs-preview.ts`）经 `opfs-lock-retry.ts` 对跨线程瞬态 OPFS 读/锁错误（`NoModificationAllowedError` / `NotReadableError`）做 5 次指数退避重试
- **独立沙箱预览资源面**（[ADR-0023](../../dev/decisions/0023-html-iframe-sandbox-isolation.md)）：`vite.config.ts` 独立产出零外链的 `dist/sandbox/bridge.html` 与 `dist/sandbox/sandbox-sw.js`；宿主 `createBrowserPreviewSandbox()`（`src/sandbox/host-sandbox.ts`）按 `VITE_SANDBOX_ORIGIN`（本地开发自动推导 `localhost` ↔ `127.0.0.1`）挂载隐藏桥接帧，经 `MessagePort` + `bridgeSecret` 与 `sandbox-sw.js` 握手（SW ack 后确认就绪，超时 5s 自动降级为 Opaque `srcDoc` + `DOMParser` + SDK `fetch-proxy`）；宿主 `sw/index.ts` 拦截 `/api/projects/:id/preview/*` 的导航与 `document`/`iframe`/`frame`/`object`/`embed` 请求返回 403，仅保留图片/主题 CSS/媒体等非文档子资源读取
