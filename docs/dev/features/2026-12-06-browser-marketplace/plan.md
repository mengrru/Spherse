# Plan: Browser Surface 开放 Skill / Prompt / Project Marketplace 与跨端实现统一

对应设计文档：[design.md](design.md)

## 任务清单

### 阶段 A：依赖与 `@spherse/core` 安全 ZIP 层
- [x] A1. 安装 `fflate`（`packages/core` dependencies；`packages/server`、`packages/desktop`、`packages/browser`、`packages/rpc` devDependencies），移除 `adm-zip` 与 `@types/adm-zip`
- [x] A2. 新增 `packages/core/src/utils/zip.ts`：分片（16KB）`fflate` `Unzip` + `UnzipInflate` 解析、路径安全校验、file-vs-dir 冲突检测、Data Descriptor 与截断检测、zip bomb 限额、`skipEntry`、`extractArchiveToFsPort`
- [x] A3. 新增 `packages/core/src/store/skill-zip.ts` 并升级 `SkillStore.installSkillBytes`；重构 `packages/core/src/node/node-skill-install.ts` 为薄包装
- [x] A4. 新增 `packages/core/src/store/project-zip.ts`；重构 `packages/core/src/node/marketplace-project.ts`（新增 `installMarketplaceProjectZipBytes` 并移除 `adm-zip`）
- [x] A5. 更新 `packages/core/src/index.ts`、`packages/core/src/node/index.ts` 及导出快照测试
- [x] A6. 编写/迁移 core 测试：`zip.test.ts`、`skill-zip.browser.test.ts`，迁移 `skill.test.ts` / `marketplace-project.test.ts` / `create-project.test.ts` / `node-storage.test.ts` / `project-service.test.ts` 并删除 `zip-helpers.ts`，运行 `packages/core` 全量测试（node + browser）

### 阶段 B：`@spherse/contracts` 与 `@spherse/rpc` 统一层
- [x] B1. 更新 `packages/contracts/src/project-marketplace.ts` 与 `rpc-methods.ts`（`destDir?: string`、`projectId?: string`）
- [x] B2. 新增 `packages/rpc/src/marketplace/` 与 `@spherse/rpc/marketplace` 子路径导出（skill / project / prompt 客户端、流式字节限额、缓存与去重、同源校验、`-32603` / `100` 错误码）
- [x] B3. 新增 `@spherse/rpc/methods` 基座组：`skillsMarketplaceInstallGroup`（项目级）与 `marketplaceGroup`（宿主级）
- [x] B4. 编写 `packages/rpc` 测试：`marketplace` 客户端单测、两个方法组对真实 core 的契约测试、更新 `method-schema-map.test.ts`（78/1/4）、`method-result-samples.ts`、`exports.test.ts`

### 阶段 C：`@spherse/server` 与 `@spherse/desktop` 适配
- [x] C1. 重构 `packages/server/src/marketplace.ts` 与 `prompt-marketplace.ts` 为 `@spherse/rpc/marketplace` 薄包装
- [x] C2. 精简 `packages/server/src/rpc/skills-install-group.ts`（仅留 `skills.install`），删除 `packages/server/src/rpc/marketplace-group.ts`，更新 `groups.ts` 与 `index.ts`（含 `validateInstallProjectParams` 与 `installProject`）
- [x] C3. 迁移 `packages/server/src/__tests__/rpc-marketplace-testing.ts` 与 `rpc-method-map.test.ts`，跑通全部 server 测试
- [x] C4. 迁移 `packages/desktop/e2e/project-marketplace.spec.ts` 从 `adm-zip` 到 `fflate`

### 阶段 D：`@spherse/browser` OPFS 安装与 SharedWorker 挂载
- [x] D1. 增强 `packages/browser/src/worker/registry.ts`：透传项目级 RPC `config`、串行 `persist()`、`reservedDirs` + OPFS 孤儿目录探测、`reservedProjectIds` 并发占位、实现 `installFromZip`（跳过 `.spherse/agents/*/sessions.db*` 与 `memory/memory.db*`、同名 `-2`..`-100`、失败完整回滚）
- [x] D2. 更新 `packages/browser/src/worker/rpc-app.ts`（注入 `BrowserRpcAppOptions.marketplace`、挂载 `marketplaceGroup` 与 `skillsMarketplaceInstallGroup`），删除冗余 `packages/browser/src/worker/marketplace.ts` 与旧 `marketplace.node.test.ts`
- [x] D3. 更新 `worker-rpc.browser.test.ts` 并补充真实 OPFS + SharedWorker 三市场集成与契约测试（`marketplace.browser.test.ts`）

### 阶段 E：`@spherse/app` Feature Gate 与前端适配
- [x] E1. 更新 `packages/app/src/lib/feature-registry.ts` 开放 `prompt-marketplace` / `skill-marketplace`（`ALL_SURFACES`）与 `project-marketplace`（`LOCAL_HOST`）
- [x] E2. 更新 `packages/app/src/features/project-market/ProjectMarketDialog.tsx` 支持 `openMode === "create-name"` 一键安装打开、关窗保护、并发锁与 `refreshProjects` 校验
- [x] E3. 更新 `feature-registry.test.ts`、`OnboardingPage.test.tsx`、`SkillPanel.test.tsx`、`AgentDialogForm.test.tsx`、`ProjectSwitcher.test.tsx`，新增 `ProjectMarketDialog.test.tsx`

### 阶段 F：验证、Review 与文档同步
- [x] F1. 运行 `npm run verify`（lint + build + typecheck + 全包测试 + i18n check）与受影响 E2E
- [x] F2. 提交 commit，加载 `code-review` skill 派 subagent 审查实现并处理反馈
- [ ] F3. 加载 `doc-sync` skill 同步 `docs/official/`、各包 README 与 `docs/dev/backlog.md`
