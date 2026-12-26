# 决策记录（ADR）

编号短文档，记录统治架构的决策及其理由——「为什么这样做、当时否决了什么」。

## 规则

- 命名 `NNNN-slug.md`，编号递增不复用
- 骨架：状态 / 日期 / 影响 / 背景 / 决策 / 后果 / 原始记录（指向 `docs/dev/` 长文）
- **只追加不重写**：决策被推翻时只把状态改为 `superseded（由 ADR-NNNN 接替）`，原文不动
- **在决策发生时写**，10-20 行即可；不做全量历史补录——历史理由由 `docs/dev/` 设计文档承载，此处只索引承重决策
- `docs/official/` 在相应论断处链接「为什么见 ADR-NNNN」

## 索引

| ADR | 决策 | 状态 |
|---|---|---|
| [0001](0001-event-log-fold.md) | Session 数据采用 append-only 事件日志 + fold 投影 | accepted |
| [0002](0002-capability-kernel.md) | core 采用微内核 + Capability 贡献点模式 | superseded（由 ADR-0016 接替） |
| [0003](0003-single-assembly-point.md) | 唯一装配点（组合根），运行期不做缝合（2026-12-03 修订：core 内组合根改为 `createAgentHost` / `openProject`，激活顺序由 inject 决定） | accepted |
| [0004](0004-persist-before-callback.md) | 事件先持久化再广播（persist-before-callback） | accepted |
| [0005](0005-path-access-policy.md) | 路径访问权限集中为 category 白名单 | accepted |
| [0006](0006-host-bridge-shells.md) | 三壳共享 renderer，宿主差异经 HostBridge 抽象（2026-12-06 演进见 ADR-0020：`HostCapabilities` 退役并入四维 Feature Gate） | accepted |
| [0007](0007-contracts-in-code.md) | API 契约 schema 进代码（contracts + parseContract） | accepted |
| [0008](0008-no-frontend-auto-retry.md) | chat turn 失败不做前端自动重试，仅手动重试 | accepted |
| [0009](0009-app-exports-whitelist.md) | 壳消费 app 仅经 exports 白名单 | accepted |
| [0010](0010-server-auth-model.md) | 本地 server 鉴权模型：always-on token + 认证制 CORS + Host 校验 | accepted |
| [0011](0011-chat-wire-cursor-replay.md) | chat wire 协议携带 seq，重连恢复以游标重放取代 HTTP 对账 | accepted |
| [0012](0012-chat-hub-lifecycle-ownership.md) | chat hub 生命周期与所有权收口（runtime 身份索引、channel 状态机、release 权归 core、server 单点关停） | accepted |
| [0013](0013-feature-gated-tools.md) | feature 门控工具通道（`featureTools`：白名单后追加、不进 toolCatalog） | accepted |
| [0014](0014-mcp-sdk-v2-stateless-protocol.md) | MCP 升级 SDK v2（2026-07-28 无状态协议）并移除 sse transport | accepted |
| [0015](0015-settings-partitioned-persistence.md) | settings 分区持久化与模型配置 server 化（write-only key） | accepted |
| [0016](0016-cordis-fiber-event-extension.md) | core 以 cordis fiber + 事件为唯一扩展机制，自研 kernel 退役，贡献与顺序无关 | accepted |
| [0017](0017-project-path-canonicalization.md) | 项目内路径先规范化再裁决（唯一入口 `toProjectRelativePath`），OS 路径判断单独经 `/node` 导出 | accepted |
| [0018](0018-rpc-method-group-components.md) | RPC 方法组是带 `inject` 的对象组件，两级注册，可选组由能力服务在场决定；RPC 层不 provide 服务，交给 hub 的句柄只认 `handle.sessions` | accepted |
| [0019](0019-unified-fs-watch-events.md) | 文件变更事件统一进入 core 的 Cordis 事件体系（`ProjectService` 懒启停 `fs/changed`），Browser 走 `OpfsFsPort` 写拦截，两端共用 `@spherse/rpc/bus` 的 `busFsWatchChannel` | accepted |
| [0020](0020-unified-surface-feature-gate.md) | 三端术语统一为 `Surface`（`desktop`/`web`/`browser`），退役 `HostCapabilities`，收口为四维声明式 Feature Gate（`surface × viewport × pointer × runtimeCapabilities`）与统一 `useViewport`/`usePointer` 原语 | accepted |
| [0021](0021-go-cloud-platform-supabase-bff.md) | 顶层独立 Go 平台服务（`services/cloud/`）+ Supabase Auth BFF + Postgres 独立 `cloud` schema 服务端 Session，前端零 Supabase 依赖 | accepted |
| [0022](0022-jsonl-session-memory-storage.md) | 统一会话与长期记忆权威存储为 `FsPort` 上的分 Chunk JSONL（`sessions/{id}/meta.json` + 1 MiB `.jsonl`、`memory/entries.jsonl`），清退运行时 SQLite / IDB 与 `better-sqlite3`，Desktop 经内置 `node:sqlite` 一次性迁移存量 `.db` | accepted |
| [0023](0023-html-iframe-sandbox-isolation.md) | 内嵌 HTML iframe 三端沙箱隔离：Desktop/Web Opaque Origin + Scoped Preview Ticket、Browser 独立 Sandbox Origin（`sandbox-sw.js` + `MessagePort`）自动降级 Opaque、UI SDK `SdkIframeRegistry` 登记校验与 Electron 主框架 IPC / 导航纵深防线 | accepted |
| [0024](0024-storage-package-opfs-gateway.md) | 独立底层零依赖存储包 `@spherse/storage`（`FsPort` 契约 + `./opfs` 单队列 `OpfsDriver`/`OpfsFsPort`），`@spherse/core` 经 `createStoragePlugin` 插件化接入，Browser 预览与导出统一经 Worker 二进制网关访问 OPFS | accepted |
| [0025](0025-chat-unified-session-event-wire.md) | Chat wire 统一为原始 `SessionEvent` 事实流（`session_event` + 极简临时增量 8 帧），淘汰 `ChatWireProjector` 与前端双归约管线（演进自 ADR-0011） | accepted |
