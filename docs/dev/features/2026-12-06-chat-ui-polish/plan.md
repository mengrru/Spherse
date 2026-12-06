# Chat UI 全面优化实施计划

对应设计文档：`docs/dev/features/2026-12-06-chat-ui-polish/design.md`

## 任务拆分

### 1. 基础样式、Hook 与 i18n 准备
- [x] `packages/app/src/styles.css`：将 `@keyframes blink` 替换为 `@keyframes sp-stream-fade`；`@layer base` 补 `[data-chat-root]::before, [data-chat-root]::after { position: absolute; pointer-events: none; }`
- [x] `packages/app/src/hooks/use-element-width.ts`：从 `features/split-pane/use-element-width.ts` 抽离为共享 hook（首帧用 `useLayoutEffect` 同步测量），更新 `split-pane` 引用
- [x] `packages/app/src/hooks/use-coarse-pointer.ts`：改为同步惰性读取 `window.matchMedia("(pointer: coarse)").matches`
- [x] `packages/i18n/src/locales/{zh-CN,zh-TW,en}.ts`：新增 `chat.scrollToBottom` 三语翻译并构建 `@spherse/i18n`

### 2. 流式渐出渲染（Markdown 层）与代码块优化
- [x] `packages/app/src/components/markdown-content/split-markdown-blocks.ts` + `split-markdown-blocks.test.ts`：实现围栏/列表/引用/CRLF 安全的块级切分纯函数与单测
- [x] `packages/app/src/components/markdown-content/rehype-stream-fade.ts` + `rehype-stream-fade.test.ts`：实现纯只读分段渐出 rehype 插件（正文 `Intl.Segmenter`、`pre > code` 按行分段、合法容器白名单、源码 offset 批次错峰、`skipBeforeOffset`）与单测
- [x] `packages/app/src/components/markdown-content/CodeBlock.tsx`：命名 `group/code`、hover 门控 `opacity` + `pointer-events-none`（触屏/键盘可达）、`extractCodeText` 延后至 `handleCopy` 点击执行、清理定时器
- [x] `packages/app/src/components/markdown-content/markdown-components.tsx` + `MarkdownContent.tsx`：抽离共享 `CHAT_REMARK_PLUGINS` / `useMarkdownComponents`、`React.memo` 包装、物理方向类改逻辑属性
- [x] `packages/app/src/components/markdown-content/StreamingMarkdown.tsx` + `StreamingMarkdown.test.tsx`：实现扁平 DOM 块级 memo 流式渲染器（`>200` 中途阈值、render-phase `cutOffsets` 纯状态、无 ref）与单测

### 3. 性能 Memoization 与通知桥优化
- [x] `packages/app/src/features/chat/model/group-derivations.ts`：`computeSupersededToolCallIds` 空集返回模块级 `EMPTY_SET`
- [x] `packages/app/src/features/chat/hooks/useChatGroups.ts`：对源 entry 引用未变的历史 turn 复用 `MessageGroup` 引用
- [x] `packages/app/src/features/chat/hooks/useChatSession.ts`：所有出站 action 用 `useCallback` 稳定引用
- [x] `packages/app/src/features/chat/ApprovalNoticeBridge.tsx` + `ApprovalNoticeBridge.test.tsx`：`WeakMap` 缓存 + `entries.some` 快速短路 + `useMatch("/project/:projectId/*")` 配合 `useFloatingSessionId` 浮窗去重

### 4. 窄容器适配、居中最大阅读宽度与 P0/P1/P2 修复
- [x] `packages/app/src/features/chat/index.tsx` & `packages/app/src/pages/ChatPage.tsx` & `packages/app/src/features/floating-chat/FloatingChatContainer.tsx`：`[data-chat-root]` 加 `relative overflow-hidden @container/chat`；回调 `useCallback` 稳定化
- [x] `packages/app/src/features/chat/MessageList.tsx`：通栏滚动容器 + 内层 `max-w-4xl` 居中列、回到底部 FAB 改 `end-4` + `chat.scrollToBottom` 可访问名、稳定孤儿 tool 数组与回调
- [x] `packages/app/src/features/chat/AssistantBubble.tsx`：`React.memo`、去掉 `|` 光标、render-phase `settling`（500ms）切 `StreamingMarkdown` ↔ `MarkdownContent`、`@[560px]/chat:` 窄/宽布局与常驻/hover 操作栏
- [x] `packages/app/src/features/chat/UserBubble.tsx` & `MessageAttachments.tsx`：`React.memo`、`@[560px]/chat:` 布局与操作栏、`SendFailedBar` 移至气泡下侧纵向列；灯箱补 `Escape` 关闭、阻止图片点击冒泡、i18n 关闭标签
- [x] `packages/app/src/features/chat/Composer.tsx` & `AttachmentBar.tsx`：去除 `useIsMobile`，切为 `@container/chat` 560px 胶囊/通栏 + `max-w-4xl` 居中 + `useElementWidth` 高度档位与缩放重算、去除 inline `style.height`、横屏安全区、首次/loading 恢复非触屏聚焦（流式结束不抢焦点）；`AttachmentBar` 触屏/键盘可达
- [x] `packages/app/src/features/chat/Header.tsx` & `ConnectionBanner.tsx`：`Header` `agent.name` 截断 + 关闭按钮 `shrink-0` + 窄容器内边距 + RTL；`ConnectionBanner` 外层 `px-3 pt-2 pb-1` + 内层 `mx-auto max-w-4xl flex-wrap`
- [x] `packages/app/src/features/chat/ThoughtBlock.tsx`、`ToolCards.tsx`、`ToolItemView.tsx`、`TriggerTurnGroup.tsx`：`React.memo`、修复 `text-accent` 不可见 spinner/`...`、`@[560px]/chat:` 时间位置与常驻/hover、`ToolItemView` 弹性摘要与表格滚动、`TriggerTurnGroup` 稳定化、RTL 逻辑属性
- [x] `packages/app/src/features/chat/DiffViewer.tsx`、`FileViewerCard.tsx`、`CommandCard.tsx`、`HtmlCard.tsx`、`ImageCard.tsx`、`ErrorMessageSection.tsx`、`CopyButton.tsx`：`DiffViewer` 单/双列容器响应、`CommandCard` 状态列去定宽 `w-16` + 收起按钮可访问名、`HtmlCard` 单挂载占位 + 触屏/键盘可达 + `aria-label`、`ImageCard` 触屏可达 + 错误态 padding、`CopyButton` 判空 + 定时器清理、RTL 逻辑属性

### 5. 测试补齐、全量验证、Code Review 与文档同步
- [x] 更新并补齐组件/单测：`AssistantBubble.test.tsx`、`Composer.test.tsx`、`UserBubble.test.tsx`、`MessageList.test.tsx`、`HtmlCardRenderer.test.tsx`、`ApprovalNoticeBridge.test.tsx`、`SplitLayout.test.tsx` 等
- [x] 运行 `npm run verify` 与影响面 Electron E2E（10 个 spec 共 32 条全部通过）
- [x] Commit 实现并加载 `code-review` skill 派 subagent 审查，处理反馈
- [x] 加载 `doc-sync` skill 同步 theme skills / template / `docs/official/` / `docs/dev/backlog.md` 并重建 `@spherse/presets`，最终验证通过后汇报用户并通知 `t4`
