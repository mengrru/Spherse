# 测试目录纳入 Lint / Typecheck、锁定生产代码零 `any` 与仓库忽略产物守卫设计

- 日期：2026-12-14
- 状态：Reviewed（已吸纳 Design Review 全部 12 项反馈，进入实现）
- 关联：`docs/dev/backlog.md`（「把 e2e 与各包测试目录纳入 lint / typecheck」「锁定生产代码零 `any` 并清理测试内 `any`」「移除被 git 跟踪的 `packages/browser/.vitest-attachments/`」）、`docs/dev/infra/2026-12-14-turborepo-build-orchestration/design.md`、`docs/dev/infra/2026-12-13-workspace-deps-governance/design.md`

---

## 1. 背景与问题盘点

当前全仓在代码静态质量门禁上存在四类缺口：

1. **ESLint 覆盖盲区**：根 `eslint.config.js` 的 `tsFiles` 遗漏了全部 39 个独立目录测试与 E2E 文件：
   - `packages/desktop/e2e/**/*.ts`（36 文件，实测暴露 3 条 `@typescript-eslint/no-unused-vars`）；
   - `packages/browser/e2e/**/*.ts`（2 文件，0 错）；
   - `packages/presets/__tests__/**/*.ts`（1 文件，0 错）。
2. **Typecheck 覆盖盲区**：12 个 npm workspaces 中有 9 个包的测试或 E2E 目录未被 `npm run typecheck` 检查：
   - 6 个 Node/共享库包（`i18n` / `sdk` / `core` / `contracts` / `rpc` / `server`）的 `tsconfig.json` 为避免把测试编入 `dist/` 而声明了 `"exclude": ["src/__tests__"]`；
   - `packages/presets/tsconfig.json` 仅 `include: ["src"]`，漏掉 `__tests__/sync-templates.test.ts`；
   - `packages/browser/tsconfig.json` 排除了 `src/**/__tests__/**` 且未包含 `e2e/`；
   - `packages/desktop` 的 `tsconfig.json` / `tsconfig.node.json` 覆盖了 `src/` 与 `electron/`（含 `electron/**/*.test.ts`），但遗漏 `e2e/`（36 文件）与根下 3 个 `*.test.ts`。
   - 实测将这 9 个包的测试/E2E 纳入 `tsc --noEmit` 后共暴露 **363 条**存量类型报错（`core` 318、`rpc` 19、`desktop` 根测试 10、`browser` 9、`desktop/e2e` 4、`server` 3；其余 4 包为 0）。
3. **生产代码 `@typescript-eslint/no-explicit-any` 未锁死**：
   - `eslint.config.js` 在顶层 TS 规则中将 `@typescript-eslint/no-explicit-any` 置为 `"off"`，无法防止生产代码回退引入 `any`。
   - 实测全仓生产源码业务代码 0 `any`，仅存 **39 处**两类框架泛型逆变类型擦除：
     - `packages/core` 34 处：`AgentTool<any>`（`@earendil-works/pi-agent-core` 在 `execute` 参数上逆变，并用 `IsAny<TParameters>` 专门支持 `AgentTool<any>[]` 作为异构工具超类型），以及 2 处 `AgentToolResult<any>` / `TDetails = any`；
     - `packages/rpc/src/registry/define.ts` 5 处：`AnyRpcGroup = RpcGroup<any>`、`AnyRpcChannel = RpcChannel<any>`（cordis `Component.Object<C>` 对 `C` 逆变）及 3 处内部函数重载辅助类型。
   - 测试代码中残留 **349 处** `any`，全部位于 `*.test.{ts,tsx}`（`e2e/**`、`__tests__` helpers、`src/test/**` 均为 0 处）。
4. **误跟踪的 `.gitignore` 产物**：
   - `packages/browser/.vitest-attachments/` 下 11 张 PNG 截图在 `.gitignore` 加入 `.vitest-attachments/` 前已被 git 跟踪，至今留在仓库中，且缺乏防止再次误跟踪已忽略产物的 CI 守卫。

---

## 2. 目标与非目标

### 目标
1. 将全仓所有 workspace 的测试与 E2E 目录纳入 `npm run lint`（`eslint.config.js`）与 `npm run typecheck`（`tsconfig.test.json` / `tsconfig.e2e.json`），清零全部存量 lint 与类型报错。
2. 在 `eslint.config.js` 正式对生产源码（及 e2e / 测试 helper / 配置脚本）启用 `@typescript-eslint/no-explicit-any: "error"`，将生产源码中的逆变类型擦除收敛至 3 处有据可查的单一类型别名，其余全部消除。
3. 移除 `packages/browser/.vitest-attachments/` 中 11 张误跟踪 PNG，新增轻量守卫脚本 `scripts/check-repo-hygiene.mjs`（含单测）并接入 `npm run verify`，永久阻断任何命中仓库 `.gitignore` 的文件被提交进 git。
4. 与 Turborepo（PR #236）及 `scripts/check-deps.mjs` 精确对齐依赖与缓存输入边界。

### 非目标
- 不在本期清理 `**/*.test.{ts,tsx}` 中存量 349 处 `any`（保持 `**/*.test.{ts,tsx}` 的 `no-explicit-any: "off"`，并在 backlog 中登记后续分包清理；`*.spec.ts`、测试 helper 与 `src/test/**` 已 0 `any`，直接受 `"error"` 约束）。
- 不将独立于 12 个 npm workspaces 的 `services/cloud/cloudflare/` 纳入根 ESLint / Turborepo。
- 不改变任何运行时行为或公共 API 契约（对外包 `index.ts` 导出面保持最小集合不变）。

---

## 3. 详细设计

### 3.1 ESLint 覆盖范围与 `@typescript-eslint/no-explicit-any` 策略

修改根 `eslint.config.js`：

1. **补齐 `tsFiles` 与 Node globals**：
   - `tsFiles` 新增 `"packages/*/e2e/**/*.{ts,tsx}"` 与 `"packages/*/__tests__/**/*.{ts,tsx}"`；
   - Node globals block 新增 `"packages/*/e2e/**/*.{ts,tsx}"` 与 `"packages/*/__tests__/**/*.{ts,tsx}"`；
   - 修复新纳入文件暴露的 3 条 `@typescript-eslint/no-unused-vars`（`packages/desktop/e2e/{chat-streaming-resilience,chat-withdraw,settings}.spec.ts`）。
2. **锁定 `@typescript-eslint/no-explicit-any: "error"`**：
   - 顶层 `tsFiles` block 中将 `"@typescript-eslint/no-explicit-any": "off"` 改为 `"error"`；
   - 保留现有 `{ files: ["**/*.test.{ts,tsx}"], rules: { "@typescript-eslint/no-explicit-any": "off" } }` override，使生产源码、`*.spec.ts`、`e2e/helpers/**`、`src/test/**`、`__tests__/**` 内非 `.test.ts` helper 及配置文件均受 `"error"` 约束。
3. **生产源码 39 处逆变类型擦除收敛**：
   - `packages/core/src/services/session/tool-types.ts`：
     - 定义包内共享别名（纯 linter 指令，不经 `packages/core/src/index.ts` 新增对外导出）：
       ```ts
       // eslint-disable-next-line @typescript-eslint/no-explicit-any
       export type AnyAgentTool = AgentTool<any>;
       ```
     - `TypeBoxAgentTool<TParameters extends TSchema = TSchema, TDetails = Record<string, unknown> | undefined>` 将默认 `TDetails` 从 `any` 收紧为 `Record<string, unknown> | undefined` 并 `extends Omit<AgentTool<TSchema, TDetails>, ...>`（全仓 13 个单参数工具在成功/错误分支会返回不同对象或 `undefined`，选用 `Record<string, unknown> | undefined` 可在完全消除 `any` 的同时兼容所有单参数工具及其测试，无需强行修改各工具签名；`render-card.test.ts` 同步显式断言 `expect(result.details).toBeDefined()`）；
     - `packages/core/src/services/session/events.ts:81` 的 `AgentToolResult<any>` 改为 `AgentToolResult<unknown>`；
     - 将 `packages/core/src/` 中其余全部 31 处 `AgentTool<any>` 替换为 `AnyAgentTool`。
   - `packages/rpc/src/registry/define.ts`：
     - `AnyRpcGroup` 与 `AnyRpcChannel` 为 cordis 异构组件集合必需的逆变擦除点，各保留单行 `// eslint-disable-next-line @typescript-eslint/no-explicit-any`；
     - 将 `defineProjectGroup` / `defineAppGroup` / `defineChannels` / `defineChannel` 的 3 处内部重载实现辅助类型（`AnyGroupOptions` / `AnyChannelsOptions` / `AnyChannelOptions`）改写为泛型函数实现，彻底消除这 3 处 `any`。

### 3.2 `tsconfig.test.json` / `tsconfig.e2e.json`、依赖对齐与 Turborepo 对齐

遵循「生产 build tsconfig 保持纯净（不编测试进 `dist/`），测试检查通过独立 `noEmit` 配置接入 `typecheck`」原则；所有继承自 `./tsconfig.json` 的 `tsconfig.test.json` 均显式设置 `"noEmit": true, "declaration": false, "declarationMap": false`（避免继承 `tsconfig.base.json` 的 `declaration: true` 引起测试 helper 可命名性报错，且不启用 `composite`）。

| Workspace | 新增配置文件 | 配置要点 | `package.json` 变更 |
|---|---|---|---|
| `i18n` | `tsconfig.test.json` | `extends: "./tsconfig.json"`, `noEmit: true`, `declaration: false`, `declarationMap: false`, `include: ["src"]`, `exclude: []` | `typecheck`: `tsc --noEmit && tsc --noEmit -p tsconfig.test.json` |
| `sdk` | `tsconfig.test.json` | 同上 | 同上 |
| `core` | `tsconfig.test.json` | 同上 | 同上 |
| `contracts` | `tsconfig.test.json` | 同上 | 同上 |
| `rpc` | `tsconfig.test.json` | 同上 | 同上；`devDependencies` 新增 `"@types/node": "^22.19.0"`（`check:deps` 要求） |
| `server` | `tsconfig.test.json` | 同上 | 同上；`devDependencies` 新增 `"@types/ws"`（匹配既有 `ws: ^8.21.3`） |
| `presets` | `tsconfig.test.json` | `extends: "./tsconfig.json"`, `noEmit: true`, `declaration: false`, `declarationMap: false`, `rootDir: "."`, `include: ["src", "__tests__"]`, `exclude: []` | 同上；`devDependencies` 新增 `"@types/node": "^22.19.0"`（`check:deps` 要求） |
| `browser` | `tsconfig.test.json` | `extends: "./tsconfig.json"`, `noEmit: true`, `declaration: false`, `declarationMap: false`, `rootDir: "."`, `include: ["src", "e2e", "playwright.config.ts"]`, `exclude: ["dist", "src/sw"]` | `typecheck`: 追加 `&& tsc --noEmit -p tsconfig.test.json`；`devDependencies` 新增 `"@types/node": "^22.19.0"`（`check:deps` 要求） |
| `desktop` | `tsconfig.e2e.json` + `tsconfig.test.json` | `tsconfig.e2e.json`：`target: "ES2022"`, `module: "ESNext"`, `moduleResolution: "bundler"`, `strict: true`, `esModuleInterop: true`, `skipLibCheck: true`, `noEmit: true`, `lib: ["ES2022", "DOM", "DOM.Iterable"]`, `include: ["e2e", "src/global-electron-window.d.ts", "playwright.config.ts"]`；<br>`tsconfig.test.json`：`target: "ES2022"`, `module: "ESNext"`, `moduleResolution: "bundler"`, `strict: true`, `esModuleInterop: true`, `skipLibCheck: true`, `allowJs: true`, `checkJs: false`, `noEmit: true`, `lib: ["ES2023"]`, `include: ["*.test.ts"]` | `typecheck`: 追加 `&& tsc --noEmit -p tsconfig.test.json && tsc --noEmit -p tsconfig.e2e.json` |

*(注：`packages/app`、`packages/landing`、`packages/web` 的 `tsconfig.json` 均已无 `exclude` 覆盖 `src/` 全量测试；`packages/desktop/electron/**/*.test.ts` 已由 `tsconfig.node.json` 覆盖。)*

**Turborepo 缓存与任务依赖对齐**：
- 根 `turbo.json`：
  - `transit.inputs` 与 `build.inputs` 追加 `"!tsconfig.test.json"`、`"!tsconfig.e2e.json"`，确保仅修改测试配置不触发生产 `build` 缓存失效；
  - `typecheck` 显式声明 `"inputs": ["$TURBO_DEFAULT$"]`。
- `packages/sdk/turbo.json`：补充 `"typecheck": { "dependsOn": ["build"] }`，消除 `sdk#typecheck` 与 `sdk#build` 在干净环境/CI 中因 `src/__tests__/inject-head-script.test.ts` 导入 `../../dist/source.js` 产生的竞态失败。
- `packages/desktop/turbo.json`：补充 `"typecheck": { "inputs": ["$TURBO_DEFAULT$", "$TURBO_ROOT$/scripts/build-changelog.mjs"] }`（不含 `.github/workflows/*.yml`，避免无关缓存失效）。

### 3.3 存量类型报错修复策略

按包与根因成组清理，不引入无意义 `as any`：

1. **`packages/core`（318 条 + `TDetails = unknown` 联动检查）**：
   - **203 条 `result.content[0].text`**：在 `packages/core/src/__tests__/helpers.ts` 新增类型安全断言 helper（`firstText(result)`，校验 `item?.type === "text"` 并返回 `string`），替换各工具测试文件中的不安全索引；
   - **17 条 `rc14-semantics.test.ts`（含连带污染 `src/plugins/mcp/index.ts` 的 3 条）**：将 `declare module "cordis"` 中的**所有**虚构事件名（含 `"agent/turn/before"`、`"agent/deleted"` 等）与**所有**虚构服务名（含 `models`/`project`/`sessions`/`session`/`memory`/`store`/`pool`/`svc`）统一加 `rc14` 前缀隔离，彻底消除对生产 cordis 类型合并的污染；
   - **其余 ~98 条**：逐文件修正 mock 签名、收窄 `AgentMessage` / `AgentEvent` 联合类型与测试 fixture 结构。
2. **`packages/rpc`（19 条）**：
   - `chat-run-snapshot.test.ts`（18 条）：构造类型精确的事件 fixture 工厂函数满足 `AgentEvent | SessionControlEvent` 判别联合；
   - `chat-session-hub.test.ts`（1 条）：修正第 368 行断言前收窄逻辑。
3. **`packages/desktop`（14 条 = 根测试 10 + E2E 4）**：
   - E2E 4 条：修正 `close-to-tray.spec.ts` `env` 过滤 `undefined`、`text-selection-session.spec.ts` 将 element 收窄为 `HTMLTextAreaElement | HTMLInputElement`、`unsafe-location-guard.spec.ts` 对 `ElectronApplication` 做非空断言；
   - 根测试 10 条：修正 `release-pipeline.test.ts` 可空查找断言；`scripts/build-changelog.mjs` 的 `fetchAllPages` 将 `token` 默认值由 `undefined` 显式写为 `""`（与原 truthy 判断运行时等价，使 `allowJs: true` 下 TS 将 `token` 推导为可选 `string`），`changelog-generator.test.ts` 同步修正 `fetchImpl` mock 签名与 tuple 断言。
4. **`packages/browser`（9 条）**：
   - `worker-rpc-lifecycle.browser.test.ts`：修正已迁移至 `@spherse/rpc` 的 `RpcTransport` 导入；
   - `project-registry-lifecycle.node.test.ts`：第 131 行改为通过真实公开方法（`closeAll()` 后调用 `create(...)` 等公开入口）验证 closing 状态拒绝语义，不反射强转私有 `ensureOpen`；
   - `opfs-json-worker.ts`：将 `self` 断言为 Worker 局部接口 `{ postMessage(message: unknown): void; onmessage: ... }`（切勿按 `Window.postMessage` 传第二参数 `"*"`）；
   - `cloud-auth.node.test.ts`、`e2e/browser-runtime.spec.ts`：修正回调/Mock 类型与 `unknown` 收窄。
5. **`packages/server`（3 条）**：
   - `packages/server/package.json` `devDependencies` 安装 `@types/ws`，`preview-tickets.test.ts:158` 的 `ws.on("unexpected-response", ...)` 回调参数即自动获得类型推导，3 条报错一并收口。

### 3.4 清理 `.vitest-attachments/` 与新增 `scripts/check-repo-hygiene.mjs`

1. 执行 `git rm packages/browser/.vitest-attachments/*.png` 同时清理索引与本地遗留的 11 张旧 PNG（保留 `.gitignore` 既有 `.vitest-attachments/` 条目）。
2. 新增 `scripts/check-repo-hygiene.mjs`（导出纯函数 `checkRepoHygiene(rootDir)` + CLI 入口）与 `scripts/check-repo-hygiene.test.mjs`：
   - 检测 git 根目录时使用 `existsSync(join(rootDir, ".git"))`（同时兼容主仓 `.git` 目录与 `.worktrees/` 中普通文件 `.git`）；若非 git 仓库返回 `{ ok: true, skipped: true }`；
   - 核心检测调用 `git ls-files -i -c --exclude-per-directory=.gitignore -z`（支持各级嵌套 `.gitignore`，彻底隔离 `.git/info/exclude`、全局 `core.excludesFile` 与 `$XDG_CONFIG_HOME/git/ignore`，`-z` 避免特殊字符路径转义）；
   - 若 `git` 执行非零退出直接返回失败（不静默跳过）；
   - 若检出任何命中 `.gitignore` 的已跟踪文件，输出清单与修复建议，退出码 1；
   - 单测覆盖：① 干净仓库通过；② `git add -f` 被 `.gitignore` 忽略文件被拦截；③ `!` 白名单文件不误报；④ `.git/info/exclude` 与全局 `core.excludesFile` 均不误报；⑤ `git worktree` 环境下正常生效；⑥ 非 git 目录安全跳过。
3. 接入根 `package.json`：
   - 新增 `"check:hygiene": "node scripts/check-repo-hygiene.mjs"`；
   - 在 `"verify"` 中 `check:deps` 后接入 `npm run check:hygiene`；
   - `scripts/check-repo-hygiene.test.mjs` 自动由 `"test:scripts"` 执行。

---

## 4. 验证计划

1. `npm run lint` 以及单包抽查 `npm run lint --workspace=packages/desktop`、`npm run lint --workspace=packages/presets` → 0 error。
2. `npm run check:deps && npm run check:hygiene && npm run test:scripts` → 全绿。
3. `npm run build` → 确认 9 个包的 `dist/` 不含 `__tests__` 或 `*.test.*` 产物，且下游库包（`rpc` / `server`）`.d.ts` 声明生成正常。
4. `npx turbo run typecheck --filter=@spherse/desktop --dry=json` 与 `--filter=@spherse/sdk --dry=json` → 核对缓存输入列表与任务依赖链无误。
5. `npm run typecheck` → 全部 12 个 workspace（含新增 `tsconfig.test.json` / `tsconfig.e2e.json`）0 error。
6. `npm test` → 全仓单元测试 0 回归。
7. `npm run verify` → 端到端全绿。
