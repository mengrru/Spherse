# 包体积优化实施计划

- [x] **Phase 1 — Core & Presets 依赖瘦身**
  - [x] P1-1: 先写 `packages/core/src/__tests__/plugins/trigger/cron.test.ts`，再实现 `packages/core/src/plugins/trigger/cron.ts` 并替换 `validation.ts` / `scheduler.ts` 中的 `cron-parser`，移除 `cron-parser` 依赖与 `packages/core/vitest.config.ts` 中 `optimizeDeps.include` 的 `"cron-parser"`
  - [x] P1-2: 先写 `packages/core/src/__tests__/utils/frontmatter.test.ts`，再实现 `packages/core/src/utils/frontmatter.ts` 并替换 7 处 `gray-matter` 调用与测试，移除 `gray-matter` 依赖
  - [x] P0-2: 改造 `packages/core/src/services/models/catalog.ts` 仅注册 17 个 `ENABLED_PROVIDERS`，更新 `model-providers.test.ts`
  - [x] P0-3: 改造 `packages/core/src/plugins/mcp/mcp-client.ts` 动态 `import("@modelcontextprotocol/client")`
  - [x] P1-3: 为 `packages/presets/package.json` 增加 `./skills` 子路径导出；改造 `SkillStore` 与 `project-service.ts` 按需异步加载 `PRESET_SKILL_SOURCES`
  - [x] 验证：`npm run build -w @spherse/presets -w @spherse/core && npm test -w @spherse/presets -w @spherse/core`

- [x] **Phase 2 — 前端依赖泄漏清理与代码分割**
  - [x] P0-4a: `packages/web/src/pages/connect/qr-decode.ts` 动态 `import("jsqr")` + `MobileConnectPage` 懒加载 `ScanPanel`
  - [x] P0-4b: `packages/browser/src/host-bridge-browser.tsx` 动态 `import("./project-export.js")`
  - [x] P0-4c: `packages/app/src/features/settings/MobileAccessPanel.tsx` 动态 `import("qrcode")`
  - [x] P0-5a: `packages/app/src/router.tsx` 路由级 `React.lazy()`（含 `ProjectScope` 及各子页面独立 `<Suspense>`），并切断 `ApprovalNoticeBridge`、`ProjectRuntimeBridges`、`Floating*Manager`、`SplitLayout` 的静态导入链
  - [x] P0-5b: `packages/app` 重型弹窗/面板按打开态条件挂载 + 懒加载（`SettingsModal`、`GlobalSearchDialog`、`AgentSessionDialogs`、`DebugMenu`、`SkillPanel`、`OnboardingPage`、`ProjectSwitcher`），同步更新受影响单测
  - [x] P0-5c: `packages/browser/vite.config.ts`（`worker-[hash].js` + `manualChunks` + sandbox esbuild `minify`）、`packages/desktop/electron.vite.config.ts`、`packages/web/vite.config.ts` 补齐 `manualChunks`（含 `scheduler`、`/hast-` 与 Windows 路径归一化）
  - [x] P0-6: `packages/landing/src/App.tsx` 路由级 `React.lazy()` 拆分
  - [x] 验证：运行 `packages/app`、`packages/browser`、`packages/landing` 单测与 typecheck

- [x] **Phase 3 — Desktop `app.asar` 瘦身与包体预算检查**
  - [x] P0-1: 为 `@spherse/{core,rpc,server,contracts,i18n,sdk,presets}` 的 `package.json` 配置 `"files": ["dist"]`；更新 `packages/desktop/electron-builder.yml` `files` 排除规则
  - [x] 新增 `scripts/check-bundle-size.mjs`（告警模式）、根 `package.json` `check:bundle` 脚本及 `.github/workflows/pr-build.yml` CI 步骤（基于优化后实测设定预算基线 + 15% 缓冲）

- [ ] **Phase 4 — 实测对比、全量验证、Review 与提 PR**
  - [x] 实测各端优化前后 Raw/Gzip 与 `app.asar` 对比数据
  - [ ] 执行 `npm run verify`、Desktop `packaged-smoke` 及 Browser E2E
  - [ ] 提交 commit，按 `code-review` skill 派 subagent 审查并处理反馈
  - [ ] 按 `doc-sync` skill 同步 `docs/official/project-structure.md`、`docs/dev/backlog.md` 等文档
  - [ ] Push 分支、创建 PR 并贴出分级 review report，通过 `hc send t4` 同步进度
