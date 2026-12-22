# Browser `RuntimeWorker` 6 态 FSM、统一信封分路与独立二进制通道设计

- **日期**：2026-12-23
- **分支**：`refactor/browser-runtime-worker-fsm-5d2c`（stacked on PR #273 `refactor/browser-lifecycle-coordinator-8a4e`）
- **定位**：Browser 架构收敛路线图 PR 4 / 4

## 1. 背景与问题

经过多轮 iOS Safari 稳定性加固后，`packages/browser/src/client/runtime-transport.ts` 膨胀至 732 LOC、19 个零散可变字段与 6 条重叠终止路径，并存在三处结构性债：

1. **隐式布尔组合状态机**：`endpoint`、`endpointReady`、`suspended`、`shutDown`、`shutdownPromise`、`pendingStops`、`reconnectPromise`、`rejectPendingBoot`、`bootTimer`、`probeTimer`、`activeProbeId` 零散分布在 `RuntimeWorker` 实例上，合法状态组合无法由类型系统约束。
2. **6 条重叠终止路径**：`suspend()`、`gracefulStop()`、`shutdown()`、`dispose()`、`resetEndpoint()`、`forceFinishPendingStops()` 重复维护 `SHUTDOWN_ACK` 等待、定时器清理与 `pendingStops` 集合；且 `gracefulStop()` 允许旧 Worker 未释放 OPFS 锁前立即并发派生新 Worker。
3. **同管道混跑两套协议与硬编码黑名单过滤**：主线程在同一 `Worker.postMessage` 管道注册两个 `message` 监听器，靠 8 项 `spherse-worker-*` 字符串黑名单手工过滤控制帧/二进制帧；Worker 侧 `rpc-app.ts` 亦需硬编码忽略 `SHUTDOWN_SIGNAL`/`PING_SIGNAL`。

## 2. 目标与非目标

### 目标
1. 引入统一 Worker 通道信封 `packages/browser/src/worker/protocol.ts`（`{ ch: "ctrl" | "rpc" | "bin", ... }`），彻底消除主线程与 Worker 两侧的信号黑名单过滤与双监听器。
2. 拆分 `packages/browser/src/client/runtime-transport.ts` 为职责单一的三个模块：
   - `packages/browser/src/client/worker-lifecycle.ts`：显式 6 态判别联合 FSM（`idle | booting | ready | stopping | suspended | dead`）与唯一终止转移入口 `stop(mode, timeoutMs)`。
   - `packages/browser/src/client/worker-binary-channel.ts`：独立的 Transferable 二进制请求多路复用器（`preview` / `export-zip`，含超时隔离与错误名保留）。
   - `packages/browser/src/client/runtime-transport.ts`：薄门面 `RuntimeWorker` + `RpcWorkerTransport` + 默认单例导出，保持 `main.tsx` 与 `host-bridge-browser.tsx` 消费接口不变。
3. 同步改造 Worker 侧 `worker/bootstrap.ts`、`worker/rpc-app.ts` 与 E2E 辅助 `e2e/helpers/mini-rpc.ts` 使用统一信封。

### 非目标
- 不改动 `@spherse/rpc` 核心 `RpcTransport` / `RpcClient` 公共接口（信封封包/解包收敛在 Browser Worker 传输层边界，零侵入桌面/Web 壳）。
- 不改动 `BrowserLifecycleCoordinator` 或 OPFS `OpfsDriver` 语义。

## 3. 详细设计

### 3.1 统一 Worker 通道信封（`packages/browser/src/worker/protocol.ts`）

纯类型 + 轻守卫模块（仅 `import type`，零运行时第三方依赖，确保 Vite Worker chunk 零反向 import）：

```ts
export type WorkerCtrlToWorker =
  | { readonly ch: "ctrl"; readonly kind: "ping"; readonly id: number }
  | { readonly ch: "ctrl"; readonly kind: "shutdown" };

export type WorkerCtrlFromWorker =
  | { readonly ch: "ctrl"; readonly kind: "ready" }
  | { readonly ch: "ctrl"; readonly kind: "pong"; readonly id: number }
  | { readonly ch: "ctrl"; readonly kind: "shutdown-ack" }
  | { readonly ch: "ctrl"; readonly kind: "error"; readonly message: string };

export type WorkerBinToWorker =
  | {
      readonly ch: "bin";
      readonly id: number;
      readonly op: "preview";
      readonly projectId: string;
      readonly relPath: string;
      readonly options?: ReadOpfsPreviewOptions;
    }
  | {
      readonly ch: "bin";
      readonly id: number;
      readonly op: "export-zip";
      readonly projectId: string;
      readonly mode?: ProjectExportMode;
    };

export interface WorkerBinErrorPayload {
  readonly message: string;
  readonly name?: string;
}

export type WorkerBinFromWorker =
  | { readonly ch: "bin"; readonly id: number; readonly ok: true; readonly preview: OpfsPreviewResponse }
  | {
      readonly ch: "bin";
      readonly id: number;
      readonly ok: true;
      readonly zip: { readonly filename: string; readonly body: ArrayBuffer };
    }
  | { readonly ch: "bin"; readonly id: number; readonly ok: false; readonly error: WorkerBinErrorPayload };

export interface WorkerRpcToWorker {
  readonly ch: "rpc";
  readonly frame: RpcClientFrame;
}

export interface WorkerRpcFromWorker {
  readonly ch: "rpc";
  readonly frame: string | RpcServerFrame;
}

export type WorkerEnvelopeToWorker = WorkerCtrlToWorker | WorkerBinToWorker | WorkerRpcToWorker;
export type WorkerEnvelopeFromWorker = WorkerCtrlFromWorker | WorkerBinFromWorker | WorkerRpcFromWorker;
```

两端分路：
- **Worker 侧 `bootstrap.ts`**：仅处理 `ch === "ctrl"`（`kind === "shutdown"` / `"ping"`），发出 `{ ch: "ctrl", kind: "pong" | "shutdown-ack" | "error", ... }`。
- **Worker 侧 `rpc-app.ts`**：
  - `RpcConnectionHandler` 的 `send` 发送 `{ ch: "rpc", frame: data }`；
  - `port.onmessage` 按 `ch` 精确分路：`ch === "bin"` → `handleBinRequest`；`ch === "rpc"` → `handler.onMessage(data.frame)`；`ch === "ctrl"` 直接忽略（零信号黑名单）；
  - 就绪发送 `{ ch: "ctrl", kind: "ready" }`。
- **主线程 `worker-lifecycle.ts`**：每个 `WorkerEndpoint` 仅注册**一个** `message` 监听器，按 `msg.ch` 分派至 `handleCtrl` / `onBinMessage` / `handleRpc`。
- **E2E `packages/browser/e2e/helpers/mini-rpc.ts`**：监听 `ch === "ctrl" && kind === "ready"`，收发 RPC 走 `{ ch: "rpc", frame }`（兼容 string / object `frame`）。

### 3.2 显式 6 态 FSM（`packages/browser/src/client/worker-lifecycle.ts`）

#### 状态定义

```ts
export type WorkerStopMode = "suspend" | "graceful" | "shutdown" | "dispose";

export type WorkerPhase = "idle" | "booting" | "ready" | "stopping" | "suspended" | "dead";

type WorkerState =
  | { readonly phase: "idle" }
  | {
      readonly phase: "booting";
      readonly endpoint: WorkerEndpoint;
      readonly readyPromise: Promise<void>;
      readonly resolveBoot: () => void;
      readonly rejectBoot: (err: Error) => void;
      readonly bootTimer: ReturnType<typeof setTimeout>;
      readonly detach: () => void;
    }
  | {
      readonly phase: "ready";
      readonly endpoint: WorkerEndpoint;
      readonly detach: () => void;
      probe: { readonly id: number; readonly timer: ReturnType<typeof setTimeout> } | null;
    }
  | {
      readonly phase: "stopping";
      readonly endpoint: WorkerEndpoint;
      readonly stopPromise: Promise<void>;
      readonly forceFinish: (outcome: "idle" | "disposed" | "suspended" | "dead", suppressClosed?: boolean) => void;
      readonly tightenTimeout: (timeoutMs: number) => void;
      readonly notifyClosedOnFinish: boolean;
      nextPhase: "idle" | "suspended" | "dead";
      pendingRespawn: {
        readonly promise: Promise<void>;
        readonly resolve: () => void;
        readonly reject: (err: Error) => void;
      } | null;
      probeRequested: boolean;
    }
  | { readonly phase: "suspended" }
  | { readonly phase: "dead"; readonly shutdownPromise: Promise<void> };
```

#### 单一终止转移 `stop(mode, timeoutMs?)`

所有停止/挂起/关闭/销毁路径统一收口为 `stop(mode, timeoutMs?)`，消灭 `pendingStops` 集合与多套 `SHUTDOWN_ACK` 等待代码：

| 当前状态 | `dispose` | `suspend` | `graceful` (1s) | `shutdown` (3s) |
|---|---|---|---|---|
| `idle` | no-op（递增 `epoch`） | `→ suspended`（置 `closeInfo`） | no-op | `→ dead`（置 `closeInfo`） |
| `suspended` | no-op（递增 `epoch`） | 保持 `suspended` | no-op | `→ dead`（置 `closeInfo`） |
| `booting` | 立即清 timer/销毁 `→ idle`，rejectBoot(`disposed`)，不发 `onClosed` | 立即清 timer/销毁 `→ suspended`，rejectBoot(`suspended`)，发 `onClosed` | 清 timer/detach，rejectBoot(`stopped`)，发 `ctrl/shutdown` 进 `stopping(next=idle, notifyClosedOnFinish=false)`，立即发 `onClosed` | 置 `closeInfo`，清 timer/detach，**立即** rejectBoot(`shut down`)，发 `ctrl/shutdown` 进 `stopping(next=dead, notifyClosedOnFinish=true)`，待 ack/超时销毁 `→ dead` 并单次发 `onClosed` |
| `ready` | 清 probe/销毁 `→ idle`，不发 `onClosed` | 清 probe/销毁 `→ suspended`，发 `onClosed` | 清 probe/detach，发 `ctrl/shutdown` 进 `stopping(next=idle, notifyClosedOnFinish=false)`，立即发 `onClosed` | 置 `closeInfo`，清 probe/detach，发 `ctrl/shutdown` 进 `stopping(next=dead, notifyClosedOnFinish=true)`，待 ack/超时销毁 `→ dead` 并单次发 `onClosed` |
| `stopping` | 拒绝排队 `pendingRespawn`（`disposed`）、清 `probeRequested`、`forceFinish("disposed", true)` | 若 `nextPhase !== "dead"`，拒绝排队 `pendingRespawn`（`suspended`）、清 `probeRequested`、`forceFinish("suspended", true)`；若 `dead` 则忽略 | 复用现有 `stopPromise`（视需要 `tightenTimeout`） | 升级 `nextPhase = "dead"`（不重发 `onClosed`，保留原 `notifyClosedOnFinish`）、拒绝排队 `pendingRespawn`（`shut down`）、清 `probeRequested`、`tightenTimeout`，复用 `stopPromise` |
| `dead` | no-op | no-op | 返回 `shutdownPromise` | 返回 `shutdownPromise`（引用恒等） |

所有终止转移在离开 `booting`/`ready` 时同步调用 `onEndpointReset(err)` 拒绝在途二进制请求。

#### 关键状态转移不变量
1. **单活 Worker 与 `stopping` 排队安全**：`stopping(nextPhase: "idle")` 期间若有 `acquire()` / `reconnect()` 到达，共享挂载于 `stopping.pendingRespawn` 的去重 Promise；`probe()` 置 `stopping.probeRequested = true`。仅自然 ack/超时落盘 `idle` 时才按需派生新 Worker；若期间被 `dispose()` / `suspend()` / `shutdown()` 打断，立即拒绝 `pendingRespawn` 并清除 `probeRequested`，绝不派生僵尸 Worker。
2. **先落状态再发 `postMessage`**：进入 `stopping` 时先写入 `this.state = stoppingState` 并绑定 `endpoint.onError(() => finish())`，再执行 `endpoint.postMessage({ ch: "ctrl", kind: "shutdown" })`，防止同步抛错或同步 ack 回调被旧状态覆写。
3. **`onReopen` 与冷启动 `suspended` 契约**：
   - `booting → ready` 时先落 `state = ready` 与 `closeInfo = null`，若 `everOpenedOrClosed` 为 `true` 先于 `resolveBoot()` 同步触发 `notifyReopenListeners()`，保证 `onReopen` 内调 `connect()` 拿到已 resolved 态。
   - `suspended` 态调用 `acquire()` 时必须置 `hasAttemptedBoot = true` 与 `everOpenedOrClosed = true` 后再 reject，保证冷启动前被 `pagehide` 挂起后可通过 `resume() → probe()` 重建并触发 `onReopen`。
4. **探活（`probe()`）与 `reconnect()` 全状态矩阵**：
   - `probe()` 仅 `hasAttemptedBoot === true` 时生效；`ready` 态**先**建 `state.probe = { id, timer }` 再发 `ctrl/ping`（防同步 `pong` 残留定时器）；收到同 `id` `ctrl/pong` 或任意合法入站 `rpc` 帧清定时器；超时或发送异常清端点 `→ idle` → `notifyClosedListeners()` → 仅当 `state.phase === "idle" && epoch === savedEpoch` 时重建（防止 `onClosed` 重入 `dispose()` 后误重建）。
   - `reconnect()` 覆盖全部 6 态：`dead`/`suspended` 立即 reject；`booting` 返回 `state.readyPromise`（去重）；`stopping` 按 `nextPhase` 拒绝或复用 `pendingRespawn.promise`；`ready` 销毁端点 + `onEndpointReset("reconnecting")` + `notifyClosedListeners()` 后按当前 `phase`/`epoch` 决定是否 `acquire()`；`idle` 在 `closeInfo !== null` 时置 `everOpenedOrClosed = true` 后 `acquire()`。
5. **Worker 侧与打包约束**：
   - `worker/rpc-app.ts` 保持 `ch === "bin"` 分支位于 `if (this.disposed) return;` 之前，保证 dispose 后仍立即回错误帧不挂死调用方；
   - `WorkerEndpoint.onError` 返回退订函数并纳入 `detach()`；
   - `main.tsx` → `runtime-transport.ts` → `worker-lifecycle.ts` 保持静态 import，且字面保留 `new Worker(new URL("../worker/index.ts", import.meta.url), { type: "module", name: "spherse-runtime" })` 满足 `check-bundle-size.mjs` 与 `mini-rpc.ts`。

### 3.3 独立二进制通道（`packages/browser/src/client/worker-binary-channel.ts`）

- 接收 `ensureReady: () => Promise<void>` 与 `getReadyEndpoint: () => WorkerEndpoint | null` 及超时配置（`previewTimeoutMs = 15_000`、`exportTimeoutMs = 60_000`）。
- 每次请求先 `await ensureReady()`，恢复微任务后**同步**读取 `getReadyEndpoint()`（防等待期间端点已停止/销毁后向已终止 Worker 静默丢包挂死 15s/60s），随后注册 `pending` 并发送 `WorkerBinToWorker`；`catch` 块以 `if (this.pending.delete(id))` 守卫同步重入 `rejectAll`。
- `readPreviewResource(projectId, relPath, options?)` 与 `exportProjectZip(projectId, mode?)` 单请求超时抛 `name = "TimeoutError"` 且不触碰 Worker 生命周期。
- `handleMessage(msg: WorkerBinFromWorker)` 精准匹配 `id` 并回填结果或还原 `error.name`。
- `rejectAll(err: Error)` 在 Worker 端点重置/停止时统一清理并拒绝全部在途请求。

### 3.4 薄 `RuntimeWorker` 与 `RpcWorkerTransport`（`packages/browser/src/client/runtime-transport.ts`）

- `RuntimeWorker` 组合 `WorkerLifecycle` + `WorkerBinaryChannel`，保留全部既有方法签名（`acquire` / `reconnect` / `probe` / `suspend` / `resume` / `gracefulStop` / `shutdown` / `dispose` / `getCloseInfo` / `send` / `onFrame` / `onClosed` / `onReopen` / `readPreviewResource` / `exportProjectZip`）及模块默认单例导出。
- 新增 `getPhase(): WorkerPhase` 便于测试与诊断，不暴露内部可变状态。

## 4. 风险与兼容性检查

1. **Worker 打包完整性**：`worker/protocol.ts` 仅含类型与轻量守卫函数，无副作用；`npm run check:bundle -- --strict` 校验零 Worker 入口反向 import。
2. **既有测试契约**：
   - `runtime-transport.browser.test.ts`：更新伪造 Worker 测试桩与断言为新信封格式 `{ ch: "ctrl" | "rpc" | "bin", ... }`；将原"允许 `gracefulStop` 未 ack 时并发派生第 2 个 Worker"的用例升级为验证**单活 Worker 串行排水不变量**（`acquire()` 等待 `gracefulStop` 完成后再派生新 Worker，且 `shutdown()` 升级 `stopping` 为 `dead` 时绝不派生新 Worker）；补充覆盖全部 6 态转移与异常边界的 FSM 单测。
   - 抽取共享测试辅助 `packages/browser/src/__tests__/worker-rpc-test-support.ts`（`MessagePortTransport` 适配 `{ ch: "rpc", frame }`），统一更新 `worker-rpc.browser.test.ts`、`worker-rpc-lifecycle.browser.test.ts`、`marketplace.browser.test.ts`、`project-import-export.browser.test.ts`、`worker-bootstrap.node.test.ts` 与 `packages/browser/e2e/helpers/mini-rpc.ts`。
   - `runtime-transport.browser.test.ts` 中 `shutdown()` 中断 `booting` 的报错文案统一为 `"spherse runtime worker shut down"`（清晰表达终态原因）。

## 5. 文档同步计划

- `docs/official/architecture/desktop.md`：更新 Browser Worker 通信与生命周期状态机描述（统一 `{ ch: "ctrl" | "rpc" | "bin" }` 信封、6 态 FSM、独立二进制通道）。
- `docs/official/project-structure.md`：检查 `packages/browser/src/client/` 与 `worker/` 摘要是否需微调。
- `docs/dev/backlog.md`：移除已完成的 PR 4 条目，并追加一条"iOS Safari 真机回归验证 Browser 架构收敛（PR 1-4）"手动验证条目。
