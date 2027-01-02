# 测试体系

> 覆盖范围：全仓测试分层、各层职责与选型规则、共享测试工具、验证链。
> 命令速查见根 `AGENTS.md`「启动和联调方式」；renderer 组件测试细则见 `packages/app/README.md`「测试与验证」；各域架构见 `architecture/`。
> 测试基建的设计过程与迁移归档见 `docs/dev/infra/2026-08-29-react-component-testing/`。

## 分层总览

| 层 | 运行环境 | 覆盖对象 | 归属 | 反馈 |
|---|---|---|---|---|
| 纯逻辑单测 | Node / jsdom | store、query、reducer、纯函数、hook 数据流、SW 沙箱、根脚本 | storage / core / server / app / web / contracts / sdk / `scripts/` | 秒级 |
| 组件测试 | jsdom + Testing Library | React 组件渲染、ARIA 状态、交互 | `packages/app`、`packages/web` | 秒级 |
| 契约测试 | Node / browser | 跨层接缝：`project` 写门面、`sessions` 服务、RPC 方法组（对真实 core）、store 端口契约、HTTP/WS contract | storage / core / rpc / server / desktop / browser | 秒级 |
| 架构不变量 | Node（源码扫描 / 导出面快照） | 跨文件完整性、层边界负断言、包导出面、文档漂移 | `packages/app`（`*.structure.test.ts`）、`storage`/`core`/`rpc`（`exports.test.ts`）、`scripts/check-docs.mjs` | 秒级 |
| E2E | 真实 Electron / Chromium + Playwright | 启动链、路由、多面板集成、UI SDK、Browser Worker/OPFS/SW/Web Locks | `packages/desktop/e2e/`、`packages/browser/e2e/` | 分钟级 |
| 打包 smoke | 打包产物（asar） | electron-builder 配置、native dependency、安装包可启动 | `packages/desktop/e2e/packaged-smoke.spec.ts` | 分钟级 |

## 各层职责

### 纯逻辑单测

- 覆盖 stores / queries / lib / hooks 的数据流与不变量：项目隔离、缓存失效、竞态、清理路径；根脚本单测位于 `scripts/*.test.mjs`（`node --test`）。
- 不变量密集的纯逻辑（fold、access policy、错误分类、tree model）先写测试再实现；UI 与集成路径实现后补（不强求 TDD）。
- Query 相关测试每测试新建 `QueryClient`（app 用 `createTestQueryClient`），禁止跨测试泄漏缓存状态。

### 组件测试（`packages/app`、`packages/web`）

- 工具链：Vitest + jsdom + `@testing-library/react` + `user-event` + `jest-dom`（`packages/web` 另含 `node:vm` 沙箱单测覆盖 `public/sw-update-handler.js`）。
- `packages/app/src/test/` 提供 `renderWithProviders`、`createTestQueryClient`、`createMockHostBridge` 与 bus 事件 mock；`packages/web` 在 `vitest.setup.ts` 配清理与 stub，`src/test/` 仅放 `jest-dom.d.ts`。
- 组件测试红线（查询优先级、fake timers、卸载清理顺序、禁 `createRoot` 样板）见 `packages/app/README.md`「测试与验证」。

### 契约测试（跨层接缝）

跨包红线（core `project` 写门面与 `sessions` 服务方法，消费方包至少各有一条不 mock 被测方法的契约测试）见根 `AGENTS.md`，现有落点：

- **rpc**：`packages/rpc/src/__tests__/groups/{project,app}/` 对真实 core 经 `RpcDispatcher` 测试全部基座组；`registry-*.test.ts` 钉注册与可选组生命周期；`exports.test.ts` 钉导出快照。
- **server**：`write-facade-contract.test.ts`、`rpc-session-change-events.test.ts`、`registry-contract.test.ts`、`rpc-channels.test.ts`、`ws-rpc.test.ts` 与 `create-server.test.ts`（组合根与 runConfig 扇出）。
- **desktop**：`packages/desktop/electron/server-assembly.test.ts` 经真实 server 与 `/api/rpc-debug` 覆盖写门面与 `sessions` 服务。
- **browser**：`packages/browser/src/__tests__/` 分 `node`（`*.node.test.ts`）与 `browser`（`*.browser.test.ts`，Playwright Chromium）两 project，覆盖宿主专属组、MessageChannel 完整 RPC、OPFS 持久化与注册表生命周期。
- **storage**：`packages/storage/src/__tests__/` 分 `node`（`exports.test.ts`、`node-fs-port.test.ts`）与 `browser`（OPFS 契约与 Worker 并发压测），两后端共用 `fs-port-contracts.ts`。
- **core**：`packages/core/src/__tests__/cordis/` 存放 cordis rc.14 语义探针（事后挂载、可选组），升级依赖时最先告警。
- **RPC 测试辅助**：`@spherse/rpc/testing` 的 `mountGroup(group, { services, config })` 在真实 `createAgentHost().ctx` 上挂单组/通道测 handler（无需起完整项目磁盘 I/O；`models` 用真服务）。
  - server 的 `openTestProject(root, options)`（`packages/server/src/__tests__/test-core.ts`）用真实 core 打开项目并挂全部 server 组/通道，经真实 `RpcDispatcher` 断言。
- HTTP/WS 边界 schema 统一在 `@spherse/contracts`，server contract 测试驱动真实路由，renderer 复用同一套 parser。

### 架构不变量（structure test）

- `*.structure.test.ts` 仅允许全 src 完整性清单（如 `clearProject` 全进 `closeProjectCascade`）与层边界负断言（如禁止业务代码读 `bridge.surface`）。
- 禁止断言单文件实现细节（className、函数名、调用顺序）；行为断言写组件/逻辑测试，样式约束交 ESLint。

### E2E（`packages/desktop`、`packages/browser`）

- **Desktop E2E**（`packages/desktop/e2e/`）：覆盖 Electron 启动、项目恢复、路由、文件树、content browser、chat/session、划词会话、UI SDK、浮窗、市场与全局搜索。
  - 按变更影响面选跑对应 spec（`npm run test:e2e --workspace=packages/desktop -- e2e/<name>.spec.ts`，可加 `-g "<case>"`）；合并/发布前跑 `npm run verify:e2e`。
  - 辅助工具在 `e2e/helpers/`：`electron.ts` 提供 `electronLaunchArgs`（Linux 自动加 `--no-sandbox`，`eslint.config.js` 强约束），`rpc-real.ts` 调 `/api/rpc-debug` 与 stub LLM，`chat.ts` mock chat scope。
  - 涉及打包链时跑 `npm run pack -w @spherse/desktop && SPHERSE_SMOKE=1 npm run test:smoke -w @spherse/desktop`；发版 CI 在对应架构 job 自动执行。
- **Browser E2E**（`packages/browser/e2e/`）：Playwright Chromium 覆盖 DedicatedWorker 启动与降级、OPFS ZIP 导出/重导入、Web Locks 单实例抢占、SW 预览资源与上传、空间云同步跨端拉取与冲突一键解决（`cloud-sync.spec.ts`）；本地命令 `npm run verify:web-e2e`。

### i18n 与文档校验

- `npm run check:i18n` 校验三语 key 与插值变量一致性（流程见 **i18n** skill）；`npm run check:docs` 校验站内链接、目录索引、单一来源计数与写作预算，均纳入 `npm run verify`。

## 选型规则

新增测试时按顺序判断落点：

1. 纯逻辑或数据流（无 DOM）→ 纯逻辑单测
2. 组件渲染、ARIA 状态、用户交互 → 组件测试
3. 跨进程/跨层接缝行为 → 契约测试（不 mock 被测方法本身）
4. 跨面板或需要真实 Electron / Chromium 环境 → E2E
5. 跨文件结构约束（无法用行为表达）→ structure test（优先确认 ESLint 能否表达）
6. 布局、CSS、主题视觉效果 → E2E 冒烟 + 人工验证（组件测试不断言样式；E2E 不测单组件内部行为）

## 验证链

```bash
npm run verify          # lint + check:deps + check:docs + check:hygiene + test:scripts + turbo(build/typecheck/test) + check:i18n
npm run check:bundle    # 构建后检查各端首屏与 Worker 包体预算（预算默认告警、--strict 报错；Worker 入口零反向 import 恒硬阻断）
npm run verify:e2e      # verify + desktop 全量 E2E（合并/发布前）
npm run verify:web-e2e  # verify + browser Playwright E2E
```

- 全仓单元测试目录与 E2E 目录均已纳入根 `eslint.config.js`（生产源码、E2E 与测试 helper 强制 `@typescript-eslint/no-explicit-any: "error"`，`*.test.{ts,tsx}` 暂豁免）及各包 `tsconfig.test.json` / `tsconfig.e2e.json` 类型检查。
- 单包快速回路：`npm test -- --filter=@spherse/<pkg>`（经 Turborepo 按 DAG 自动构建/复用上游缓存）；上游已就绪时可直接 `npm test -w @spherse/<pkg>`。
- pre-commit 跑 `npm run lint`；`pr-build.yml` 对所有 PR（含 docs-only）必跑零依赖 `docs-check`，对非 docs-only PR 经 `.turbo/cache` 跑 `npm run verify`
  - `verify` 之后另设非阻断 `check:bundle` 与 `npm audit` 告警步骤
- `e2e.yml` 按依赖链分流：Desktop Electron E2E 在 `ubuntu-24.04`（Xvfb）拆 3 shard 并行（`desktop-e2e`）并由 fail-closed `e2e` 汇总；Browser E2E 并列跑单 job `browser-e2e`（`ubuntu-24.04`）
- `services/cloud/**` 变更在 PR 与 `dev`/`main` push 触发 `cloud-ci.yml`（Postgres 16 集成测试、`go vet`、`golangci-lint`、`govulncheck`、`docker build`）
- tag push 发版保持冷构建，跑 `npm run verify` 与架构匹配 job 上的打包 smoke（发版不跑 E2E，拦截在 PR 阶段）。

## 维护规则

- 测试基建变更同步本文件与受影响的 package README。
- 可用 ESLint 表达的约束（import 边界、样式 token）优先 ESLint；需跨文件图谱或运行时信息的才进 structure test。
