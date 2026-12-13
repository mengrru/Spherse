# Workspace 依赖治理与自动守门设计

- 日期：2026-12-13
- 状态：Reviewed（已吸纳 Design Review 全部反馈，进入实现）
- 关联：`docs/dev/backlog.md`（「清理依赖卫生与供应链安全门禁」「补齐单包 `pretest` 依赖」「Turborepo / TS Project References 编排评估」）、`docs/dev/infra/2026-08-28-build-commands-package-boundaries/design.md`、`docs/dev/infra/2026-12-11-bundle-size-optimization/design.md`

---

## 1. 背景与现状盘点

基于 TypeScript 编译器 AST（`ts.createSourceFile`）与 CSS `@import` 对全部 12 个 npm workspace 与根仓库进行静态扫描，发现四类依赖卫生与构建链路缺口：

1. **幽灵依赖（5 个包 8 处直接导入 + `@types/node` 隐式提升）**：
   - `@spherse/web`：`src/` 直接导入 `react-router`、`@spherse/i18n`、`sonner`、`lucide-react`，均未声明；
   - `@spherse/landing`：`src/styles.css` `@import "tw-animate-css"` 未声明；
   - `@spherse/app`：`src/components/markdown-content/remark-plain-structure.ts` `import type ... from "mdast"` 未声明（`@types/mdast` 已在 lockfile 中解析为 `4.0.4`）；
   - `@spherse/desktop`：`electron/migrate-legacy-settings.ts` `import type { ModelSettingsRequest } from "@spherse/contracts"` 未声明；
   - `@spherse/server`：`src/__tests__/preview-tickets.test.ts` 导入 `ws` 未声明（靠 `@fastify/websocket` 提升；注：`ws` 无内置 `.d.ts`，当前因 `server/tsconfig.json` 排除 `src/__tests__` 未触发报错，未来启用测试 typecheck 时按需补 `@types/ws`）；
   - `@types/node` 仅在 `@spherse/core` 声明，`@spherse/server`（11 个 prod TS 文件）、`@spherse/desktop`（11 个 `electron/` prod TS 文件）以及被 `packages/app/tsconfig.json` 直接纳入 `typecheck` 的 11 个 `*.structure.test.ts(x)` 均靠 npm hoisting 隐式获取。
2. **跨 workspace 同名依赖版本 / 写法分叉（3 处）**：
   - `react-router`：`@spherse/browser` 写 `^7.9.0`（保留与 `vite.config.ts` `manualChunks` 对应，统一升至 `^7.16.0`），`@spherse/{app,desktop,landing}` 写 `^7.16.0`（lockfile 已统一解析为 `7.18.2`）；
   - `@testing-library/react`：`@spherse/i18n` 写 `^16.3.2`，`@spherse/app` 写 `^16.3.3`（lockfile 已统一解析为 `16.3.3`）；
   - `@spherse/presets`：`@spherse/core` 写 `^0.1.0`，而全仓其余所有内部 `@spherse/*` 均写 `"*"`。
3. **`@types/node` 与 `engines.node` 错配**：
   - 根 `engines.node` 为 `>=22.19.0`，全仓 CI workflow 均锁定 `node-version: 22.19`，缺 `.nvmrc`；
   - `packages/core/package.json` 却声明 `"@types/node": "^25.8.0"`，存在误用 Node 23/24/25 API 而编译期不报错的风险。
4. **单包 `pretest` 依赖链缺口**：
   - 11 个有 `test` script 的包中，9 个包在干净 checkout 下单跑 `npm test -w @spherse/<pkg>` 会因上游 `dist/` 或 `presets` `src/generated/` 未生成而失败（`presets` 缺 `sync-templates.mjs`；`core`/`contracts`/`rpc`/`server`/`browser`/`landing` 无 `pretest`；`app`/`desktop` 的 `pretest` 仅构建了 `@spherse/i18n`）。
5. **顺带发现的 2 处冗余**：
   - `@spherse/server` 与 `@spherse/browser` 的 `dependencies` 残留零引用的 `@sinclair/typebox`；
   - 根 `package.json` 的 `build:web` 仍带多余的 `-w @spherse/server`（`@spherse/web` 并不依赖 `@spherse/server`）。

---

## 2. 目标与非目标

### 目标
1. 一次性清零 12 个 workspace 的幽灵依赖、跨包版本分叉、内部 `@spherse/*` 声明写法不一致、`@types/node` 主版本错配及上述 2 处冗余；新增根 `.nvmrc`。
2. 严格守住 `packages/desktop` 的 `app.asar` 包体边界：不向 `packages/desktop` 的 `dependencies` 新增任何多余运行时依赖。
3. 提供轻量、零新增第三方依赖的增量前置构建脚本 `scripts/ensure-workspace-deps.mjs`，补齐 9 个包的单包 `pretest` 依赖链，同时保证 `npm run verify` 中零冗余重编。
4. 提供轻量、基于 TypeScript AST 的自动守门脚本 `scripts/check-deps.mjs` 及自动化测试，接入 `npm run verify`，防止上述问题回归。

### 非目标（显式边界）
- **本期不切换 pnpm**（发版前保持 npm workspaces）。
- **本期不引入 Turborepo**（留待发版后下一期单独接入，评估见 §5）。
- 不改动 `.github/workflows/*.yml`（CI 供应链安全加固属独立议题，仍留 backlog）。
- 不新增 `packages/web` 单元测试或改动 `packages/landing` 视觉资源（各自属独立 backlog 条目）。

---

## 3. 详细设计

### 3.1 依赖声明清理与 `.nvmrc`

| 文件 | 变更内容 | 说明 |
|---|---|---|
| `.nvmrc`（新增） | `22.19.0` | 与 root `engines.node: ">=22.19.0"` 及 CI `node-version: 22.19` 对齐 |
| `package.json`（根） | `devDependencies` 新增 `"@types/node": "^22.19.0"`、`"typescript": "^5.7.0"`；`build:web` 移除 `-w @spherse/server`；新增 `check:deps`、`test:scripts` 并接入 `verify` | 根脚本 `scripts/check-deps.mjs` 直接导入 `typescript` 且所有 `scripts/*.mjs` 运行于 Node，消除根级隐式提升 |
| `packages/i18n/package.json` | `devDependencies["@testing-library/react"]`: `^16.3.2` → `^16.3.3` | 与 `@spherse/app` 统一 |
| `packages/presets/package.json` | 新增 `"pretest": "node scripts/sync-templates.mjs"` | 干净 checkout 下先生成 `src/generated/`；`sync-templates.mjs` 改为基于输入 mtime 幂等跳过（输出已是最新时不重写） |
| `packages/sdk/scripts/build.mjs` | 改为基于输入 mtime 幂等跳过写盘 | 避免 `verify` 执行 `sdk` `pretest` 时无故刷新 `dist/` mtime 导致下游误判过期；源码或脚本更新时正常写盘刷新 mtime |
| `packages/core/package.json` | `dependencies["@spherse/presets"]`: `^0.1.0` → `"*"`；`devDependencies["@types/node"]`: `^25.8.0` → `^22.19.0`；新增 `pretest` | 统一内部依赖写法、对齐 Node 22 类型、补齐 pretest |
| `packages/contracts/package.json` | 新增 `pretest` | 补齐 pretest |
| `packages/rpc/package.json` | 新增 `pretest` | 补齐 pretest |
| `packages/server/package.json` | 移除零引用的 `dependencies["@sinclair/typebox"]`；`devDependencies` 新增 `"@types/node": "^22.19.0"`、`"ws": "^8.21.3"`；新增 `pretest` | 消除 test 幽灵依赖与隐式 `@types/node` 提升；移除死依赖 |
| `packages/app/package.json` | `devDependencies` 新增 `"@types/mdast": "^4.0.4"`、`"@types/node": "^22.19.0"`；更新 `pretest` | 消除 `mdast` 幽灵依赖与 `tsconfig.json` 所含 `*.structure.test.ts` 的 `@types/node` 隐式提升；补齐 pretest |
| `packages/browser/package.json` | 移除零引用的 `dependencies["@sinclair/typebox"]`；`dependencies["react-router"]`: `^7.9.0` → `^7.16.0`；新增 `pretest` | 统一 `react-router` 版本；移除死依赖；补齐 pretest |
| `packages/web/package.json` | `dependencies` 新增 `"@spherse/i18n": "*"`、`"lucide-react": "^1.17.0"`、`"react-router": "^7.16.0"`、`"sonner": "^2.0.7"` | 消除 4 处 prod 幽灵依赖 |
| `packages/desktop/package.json` | `devDependencies` 新增 `"@spherse/contracts": "*"`、`"@types/node": "^22.19.0"`；更新 `pretest` | **`dependencies` 保持原 5 项不变，对 `app.asar` 包体 0 影响**（与既有 `fastify` type-only 放在 `devDependencies` 原则一致） |
| `packages/landing/package.json` | `dependencies` 新增 `"tw-animate-css": "^1.4.0"`；新增 `pretest` | 消除 `src/styles.css` 幽灵依赖；补齐 pretest |

更新 `package.json` 后运行 `npm install` 刷新 `package-lock.json`，确保锁文件与声明完全同步。

### 3.2 增量前置构建脚本：`scripts/ensure-workspace-deps.mjs`

#### 问题背景
若在 9 个 workspace 各自写死 `"pretest": "npm run build -w ..."`，会带来两个问题：
1. 新增 9 份手工拓扑链，包依赖变更时极易再次漂移；
2. `npm run verify` 在 `npm run build` 之后紧接着执行 `npm test --workspaces --if-present`，会触发上游包反复重编约 30 次，显著拖慢本地与 CI 耗时。

#### 算法设计
各消费上游构建产物的包统一声明：
```json
"pretest": "node ../../scripts/ensure-workspace-deps.mjs"
```
（`@spherse/presets` 无需构建其他包，仅执行自身 `"pretest": "node scripts/sync-templates.mjs"`。）

脚本核心流程（导出纯函数以便单测）：
1. **定位目标包**：默认读取 `process.cwd()/package.json`（支持命令行参数传包目录或包名），向上查找含 `workspaces` 的仓库根目录。
2. **解析传递依赖拓扑链（防环、不盲信 `workspaces` 顺序）**：
   - 从目标包的 `dependencies` + `devDependencies` + `peerDependencies` 出发，采用带 `visiting`/`visited` 的 DFS 后序遍历收集所有内部 `@spherse/*` 传递依赖（以根 `workspaces` 顺序作稳定 tie-breaker）；遇环直接抛明确错误；
   - 仅保留自身定义了 `scripts.build` 的上游包。
3. **过期判定（`needsBuild` + 上游 `dist/` mtime 传播 + 级联）**：
   - **输出产物完整性检查**：
     - 递归遍历 `package.json` 的 `exports`（支持 string / array / 嵌套条件对象 / null）以及 `main` / `types`，剥离可选前导 `./` 后筛选匹配 `^dist/` 的目标路径，任一文件不存在 → **需构建**；
     - `dist/` 目录不存在或为空 → **需构建**；
     - `@spherse/presets` 额外校验 `sync-templates.mjs` 产出的全部 5 个生成文件（`src/generated/{agent-template,agent-theme-template,agents-index-template,presets,preset-skills}.ts`）均存在。
   - **输入最新 mtime vs 输出最旧 mtime**：
     - 包自身输入文件：包含 `src/`、`electron/`、`scripts/`、`templates/`、`skills/`、`presets.json`、`package.json`、`tsconfig*.json`、`*.config.*` 等构建输入，以及根 `tsconfig.base.json`（若 `tsconfig.json` `extends` 引用了它）；排除 `node_modules`、`dist`、`release`、`coverage`、`test-results`、`.vitest-attachments`、`__tests__`、`src/__tests__`、`src/test`、`e2e`、`*.test.*`、`*.spec.*`、`README.md`、`.gitignore`、`.DS_Store`、以及相对路径 `src/generated`；
     - **跨包上游 mtime 传播**：按拓扑序逐个计算包 `P` 的有效输入 mtime = `max(ownInputMaxMtime(P), ...directInternalUpstreams.map(U => maxOutputMtime(U)))`（覆盖「开发者在外部先单独 `build`/`dev` 了 `core`，再单跑 `server` 测试」场景）；
     - 若 `effectiveInputMaxMtime > minOutputMtime` → **需构建**；
   - **同次运行级联**：若某上游包 `U` 在本次运行中被重建，强制标记所有直接/传递依赖 `U` 的后续包**需构建**（防止粗粒度 FS mtime 在同毫秒/同秒内漏掉下游重建）。
4. **跨平台执行构建**：
   - 仅对判定需构建的包按拓扑序依次执行构建；
   - 若 `process.env.npm_execpath` 为 `.js`/`.cjs`/`.mjs` 脚本，则经 `process.execPath` 调用 `[npmExecPath, "run", "build", "-w", pkgName]`，并在子进程 env 中清理 `npm_config_workspace` / `npm_config_workspaces`（防调用方 `-w` 串味）；否则在 Windows 上用 `spawnSync("npm", ..., { shell: true })`，在 POSIX 上直接 `spawnSync("npm", ...)`；
   - 若全部上游已是最新（含 `verify` 中 `build` 后接 `test`，配合 `sdk`/`presets` 磁盘幂等脚本），静默退出 0（< 30ms）。

### 3.3 自动守门脚本：`scripts/check-deps.mjs`

拆分为可测试的纯函数 API（`checkWorkspaceDeps(rootDir)` 返回 `{ ok, errors, summary }`）与 CLI 入口（直接运行时打印分组诊断，有违规时退出码 1）。

#### 静态解析策略
- **JS/TS 文件**（`.ts`/`.tsx`/`.mts`/`.cts`/`.js`/`.jsx`/`.mjs`/`.cjs`）：使用 `typescript` 编译器 `ts.createSourceFile` 遍历 AST，提取：
  - `ImportDeclaration`：正确区分 `import type`、全为 `isTypeOnly` 且无默认导入且非空的 `import { type Foo } from "pkg"`（注意 `import Default, { type Foo }` 与 `import {}` 均为运行时导入）；
  - `ExportDeclaration`：支持 `export type ... from "pkg"` 与内联 `export { type Foo } from "pkg"`（`elements.length > 0 && elements.every(e => e.isTypeOnly)`）；
  - 动态 `import("pkg")`、`require("pkg")`、`require.resolve("pkg")`、`import.meta.resolve("pkg")`；
  - 测试桩调用 `vi.mock("pkg")` / `vi.doMock("pkg")` / `vi.importActual("pkg")` / `vi.importMock("pkg")`；
  - `ImportTypeNode`（`type X = import("pkg").Foo`）。
- **CSS 文件**（`.css`）：剥离 `/* ... */` 块注释，解析 `@import`（支持双引号、单引号、`url(...)` 含无引号形式以及尾随修饰符如 `@import "tailwindcss" source("../app");`）。
- **包名规范化与内建过滤**：
  - 剥离 query/hash 后缀（如 `pkg/a.css?inline` → `pkg/a.css`）；
  - 跳过相对路径（`.`/`..`）、绝对路径（`/`）、项目别名（`@/`、`#`）、虚拟模块（`virtual:*`）、URL（`http:`/`https:`/`data:`）；
  - 使用 `module.isBuiltin(spec)`（完整覆盖 `node:sqlite`、`node:test` 与裸 `fs` 等）跳过 R1 第三方包校验，同时记录 TS 文件对 Node 内建模块的引用供**规则 4 (R4)** 使用。
- **跳过构建/缓存目录**：`node_modules`、`dist`、`release`、`coverage`、`test-results`、`.vitest-attachments`、`.git`、`public`、`resources`、`build`、`templates`、`skills`。

#### 文件角色分类（`prod` vs `dev`）
- 优先判定 `dev`（测试/脚本/配置优先于目录归属，确保 `packages/desktop/electron/**/*.test.ts` 归入 `dev`）：
  - `__tests__/`、`src/__tests__/`、`src/test/`、`e2e/` 下的文件；
  - `*.test.*`、`*.spec.*` 文件；
  - `scripts/` 下的文件；
  - 根或包根级配置文件：`vite.config.*`、`vitest.config.*`、`vitest.setup.*`、`playwright.config.*`、`electron.vite.config.*`、`eslint.config.*`；
  - 仓库根目录扫描到的文件（`eslint.config.js`、`scripts/**/*.mjs`）整体视为 `dev`。
- 其余归类为 `prod`（`src/**`、`electron/**`）。

#### 5 条守门规则

| # | 规则 | 校验逻辑 | 例外与边界说明 |
|---|---|---|---|
| **R1** | **无幽灵依赖** | 全部 12 个 workspace 与根仓库（`eslint.config.js`、`scripts/**/*.mjs`）的每一条 bare specifier 必须在对应 `package.json` 声明 | ① `import type` / `export type` 允许匹配 `pkg` 或对应的 `@types/*`（普通包 `foo` → `@types/foo`，scoped 包 `@scope/pkg` → `@types/scope__pkg`）；② 跳过对自身包名（`pkg.name`）的自引用 |
| **R2** | **prod 运行时依赖放置边界** | `prod` 文件的非 type-only JS/TS 导入与 CSS `@import` 必须在 `dependencies` 或 `peerDependencies`（不得仅在 `devDependencies`） | ① **Desktop 专项保护（防 `app.asar` 膨胀）**：`packages/desktop/electron/**` 的非测试运行时导入（除宿主运行时 `electron` 必须留在 `devDependencies`）须在 `dependencies`，而 `packages/desktop/src/**`（被 `electron-vite` 全量打进 `dist/renderer`）允许在 `devDependencies`；② CSS 编译工具 `@import "tailwindcss"` 允许在 `devDependencies` |
| **R3** | **跨 workspace 版本与内部写法一致** | ① 根 + 12 个 workspace 中同名第三方包的 semver 声明字符串必须完全一致（跨 `dependencies`/`devDependencies`/`peerDependencies`/`optionalDependencies`）；② 内部 `@spherse/*` 依赖声明统一为 `"*"` | 无例外 |
| **R4** | **`@types/node` 与 `engines.node` / `.nvmrc` 对齐** | ① 从根 `engines.node` 解析主版本（`>=22.19.0` → `22`），全仓所有 `@types/node` 声明必须为**有上界且单一主版本 `<= engineMajor`** 的合法范围（仅接受 `^M.x` / `~M.x` / `M.x` / `M.*` / `M.y.z`，显式拒绝 `*`、`latest`、`>=`、`>`、`||` 越界联合与无法解析的范围）；② 根 `.nvmrc` 必须存在且主版本（容忍可选前导 `v` 与空白）与 `engines.node` 一致；③ 凡 `prod` TS 源码或其 `tsconfig*.json` 纳入编译范围的 TS 文件直接导入 Node 内建模块（`module.isBuiltin`）的 workspace（当前为 `core`/`server`/`desktop`/`app`），必须显式声明 `@types/node` | 防止类型层幽灵依赖、无上界 semver 绕过与 Node 主版本漂移 |
| **R5** | **根 `workspaces` 顺序严格符合内部 DAG 拓扑序且无环** | 由全部 12 个 workspace 的 `dependencies` + `devDependencies` + `peerDependencies` 中指向 `@spherse/*` 的边构成有向图：① 不得存在环（DFS 三色判环，报错输出完整环路）；② 对每条边 `A -> B`，严格满足 `workspaces.indexOf(B) < workspaces.indexOf(A)` | 确保 `npm run build --workspaces` 永远沿合法拓扑序执行 |

### 3.4 Root Scripts 与 `verify` 接入

根 `package.json` 新增并调整：
```json
"check:deps": "node scripts/check-deps.mjs",
"test:scripts": "node --test \"scripts/*.test.mjs\"",
"verify": "npm run lint && npm run check:deps && npm run test:scripts && npm run build && npm run typecheck && npm test --workspaces --if-present && npm run check:i18n"
```
- `test:scripts` 的 glob 显式加双引号，确保 Node 22 在 Windows / macOS / Linux 下跨平台一致展开；
- `check:deps` 与 `test:scripts` 耗时均在 1 秒内，放在 `lint` 后、`build` 前可第一时间 fast-fail；
- 现有 `build` / `build:desktop` / `build:web` / `build:browser` / `build:landing` / `check:bundle` / `verify:e2e` / `verify:web-e2e` 脚本名全部保持兼容（仅 `build:web` 去掉多余的 `-w @spherse/server`）。

---

## 4. 验证与文档同步计划

1. **脚本单元测试**：
   - `scripts/check-deps.test.mjs`：覆盖 R1–R5 全部正反例（prod/dev/CSS `@import` 幽灵依赖、`import type`/`import { type X }`/`export { type X }`/`import {}` 与 scoped `@types/scope__pkg`、prod 误放 `devDependencies`、desktop `electron/` vs `src/` `app.asar` 边界、同名依赖版本分叉、内部 `@spherse/*` 非 `"*"`、`@types/node` 越界与 `>=`/`||`/`*` 绕过拦截、`.nvmrc` 缺失/错配、`tsconfig` 含 `node:*` 未声明 `@types/node`、DAG 环与拓扑错序）。
   - `scripts/ensure-workspace-deps.test.mjs`：覆盖传递依赖 DFS 拓扑排序与防环、产物缺失触发构建、产物最新直接跳过、自身源码更新触发重编、上游外部已重编（`dist` mtime 传播）触发下游重编、同次重建级联、`presets` 5 文件与 `templates/`/`skills/` 输入感知。
2. **全仓门禁**：`npm run verify` 全绿（含 `@types/node: ^22.19.0` 下的全 12 包 `typecheck`、`check:deps`、`test:scripts`、全部 workspace 单测与 `check:i18n`）。
3. **包体回归检查**：运行 `npm run check:bundle` 确认零预算回归，并核查 `packages/desktop/package.json` `dependencies` 集合未增项。
4. **干净 checkout 单包 `pretest` 实测**：临时清理所有 `packages/*/dist` 与 `packages/presets/src/generated`，逐一独立验证 `npm test -w @spherse/presets`、`npm test -w @spherse/app`、`npm test -w @spherse/desktop`、`npm test -w @spherse/landing` 等均可一步跑通；随后验证 `npm run verify` 中 `pretest` 全部命中缓存跳过、零冗余重编。
5. **文档同步（`doc-sync`）**：同步更新 `docs/official/project-structure.md`（新增 `.nvmrc` 与 `scripts/{check-deps,ensure-workspace-deps}{,.test}.mjs`）、`AGENTS.md`（`verify` 命令说明与依赖守门入口）、`docs/official/testing.md`（单包测试 `pretest` 自动前置构建说明），并精确裁剪 `docs/dev/backlog.md` 中已完成子项（保留尚未实施的 CI 供应链安全加固、包体二期优化与 Turborepo 下期评估）。

---

## 5. Turborepo 分期评估记录

保留 npm workspaces 前提下对 Turborepo 的评估结论：**拆至发版后下一期单独实施，本期不引入**。

- **成本与风险**：需引入 `turbo` 及 `turbo.json`，为所有 Vite 端构建时环境变量（`VITE_CLOUD_API_BASE_URL`、`VITE_SANDBOX_ORIGIN`、`VITE_SANDBOX_ALLOWED_HOST_ORIGINS`、`VITE_OSS_*`、`BROWSER_ENV`、`WEB_ENV`、`SPHERSE_BROWSER_BASE`）与 `presets` codegen 精确配置 `env`/`inputs`/`outputs`（漏配会导致缓存投毒），并同步改造 7 个 CI workflow 与 `release-pipeline.test.ts`；发版前把构建器迁移与依赖治理耦合在同一 PR 风险过高。
- **前置关系**：Turborepo 任务图与缓存键强依赖准确无遗漏的包级依赖声明；本期落地 `check-deps` 与全仓依赖清零后，正好为下一期平滑引入 Turborepo 奠定干净 DAG 基础。
- **下期预期收益**：消除 6 处手工拓扑 `build:*` 链（改 `turbo run build --filter=@spherse/desktop...`），并行构建与本地/CI 缓存预计可提速 `verify` 40–60%，并支持一键并行 `dev` watch。

---

## 6. Design Review 反馈处理（2026-12-13）

- **C-1（Critical，已吸纳）**：`ensure-workspace-deps.mjs` 补齐上游 `dist/` mtime 向下游传播，避免外部先重编 `core` 后下游 `dist/` 过期不重编；同步将 `packages/sdk/scripts/build.mjs` 与 `packages/presets/scripts/sync-templates.mjs` 改为基于输入 mtime 的幂等跳过，确保改动时刷新输出 mtime、未改动时 `npm run verify` 期间零冗余重建。
- **C-2（Critical，已吸纳）**：`packages/app/tsconfig.json` 包含 11 个导入 `node:*` 的 `*.structure.test.ts(x)`，同步为 `@spherse/app` `devDependencies` 补齐 `"@types/node": "^22.19.0"` 并扩展 R4 覆盖「prod TS 与 `tsconfig` 包含的 TS 文件」；R4 对 `@types/node` semver 改为严格单一主版本上界解析，拒绝 `>=`/`||`/`*`/`latest` 绕过。
- **I-3 / I-4 / I-5 / I-6（Important，已全部吸纳）**：`exports`/`main`/`types` 递归规范化；`presets` 校验全部 5 个生成文件并纳入 `templates/`/`skills/`/`presets.json` 及根 `tsconfig.base.json`；跨平台 `npm` spawn 兼容与 `peerDependencies`/防环 DFS 拓扑；AST 改用 `module.isBuiltin`、补 `export { type }` / `import {}` / scoped `@types/scope__pkg` / query 剥离 / `import.meta.resolve`。
- **M-7 / M-8 / M-9 / M-10 / m-11（Medium / Minor，已全部吸纳）**：`test:scripts` 引号包裹 glob；统一 R2 CSS 表述与单引号/无引号 `url(...)`/尾修饰符支持；修正文档规则号笔误、desktop 文件数（11）并补齐 `doc-sync` 清单。
