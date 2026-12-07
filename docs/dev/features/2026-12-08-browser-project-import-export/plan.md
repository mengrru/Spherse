# Plan: Browser Surface 项目导入与导出（ZIP）

- [x] 1. 评审并定稿 `design.md`（subagent review + 修复反馈）
- [x] 2. `@spherse/core`：实现 `parseLocalProjectZip`、`packFsPortToZip` / `exportProjectZip`、`sanitizeZipRootFolderName` 与导出面更新，补充单元测试
- [x] 3. `@spherse/contracts` & `@spherse/rpc`：新增 `browser.importProject` 契约与 `PROJECT_ZIP_ERROR_CODES`，更新 schema map 与 samples 测试
- [x] 4. `@spherse/browser`：修复 `reserveInstallTarget` 中文名目录耦合、实现 `importFromZip`、`browser.importProject` RPC、`exportBrowserProjectZip` 与 `BrowserHostBridge` 接入，补充 node + browser 集成测试
- [x] 5. `@spherse/i18n` & `@spherse/app`：补齐三语文案、4D Feature Gate、`HostBridge` 类型、`useProjectZipActions`、`ProjectSwitcher` 与 `OnboardingPage` UI，补充组件与门控测试
- [x] 6. 全量验证与 E2E：`npm run verify` + `packages/browser` Playwright E2E
- [ ] 7. Commit + `code-review` subagent 审查 + 处理反馈 + `doc-sync` 同步文档
- [ ] 8. Push 分支、创建 PR 并在评论区贴出分级 review report，通知 `t4`
