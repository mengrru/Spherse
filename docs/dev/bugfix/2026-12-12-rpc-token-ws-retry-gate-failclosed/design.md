# Design: 修复前端 RPC/Bus 冻结 Token、WS 无限重连与 FeatureGate Fail-Open

- 日期：2026-12-12
- 状态：implemented（已完成设计评审、实现、独立 code review 全部反馈修复与文档同步）
- 分支：`fix/rpc-token-ws-retry-gate-failclosed-3f8c`（基于 `origin/dev` `763c2094`）
- 关联：
  - [ADR-0010](../../decisions/0010-server-auth-model.md)（本地 server 鉴权模型：always-on token + 认证制 CORS + Host 校验）
  - [ADR-0020](../../decisions/0020-unified-surface-feature-gate.md)（四维 Feature Gate 与 `Surface` 术语统一）
  - [2026-12-06-connection-capabilities-consumption](../infra/2026-12-06-connection-capabilities-consumption/design.md)（PR #204，`connection.capabilities` 接入）
  - [docs/dev/backlog.md](../../backlog.md)（「修复前端 RPC/Bus 冻结 Token、鉴权死循环与 FeatureGate Fail-Open」）

---

## 1. 背景与核实结论

对照真实源码、三壳（`desktop` / `web` / `browser`）与既有设计文档，逐条核实结果如下：

1. **① RPC 冻结 Token、`shared.ts` 缓存与 `bus-store.init` 并发锁（100% 实锤高优 Bug）**
   - `App.tsx:61,100` 启动时并行调用 `restoreProjects(bridge)` 与 `useBusStore.getState().init(bridge)`，且 `initializing: true` 期间不挂载 `<Outlet />`；`bus-store.ts:74-75` 必然抢先命中 `shared.ts:41` 的 `shared.set(baseUrl, entry)`，并注入捕获常量字符串的闭包 `() => token`。
   - Desktop 端「重新生成令牌」（`desktop/electron/ipc/mobile.ts:124-135`）重启同端口 server（`baseUrl` 不变、`token` 轮换），`MobileAccessPanel.tsx:83` 刷新了 `app-store.connection`，但 `shared.get(baseUrl)` 继续返回首次缓存的 `RpcClient`，`RpcWsTransport` 重连永远携带旧 token，Desktop 渲染端永久失联直至重载窗口。
   - Web 端经 `MobileConnectPage.tsx:59` 切换 server 或更新 token 时：`bus-store.ts:129` 因 `if (rpcBinding) return` 直接跳过；`disposeSharedRpcClients()` 全仓无生产调用方，旧 `baseUrl` 的 `RpcClient`/`WsConnection` 永不释放。
   - `bus-store.ts:68-95` 在两次 `await` 之后才赋值 `rpcBinding`：并发 `init(bridge)`（深链自动连接 / `<StrictMode>`）会双双通过守卫，后写覆盖前写导致前者的 `onClosed`/`onReopen`/`onEvent` 监听器永久泄漏、事件双份派发；`teardown()` 在 `await` 期间调用亦会被晚到的 `init` 回写。
2. **② `ws-transport.ts` 无限重连与空 `fatalCloseCodes`（已确认采用方案 2A）**
   - 经核查 `packages/server/src/middlewares/auth.ts:94-107`、`host-guard.ts:27-31` 与 `cors.ts:40-43`：服务端在 Fastify `onRequest` 阶段即以 **HTTP `401` / `403`** 拒绝 `/ws/rpc`（升级前拒连），且认证制 CORS 不对 401 返 `ACAO`；浏览器 WebSocket 侧拿到的永远是 `CloseEvent.code === 1006`（与网络闪断/服务重启不可区分）。
   - 为守住 ADR-0010 防本机端口/应用指纹探测底线，**不修改服务端 HTTP 401 行为**；改为客户端纵深治理（方案 2A）：收敛 `maxRetries`、补齐协议级 `fatalCloseCodes`、修复 `connect()` 绕过退避/复活终态的漏洞、打通 `failed`/`fatal` 终态透传至 `bus-store` 与 `ConnectionBanner`，并由手动重连 / `web-resume-probe` / `online` 事件恢复 `failed` 态（不自动恢复 `fatal` 态）。
3. **③ `matchesRuntimeCapabilities` Fail-Open 与 `ConnectionCapabilitiesBridge` 吞错不重试（已确认采用方案 3A）**
   - `ConnectionCapabilitiesBridge.tsx:38` 的 `.catch(() => {})` 会静默吞掉一切瞬态失败且永不重试，导致首拉失败后永久错态。
   - 核查全部 7 个带 `requiresRuntime` 的 feature，**0 个路由守卫受影响**；唯一首屏闪烁风险是 `OnboardingPage` 的 `project-marketplace` / `project-zip-import`（卡片列数 `1 → 2/3` 跳变）。
   - 采用方案 3A：`matchesRuntimeCapabilities` 改为严格 Fail-Closed；在 `App.tsx` 启动期（`initializing: true` 阶段）于 `restoreProjects` 就绪前预拉 `connection.capabilities`（短超时兜底，不阻塞离线/异常启动）消除首屏跳变；`ConnectionCapabilitiesBridge` 引入指数退避重试并在 `RpcErrorCode.MethodNotFound`（`-32601`）时停止重试保持 Fail-Closed；同 `baseUrl` 仅换 token 不清空旧缓存，防止误关已打开弹窗。

---

## 2. 详细设计

### 2.1 `@spherse/rpc`：传输层关闭语义、终态查询与显式 `reconnect()`

改动文件：`packages/rpc/src/client/transport.ts`、`packages/rpc/src/client/client.ts`、`packages/rpc/src/index.ts`、`packages/rpc/src/__tests__/exports.test.ts`

1. 新增关闭信息类型并从根入口以 `export type` 导出：
   ```ts
   export type RpcCloseReason = "closed" | "failed" | "fatal";

   export interface RpcCloseInfo {
     readonly reason: RpcCloseReason;
     readonly closeCode?: number;
   }
   ```
2. 扩展 `RpcTransport`（保持向后兼容）：
   - `reconnect?(): Promise<void>`：可选显式重连方法（重置重试计数并立刻重开传输）。
   - `getCloseInfo?(): RpcCloseInfo | null`：可选同步查询当前终态关闭信息（供晚挂载订阅者如 `session-link-rpc.connect()` / `bus-store.init()` 识别传输是否已处终态）。
   - `onClosed(handler: (info?: RpcCloseInfo) => void): () => void`：向下兼容无参 `() => void` 回调。
3. `RpcClient` 同步更新：
   - `onClosed(handler: (info?: RpcCloseInfo) => void): () => void` 透传 `info`。
   - `getCloseInfo(): RpcCloseInfo | null`：若已 `dispose()` 返回 `{ reason: "closed" }`，否则返回 `this.transport.getCloseInfo?.() ?? null`。
   - 新增 `reconnect(): Promise<void>`：若已 `dispose()` 则 reject；先 `this.failPending(new Error("rpc transport reconnecting"))` 结束旧 socket 上可能挂死的在途 call/sub，再优先调用 `transport.reconnect()`（缺省回退 `transport.connect()`）。
   - `unsubscribe(scope)`：顶部增加 `if (this.closed) return;` 并在 `this.withReady(...)` 后挂 `.catch(() => {})`，杜绝传输处于 `failed`/`fatal` 时卸载组件产生未处理 Promise 拒绝。
   - `dispose()`：补充清理 `this.closedHandlers.clear()` 与 `this.reopenHandlers.clear()`。

### 2.2 `WsConnection`、`RpcWsTransport`、`web-resume-probe` 与 `session-link-rpc`（方案 2A）

改动文件：`packages/app/src/lib/ws/ws-connection.ts`、`packages/app/src/lib/rpc/ws-transport.ts`、`packages/app/src/lib/resume-probe-scheduler.ts`、`packages/app/src/lib/web-resume-probe.ts`、`packages/app/src/features/chat/runtime/session-link-rpc.ts`、`packages/app/src/features/chat/runtime/session-lifecycle.ts`

1. **`WsConnection.connect()` 防绕过退避**：
   - 将 `if (this.state === "connecting" || this.state === "open") return Promise.resolve();` 扩展为同时包含 `this.state === "waiting-backoff"`。退避等待期内的普通 `RpcClient.call()` 不会打断退避计时器；需要立刻重连统一走 `reconnect()`。
2. **`RpcWsTransport` 参数与状态机**：
   - `export const RPC_WS_MAX_RETRIES = 10`（搭配 `backoffMs: [1000, 2000, 5000, 10000, 30000]`，共 10 次重试约 3.3 分钟自动恢复窗口；耗尽进入 `failed`）。
   - `export const RPC_WS_FATAL_CLOSE_CODES: ReadonlySet<number> = new Set([1008, 4001, 4401, 4403])`（协议级纵深防御）。
   - 内部状态拆分：
     - `reconnecting = false`：`reconnect()` 入口同步置 `true`，在 `onStateChange` 进入 `"connecting" | "open" | "closed" | "failed" | "fatal"` 或 `connection.reconnect()` 因空 URL/异常退出时清零。在异步 `url()` 解析窗口内屏蔽过期的 `"open"`/`"failed"`/`"fatal"` 状态，使并发 `connect()` 排队等待 `openWaiters`、重复 `probe()` 幂等跳过。
     - `everOpenedOrClosed = false`（粘性标志：一旦进入过 `"open"` 或通知过关闭，后续 `"open"` 一律触发 `reopenHandlers`）。
     - `notifiedClosed = false`（单周期去重标志：在 `reconnect()` 及从 `"closed"` 重新 `connect()` 时重置为 `false`，避免上一次 `failed` 吞掉后续手动重连收到的 `fatal`）。
     - `closeInfo: RpcCloseInfo | null = null`：在 `"closed" | "failed" | "fatal"` 写入，在 `"open"` / `reconnect()` / 从 `"closed"` 重新 `connect()` 时清空，由 `getCloseInfo()` 暴露。
   - `connect()`：
     - 若 `this.reconnecting` → 加入 `openWaiters` 等待新连接结果；
     - 否则若 `state === "open"` → `Promise.resolve()`；
     - 否则若 `state === "fatal" || state === "failed"` → **直接返回 `Promise.reject(new Error(\`rpc transport ${state}\`))`**，不复活已终止连接；
     - 否则若 `state === "closed"` 重置 `notifiedClosed = false; closeInfo = null;`；调用 `this.connection.connect()` 并加入 `openWaiters`，若 `connection.connect()` 结束后状态仍非 `"open" | "connecting" | "waiting-backoff"` 且 `!this.reconnecting`（如空 URL 返回），主动 reject `openWaiters` 防止永久挂起。
   - `reconnect()`：
     - 同步置 `this.reconnecting = true; this.notifiedClosed = false; this.closeInfo = null;`；
     - 调用 `this.connection.reconnect()` 并在 `.finally()` 检查空 URL/未进入连接态退出时清 `this.reconnecting` 并 reject `openWaiters`；返回等待 `openWaiters` 的 Promise。
   - `probe()`：
     - 若 `this.reconnecting` → no-op；
     - `state === "open"` → `this.connection.probe()`（5s ping/pong 探活）；
     - `state === "failed"` → `void this.reconnect().catch(() => {})`（恢复网络/后台后重启连接）；
     - `state === "fatal"` / `closed` / `idle` / `connecting` / `waiting-backoff` → no-op。
3. **`resume-probe-scheduler.ts` 与 `web-resume-probe.ts`**：
   - `ResumeProbeScheduler` 新增 `onOnline(now: number): boolean`（走统一 `shouldProbe(now)` 去抖）。
   - `setupWebResumeProbe()` 新增 `window.addEventListener("online", onOnline)`，并在 `dispose` 时注销。
4. **`session-link-rpc.ts`**：
   - 捕获 `boundRpc: RpcClient | null` 于 `connect()`；`dispose()` 仅对 `boundRpc` 执行 `unsubscribe`，绝不再调 `getRpc()`（杜绝切换 `baseUrl` 后 TTL 清理复活已释放的旧连接）。
   - 维护 `terminalReason: RpcCloseReason | null`：`connect()` 时先从 `rpc.getCloseInfo()` 同步已有终态；`onClosed(info)` 写入 `terminalReason` 并 `emitState(reason, closeCode)`；`onReopen` 与成功 `subscribe` 时清零 `terminalReason`。
   - `subscribe().catch()`：若 `terminalReason !== null`，保留已上报的 `"failed" | "fatal"` 不被 `"closed"` 覆盖；若捕获时 `rpc.getCloseInfo()` 非空，按其 `reason`/`closeCode` 置 `terminalReason` 并上报，确保 `ConnectionBanner` 的手动重连按钮在首连失败、晚挂连接与重连失败全路径均稳定可达。
   - `link.reconnect()`：若 `terminalReason !== null`，`emitState("connecting")` 后仅调 `void rpc.reconnect().catch(() => {})`，由 `onReopen` 驱动一次 `subscribe()`（杜绝双次订阅）；若传输健康则保持会话级 `unsubscribe + subscribe`。

### 2.3 动态 Token、`shared.ts` 显式生命周期与 `bus-store.init` 并发安全

改动文件：`packages/app/src/lib/rpc/shared.ts`、`packages/app/src/lib/use-connection.ts`、`packages/app/src/stores/bus-store.ts`、`packages/app/src/stores/app-store.ts`、`packages/app/src/features/settings/MobileAccessPanel.tsx`、`packages/app/src/features/chat/runtime/session-lifecycle.ts`

1. **`packages/app/src/lib/rpc/shared.ts`**：
   - `RpcAccessTokenGetter` 扩展为 `() => string | null | Promise<string | null | undefined>`。
   - 新增可选参数 `GetSharedRpcClientOptions { authority?: "bridge" | "default" }`：
     - `SharedEntry` 持有 `{ client, local, getAccessToken, authority, lastResolvedToken }`；
     - `RpcWsTransport` 构造时通过闭包 `async () => { const token = (await entry.getAccessToken()) ?? null; entry.lastResolvedToken = token; return token; }` 间接读取最新 getter 并记录最近一次尝试使用的 token；
     - 命中缓存时仅当 `authority === "bridge"` 或 `entry.authority !== "bridge"` 才更新 `entry.getAccessToken`，确保 `use-connection` / `session-lifecycle` 不会覆盖 `bus-store` 注册的高权威 async `bridge` getter。
   - 导出显式生命周期函数（均自动跳过 `entry.local === true`，保护 `browser` 壳长期持有的 SharedWorker 客户端）：
     - `disposeSharedRpcClient(baseUrl: string): void`
     - `disposeOtherSharedRpcClients(keepBaseUrl: string): void`（`keepBaseUrl === ""` 时释放所有非 local 条目，含空 key 条目）
     - `reconnectSharedRpcClientIfNeeded(baseUrl: string, nextToken: string | null): void`（当 `lastResolvedToken !== nextToken` 或传输正处 `waiting-backoff` / `failed` 时触发重连，兼顾 Desktop token 轮换、Web 失败首启后扫码/同凭据重连，且不打扰正常冷启动）。
2. **`packages/app/src/lib/use-connection.ts`**：
   - `rpcAccessTokenFor(baseUrl)` 校验 `live.baseUrl === baseUrl ? live.accessToken : null`（不跨 server 误传 token）；
   - `useApiClient(projectId: string): ApiClient` 保留非空重载以兼容既有消费方；若在 `baseUrl === ""` 时建立空 key 条目，由断连时的 `disposeOtherSharedRpcClients("")` 统一清理。
3. **`packages/app/src/stores/app-store.ts` 与 `MobileAccessPanel.tsx`**：
   - `refreshConnection`（L184）改用 `connectionEquals(state.connection, connection)`。
   - `syncSharedRpcForConnectionChange(next: ConnectionConfig)` 严格在 `set(...)` 提交之后调用：
     - 先 `disposeOtherSharedRpcClients(next.baseUrl)` 清理所有非当前 `baseUrl` 的遗留远程客户端；
     - 若 `next.baseUrl` 非空，调 `reconnectSharedRpcClientIfTokenChanged(next.baseUrl, next.accessToken)`。
   - `MobileAccessPanel.tsx:83` 在 `await useAppStore.getState().refreshConnection(bridge)` 完成后补调 `void useBusStore.getState().init(bridge)`，覆盖桌面端 `restartServer()` 因端口冲突回退随机端口导致 `baseUrl` 变更的场景。
4. **`packages/app/src/features/chat/runtime/session-lifecycle.ts`**：
   - L108 token getter 校验 `live.baseUrl === record.params.baseUrl && live.accessToken !== null ? live.accessToken : record.params.accessToken`。
5. **`packages/app/src/stores/bus-store.ts`**：
   - `BusStatus` 扩展为 `"idle" | "connecting" | "open" | "closed" | "failed" | "fatal"`。
   - `RpcBusBinding` 记录 `baseUrl: string`。
   - 动态 token getter（`authority: "bridge"`）：
     ```ts
     const getAccessToken = async () => {
       const live = useAppStore.getState().connection;
       if (live.baseUrl === baseUrl && live.accessToken !== null) return live.accessToken;
       return (await bridge.getServerAccessToken?.()) ?? null;
     };
     ```
   - **串行锁 `initChain` + 代次守卫 `initGeneration`**：
     - 每次 `init(bridge)` 排入 `initChain` 串行执行；
     - `teardown()` 递增 `initGeneration += 1`、执行 `teardownRpcBus()`、清空 `handlers`、置 `{ status: "idle", resumedAt: null }`；
     - 任务每次 `await`（`getServerBaseUrl`、`connect`/`reconnect`）后校验 `if (gen !== initGeneration) return`；
     - `!baseUrl`：若存在旧 `rpcBinding`，卸载并 `disposeSharedRpcClient(oldBaseUrl)`，置 `{ status: "idle" }`；
     - 已绑定同 `baseUrl` 且同 `client`：若状态为 `"open"` / `"connecting"` 则幂等返回；若为 `"closed"` / `"failed"` / `"fatal"` 则 `try { set({ status: "connecting" }); await client.reconnect(); ... } catch { ... }`；
     - 绑定了不同 `baseUrl` 或已失效 `client`：先 `teardownRpcBus()`（保留 `handlers`）并 `disposeSharedRpcClient(oldBaseUrl)`，再绑定新 `client` 并 `replaySubscriptions()`；
     - `connect()` / `reconnect()` 均用 `try/catch` 包裹（无未处理拒绝），捕获后若状态仍为 `"connecting"` 则从 `client.getCloseInfo()?.reason ?? "closed"` 同步终态。

### 2.4 Feature Gate Fail-Closed、启动预拉与 `ConnectionCapabilitiesBridge` 指数退避重试（方案 3A）

改动文件：`packages/app/src/lib/api.ts`、`packages/app/src/lib/rpc/api-adapter.ts`、`packages/app/src/lib/feature-registry.ts`、`packages/app/src/lib/use-feature.ts`、`packages/app/src/queries/capabilities.ts`、`packages/app/src/layouts/ConnectionCapabilitiesBridge.tsx`、`packages/app/src/stores/app-store.ts`、`packages/app/src/App.tsx`

1. **`ApiError` 保留 `rpcCode`**：
   - `ApiError` 新增 `readonly rpcCode?: number`，`api-adapter.ts` 的 `toApiError` 从 `RpcCallError.code` 透传。
2. **严格 Fail-Closed（`feature-registry.ts` & `use-feature.ts` & `capabilities.ts`）**：
   - `matchesRuntimeCapabilities`：`if (!required || required.length === 0) return true; if (runtimeCapabilities == null) return false;`。
   - `feature-registry.ts` 抽出 `isStaticFeatureEnabled(feature, env)` 供 `isFeatureEnabled` 与 `useFeature` 共用。
   - `useHasRuntimeCapabilities`：有 `required` 但无 `QueryClientProvider` 时返回 `ALWAYS_FALSE`；服务端快照同为 `ALWAYS_FALSE`。
   - `resolveRuntimeCapabilities(data, projectId)`：
     - `data == null` → `null`（Fail-Closed）；
     - `data != null && !projectId` → `parsed.app`；
     - `data != null && projectId` → `parsed.byProject.get(projectId) ?? parsed.app`（新开项目 1-RTT 窗口内 app 级特征零闪烁，项目级特征保持 Fail-Closed 避免 `<TriggerEventBridge />` 提前订阅 `-32000`）。
3. **启动期预拉消除首屏闪烁（严格遵守层边界：`queries/` 不 import `stores/` 或 `lib/rpc`）**：
   - `queries/capabilities.ts` 导出 `prefetchConnectionCapabilities(apiClient: Pick<GlobalApiClient, "getConnectionCapabilities">, client: QueryClient, timeoutMs = 1500): Promise<void>`：
     - 维护 `let timedOut = false`，超时触发后置 `timedOut = true` 并立刻 resolve；RPC 晚到结果见 `timedOut === true` 直接丢弃、晚到拒绝静默吞掉；`finally` 必 `clearTimeout`。
   - `app-store.ts` 的 `RestoreProjectsOptions` 新增可选 `onBeforeReady?: (connection: ConnectionConfig) => Promise<void>`：在 `bridge.project?.restoreProjects()` 完成后、`set({ connection, projects, activeProjectId, initializing: false })` 之前调用（有 `baseUrl` 时无论项目数是否为 0 均执行）。
   - `App.tsx`（无 `useRef`，满足 `App.structure.test.ts`）在 `restoreProjects(bridge, { onBeforeReady })` 中仅当 `conn.baseUrl` 非空时构造 `GlobalApiClient`（token getter 校验 `live.baseUrl === conn.baseUrl ? live.accessToken : conn.accessToken`）并调 `prefetchConnectionCapabilities`。
   - Web 壳 `MobileConnectPage` 不跨包深导 `queries/capabilities.ts`，依赖已挂在 `App` 级的 `ConnectionCapabilitiesBridge` 刷新。
4. **`ConnectionCapabilitiesBridge.tsx` 指数退避重试与完整状态清理**：
   - 常量：`INITIAL_RETRY_MS = 1_000`、`MAX_RETRY_MS = 30_000`、`MAX_RETRY_ATTEMPTS = 5`。
   - 区分 `baseUrl === ""`（先置 `inFlightRef = false`、清 timer、递增 `requestIdRef`、重置 `unsupportedRef` 与 `retryAttemptRef`、清缓存）、切换不同 `baseUrl`（同上清缓存后再拉）、同 `baseUrl` 仅 `accessToken` 变更（**保留旧缓存不清空**，清 timer 重拉覆写）、首次挂载（`prevConnKeyRef === null` 且 `baseUrl !== ""` 时不先清空启动预拉缓存，若缓存尚未覆盖全部项目则拉取）。
   - `inFlightRef` 仅在 `requestId === requestIdRef.current` 时置 `false`。
   - 错误处理：忽略过期 `requestId`；命中 `err instanceof ApiError && err.rpcCode === RpcErrorCode.MethodNotFound` 置 `unsupportedRef.current = true` 停止重试；其余瞬态错在 `retryAttemptRef < MAX_RETRY_ATTEMPTS` 内指数退避重试。
   - `resumedAt` effect：真实重连（`prev !== null && resumedAt !== prev`）必刷新；首次连上（`prev === null && resumedAt !== null`）时若 `!inFlightRef.current && !unsupportedRef.current && !cached` 亦触发拉取，覆盖「启动离线超 31s 重试耗尽后服务才就绪」场景且不破坏正常冷启动零重复请求。
   - 卸载 cleanup 完整重置 `prevBaseUrlRef`、`prevConnKeyRef`、`prevProjectsKeyRef`、`inFlightRef`、`retryAttemptRef`、`unsupportedRef`，清除 retry timer 并递增 `requestIdRef`（兼容 `<StrictMode>`）。

---

## 3. 边界条件矩阵

| 场景 | 预期行为 |
|---|---|
| Desktop 点击「重新生成令牌」（同端口或回退新端口） | `refreshConnection` 更新 `connection` → 同端口调 `reconnectSharedRpcClientIfTokenChanged` 立刻重连、换端口调 `disposeOtherSharedRpcClients` + `bus-store.init` 切新连接；`ConnectionCapabilitiesBridge` 同 `baseUrl` 不清缓存（不误关弹窗） |
| Web 端首启旧 token 401 失败后在 `MobileConnectPage` 扫新码（同 `baseUrl`） | `syncSharedRpcForConnectionChange` 发现 `lastResolvedToken !== nextToken` 立刻重连，`bus-store.init` 同步恢复，无 30s 卡死 |
| Web 端旧 token 被桌面吊销（HTTP 401 → 浏览器 `code: 1006`） | 退避重试 10 次（~3.3 分钟）后转 `failed`；`ConnectionBanner` 稳定展示「重连失败 + 重新连接」（不被 `subscribe().catch` 覆写）；切回前台/`online` 自动 probe 恢复 |
| 服务端/反代返回 WS close code `1008`/`4001`/`4401`/`4403` | 立刻转 `fatal`，永不自动重试；普通 `call()` 与 `probe()` 均不复活；`session-lifecycle` 清理运行态 |
| `link.reconnect()` 在终态与健康态下调用 | 终态仅调 `rpc.reconnect()` 并由 `onReopen` 单次 `subscribe()`；健康态仅会话级重订，不打断同连接其他会话 |
| 切换 `baseUrl` 后旧会话 TTL `dispose()` | `session-link-rpc` 仅对 `boundRpc` 退订，不调 `getRpc()`，不复活已释放的旧连接 |
| Browser 本地版（SharedWorker） | `entry.local === true`，所有 dispose/reconnect 辅助跳过，不破坏 `host-bridge-browser.tsx` 的 `typed` 客户端 |
| Desktop / Browser 冷启动进入 `OnboardingPage` | `restoreProjects` `onBeforeReady` 预拉 `connection.capabilities`，首帧即有完整快照，Fail-Closed 下零列数跳变；超时后晚到响应被 `timedOut` 守卫丢弃 |
| 冷启动离线 >31s 后服务恢复 | 重试耗尽后，bus 首连成功（`resumedAt: null → ts`）触发补拉并收敛 |
| 旧版/不支持 `connection.capabilities` 返回 `-32601` | 识别 `RpcErrorCode.MethodNotFound`，停止重试，维持 Fail-Closed |

---

## 4. 测试与验证计划

1. **`packages/rpc`**：`exports.test.ts` 更新类型快照；`client.test.ts` 补 `onClosed(info)`、`getCloseInfo()`、`reconnect()`（含 failPending）、`unsubscribe()` 无未处理拒绝、`dispose()` 清监听器。
2. **`packages/app`**：
   - `lib/ws/ws-connection.test.ts`：`connect()` 在 `waiting-backoff` 不打断退避；
   - `lib/rpc/ws-transport.test.ts`：`fatalCloseCodes`、`maxRetries`、防复活、`reconnecting` 期间并发 `connect()`/`probe()`、`notifiedClosed` 跨 `reconnect()` 重置、空 URL 拒绝 `openWaiters`、首连失败后 `reconnect()` 触发 `onReopen`；
   - `lib/rpc/shared.test.ts`（新增）：动态 token 与 authority 保护、`disposeSharedRpcClient` / `disposeOtherSharedRpcClients` / `reconnectSharedRpcClientIfTokenChanged` 与 local runtime 跳过；
   - `stores/bus-store.test.ts`：动态 token、并发 `init()`、`teardown()` 打断在途 `init()`、换 `baseUrl` 释放旧连接、终态重连与无未处理拒绝；
   - `stores/app-store.test.ts`：`refreshConnection` 等值短路、token 变更重连、换 `baseUrl` 释放、`onBeforeReady` 预拉；
   - `features/chat/runtime/session-link-rpc.test.ts`：终态不被 `subscribe().catch` 覆盖、晚挂载读取 `getCloseInfo()`、终态 `link.reconnect()` 单次订阅、`dispose()` 不复活已释放连接；
   - `lib/resume-probe-scheduler.test.ts` & `lib/web-resume-probe.test.ts`：`onOnline` 去抖与清理；
   - `lib/rpc/api-adapter.test.ts`：`ApiError.rpcCode` 透传；
   - `lib/feature-registry.test.ts` & `queries/capabilities.test.tsx`：Fail-Closed、退避重试、`-32601` 停重试、首连恢复、同 `baseUrl` 换 token 不清缓存、`prefetchConnectionCapabilities` 成功与超时丢弃；
   - `src/test/capabilities.ts` 共享能力夹具与受影响组件测试更新。
3. **验证链**：`npm run verify` + 受影响 Electron E2E（`app-launch.spec.ts`、`rpc.spec.ts`、`agent-list.spec.ts`、`project-marketplace.spec.ts`、`prompts-marketplace.spec.ts`、`ui-sdk-bridge.spec.ts`）+ `npm test -w @spherse/browser`。

---

## 5. 文档同步计划

完成后按 `doc-sync` 更新：
- `docs/official/architecture/frontend.md`
- `docs/official/project-structure.md`
- `packages/app/README.md`
- `docs/dev/backlog.md`（删除对应已完成条目）

---

## 6. Design Review 处理记录

独立 subagent 对初稿审查发现 3 critical / 6 important / 4 medium / 3 minor，全部采纳并在本版修订：

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| C1 | critical | `session-link-rpc.ts` 的 `subscribe().catch()` 在微任务中把 `"failed"/"fatal"` 覆写为 `"closed"`，且晚挂载错过 `onClosed` | 采纳：在 `RpcTransport`/`RpcClient` 增加可选 `getCloseInfo()`，`session-link-rpc` 维护 `terminalReason`，`subscribe().catch()` 尊重终态不覆写（§2.1、§2.2） |
| C2 | critical | `WsConnection.reconnect()` 异步 `url()` 间隙导致 4 个竞态（误拒、丢帧挂死、双 `subscribe()`、多次 `probe()` 重连风暴） | 采纳：`RpcWsTransport` 增同步 `reconnecting` 标记；`RpcClient.reconnect()` 先 `failPending`；终态 `link.reconnect()` 交由 `onReopen` 触发单次 `subscribe()`（§2.1、§2.2） |
| C3 | critical | `RpcClient.unsubscribe()` 无 `this.closed` 守卫与 `.catch()`，传输终态时产生 `UnhandledPromiseRejection` | 采纳：`unsubscribe()` 补 `if (this.closed) return;` 与 `.catch(() => {})`（§2.1） |
| I1 | important | token getter 漏检 `baseUrl`、缓存命中无条件覆写 `bridge` getter、`queries/` 反向依赖 `stores/` | 采纳：所有 getter 校验 `live.baseUrl === baseUrl`；`shared.ts` 引入 `authority` 保护 `bridge` getter；`prefetchConnectionCapabilities` 改为入参接收 `GlobalApiClient`（§2.3、§2.4） |
| I2 | important | `session-link-rpc.dispose()` 调 `getRpc()` 在切 server 后复活僵尸连接 | 采纳：`connect()` 捕获 `boundRpc`，`dispose()` 仅对 `boundRpc` 退订（§2.2） |
| I3 | important | `notifiedClosed` 跨 `reconnect()` 未重置，吞掉后续 `fatal` 通知 | 采纳：拆分 `everOpenedOrClosed` 与 `notifiedClosed`，`reconnect()` 时重置 `notifiedClosed`（§2.2） |
| I4 | important | Web 失败首启扫码重连卡 30s、晚绑定状态卡 `connecting`、`reconnect()` 缺 catch、Desktop 端口回退漏调 `bus-store.init`、`set()` 顺序 | 采纳：`syncSharedRpcForConnectionChange` 严格在 `set()` 后执行并用 `disposeOtherSharedRpcClients` + `lastResolvedToken` 触发重连；`bus-store.init` 全链路 `try/catch`；`MobileAccessPanel` 刷新后补调 `bus-store.init`（§2.3） |
| I5 | important | 冷启动离线超 31s 重试耗尽后，首次 `resumedAt: null → ts` 被跳过导致永久 Fail-Closed | 采纳：`prev === null && resumedAt !== null` 且 `!inFlight && !unsupported && !cached` 时触发拉取（§2.4） |
| I6 | important | `prefetchConnectionCapabilities` 超时后晚到响应可回写已切换/断开连接的缓存 | 采纳：`timedOut` 守卫丢弃超时后结果并吞掉晚到拒绝（§2.4） |
| M1 | medium | `openSocket()` 空 `url()` 在 `retryAttempt === 0` 时挂死 `openWaiters` | 采纳：`connect()`/`reconnect()` 检测退出态并主动 reject `openWaiters`（§2.2） |
| M2 | medium | `ConnectionCapabilitiesBridge` 卸载 ref 重置与 `inFlightRef` 竞态 | 采纳：cleanup 重置全部 ref，按 `requestId` 门控 `inFlightRef` 并在断连时清零（§2.4） |
| M3 | medium | `resume-probe-scheduler.ts` 漏列 `onOnline` 方法 | 采纳：补 `onOnline(now)` 及对应单测（§2.2） |
| M4 | medium | `disposeOtherSharedRpcClients` 无生产调用方 | 采纳：由 `app-store.ts` `syncSharedRpcForConnectionChange` 调用（§2.3） |
| m1–m3 | minor | `FakeRpcTransport` 扩展、`MobileConnectPage` 说明澄清、用 `RpcErrorCode.MethodNotFound` 常量 | 采纳并写入 §2.4、§4 |

---

## 7. Code Review 处理记录

对实现 commit `2226f0e0` 派发独立 subagent 审查，发现 1 critical / 3 important / 3 medium / 1 minor，全部采纳并修复：

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| C1 | critical | `RpcWsTransport`/`WsConnection` 异步 `url()` 窗口存在并发 `connect()` 误杀 `openWaiters`、并发 `reconnect()` 互相误拒、以及从 `"open"` 调 `reconnect()` 遇空 `url()` 永久锁死三处竞态 | **已修**：`RpcWsTransport` 引入 `attemptGen` 与 `connecting` 合并并发 `connect()`；`WsConnection.openSocket()` 从 `"open"` 拆旧 socket 后遇空 `url()` 显式切 `"closed"`；补齐 3 组时序回归测试 |
| I1 | important | `bus-store.init` 持锁跨越长达 ~3.3 分钟的 `await client.connect()`，且 Web 端同凭据重连无法打断 `waiting-backoff` | **已修**：`bus-store` 拆分为 `bindChain`（仅串行化 `getServerBaseUrl` + 绑定切换）与 `finishBindConnect`；`shared.ts` 升级为 `reconnectSharedRpcClientIfNeeded`，在 token 变更或 `waiting-backoff`/`failed` 时立即重连 |
| I2 | important | `useApiClient` 保留非空重载与 `design.md` 偏离，且 `disposeOtherSharedRpcClients("")` 跳过空 key 条目 | **已修**：`disposeOtherSharedRpcClients` 对 `keepBaseUrl === ""` 清理全部非 local 条目（含空 key），并同步修订 `design.md` 说明 |
| I3 | important | `session-link-rpc` 的 `link.reconnect()` 在 `rpc.reconnect()` 未派发 `onClosed` 即 reject 时卡死 `"connecting"` | **已修**：`.catch()` 恢复终态并重新 `emitState`；另加 `subGen` 守卫防并发 `attach` + `onReopen` 双次 `onOpen` |
| M1 | medium | `MobileAccessPanel.tsx` 的 `refreshConnection().then(() => bus.init())` 缺 `.catch()` | **已修**：追加 `.catch()` 记 `console.warn` |
| M2 | medium | `bus-store.ts` 在 `onReopen` 与 `await connect()/reconnect()` 双写 `resumedAt` | **已修**：仅在 `get().status !== "open"` 时写 `open` 与 `resumedAt` |
| M3 | medium | `ws-transport`、`shared`/`app-store`、`bus-store`、`rpc/client` 缺少部分边界回归测试 | **已修**：全部补齐对应单元测试与跨模块接缝测试 |
| m1 | minor | `shared.ts` 多余导出类型、`resume-probe-scheduler.ts` 新增注释、`design.md` 轻微漂移 | **已修**：收敛内部类型、移除多余注释、同步 `design.md` |
