# 文档治理、检索降噪与机械化漂移校验设计

- 日期：2026-12-15
- 状态：Implemented（2026-12-15）
- 关联：`docs/official/README.md`、`docs/official/project-structure.md`、`AGENTS.md`、`.agents/skills/doc-sync/SKILL.md`

---

## 1. 背景与目标

### 1.1 现状问题

1. **`docs/dev/` 检索噪音严重**：`docs/dev/` 现存 423 个历史过程文档（88,097 行 / 5.7 MB），占全仓 2,105 个跟踪文件的 20.1%，约为 `docs/official/`（16 文件 / 368 KB）的 15.5 倍。日常搜索关键符号（如 `Cordis` 100%、`createServer` 53%、`useChat` 52%、`toProjectRelativePath` 32%）大量命中过时过程文档，干扰开发与 Coding Agent 判断。
2. **文档漂移缺乏机械守门**：人工核查 `docs/official/` 全部 16 篇文档，共发现 **49 处**事实漂移（含 RPC 方法总数 `86→87`、项目级基座组 `10→11`、`DataStore` 豁免路径 `.spherse/card-data/→.spherse/data/cards/`、`ui.confirm` 限流 `6→5 次/分` 与参数 `variant→destructive`、`download` 上限 `20MB→50MB`、`features/` `22→26`、图片 provider `4→5`、已删路径与 SQLite 遗留表述等），且纯文档 PR 在 `pr-build.yml` 中跳过 `verify`。
3. **`docs/official/project-structure.md` 严重膨胀且漂移**：膨胀至 568 行 / 102 KB，约 72% 字节是行尾单行超长架构复述（86 行 > 200 字，最长 1,246 字），同时包含 8 处已删除/改名路径与多处遗漏。
4. **`docs/official/` 写作规范退化**：尽管 `docs/official/README.md` 规定单条 bullet ≤ ~200 字、括号嵌套 ≤ 1 层、只写现状、契约与机制分离，但当前存在 155 条 >200 字 bullet（63 条 >300 字，最长 867 字）以及多处历史/changelog 措辞。
5. **入口配置过时**：`AGENTS.md` 遗漏 `services/cloud`、Step 0 含无效命令 `git worktree attach`、缺少 `check:i18n` / `verify:web-e2e` / `check:docs`；`.opencode/kanban/*.json` 与 `.opencode/commands/merge-to-dev.md` 停留在旧流程（直推/squash 到 `dev`、引用已不存在的 skill）。

### 1.2 目标

1. 根目录新增 `.ignore` 默认屏蔽 `/docs/dev/`（放行活文档 `backlog.md` 与权威决策 `decisions/`），使 `rg`、`fd`、IDE 与 Agent 工具默认无噪音，且不影响 `git`、ESLint、Turborepo、测试与显式路径检索。
2. 新增零依赖 `scripts/check-docs.mjs` 与 `scripts/check-docs.test.mjs`，纳入 `npm run test:scripts`、`npm run verify` 及 `pr-build.yml`（含 docs-only PR 的独立快速 `docs-check` job）。
3. 将 `docs/official/project-structure.md` 瘦身为 2–3 级精简目录索引（≤ 200 行 / ~15 KB），同步收窄 `AGENTS.md` 与 `doc-sync` 同步表触发粒度，并由 `check-docs.mjs` 校验全部树路径真实存在及顶层节点完整覆盖。
4. 清理失效的 `.opencode/kanban/*.json` 与 `.opencode/commands/merge-to-dev.md`，修正 `AGENTS.md` 及 4 处 package README 小漂移。
5. 全面修正 `docs/official/` 全部 16 篇文档的事实漂移并精简超长 bullet，零契约丢失。

### 1.3 非目标

- 不拆分 `docs/official/data-conventions.md` 为多文件（保持单文件避免破坏外部链接，仅做事实修正与 bullet 精简）。
- 不新增 `architecture/browser.md` 或 `architecture/cloud.md` 等新域文档（保持现有 11 个架构域文件拓扑稳定，更新既有文档内的 Browser/Cloud 事实）。
- 不回改 `docs/dev/` 下历史过程文档（`docs/dev/backlog.md` 除外）。

---

## 2. 详细设计

### 2.1 搜索降噪（根 `.ignore`）

在仓库根目录创建 `.ignore`：

```gitignore
/docs/dev/*
!/docs/dev/backlog.md
!/docs/dev/decisions/
```

- **锚定 `/docs/dev/*` 而非 `/docs/dev/`**：在 gitignore / ripgrep / `fd` / IDE 规则中，忽略父目录会直接剪枝遍历、导致其下的 `!` 反选永远不被求值；改用 `/docs/dev/*` 仅忽略 `docs/dev/` 一级子项（`features/`、`infra/`、`bugfix/`、`investigation/`），从而允许 `!/docs/dev/backlog.md` 与 `!/docs/dev/decisions/` 生效。
- **放行 `backlog.md` 与 `decisions/`**：`backlog.md`（64 KB）为活文档，`decisions/`（25 个 ADR，100 KB）为 `docs/official/` 直接引用的权威决策记录；其余 5.5 MB（~397 文件）历史过程文档默认屏蔽。
- **边界兼容性**：
  - `rg` / `fd` / VS Code / Cursor / 基于 rg 的 Agent 搜索工具均遵循 `.ignore`；查历史时需使用 `--no-ignore`（例如 `rg --no-ignore <q> docs/dev`）或直接指定具体文件路径（注意仅传目录参数 `rg <q> docs/dev` 仍会读取父目录 `.ignore`）。
  - `git`（仅读 `.gitignore`）、ESLint（`ignores: ["docs/**"]`）、Turborepo、Vitest 与 `scripts/*.mjs`（直接 `node:fs`）均不受 `.ignore` 影响。

---

### 2.2 机械化文档漂移校验（`scripts/check-docs.mjs`）

沿用 `scripts/check-deps.mjs` 模式：零第三方依赖纯 ESM（约 180–250 行），导出纯函数与 `checkDocs(rootDir)` 供 `scripts/check-docs.test.mjs` 使用临时 fixture 目录单测，直接执行时输出分组错误/告警并以退出码 0/1 结束。

#### 检查项清单

| 类别 | 校验规则 | 级别 |
|---|---|---|
| 1. Markdown 相对链接 | 扫描 `AGENTS.md`、`README.md`、`README.en.md`、`docs/official/**/*.md`、`packages/*/README.md`、`services/**/README.md`（跳过 ` ``` `/`~~~` fenced code block 并剥离行内反引号）；所有非 `http(s):`/`mailto:`/`#` 的相对链接（支持可选 title、`<dest>` 与嵌套 badge）剥离 `#anchor`/`?query` 后必须存在 | Error |
| 2. 根相对反引号路径 | 扫描 `AGENTS.md`、`docs/official/**/*.md`（不含 `project-structure.md` 代码块）、`packages/*/README.md`、`services/**/README.md` 中完整无空白反引号片段，命中 `packages/...`、`services/cloud/...`、`docs/...`、`scripts/...`、`.github/...`、`.agents/...`（跳过含 `*`/`{`/`}`/`<`/`>`/`...`/`$` 的模板，剥离 `#anchor`/`:line`）时必须存在 | Error |
| 3. `project-structure.md` 树路径存在性 | 解析 `docs/official/project-structure.md` 首个 fenced code block 中的 ASCII 目录树（`spherse/` 映射根，每行一条路径，4 字符缩进列，剥离 `#` 注释，解析条数为 0 则直接报错）；校验每条路径真实存在，并将「不入版本库」「构建时生成」跳过标记沿缩进栈向下传播（确保无 `npm run build` 的冷检出 CI 同样通过） | Error |
| 4. 单一来源覆盖度：Package 与 Service | 读取根 `package.json` 的 `workspaces`（去前缀 `packages/`）与 `services/` 一级目录：按文件锚点分别校验 `AGENTS.md`（`` `packages/${pkg}` `` / `` `services/${svc}` ``）、`docs/official/architecture/index.md`（表格单元格 `` \| `${pkg}` \| `` / `` \| `services/${svc}` \| ``）与 `project-structure.md`（树路径集含 `packages/${pkg}`、`services/${svc}` 与全部非测试 `scripts/*.mjs`） | Error |
| 5. 单一来源计数：前端 Feature | 统计 `packages/app/src/features/` 一级子目录数，校验与 `docs/official/architecture/frontend.md` 声明总数一致，并在 `## feature 组织` 节内以标识符边界逐一校验每个 feature 目录名均有提及 | Error |
| 6. 单一来源计数：Core 插件 | 剥离注释后从 `=` 之后解析 `packages/core/src/plugins/group-tools.ts`（`TOOL_PLUGINS`）与 `group-services.ts`（`SERVICE_PLUGINS`）数组项数之和（当前 14，含 `run-command` 共 15），校验 `docs/official/architecture/capabilities.md` 与 `docs/official/glossary.md` 的插件数量声明 | Error |
| 7. 单一来源计数：RPC 方法与组 | 用跳过字符串/转义/注释的花括号深度有限状态机解析 `packages/contracts/src/rpc-methods.ts` 中 `rpcMethodSchemas` 顶层键数（当前 87），并扫描 `packages/rpc/src/methods/*-group.ts` 的 `defineProjectGroup` / `defineAppGroup` 计数（当前 11 项目级 + 5 宿主级 = 16），分别校验 `docs/official/architecture/server.md` 与 `packages/rpc/README.md` | Error |
| 8. 单文件体量门禁 | `docs/official/**/*.md` 单文件行数与字节上限：默认 `≤ 220 行` / `≤ 28 KB`（`data-conventions.md` 单文件例外预算 `≤ 400 行` / `≤ 44 KB`，在保持单文件与零契约丢失前提下确保精简后可控） | Error |
| 9. Bullet 长度门禁 | `docs/official/**/*.md`（跳过 fenced code block 与表格行）中无序列表（`- ` / `* `）与有序列表（`1. `）单行去前导缩进长度（`trimStart().length`）`> 260` 报错（Error），`> 200` 告警（Warn，不阻断） | Error / Warn |

#### 静态解析与代码卫生

- **严格零外部依赖（仅 `node:*`）**：同时满足 `check:deps` 与无 `npm ci` 的 CI `docs-check` job。
- **ESLint 与入口守卫**：遵守仓库 `eslint.config.js`（`scripts/**/*.mjs` 启用 `js.configs.recommended` + `@typescript-eslint/recommended`），使用 `realpathSync` + `pathToFileURL` 判定 CLI 主模块（与 `scripts/check-deps.mjs` 一致），不添加冗余注释。
- **防静默失效**：所有计数锚点未命中时均报 Error「未找到计数声明」。

#### 接入构建与 CI

1. 根 `package.json`：
   - 新增 `"check:docs": "node scripts/check-docs.mjs"`；
   - `verify` 改为：`npm run lint && npm run check:deps && npm run check:docs && npm run test:scripts && turbo run build typecheck test && npm run check:i18n`。
2. `.github/workflows/pr-build.yml`：
   - 新增独立 `docs-check` job（无 `if: docs-only == 'false'` 限制，对所有 PR 必跑），`runs-on: ubuntu-24.04`，`timeout-minutes: 5`，继承顶层只读 `permissions: { contents: read }`，使用与 `verify` 相同的 40 位 SHA 锁定 `actions/checkout` 与 `actions/setup-node`（`node-version: 22.19`，**不设 `cache: npm`**，无需 `npm ci`，`run:` 不含 `${{ }}`），执行 `node scripts/check-docs.mjs` 与 `node --test scripts/check-docs.test.mjs`。
   - 在 `packages/desktop/release-pipeline.test.ts` 补断言锁死 `pr-build.yml` 的 `docs-check` job 存在、不依赖 `docs-only == 'false'` 且跑通全套供应链基线测试。

---

### 2.3 `docs/official/project-structure.md` 瘦身与 `doc-sync` 联动

1. **新结构**：
   - 补齐 3 行文件头 `>` 范围说明（符合 `docs/official/README.md`）。
   - 树层级收敛至 2–3 级：`packages/*`（每个包保留 README、入口配置与 `src/` 下核心顶层目录，不再枚举 `src/lib/`、`src/components/`、`src/hooks/` 逐个叶子文件；保留 `packages/landing/src/i18n/` 1 行区分说明承接 `packages/landing/README.md` 引用）、`services/cloud/`（每行单路径，拆分 `go.mod` 与 `go.sum`）、`scripts/`、`docs/`、`.github/`、`.husky/`、根配置文件（含新增的 `.ignore`）。
   - 行尾 `#` 注释控制在 ~40–80 字以内，只写目录/模块职责，不重复架构域文档中的机制细节。
   - 目标体量：**~150–190 行 / ~12–18 KB**（较原 568 行 / 102 KB 缩减 >80%）。
2. **同步表与规范联动**：
   - 更新 `AGENTS.md`「写：变更 → 必须同步的文档」与 `.agents/skills/doc-sync/SKILL.md` 对应行：将触发条件从「新增/移动/删除文件、目录、package」收口为「新增/移动/删除 package、service、根脚本或包内顶层模块目录」（保留 `.agents/` 与 `.opencode/` 不记录的显式例外），并在 `doc-sync` Verification 补入 `npm run check:docs`。
   - 同步 `docs/official/README.md` 写作规范与 `docs/official/testing.md` 验证链，记录 `npm run check:docs` 与 PR `docs-check` 门禁。

---

### 2.4 `AGENTS.md`、`.opencode/` 与 Package README 清理

1. **`AGENTS.md`**：
   - Package 一览表后补充「独立云端服务」一行 `services/cloud`（Go 平台控制面与 LLM 代理网关，独立 `go.mod` 与 `cloud-ci.yml`）；
   - 修正 Step 0 无效命令 `git worktree attach` 为 `git fetch origin dev && git checkout -b <branch> origin/dev`（若另开 worktree 用 `git worktree add -b <branch> <path> origin/dev`）；
   - 补齐 `npm run check:docs`、`npm run check:i18n`、`npm run verify:web-e2e`、`npm test -- --filter=@spherse/<pkg>` 说明及 `verify` 描述；
   - 更新「核心层调试」补入 `packages/contracts` 与 `packages/rpc`；
   - 同步「写」表中 `project-structure.md` 粒度与新增 `.ignore` 说明（极简一句提及查历史可用显式路径或 `--no-ignore`）。
2. **`.opencode/`**：
   - 删除已过时且与 PR 流程冲突的 `.opencode/kanban/{default,fast-track,investigation}.json` 与 `.opencode/commands/merge-to-dev.md`；
   - 保留 `opencode.json` 与 `.opencode/commands/new-task.md`。
3. **4 个 Package README 小漂移**：
   - `packages/app/README.md`：修正 L98 错字「呿名」→「命名」、L121 补第 5 维 `channels`、L158 改推 `npm run build:desktop`；
   - `packages/core/README.md`：更新 L160 `npm run verify` 注释同步实际流水线；
   - `packages/presets/README.md`：修正 L53 `assistant` 记忆工具开启方式（`memory: { enabled: true }` 注入全部 5 个记忆工具，非 `tools:` 列举）；
   - `packages/i18n/README.md`：修正 L14 根目录命令为 `npm run check:i18n`。

---

### 2.5 `docs/official/` 全部 16 篇事实修正与精简

逐篇修复阶段 1 审计确认的全部 49 处事实漂移，并按 `docs/official/README.md` 写作规范重组全部 >200 字超长 bullet：
- 消除双层嵌套括号；
- 拆分混排的契约与机制为独立 bullet / 子列表 / 紧凑表格 / H3 小节；
- 删除「已删除 / 已迁往 / 取代已退役 / 不再 / 二期再做」等历史/changelog 叙事；
- 全部架构域文件与 `testing.md` / `glossary.md` / `project-structure.md` 压入 `≤ 220 行`、单条 bullet `≤ 260 字`（理想 `≤ 200 字`），`data-conventions.md` 压入 `≤ 400 行`（实际行高按拆解后不丢契约自然落定），全量通过 `scripts/check-docs.mjs` 无 Error、无 Warn。

---

## 3. 验证与风险控制

1. **单测覆盖**：`scripts/check-docs.test.mjs` 使用临时目录 fixture 覆盖全部 9 类检查的正反用例（坏链接、坏反引号路径、fenced code block 豁免、`project-structure.md` 树路径解析与坏路径检出、workspace/service 遗漏、feature/plugin/RPC 计数漂移、锚点丢失防静默、行数/字节/bullet 长度越界）。
2. **全量验证**：运行 `npm run verify`（含 `lint`、`check:deps`、`check:docs`、`test:scripts`、Turborepo `build`/`typecheck`/`test`、`check:i18n`），并单独跑 `packages/desktop/release-pipeline.test.ts` 验证 CI workflow 断言。
3. **PR #238 潜在冲突处理**：提 PR 前执行 `git fetch origin dev`，若 `origin/dev` 已合入 PR #238（如新增 `scripts/check-hygiene.mjs` 或修改 `project-structure.md`），先 rebase 对齐并将新增脚本纳入精简后的 `project-structure.md` 与 `AGENTS.md`，复跑全量 `npm run verify` 后再推送。
