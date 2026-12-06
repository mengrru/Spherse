# Chat UI 全面优化：流式渐出、窄容器适配与体验收口

- 日期：2026-12-06
- 状态：设计已评审，进入实现

## 背景与目标

当前 Chat UI 存在三类核心体验短板：

1. **流式渲染生硬且性能浪费**：`AssistantBubble` 将完整增长文本每帧传给 `MarkdownContent` 全量重解析，尾端使用位于块下方的闪烁 `|` 光标，文本硬切入无平滑渐出；同时消息列表与气泡组件均未 memoization，流式期间每 rAF 帧重渲染整段历史并触发 `ApprovalNoticeBridge` 全会话 `assembleGroups`。
2. **响应式耦合 viewport 而非容器宽度**：`Composer`（`useIsMobile()`）、气泡排布与操作栏（`md:`）、`DiffViewer`（硬编码 `grid-cols-2`）全部依赖 viewport 768px 断点。在桌面宽屏下的 420px 浮动聊天窗与 400–550px 分栏左栏中，被迫套用桌面宽布局；同时用 `md:` 兼管 hover 显隐导致大屏触屏设备操作栏隐藏。此外超宽屏幕下消息无最大阅读宽度约束。
3. **若干视觉、交互、主题防呆与规范缺口**：思考过程/工具运行指示器误用 `text-accent` 几乎不可见、触屏设备多处 hover 按钮不可达、流式结束强制 `focus()` 抢焦点、Composer 缩放容器时不重测高度、`HtmlCard` 全屏双挂载 iframe、`UserBubble` 发送失败条宽屏横向错位、`[data-chat-root]` 缺伪元素偏移防御（backlog）、若干 a11y / i18n / RTL 物理方向属性遗留。

## 已确认的产品决策

1. **流式渐出渲染**：采用「Markdown 块级切分 memoization + 分段 CSS 渐出（含大块微错峰）」；**完全去掉 `|` 光标**；渐出偏柔和（`350ms ease-out` + 最大 `120ms` 错峰）；尊重 `prefers-reduced-motion`。
2. **容器宽度适配与阅读宽度**：
   - 容器断点 **`560px`**（`@container/chat`，`<560px` 窄布局，`>=560px` 宽布局）。
   - 窄容器下 Composer 统一采用**单行圆角悬浮胶囊风格**（桌面浮窗、窄分栏、移动端体验一致）。
   - 宽容器消息区与 Composer 内核设置居中最大阅读宽度 **`max-w-4xl`（`896px`）**，滚动条与外框背景保持通栏。
3. **窄容器气泡操作栏**：在 `<560px` 容器下**直接常驻**（与移动端统一）；`>=560px` 容器下仅在 `@media (hover: hover)` 环境悬停/聚焦显现，触屏设备常驻。
4. **全量收口**：P0 / P1 / P2 排查项全部纳入本期，顺带闭环 `backlog.md` 的「浮动聊天窗窄容器适配」与「`data-chat-root` 伪元素偏移防御」。
5. **Composer 聚焦策略**：流式结束时不再强制 `focus()`；仅在非触屏设备首次就绪（初始挂载或初始 loading 完成）时自动聚焦并将光标置于草稿末尾。

---

## 一、流式渐出渲染与性能设计

### 1.1 Markdown 块级切分（`splitMarkdownBlocks`）

位置：`packages/app/src/components/markdown-content/split-markdown-blocks.ts`（纯函数）。

- **何时启用**：仅在流式期间及流式结束后的短暂收尾窗口（`FADE_SETTLE_MS = 500ms`）启用；历史消息与收尾完成后的消息走单一 `React.memo(MarkdownContent)`，保证 100% 完整 CommonMark/GFM 语义（引用式链接、脚注、`rehypeSlug` 重复标题编号等）且零额外 `<span>` 节点。
- **切分规则**：按行扫描（兼容 `\r\n` 与 `\n`），仅在顶层空行处切分，并遵守以下保护不变量：
  - **围栏代码块保护**：反引号开启围栏匹配 `` /^ {0,3}(`{3,})[^`]*\r?$/ ``（排除单行三反引号行内代码），波浪线匹配 `/^ {0,3}(~{3,}).*\r?$/`；列表上下文内允许前导缩进围栏（如 `  ```ts`）；闭合围栏要求同类字符、长度 ≥ 开启长度且行尾仅空白（`\r?$`）。围栏内部永不切分。
  - **列表连续性保护**：仅当当前块已处于列表上下文时，若空行后紧跟无序/有序列表项（`/^ {0,3}(?:[-*+]|\d+[.)])\s/`）、缩进续行（`/^(?: {2,}|\t)/`）或文末半截列表前缀（`/^ {0,3}(?:[-*+]|\d+[.)]?)$/`），不切分，避免松散列表拆断、`<ol>` 序号重置或半截 token 先拆后合闪烁；普通引导段落后跟列表仍正常切分，保留前置段落的 memoization。
  - **引用块连续性保护**：若当前块以 `/^ {0,3}>/` 开头且空行后仍匹配 `/^ {0,3}>/`，合并保留。
  - **纯空输入**：返回 `[]`。
- **扁平 DOM 契约（防 `last:mb-0` 间距坍塌）**：
  - `StreamingMarkdown` **只在最外层渲染唯一一个 `<div className="break-words text-sm leading-6">`**；
  - 每个 `React.memo(StreamingMarkdownBlock)` 直接返回 `<Markdown ...>{block}</Markdown>`（无额外包装 `<div>`），复用 `MarkdownContent.tsx` 导出的共享 `CHAT_REMARK_PLUGINS`（保留 `singleTilde: false`）与 memoized `components`。
  - 流式态与收尾态 DOM 结构完全一致，500ms 切换回纯 `MarkdownContent` 时零高度变化、零滚动跳动。

### 1.2 纯函数分段渐出（`rehypeStreamFade`，无 render 期 ref）

位置：`packages/app/src/components/markdown-content/rehype-stream-fade.ts`、`packages/app/src/components/markdown-content/StreamingMarkdown.tsx`。

- **触发动画原理**：`react-markdown` 对递增文本默认原地修改 `TextNode.data`，不触发 CSS 动画。通过 rehype 插件将可含短语内容元素下的文本节点拆分为位置稳定的 `<span>` 序列：
  - React 按下标复用已有 `<span>`（动画仅首次挂载播放，后续保持 `opacity: 1`）；
  - 新到达下标的 `<span>` 首次挂载，自动执行一次 `@keyframes sp-stream-fade`（`opacity: 0 → 1`，`350ms ease-out both`）。
- **分词与代码行策略**：
  - **正文**：优先使用内置 `Intl.Segmenter(undefined, { granularity: "word" })`（自然兼容中/日/英混合），将纯水平空白段并入前一段减少 DOM 数，换行符 `\n` 保留；兜底正则支持无 `Intl.Segmenter` 环境。
  - **`pre > code` 代码块**：改为**按行（`\n`）分段**而非按词，节点数下降 10x–20x，逐行渐出视觉更稳定；同时将 `CodeBlock.tsx` 中的 `extractCodeText(children)` 移入 `handleCopy` 点击时按需计算。
- **合法 HTML 容器白名单**：仅对允许 phrasing content 的父元素（`p`、`li`、`h1`–`h6`、`blockquote`、`strong`、`em`、`del`、`a`、`code`、`td`、`th`、`span`）内的文本节点做分段包裹；严格跳过 `table` / `thead` / `tbody` / `tr` / `ul` / `ol` / `pre` 的直接空白文本子节点，防止非法 DOM 嵌套。
- **无 ref、StrictMode 幂等的源码偏移错峰机制**：
  - `remark-parse` → `remark-rehype` 会把源 Markdown 的字符偏移（`node.position.start.offset`）传递到每个 HAST `text` 节点。
  - 每个 `StreamingMarkdownBlock` 用 React `useState` 维护轻量不可变批次记录 `{ lastText, skipBeforeOffset, cutOffsets }`（纯 render-phase 状态派生，**零 `useRef` 读写**，完全通过 `eslint-plugin-react-hooks@7` 的 `react-hooks/refs` 检查且 StrictMode 100% 幂等）：
    - 初次挂载时：`skipBeforeOffset = skipInitialFade ? text.length : 0`，`cutOffsets = [skipBeforeOffset]`；
    - `text !== state.lastText` 时：求公共前缀长度 `prefix = commonPrefixLength(state.lastText, text)`，裁剪 `cutOffsets` 保持严格单调并追加 `prefix`（`skipBeforeOffset = Math.min(state.skipBeforeOffset, prefix)`）。
  - `rehypeStreamFade({ skipBeforeOffset, cutOffsets })` 为**纯只读插件**：
    - 根据 `segOffset = nodeStartOffset + localOffset` 判定：
      - `segOffset < skipBeforeOffset`：保留纯文本（不挂动画 class，避免中途切入/重连全屏重播）；
      - 否则二分定位所属批次起点 `batchStart`，计算批内偏移 `charsInBatch = segOffset - batchStart`，赋予稳定不变的延迟 `delay = Math.min(Math.floor(charsInBatch / 6) * 20, 120)` ms（HAST `properties.style` 使用 CSS 字符串如 `"animation-delay:40ms"`）。
    - 同一分段在后续所有帧中 `segOffset` 与所属 `batchStart` 恒定，因此其 `animation-delay` 永不偏移、永不重播；行内语法闭合（如 `**加粗**`）也自动继承原偏移批次。
- **中途切入 / 重连阈值与按块控制**：
  - `StreamingMarkdown` 在首帧记录初始文本长度与初始块数 `initialBlockCount`（`useState` 惰性初始化）：
    - 若初始总长度 `<= 200`（正常新回复首帧，留足高速模型合批余量）：全部正常渐出；
    - 若初始总长度 `> 200`（切回流式会话或重连快照）：仅对 `blockIndex < initialBlockCount` 传入 `skipInitialFade = true`，后续新切分出的块照常渐出。
- **流式结束平滑收尾（render-phase 状态机，零首帧卸载）**：
  - `AssistantBubble` 使用 render-phase previous-state 模式管理 `settling`（不碰 ref）：
    ```tsx
    const [prevStreaming, setPrevStreaming] = useState(Boolean(streaming));
    const [settling, setSettling] = useState(false);

    if (Boolean(streaming) !== prevStreaming) {
      setPrevStreaming(Boolean(streaming));
      if (prevStreaming && !streaming) setSettling(true);
      else if (streaming) setSettling(false);
    }

    useEffect(() => {
      if (!settling) return;
      const timer = setTimeout(() => setSettling(false), FADE_SETTLE_MS);
      return () => clearTimeout(timer);
    }, [settling]);
    ```
  - 结束首帧即同步处于 `settling = true`，`<StreamingMarkdown>` 持续挂载 `500ms` 待尾段自然完成 `350ms + ≤120ms` 渐出后平滑换回纯 `MarkdownContent`；窗口内若触发 `retry`（`streaming` 重回 `true`），同步清 `settling` 并取消定时器。
- **样式与无障碍**：
  - `styles.css` 删除 `@keyframes blink`，新增 `@keyframes sp-stream-fade { from { opacity: 0; } to { opacity: 1; } }`。
  - `rehype-stream-fade.ts` 使用完整静态字面量类名 `"animate-[sp-stream-fade_350ms_ease-out_both] motion-reduce:animate-none"`，确保 Tailwind v4 `@source "."` 准确扫描，无新增业务原生 CSS class，原生遵循 `prefers-reduced-motion: reduce`。

### 1.3 消息列表与通知桥性能优化

- **历史 Turn 引用稳定化（让 `React.memo` 真正命中）**：
  - 在 `useChatGroups` 中缓存上一帧各 turn 的 `entries` 切片与组装出的 `MessageGroup`：对任一历史 turn，若其源 `ChatEntry[]` 元素引用逐项相等（`entry-reducer` 的 `replaceAt` 仅替换变动项，历史 entry 引用恒稳定），直接复用上帧的 `MessageGroup` 对象引用（含其 `bubbles`、`tools`、`runChanges`、`error`）。
  - `computeSupersededToolCallIds` 无淘汰项时返回模块级 `EMPTY_SET`，避免每帧 `new Set()` 击穿 `ToolCards` 的 `React.memo`。
- **组件 Memoization 与回调稳定**：
  - `MarkdownContent`、`AssistantBubble`、`UserBubble`、`ThoughtBlock`、`ToolCards`、`TriggerTurnGroup` 全部 `React.memo`。
  - `useChatSession` 所有 action、`Chat` 的 `handleRespondApproval` / `handleRespondQuestion` / `handleScrollToBottom`、`ChatPage` / `FloatingChatContainer` 的 `onNavigateToPath` / `onLocated` / `onClose` 均 `useCallback` 稳定化。
  - `MessageList` 避免对孤儿 `tool-result` 内联新建 `[bubble.tool]` 数组（复用稳定单元素缓存或交给独立 props），并稳定回调透传。
- **`ApprovalNoticeBridge` 按需扫描 + 浮窗精准去重**：
  - `collectPendingApprovals` 对每个会话**优先查 `WeakMap<ChatEntry[], PendingControl[]>`**（O(1) 跳过未变更会话）；cache miss 时先执行轻量 `entries.some(e => e.kind === "tool-result" && e.control?.status === "pending")`，无 pending 直接缓存空数组常量，仅确有 pending 时再跑 `assembleGroups`。
  - 通过 `useMatch("/project/:projectId/*")` 取 `activeProjectId`（解决浮窗在 Welcome / Content / Browser 页面打开时 `chatMatch` 为 `null` 的问题），再调用窄 selector `useFloatingSessionId(activeProjectId)`（来自 `../floating-chat`，符合跨 feature 规范，`features/chat/index.tsx` 不重导出 `ApprovalNoticeBridge` 无循环依赖）。
  - 跳过条件：`item.sessionId === activeSessionId || (item.projectId === activeProjectId && item.sessionId === floatingSessionId)`；`activeProjectId` 与 `floatingSessionId` 加入 effect 依赖（关闭浮窗若审批仍未决，自然补弹一次提醒）。

---

## 二、窄容器布局适配与最大阅读宽度设计

### 2.1 容器建立与断点

- **根容器（`features/chat/index.tsx`）**：
  ```tsx
  <div className="relative overflow-hidden @container/chat flex flex-col h-full" data-chat-root>
  ```
  - 建立命名容器 `@container/chat`（`container-type: inline-size; container-name: chat`）。
  - 同时赋予 `relative overflow-hidden`，配合 `styles.css` `@layer base` 新增：
    ```css
    [data-chat-root]::before,
    [data-chat-root]::after {
      position: absolute;
      pointer-events: none;
    }
    ```
    闭环 backlog 中「`data-chat-root` 伪元素偏移防御」。
- **共享宽窄阈值**：`CHAT_NARROW_BREAKPOINT = 560`（Tailwind 容器变体 `@[560px]/chat:`）。
- **公共 `useElementWidth`**：将 `features/split-pane/use-element-width.ts` 迁至 `packages/app/src/hooks/use-element-width.ts`（首帧改用 `useLayoutEffect` 同步测量，`split-pane` 改为从此导入并回归 `SplitLayout.test.tsx`）。
- **同步初始化 `useIsCoarsePointer`**：修改 `packages/app/src/hooks/use-coarse-pointer.ts`，将 `useState` 改为同步惰性读取 `window.matchMedia("(pointer: coarse)").matches`，确保首帧即返回准确值，消除触屏设备首帧误判 `false` 导致的自动聚焦弹键盘问题。

### 2.2 三维关注点解耦

| 关注点 | 驱动机制 | 适用项 |
|---|---|---|
| 容器宽度（窄 vs 宽） | CSS `@container/chat`（`560px`） + `Composer` 的 `useElementWidth` | 气泡最大宽与内边距、操作栏位置（下方 vs 侧边）与常驻策略、Composer 胶囊 vs 通栏、Textarea 高度档位、`DiffViewer` 单列 vs 双列、`ToolCards` 时间位置 |
| 指针悬停能力（触屏 vs 鼠标） | CSS `@media (hover: hover)` + `useIsCoarsePointer()` | 宽容器下气泡操作栏悬停显隐、`CodeBlock` / `AttachmentBar` / `ImageCard` / `HtmlCard` 操作按钮显隐、Composer `Enter` 发送 vs 换行、Composer 首次自动聚焦 |
| 视口/宿主特性 | `useIsMobile()` + `useFeature()` + `env(safe-area-inset-*)` | `QuickLinkPanel` 弹面板 vs 开浮窗 vs 路由跳转、iOS 底部与横屏左右安全区留白 |

### 2.3 各区域具体布局规范

1. **消息列表（`MessageList.tsx`）**：
   - 外层 `[data-chat-messages]` 保持通栏：`h-full overflow-y-auto flex flex-col-reverse [overflow-anchor:none]`（滚动条贴合容器边缘）。
   - 内层居中阅读列：`mx-auto flex w-full max-w-4xl shrink-0 flex-col-reverse gap-3 px-3 py-3 @[560px]/chat:px-4 @[560px]/chat:py-4`。
   - 回到底部 FAB：`absolute bottom-4 end-4`，补充 `title={t("chat.scrollToBottom")}` 与 `aria-label={t("chat.scrollToBottom")}`。

2. **气泡与操作栏（`AssistantBubble.tsx`、`UserBubble.tsx`、`ThoughtBlock.tsx`、`ToolCards.tsx`）**：
   - **保留 `[data-chat-message]` 的 `flex items-start`**，保证用户主题 `::before` 头像不破损。
   - 气泡行最大宽度：`max-w-[95%] @[560px]/chat:max-w-[85%]`。
   - 操作栏排布与可见性：
     - 窄容器（`<560px`）：`flex-col`，操作栏位于气泡下方，**直接常驻（`opacity-100`）**。
     - 宽容器（`>=560px`）：`@[560px]/chat:flex-row`（UserBubble 为 `flex-row-reverse`）位于气泡侧边；仅在 `[@media(hover:hover)]` 下默认隐藏并在 `group-hover` / `group-focus-within` 显现，触屏常驻可见。
   - **`UserBubble` 发送失败条修复**：将 `[data-chat-bubble]` 与 `SendFailedBar` 收在同一纵向列（`flex min-w-0 flex-col items-end`），确保 `SendFailedBar` 在宽/窄容器下始终贴于用户气泡正下方。
   - **`ToolCards` 时间戳**：窄容器下改为 `flex-col`（时间置卡片下方），释放卡片 100% 宽度；宽容器下保持 `flex-row` 置右侧并按 hover 能力显隐。

3. **Composer（`Composer.tsx`）**：
   - 外层 `[data-chat-composer]`（纯 CSS `@container/chat` 驱动，去除 `useIsMobile`）：
     - 窄容器（`<560px`）：透明悬浮底容器 `border-t-0 bg-transparent ps-[calc(0.625rem+env(safe-area-inset-left))] pe-[calc(0.625rem+env(safe-area-inset-right))] pt-1.5 pb-[calc(0.75rem+env(safe-area-inset-bottom))]`
     - 宽容器（`>=560px`）：通栏底栏 `@[560px]/chat:border-t @[560px]/chat:border-border @[560px]/chat:bg-background @[560px]/chat:ps-[calc(1rem+env(safe-area-inset-left))] @[560px]/chat:pe-[calc(1rem+env(safe-area-inset-right))] @[560px]/chat:pt-3 @[560px]/chat:pb-[calc(0.75rem+env(safe-area-inset-bottom))]`（横屏手机 `>=560px` 仍受左右安全区保护）。
   - 内层居中容器：`mx-auto w-full max-w-4xl` 包裹 `AttachmentBar` 与 `[data-chat-composer-input]`。
   - `[data-chat-composer-input]`：
     - 窄容器：单行悬浮胶囊 `relative flex items-end gap-0.5 rounded-2xl border border-input bg-background px-1 pb-1 shadow-lg shadow-foreground/5 transition-colors focus-within:border-ring`
     - 宽容器：`@[560px]/chat:block @[560px]/chat:rounded-lg @[560px]/chat:p-0 @[560px]/chat:shadow-none`
   - 按钮行：
     - 窄容器：`flex shrink-0 items-center gap-0.5 pe-1`
     - 宽容器：`@[560px]/chat:justify-between @[560px]/chat:px-2 @[560px]/chat:pb-2 @[560px]/chat:pt-0.5`
   - Textarea 样式与高度管理：
     - 保留 `text-sm md:text-sm leading-5`，右内边距 `pe-2 @[560px]/chat:pe-8`（窄容器右侧已有按钮列分隔，展开图标落于按钮列上方不遮挡文本）。
     - **移除 `<Textarea>` 上的 inline `style={{ height, overflowY }}`**，全部交由 `useLayoutEffect` 管理（根治 `streaming`/`attachStatus` 等无关重渲染把多行高度重置回 `minHeight` 的既有隐患）。
     - 通过 `useElementWidth(composerRef)` 读取实测宽度 `containerWidth`：`isCompact = containerWidth > 0 && containerWidth < CHAT_NARROW_BREAKPOINT`，并将 `containerWidth` 纳入高度 `useLayoutEffect` 依赖，缩放分栏/浮窗自动重测折行高度。
   - 聚焦策略：
     - 移除对 `streaming` 的聚焦触发；使用 `shouldFocusOnReadyRef` + `textareaFocusedRef` 在首次就绪（含初始建连瞬时 `loading` 翻转恢复）且非触屏时聚焦，用户主动 blur 后即使后续 WS 重连也不再抢焦点。

4. **Header / Cards / Banner 窄容器适配与缺陷修复**：
   - `Header.tsx`：遵循 `agent-dialog.aliasHint` 既有产品契约继续显示 `agent.name`（仅 `AssistantBubble` 用 `alias || name`），加 `min-w-0 truncate`（有快捷链接时配 `max-w-[50%]` 防挤压），关闭按钮补 `shrink-0`，窄容器 `px-3 @[560px]/chat:px-4`，`ml-*` → `ms-*`。
   - `DiffViewer.tsx`：`grid-cols-1 @[560px]/chat:grid-cols-2 gap-2`。
   - `ToolItemView.tsx`：摘要由 `max-w-[200px]` 改为 `min-w-0 flex-1 truncate`；参数表外包 `overflow-x-auto` 并设 `w-full`；运行态 `...` 由 `text-accent` 改为 `text-muted-foreground`；物理属性改逻辑属性。
   - `ThoughtBlock.tsx`：运行态 `LoaderCircleIcon` 由 `text-accent` 改为 `text-muted-foreground`；`ml-4` → `ms-4`。
   - `CommandCard.tsx`：状态列去 `w-16`，改 `shrink-0 flex flex-col items-end gap-1 text-[11px] whitespace-nowrap`；收起命令按钮补 `title={t("chat.collapse")}` 与 `aria-label={t("chat.collapse")}`。
   - `ConnectionBanner.tsx`：外包 `<div className="shrink-0 px-3 pt-2 pb-1">`，内层 `mx-auto max-w-4xl flex flex-wrap items-center justify-center ...`，宽屏保持居中、窄屏不贴边可折行。

---

## 三、其余 P0 / P1 / P2 修复清单

| 编号 | 文件 | 修复内容 |
|---|---|---|
| P0 #3 | `CodeBlock.tsx`、`AttachmentBar.tsx`、`ImageCard.tsx`、`HtmlCard.tsx` | 悬停显示按钮统一按 `[@media(hover:hover)]` 门控（`CodeBlock` 改用命名 `group/code` 防冒泡误亮，并同步门控 `pointer-events-none`；`ImageCard` 补 `group-focus-within/img:opacity-100`；`HtmlCard` 补 `focus-visible:opacity-100` 与 `group-focus-within/card:opacity-100`），触屏与键盘均始终可达 |
| P1 #6 | `HtmlCard.tsx` | `expanded === true` 时行内槽位渲染无文字等高占位 `<div className="bg-muted/40" style={{ height: `${height}px` }} aria-hidden="true" />`，避免双挂载共享 `iframeRef` 与脚本双执行；补折叠/全屏/关闭按钮 `aria-label` |
| P2 #10 | `MessageList.tsx`、`MessageAttachments.tsx`、`CommandCard.tsx` | FAB 补 `chat.scrollToBottom`；灯箱补 `Escape` 关闭、图片 `stopPropagation()`、`aria-label={t("common.close")}`；`CommandCard` 收起按钮补 `title`/`aria-label` |
| P2 #11 | `MessageList`、`Header`、`ThoughtBlock`、`ToolItemView`、`ErrorMessageSection`、`FileViewerCard`、`HtmlCard`、`ImageCard`、`MarkdownContent` | 物理方向类全部替换为逻辑属性（`ms-*`/`pe-*`/`ps-*`/`end-*`/`border-s-*`/`rounded-e`/`text-start`） |
| P2 #12 | `ImageCard.tsx`、`CopyButton.tsx`、`CodeBlock.tsx`、`FileViewerCard.tsx` | `ImageCard` 错误态补 `p-4 text-center`；`CopyButton` 补 `navigator.clipboard` 判空并清理定时器；`CodeBlock` 清理定时器并把 `extractCodeText` 移至点击时按需执行；`FileViewerCard` 变更计数补 `shrink-0` |

---

## 四、i18n 与主题契约同步

### i18n 新增 Key（三语同步：`zh-CN` / `zh-TW` / `en`）
- `chat.scrollToBottom`：`zh-CN`「回到底部」 / `zh-TW`「回到底部」 / `en`「Scroll to bottom」

### 主题文档与 Skill 同步（同步重建 `@spherse/presets`）
1. `packages/presets/skills/spherse-create-agent-chat-theme/SKILL.md`：
   - 更新「Composer 与移动端」为「Composer 与窄容器」：说明阈值改为 `[data-chat-root]` 容器宽度 `560px` 与 `@container chat (min-width: 560px)` 写法。
   - 补充 `[data-chat-root]` 已自带 `position: relative; overflow: hidden`、`@container/chat`（建立 containment/stacking context）及 `::before`/`::after` 默认 `position: absolute; pointer-events: none`。
   - 补充 `[data-chat-messages]` 内层存在 `max-w-4xl` 居中阅读列 wrapper（覆盖消息间距请用 `[data-chat-messages] > div` 而非 `[data-chat-messages]` 的 `gap`）。
2. `packages/presets/templates/agent-theme-template.css`：同步注释为 `@container chat (min-width: 560px)`（`prebuild` 生成常量）。
3. `packages/presets/skills/spherse-create-ui-theme/SKILL.md`：核对聊天与浮窗相关描述。
4. `docs/official/architecture/theming.md`、`docs/official/architecture/chat.md`、`docs/official/project-structure.md`、`docs/dev/backlog.md`：全量同步，移除已完成的两条 backlog 条目。

---

## 五、测试与验证计划

1. **纯逻辑单测**：
   - `split-markdown-blocks.test.ts`：段落切分、围栏代码块（含空行、反引号单行内联代码不误判、CRLF、列表内缩进围栏）、列表连续性（仅前块为列表时合并、引导段落与列表分离、半截有序列表前缀不先拆后合）、引用块连续性（含缩进）、空输入。
   - `rehype-stream-fade.test.ts`：中/英/混排分词、空白合并、`pre > code` 按行分段、非法父容器不包裹、基于源码 offset 的批次错峰延迟计算与稳定性、`skipBeforeOffset` 生效。
2. **组件行为测试（Testing Library）**：
   - `StreamingMarkdown.test.tsx` / `AssistantBubble.test.tsx`：无 `|` 光标、渐出动画类与 `motion-reduce:animate-none`、大段初始挂载（>200 字符）首块不重播渐出且后续新块正常渐出、流式结束 450ms 平滑收尾不卸载重挂、450ms 内 retry 取消收尾、扁平 DOM 保持 `last:mb-0`、单/双波浪线行为一致。
   - `Composer.test.tsx`：更新原桌面类名负断言与 `{ streaming: true }` 延迟聚焦断言；新增容器宽度 `<560px`（36px）与 `>=560px`（56px）切换、`ResizeObserver` 触发重算高度、流式结束不抢焦点、触屏首帧不自动聚焦。
   - `HtmlCardRenderer.test.tsx`：全屏展开时 DOM 中仅存在 1 个 `<iframe>` 且按钮具备 `aria-label`。
   - `UserBubble.test.tsx`：`SendFailedBar` 位于气泡下侧纵向列、灯箱 `Escape` 关闭与点击图片不误关、i18n 关闭按钮。
   - `MessageList.test.tsx`：回到底部按钮具备可访问名「回到底部」、居中列与 `[overflow-anchor:none]` 契约。
   - `ApprovalNoticeBridge.test.tsx`：浮窗在非聊天页（如 `/content`）打开时精准抑制同项目浮窗会话 toast、跨项目不误吞、纯文本流式不重复触发。
   - `SplitLayout.test.tsx` 回归（验证 `useElementWidth` 抽离与 `useLayoutEffect` 改动）。
3. **验证链**：
   - `npm run verify`（lint + build + typecheck + 全量单测 + i18n check）
   - 按影响面运行 Electron E2E：`chat-history-render`、`chat-streaming-resilience`、`chat-v2-replay`、`ui-sdk-html-card`、`chat-retry`、`chat-withdraw`、`global-search`、`agent-quick-links`。

---

## 六、风险与已知取舍

1. **流式期间的 `rehypeSlug` 标题去重**：极少数情况下同一条流式消息中出现两个完全同名的 Markdown 标题，块切分期间两者各自生成相同 slug，流式结束 `500ms` 切回单一 `<Markdown>` 后自动恢复 `-1` 去重编号。可接受。
2. **`StreamingMarkdown` 中途行内语法闭合**：如 `**加粗` 补全为 `**加粗**` 时，HAST 树由文本变为 `<strong>`，`<strong>` 内分段作为新元素淡入一次，视觉表现为轻微强调过渡，可接受。
3. **`HtmlCard` 全屏切换重载 iframe**：因全屏浮层必须 Portal 至 `document.body`（主题 `transform/filter` 防护红线），且浏览器中 reparent iframe 亦会重载，单挂载方案在展开与关闭全屏时会重载 iframe（卡片内易失内存态重置；需持久化的卡片使用 `spherse.data`）。相较旧实现双挂载双执行脚本与 ref 覆盖，此为正确取舍。
4. **`@container/chat` 与既有用户 `theme.css`**：旧主题若按旧文档写了 `@media (min-width: 768px) { [data-chat-composer] { background: ... } }`，在桌面 420px 浮窗中会把透明胶囊底容器染成实心条；更新 skill 与模板推荐 `@container chat (min-width: 560px)` 演进。
5. **`useElementWidth` 在 jsdom 默认返回 `0`**：`Composer` 对 `containerWidth === 0` 回落为非紧凑高度（56px），真实浏览器首帧经 `useLayoutEffect` 同步拿到精确宽度。

---

## Design review 处理

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| C1 | critical | `AssistantBubble` 用 `wasStreamingRef` + `useEffect` 设 `settling` 会导致流式结束首帧卸载重挂，或触发 `react-hooks/refs`；且 retry 未取消收尾定时器 | 采纳：改为 render-phase previous-state 同步置 `settling`，`streaming` 重回 `true` 时同步复位并取消定时器 |
| C2 | critical | `rehypeStreamFade` 在渲染期读写 ref 违反 `react-hooks/refs` 且 StrictMode 不幂等 | 采纳：改用 HAST `node.position.start.offset` + `StreamingMarkdownBlock` 纯 render-phase `cutOffsets` 状态，`rehypeStreamFade` 完全纯只读 |
| C3 | critical | `ApprovalNoticeBridge` 仅靠 `chatMatch` 取 `activeProjectId`，用户在非聊天页开浮窗时恒为 `null` 去重失效，且需限定同项目匹配 | 采纳：增加 `useMatch("/project/:projectId/*")` 取 `activeProjectId`，按 `item.projectId === activeProjectId && item.sessionId === floatingSessionId` 精准跳过 |
| C4 | critical | `useIsCoarsePointer()` 首帧恒返回 `false`，导致触屏设备首次挂载仍执行自动聚焦弹键盘 | 采纳：改为同步惰性读取 `window.matchMedia("(pointer: coarse)").matches` |
| I1 | important | `StreamingMarkdown` 若每块套 `<div>` 会破坏 `p` 的 `last:mb-0`，450ms 切换时触发高度突增且无滚动锚定补偿 | 采纳：明确扁平 DOM 契约——唯一外层 `<div>`，每块直接返回 `<Markdown>`，复用共享插件与 `components` |
| I2 | important | `assembleGroups` 每帧重建对象与 `new Set()` 会击穿 `ThoughtBlock`/`ToolCards`/`TriggerTurnGroup` 等的 `React.memo` | 采纳：在 `useChatGroups` 对源 entry 引用未变的历史 turn 复用 `MessageGroup` 引用；`computeSupersededToolCallIds` 空集返回 `EMPTY_SET` |
| I3 | important | `CodeBlock` 漏改 `pointer-events-none` 门控会令触屏复制按钮可见但不可点，且未命名 `group` 冒泡误亮；`ImageCard`/`HtmlCard` 缺键盘焦点可见 | 采纳：`CodeBlock` 改 `group/code` 并同步门控 `pointer-events-none`；补全 `group-focus-within` / `focus-visible` |
| I4 | important | `Header`/`MessageList`/`FloatingChatContainer` 改用 `alias` 与 `agent-dialog.aliasHint` 产品契约冲突 | 采纳：撤回三处 `alias` 改动，维持仅 `AssistantBubble` 显示 `alias \|\| name` |
| I5 | important | `ConnectionBanner` 同元素混用 `mx-3` 与居中 `max-w-4xl` 在宽屏会靠左偏移 | 采纳：改为外层 `shrink-0 px-3 pt-2 pb-1` + 内层 `mx-auto max-w-4xl` |
| I6 | important | `splitMarkdownBlocks` 缺行内三反引号排除、CRLF 兼容、列表缩进围栏、前块列表上下文约束与半截列表前缀保护 | 采纳：全部补入切分不变量与对应单测 |
| M1 | medium | `<pre><code>` 按词拆 `<span>` 产生数千节点，且 `CodeBlock` 每帧执行 `extractCodeText` | 采纳：`pre > code` 改为按行分段；`extractCodeText` 移至 `handleCopy` 点击时执行 |
| M2 | medium | `HtmlCard` 单挂载重载 iframe 取舍未记录、占位文案缺 i18n、测试名与 `HtmlCard.test.ts` 冲突 | 采纳：改用无文字等高占位框，§六补重载取舍，测试命名为 `HtmlCardRenderer.test.tsx` |
| M3 | medium | `Composer` 窄容器 `pe-7` 冗余、宽容器丢失横向 safe-area、inline `style.height` 致无关重渲染坍塌 | 采纳：保留 `pe-2 @[560px]/chat:pe-8`，宽容器加 `ps/pe` safe-area，移除 inline `style.height` |
| M4 | medium | `>80` 中途阈值偏小、缺 per-block `skipInitialFade` 约束、HAST `style` 需字符串 | 采纳：阈值调至 `200`，按 `blockIndex < initialBlockCount` 控制，使用 CSS 字符串 `style` |
| M5 | medium | `Composer.test.tsx` 既有断言与 `agent-quick-links.spec.ts` 影响清单遗漏 | 采纳：补全至测试与 E2E 验证清单 |
| m1–m3 | minor | Tailwind 静态字面量要求、`Header` 关闭按钮 `shrink-0`、`HtmlCard` `aria-label`、`CopyButton` 判空、`ApprovalNoticeBridge` 优先查 `WeakMap`、主题文档补充 | 采纳：全部写入对应实现与文档同步章节 |

## Code review 处理

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| I1 | important | `rehypeStreamFade` 在 `<pre><code>` 文本节点上 `position` 为 `undefined`，导致中途挂载代码块重播渐出且微错峰失效 | 已修：透传 `parentStartOffset` 与 `sourceText`（`block`），对 `pre > code` 从围栏首行 `\n + 1` 推算精确代码正文偏移，并补真实 `<StreamingMarkdown>` 单测 |
| I2 | important | `rehypeStreamFade` 把 `<blockquote>` 与松散 `<li>` 内的结构换行包成 `<span>\n</span>`，破坏 `p.last:mb-0` 并在 500ms 切换时跳动 8px | 已修：从 `PHRASING_CONTAINERS` 移除 `blockquote`，并跳过非 `pre > code` 下无 `position` 的纯空白文本节点；补 `<StreamingMarkdown>` 单测验证 `lastElementChild === "P"` |
| M1 | medium | `Composer` 移除 `initialFocusedRef` 后，WS 重连触发 `loading` 翻转会在用户主动 blur 后抢焦点 | 已修：引入 `shouldFocusOnReadyRef` + `textareaFocusedRef`（区分 `disabled` 触发的 blur 与用户主动 blur），既保障初始建连 E2E 恢复焦点，又确保主动 blur 后重连绝不抢焦点；同步补单测 |
| m1 | minor | `splitMarkdownBlocks` 对顶层闭合围栏未限制 0–3 空格缩进 | 已修：拆为 `TOP_CLOSE_FENCE`（0–3 空格）与 `LIST_CLOSE_FENCE` 并补单测 |
| m2 | minor | `FADE_SETTLE_MS`（500ms）与 design doc（450ms）不一致，且 `CHAT_NARROW_BREAKPOINT` / `MarkdownContentProps` 有多余 export | 已修：回写 design doc 对齐 500ms，移除两处多余 export |
| m3 | minor | `useChatGroups` turn 缓存、`computeSupersededToolCallIds` 稳定空 `Set`、`ApprovalNoticeBridge` 关浮窗与欢迎页路径缺单测 | 已修：新增 `useChatGroups.test.ts` 并补齐上述用例 |
| 疑点 | — | 多同路径 HTML 卡片存在时 `computeSupersededToolCallIds` 每次创建新 `Set` | 接受：罕见场景且不影响正文性能，保持纯函数简洁 |

## PR 实测跟进

- **消除流式结束气泡宽度跳变**：宽容器下气泡操作栏/时间原排布在侧边（`@[560px]/chat:flex-row`），流式结束插入操作栏会把气泡挤窄导致正文重排。已改为全宽度统一放在气泡/卡片下方并常驻，流式期间以等高 `h-6` 空占位保位，实现横向 0px 跳变 + 纵向 0px 跳动，并同步更新 `chat.md` 与 `spherse-create-agent-chat-theme` skill。
- **卡片居中展示**：在 `max-w-4xl` 阅读列内，为 `HtmlCard` 增加 `mx-auto`、为 `ImageCard` 增加 `mx-auto w-fit max-w-full`（图片 `block`），并将 `ToolCards` 容器及时间改为 `items-center`，使指定宽度的 HTML 卡片与图片卡片不再偏左停靠。
