# ADR-0019：文件变更事件统一进入 core 的 Cordis 事件体系（`fs/changed`）并共享 `busFsWatchChannel`

- 状态：accepted
- 日期：2026-12-06
- 影响：`packages/core`（`OpfsFsPort`、`NodeFsPort`、`ProjectService`、`services/project/events.ts`）、`packages/rpc`（`bus/fs-watch-channel.ts`）、`packages/server`（移除 `bus/` 与 `rpc/fs-watch-channel.ts`）、`packages/browser`（`worker/rpc-app.ts`）

## 背景

Browser 本地版（SharedWorker + OPFS）长期缺少 `fs-watch` bus 通道，文件树、主题热重载、欢迎页 / 自定义侧栏、UI SDK `file:update` 等 9 处前端消费方均无法收到更新。同时，server 侧的 `packages/server/src/bus/fs-watcher.ts` 绕过 `FsPort.watch` 直接调 `node:fs.watch`，且把文件监听作为 server 专属通道实现，导致两端能力割裂，也与 cordis 事件作为核心扩展面的原则不一致。

## 决策

- **Browser 事件源用 `OpfsFsPort` 写原语拦截**：不依赖浏览器原生 `FileSystemObserver`（Firefox / Safari 未支持）；`OpfsFsPort.capabilities.watch = true`，所有 OPFS 写原语按统一语义派发 `FsWatchEvent`（目录复合操作顶层收敛，新建祖先目录逐层派发 `add`）。
- **核心事件归 `ProjectService` 的 `fs/changed`**：由 `ProjectService` 通过 cordis 公开事件 `internal/listener` 配合 `project` 隔离域管理订阅者引用计数，0→1 懒启动 `fsPort.watch("", …)`、1→0 或项目关闭自动停止；不放入 `fs` 工具插件（它是可选能力插件，禁止直接派发事件）。
- **共享 `busFsWatchChannel` 收口到 `@spherse/rpc/bus`**：订阅 `ctx.on("fs/changed")`，统一做路径 `\` → `/` 归一化、`WATCHED_CATEGORIES` + `.git`/`node_modules`/`*.spdata.tmp` 过滤与词汇映射（`add`/`unlink` → `rename`，`change` → `change`）；server 与 browser 组合根共同挂载，移除 `packages/server/src/bus/` 与 `rpc/fs-watch-channel.ts`。
- **不做后端防抖、不改 wire 契约**：沿用前端各消费方防抖，`@spherse/contracts` 与 `@spherse/app` 零改动。

## 后果

- 正：Browser 本地版全部 9 处 `fs-watch` 消费方无感生效；两端共享一套过滤 / 映射 / 生命周期管理代码；core 插件也可直接订阅 `ctx.on("fs/changed")`。
- 负：`fs/changed` 经 `internal/listener` 按项目隔离域劫持，不支持在 root `app.ctx` 或 `{ global: true }` 上订阅；Browser 版仅感知当前 SharedWorker 经 `OpfsFsPort` 发起的写入（OPFS 私有沙箱无外部编辑器写入口）。

## 原始记录

- `docs/dev/infra/2026-12-06-unified-fs-watch-events/`（design + plan）
