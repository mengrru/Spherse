# 实现计划：页面切换过渡与渲染平滑度优化

- 设计文档：[design.md](design.md)
- 日期：2026-12-16

## 任务拆分

- [x] **T1. 过渡与防闪烁基础原语**
  - `packages/app/src/styles.css`：新增 `sp-fade-in` / `sp-fade-in-a` / `sp-fade-in-b` 关键帧
  - `packages/app/src/hooks/use-delayed-loading.ts` + 单元测试
  - `packages/app/src/hooks/use-fade-reveal.ts` + 单元测试
  - `packages/app/src/components/DelayedFallback.tsx`
  - `packages/app/src/components/PageTransition.tsx` + 单元测试
- [x] **T2. 路由预加载与顶层 / 主内容区 / 分窗过渡接入**
  - `packages/app/src/lib/idle-preload.ts` + `packages/app/src/route-preload.ts` + `packages/app/src/router.tsx`
  - `packages/app/src/pages/OnboardingPage.tsx`（空闲预热 ProjectScope，覆盖三壳）
  - `packages/app/src/App.tsx`（独立 `AppOutletTransition` 包裹 `<Outlet />`）
  - `packages/app/src/layouts/ProjectScope.tsx`（内容区 `PageTransition` + 空闲预热子路由）
  - `packages/app/src/features/split-pane/SplitPaneView.tsx`（分窗 `PageTransition`）
- [x] **T3. Chat 会话切换稳定性**
  - `packages/app/src/queries/project/sessions.ts`（`useProjectSession` 读 `sessions` 缓存作函数形式 `placeholderData`）+ 测试
  - `packages/app/src/pages/ChatPage.tsx`（冷加载延迟防闪）
  - `packages/app/src/features/chat/MessageList.tsx`（加载态 150ms 延迟防闪）+ 测试
  - `packages/app/src/stores/agent-theme-store.ts` + `ThemeQueryBridge.tsx` + `queries/project/agents.ts` + `layouts/project-lifecycle.ts` + `features/chat/hooks/useAgentTheme.ts`（响应式项目级版本缓存）+ 测试
  - `packages/app/src/features/chat/Header.tsx`（`quickLinks` 淡入）
- [x] **T4. ContentBrowser 顶栏/分支稳定性与 SandboxedHtmlFrame / 图片就绪淡入**
  - `packages/app/src/components/SandboxedHtmlFrame.tsx`（`useFadeReveal` 四态零定时器淡入）+ 测试
  - `packages/app/src/features/content-browser/{index.tsx,ReadOnlyContentBrowser.tsx,Header.tsx,hooks/useContentViewState.ts}`（加载期按钮稳定占位 + 修复 `refreshKey` 首次误递增）+ 测试
  - `packages/app/src/features/content-browser/ContentView.tsx` + `features/welcome-page/index.tsx`（HTML/图片不误落文本加载分支 + 图片四态淡入与错误处理 + 文本延迟加载）+ 测试
- [x] **T5. 项目加载、侧边栏与项目主题 FOUC 治理**
  - `packages/app/src/features/agent-session-list/{index.tsx,AgentSessionListView.tsx}`（loading 期不闪空态）+ 测试
  - `packages/app/src/features/custom-side-panel/index.tsx`（`isLoading` 期不闪默认侧边栏）+ 测试
  - `packages/app/src/components/file-tree/index.tsx`（根目录加载延迟防闪）
  - `packages/app/src/hooks/useCustomTheme.ts`（同项目双 `<link>` 原子替换 + 竞态序号 + 卸载/跨项目即时清理）+ 测试
- [x] **T6. SettingsModal 与 Tabs 平滑度**
  - `packages/app/src/features/settings/use-settings-form.ts`（`resolvedApi` 派生 `loading` 状态）+ 测试
  - `packages/app/src/features/settings/index.tsx`（加载期不闪「无结果」、固定 `h-[80dvh] max-h-[680px]` 防切 Tab 跳动）
  - `packages/app/src/components/ui/tabs.tsx`（`TabsContent` 120ms 轻淡入，关闭/隐藏态 `animate-none` 防双面板堆叠）
- [x] **T7. 全量验证、Code Review、文档同步与提 PR**
  - 运行 `npm run verify`、`npm run check:bundle` 及受影响 E2E
  - Commit 并派 subagent 执行 `code-review`，按分级处理反馈
  - 按 `doc-sync` 核查同步文档
  - 检查 `origin/dev` 并按需 rebase 后 push、建 PR、贴分级 review report、通知 `t4`
