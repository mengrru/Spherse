# UI SDK

> 覆盖：`@spherse/sdk` 注入运行时、host 侧 action / event 桥、运行时上下文注入与 HtmlCard 渲染机制。
> preview 路由与 SDK 保留文件名短路见 [server.md](server.md)；data 路由与 DataStore 见 [server.md](server.md)。
> 面向 LLM 的 `window.spherse` API 手册以 `packages/presets/skills/spherse-use-ui-sdk/SKILL.md` 为权威，本文只讲机制。

## 全局图

SDK 由两半组成，仅以 postMessage 协议耦合：

- **`@spherse/sdk`**（`packages/sdk/`）：被注入 iframe 的客户端运行时，暴露 `window.spherse.*`
- **`src/ui-sdk/`**（app 内）：host 桥——接收 action、定向分发事件；`UiSdkBridge` 挂 ProjectRuntimeBridges（ProjectScope 内），自治获取 projectId 与 client

## @spherse/sdk

- esbuild 打包为单文件 IIFE（`dist/browser.js`，target es2019，**不压缩**——注入的 HTML 可直接人读调试）；`dist/source.js` 把 bundle 全文转义为 `SDK_SOURCE` 字符串常量
- 三个子入口：`.`（`SDK_FILENAME` / `SDK_MARK` / `SDK_VERSION` 常量 + `injectHeadScript` 工具 + `export type` 全量 `SpherseSdk` 类型面，零运行时依赖）、`./source`（`SDK_SOURCE`）、`./browser`（原始 bundle）
- 常量：文件名 `__spherse-sdk.js`、幂等标记 `data-spherse-sdk`；双载守卫 + 别名 `window.Spherse`
- 入站来源守卫：SDK 内部 4 处 `window.addEventListener("message", ...)`（response / runtime / event / fetch-proxy）统一校验 `event.source === window.parent`，忽略同级或嵌套子帧伪造消息
- 两种调用模式：`call(action, params)` 携 requestId 走请求-响应（默认 10s 超时，`uploadFile` 为 60s，`ui.confirm` 为 300s）；`fire(action, params)` 单向触发
- `window.spherse` API 面：
  - 触发型：openFile（支持 `float` / `split`）/ openExternalLink / openSession / floatSession / unfloatSession / floatContent / unfloatContent / splitContent / unsplitContent / emitAgentTriggerEvent / toast
  - 请求型：createSession（resolve `{sessionId}`）/ sendMessage / uploadFile（resolve `{ path, bytes, renamed }`，见「uploadFile handler」）/ clipboard.writeText / download / ui.confirm
  - 数据：`data.get / set / delete / keys / entries / mutate / query`
  - 只读 RPC bridge：`api.call(op, args)` 及 agents / sessions（含 `listProject` / `get` / `messagesPage` / `search`）/ content / fileTree 快捷方法
  - 订阅：`events.on("file:update", { path } | { prefix }, handler)` 返回取消函数；`events.on("navigate" | "host:change" | "session:update" | "agent:update", handler)`（均拒绝带 filter；`navigate` 与 `host:change` 为 sticky 订阅即回放）
  - 上下文：`runtime` 同步 getter 与 `getRuntime()` Promise；`host` 同步 getter（快照前为 `null`）与 `getHost()` Promise（含 revision 单调防乱序）
  - 其它：`version`

## 注入路径（两条，共享同一 bundle）

- **server / sandbox preview 注入**：HTML 响应注入 `<script src="__spherse-sdk.js">`；该保留文件名在任意目录层级**先于访问策略**短路返回 `SDK_SOURCE`（`__ticket/:ticket/` 与 `__auth/:token/` 前缀同样匹配）——保证注入的 script 永远可达
- **renderer 内联注入**：HtmlCard srcDoc 与 Browser Opaque 降级场景由 `ensureSdk()` 内联 `<script>SDK_SOURCE</script>`，并由 `injectRuntimeScript()` / `injectFetchProxyConfig()` 在构建期静态内联 `<script data-spherse-runtime>` 与 `<script data-spherse-fetch-proxy>`
- 幂等：`injectHeadScript` 使用函数 replacer（防 `$` 特殊替换模式破坏脚本），以 `SDK_MARK` 等标记子串命中即跳过
- srcDoc 注入顺序：`ensureCharset → ensureScrollable → ensureSdk → injectRuntimeScript → injectFetchProxyConfig（仅降级模式）→ injectBase`；`<base href>` 置于 `<head>` 最前，运行时与配置脚本先于 SDK 执行

## host 侧 action 桥

- 入站校验：`type === "spherse:action"` 且同时满足两项——`event.source` 已在 `SdkIframeRegistry`（`WeakMap<MessageEventSource, { projectId, baseDir, container, sandboxOrigin }>`）登记为当前项目的受控 iframe，`event.origin` 命中 `isAllowedSdkOrigin(origin, entry.sandboxOrigin)`（按单帧登记的 `sandboxOrigin` 独立裁决：Opaque 降级或桌面/Web 帧仅允许 `"null"`，Browser 独立沙箱帧仅允许该帧的 `sandboxOrigin`）；不再接受任意来源的 `"null"` 或宿主同源消息，也不因全局沙箱态与单帧降级态错配而丢消息
- `usePreviewFetchBridge`：挂在 `UiSdkBridge` 内，处理 Browser Opaque 降级模式下的 `spherse:preview-fetch`，校验同一 `SdkIframeRegistry` 与 `entry.sandboxOrigin`，以宿主登记的 `entry.baseDir` 为权威基准解析相对路径并经 `previewSandbox.readPreviewResource` 读取，单帧独立限流 32 并发（超限 429）
- **rate limit**（按 iframe 维度 `WeakMap<MessageEventSource, number[]>` 独立隔离，互不干扰）：
  - 通用限流：每 iframe 30 次 / 60s；白名单 `{ data.get, data.keys, data.entries, data.mutate, data.query, host.get }` 不计数（`data.set` / `data.delete` / `api.call` 计入通用配额）
  - 专用限流：`download` 每 iframe 10 次 / 60s（不消耗通用配额）；`ui.confirm` 每 iframe 6 次 / 60s（不消耗通用配额，且若已有弹窗阻塞则先回 `confirm_busy` 不消耗配额）
  - 明确回包：超限或未知 action 若携 `requestId`，不再静默丢弃而是直接回 `{ error: "rate_limited" }` / `{ error: "unknown_action" }`；参数校验失败同样显式回 `{ error: "bad_request" }`
- `registry` 是 `Map<action, handler>`，handlers 文件以 import 副作用注册；新增 action = `handlers/` 新文件 + `registerAction` + 在 `ui-sdk/index.ts` barrel 补 import（无自动发现）
- handler 一览（经 `ActionContext` 获得 navigate / projectId / client / featureEnv / container / requestId / source / targetOrigin / openExternal / saveBlob；`useDispatchAction()` 与 `useSpherseMessageListener` 均经 `QueryClientContext` 读取运行期能力 `getRuntimeCapabilities(projectId, qc)` 拼入 `featureEnv`，无 Provider 时统一传 `null`）：

| 族 | action 与语义 |
|---|---|
| 导航 | openFile（支持 `float` 浮窗与 `split` 分窗，窄屏或 feature 关闭时回落主视图）、openExternalLink（先校验 `http:`/`https:`/`mailto:`/`tel:` 协议白名单；非宿主/server 端口的 loopback 且 browser feature 开启时宽屏走内置浮窗、窄屏直跳 BrowserPage，否则 openExternal）、floatContent / unfloatContent、splitContent / unsplitContent |
| 会话 | createSession、sendMessage、openSession（仅打开不发消息）、floatSession / unfloatSession |
| 数据 | data.get / set / delete / keys / entries / mutate / query（见下节） |
| 文件与系统 | uploadFile（卡片内 Blob 落盘项目目录，见「uploadFile handler」）、clipboard.writeText（写入系统剪贴板，1MB 上限）、download（将文本或 Blob 经宿主 `saveBlob` 导出下载，20MB 上限，校验安全文件名与危险扩展名黑名单） |
| 宿主与交互 | host.get（返回当前宿主快照：`surface`/`viewport`/`pointer`/`theme`/`locale`/`container`/`capabilities`；由 `host-snapshot.ts` 集中封装 `.surface` 读取）、ui.confirm（串行独占弹窗 `SdkConfirmDialog`，经 `useSdkConfirmStore` 驱动，展示容器来源徽标，支持 `variant: "default" | "destructive"`，单次 300s 超时且随 iframe 卸载/切项目自动取消）、showToast（sonner variant 分派）、api.call（只读白名单）、emitAgentTriggerEvent（按 `agent-trigger` 门控，放行后经 RPC `bus.emitTriggerEvent`） |

- 请求-响应：`respond` 仅在 ctx 带 requestId 与 source 时回 `spherse:response`；触发型 action 无 requestId，respond 短路为 no-op

## api.call 白名单

- 13 个只读 op：agents.list / agents.get、sessions.list / sessions.listProject / sessions.get / sessions.messages / sessions.messagesPage / sessions.search / sessions.status（含 `running: boolean` 实时运行态）、content.get / content.listDir / content.stat、fileTree
- 白名单匹配使用 `Object.hasOwn(ALLOWLIST, op)` 避免原型链属性命中；对 `sessions.listProject` / `sessions.get` / `sessions.messagesPage` / `sessions.search` 的入参做显式类型与范围校验
- 错误码：缺 client 或 op/参数非法 → `bad_request`；白名单外 → `unknown_op`；handler 异常 → `request_failed`
- 设计约束：无写 / 管理端点——变更一律走专用 action（createSession / sendMessage / data.mutate / uploadFile）

## uploadFile handler

- 专用写 action：把卡片 postMessage 结构化克隆传来的 `Blob` / `File` 经 `client.uploadFile` 落盘（desktop / web 走 HTTP upload 路由，上限 100MB，嵌套目录经 `encodePathSegments` 编码；browser 本地版走 DedicatedWorker RPC `content.upload`，上限 20MB），成功后 `invalidateProjectFileQueries` 刷新文件树
- host 侧约束（后端约束之上的收窄）：入口先经 `isFeatureEnabled("file-upload", ctx.featureEnv)` 门控（三端均开放）；扩展名白名单（图片 / 音频 / 视频 / txt·json·md，大小写不敏感）；`name` 为 reject 语义（trim 后非空且不含 `/` `\` `:`，显式 `name` 优先于 `File.name` 并以之为最终上传名）；`dirPath` 禁绝对路径 / 反斜杠 / `..`·`.` 段并大小写不敏感拒绝 `.spherse` 子树；预检 100MB，后端返回 `UPLOAD_ERROR_CODES.FILE_TOO_LARGE`（如 browser 20MB 上限）同样映回 `file_too_large`
- 错误码：`not_supported` / `bad_request` / `unsupported_type` / `file_too_large` / `forbidden` / `upload_failed`

## data handler 与 `$manifest`

- 入参校验：`file` 必须以 `.data.json` 结尾，不含 `..`/`.`/空段/反斜杠，且大小写不敏感拒绝 `.spherse` 子树（`core/plugins/data/path-guard.ts` 与 host `handlers/data.ts` 双层校验，允许 `.spherse/card-data/` 专用前缀）
- **`$` 前缀保留键**双层拒绝：host 侧 `data.get / set / delete` 直接拒绝；core 侧 `keys / entries` 读取剔除全部 `$` 键、`writeRaw` 抛 ForbiddenKey
- **页面与 agent 共用入口**：`$manifest` 声明业务命名的 queries / mutations（含 auto 字段 uuid / nowIso、幂等 key）；页面 `data.query`（经 RPC `data.query` 执行已声明只读查询）与 `data.mutate`（origin `"sdk"`）与 agent 的 `read_data` / `mutate_data` 工具打同一 DataStore——锁内原子 RMW、schema 校验、幂等缓存一致生效

## event 桥（host → iframe）

- 订阅协议：iframe post `spherse:event-subscribe / unsubscribe`（携 subscriptionId、event、filter）
- SDK 侧 `resolveEventPath` 基于 `document.baseURI` 解析 `./`、`../` 相对路径（跳过 `__ticket/<ticket>` 与 `__auth/<token>` 段；`about:srcdoc` 降级场景回退读取 `window.__SPHERSE_FETCH_PROXY__.baseDir`），并对路径段深度做边界校验防止逃逸项目根；同时在 SDK 与 host 双层大小写不敏感屏蔽 `.spherse` 子树（含百分比编码与 `.` 段归一化）
- host 侧：订阅消息同样校验 `SdkIframeRegistry` 与 `entry.sandboxOrigin`；bus fs-watch change 事件经 300ms 按 path 去抖后，按 `MessageEvent.source` 定向 postMessage：
  - `file:update` 支持 `{ path }` 精确匹配或 `{ prefix }` 目录前缀匹配（二者互斥，不可同时传；`prefix: ""` 表示项目根内全部非 `.spherse` 变更；`prefix` 归一化确保段边界匹配，不把 `docs-v2/` 误匹配为 `docs/`）；投递前屏蔽 `.spherse` 子树并清理已关闭/未登记窗口
- 每 iframe 订阅上限 100（全部事件类型合计）；SDK 在 `pagehide` 批量 unsubscribe

`navigate` 事件（事件源在 renderer 本地，不走 bus）：

- `useEventBridge` 内 `useLocation()` → 纯函数 `deriveNavigateEvent(pathname, search)` 派生 payload：welcome / `{ kind: "chat", sessionId }` / `{ kind: "file", path }` / `{ kind: "browser", url }`；非项目路由与瞬态路由（content 缺 `?path=`、browser 缺 `?url=` 或 url 非 loopback，均会立即 replace 回 welcome）返回 null 不推送
- registry 持有 `currentNavigate`：payload 恒等比较（只比较派生字段，天然忽略 `?messageId=` 等无关 query）去重后广播；订阅成功即回放当前状态（sticky）
- navigate 订阅拒绝携带 filter（absent 与 `undefined` 等价为无）；浮窗 / split pane 不改变主路由，不产生事件；payload 不含 projectId，跨项目隔离由 registry 随 client/projectId 重建 `clear()`（重置订阅表与 `currentNavigate`）保证

`host:change` / `session:update` / `agent:update` 事件：

- **`host:change`**（renderer 本地，sticky）：独立 `useEffect` 监听 `theme`（`useCustomTheme`）、`locale`（`settings-store`）、`viewport` / `pointer` / `runtimeCapabilities`，按每 iframe 所属 `container` 派生快照并做深度等价去重后推送；新订阅者立即收到当前快照，SDK 侧同时静默更新 `spherse.host` 缓存（附单调 `revision` 防止 `getHost()` 乱序回写）
- **`session:update` & `agent:update`**（转发项目 bus 通道）：`useEventBridge` 订阅当前项目 bus 的 `session` / `agent` 通道，经 `@spherse/contracts` 的 `schemas.sessionUpdatedPayload` / `schemas.agentUpdatedPayload` 校验后，剥离内部字段仅向已订阅 iframe 转发 `{ sessionId, agentId, action }` / `{ agentId, action }`；均拒绝带 filter，非 sticky

## 运行时上下文注入

- `ChatRuntimeProvider` 向 chat 子树注入 `{ sessionId, agentId }`；`HtmlCardRenderer` 在构建卡片 HTML 时经 `injectRuntimeScript()` 静态内联 `<script data-spherse-runtime>window.__SPHERSE__=...</script>`（安全 JSON 转义防 `</script>` 逃逸），并在 iframe `onLoad` 补发 `postMessage` `spherse:runtime`（不再跨帧直写 `contentWindow.__SPHERSE__`）
- SDK 启动序：response listener → runtime listener → event listener → fetch proxy（按 `window.__SPHERSE_FETCH_PROXY__` 开关）→ 同步种子（读 `__SPHERSE__`）；异步路径 resolve 后回写镜像全局，`getRuntime()` 内部处理竞态
- **注入场景矩阵**：HtmlCard 两种模式（content / file_path）注入；项目首页、自定义侧边面板与 Content Browser 预览通过 `SandboxedHtmlFrame` 渲染且不注入——只有聊天卡片有会话上下文

## HtmlCard 与内嵌 HTML 渲染（SDK 相关）

隔离架构与取舍见 [ADR-0023](../../dev/decisions/0023-html-iframe-sandbox-isolation.md)。

- **Desktop / Web**：`HtmlCard`（`content` / `file_path` 经 `buildInlineSrcDoc` / `buildFileSrcDoc` 注入 `<base>`、runtime 与 SDK）与 `SandboxedHtmlFrame`（WelcomePage / CustomSidePanel / ContentView）一律以 `sandbox="allow-scripts allow-forms"` 在 Opaque Origin 渲染，相对资源由 Scoped Preview Ticket URL（`__ticket/:ticket/`）经 CORS `*` 加载
- **Browser**：
  - 独立 Sandbox Origin 就绪时：`HtmlCard` 经 `previewSandbox.registerCard()` 注册到宿主内存表并用 `src` 指向 Sandbox Origin 的 `/__host/:hostId/api/projects/:projectId/preview/__card/:cardId`（卡片卸载即 `dispose()`），`SandboxedHtmlFrame` 指向文件 URL；两者均使用 `sandbox="allow-scripts allow-same-origin allow-forms"`（仅与独立 Sandbox Origin 同源，与宿主严格跨源）
  - 独立沙箱不可用或超时降级时：自动经 `buildOpaqueFallbackSrcDoc()` 重写相对静态资源为安全 `blob:` / `data:` URL 并启用 SDK `fetch-proxy`，在 `sandbox="allow-scripts allow-forms"` 的 Opaque `srcDoc` 内渲染
- `file_path` 指向图片文件时不经 iframe，直接 `<img src={previewUrl}>`
- 去重折叠：`computeSupersededToolCallIds` 对同 `file_path` 的卡片仅保留消息流最后一张展开，其余折叠为占位条（不挂载 iframe，点击懒加载）；用户手动展开过的卡片标记 `userTouched`，不再被自动收回

## 会话 action 语义

- **createSession**：agentId 或 agentSlug 解析 agent；可选 `name` 作为会话标题；resolve `{ sessionId }`，失败 `agent_not_found` / `create_failed`；`open: false` 只创建不跳转
- **sendMessage**：目标会话 streaming 中 → `session_busy`；会话已在 renderer 附着（chat session store 持有连接）时走 `chat.send` 快路径，否则经 RPC `sessions.sendMessage` 静默发送（conflict 映射 `session_busy`）；`open: false` 发完不跳转；`open: false` 与 `float` 同给时前者优先
- **float 降级**：float 类 action 经 `feature-registry` 按 `viewport: "wide"` 门控——全端窄屏（`<768px`）自动降级为跳转对应主面板页面，宽屏（含宽屏 `web` / `browser`）打开浮窗
