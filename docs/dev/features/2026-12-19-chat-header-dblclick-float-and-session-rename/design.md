# Chat Header 双击浮窗、Session Row 双击重命名与右键菜单排序优化

## 背景与目标

本优化提升聊天区与会话列表的高频交互效率，包含三项变更：

1. **Chat Header 双击打开浮窗**：在支持浮窗的环境下，双击 Chat Header 空白区域或 Agent 名称可将当前会话切入浮窗，与浮窗标题栏（`FloatingFrame`）双击展开回主视图形成对称双向手势。
2. **Session List Item 双击进入重命名**：在侧边栏会话列表中双击会话行直接进入现有内联重命名编辑态，无需先右键再点击「重命名」。
3. **Session 右键菜单排序调整**：将「浮窗 / 取消浮窗」调整到「重命名」之前（首位），因为重命名已有更便捷的双击入口。

## 现状核查与关键边界

### 1. Chat Header 与浮窗体系

- **组件位置与挂载点**：
  - `packages/app/src/features/chat/Header.tsx` 由 `packages/app/src/features/chat/index.tsx` 在 `!hideHeader` 时渲染。
  - 全仓仅两处挂载 `<Chat>`：主页面 `packages/app/src/pages/ChatPage.tsx`（渲染 Header）与浮窗 `packages/app/src/features/floating-chat/FloatingChatContainer.tsx`（传 `hideHeader`，由 `FloatingFrame` 自带 `[data-chat-float-titlebar]` 并已支持 `onDoubleClick={onExpand}`）。分屏 `SplitPaneView` 目前仅渲染 `ReadOnlyContentBrowser`，不含 Chat。
- **Electron 拖拽区核查**：
  - `packages/desktop/electron/window.ts` 使用原生窗口标题栏，全仓未使用 `-webkit-app-region: drag` 或 `app-drag` 类，DOM `dblclick` 在 macOS/Windows 上均无系统级拖拽区冲突。
- **Feature Gate**：
  - `packages/app/src/lib/feature-registry.ts` 中 `"floating-chat"` 规则为 `{ surfaces: ALL_SURFACES, viewport: "wide" }`（全端宽屏启用、窄屏禁用）。业务代码按 `packages/app/README.md` 规范统一通过 `useFeature("floating-chat")` 判断，通过 `useDispatchAction()` 派发 `floatSession`。
- **浮窗后的主视图行为**：
  - 复用 `dispatchAction("floatSession", { sessionId })`，与侧边栏右键「浮窗」完全一致：`FloatingChatManager` 挂载浮窗并将主视图路由切回 `/project/${projectId}`，`TabRouteBridge` 自动关闭该会话 Tab。
- **Header 内部交互子元素**：
  - Header 包含 `agent.name`、`[data-chat-quick-links]` 快捷链接按钮及关闭按钮 `X`。需过滤交互子元素点击事件，并仅在启用浮窗时添加 `select-none` 避免双击选中 Agent 名称闪烁。

### 2. SessionRow 与内联重命名

- **现有实现**：
  - `packages/app/src/features/agent-session-list/SessionRow.tsx` 已具备完整的内联重命名状态机（`idle` / `editing` / `saving`）、校验（非空、≤80 字符）、`Enter` 保存、`Escape` / `onBlur` 取消，以及嵌套 `requestAnimationFrame` 的 `input.focus()` + `input.select()` 与 `skipBlurRef` 保护。
  - `ContextMenuTrigger` 自带 `select-none`，行内无其他内联按钮；进入编辑/保存态后 `<TreeRow>` 卸载替换为 `<Input>`，天然不会在编辑态重复触发。
  - `SessionInfo` 无草稿/未持久化会话，所有行均允许重命名（含活跃、非活跃、浮窗中、无自定义标题会话）。
- **关键竞态 1：双击未选中会话时 Composer 抢焦点**：
  - 双击未选中会话行时，第 1 击触发 `selectSession` 切换路由并挂载新会话的 `<Composer>`（初始 `loading = true`，`shouldFocusOnReadyRef.current = true`），紧接着 `dblclick` 让 `SessionRow` 进入编辑态并聚焦 `<Input>`。
  - 几十毫秒后新会话历史加载完成（`loading: true -> false`），`packages/app/src/features/chat/Composer.tsx` 的 `useEffect` 调用 `textareaRef.current?.focus()`，会抢走 `SessionRow` 重命名 `<Input>` 的焦点并触发 `onBlur` 立即取消编辑；此外挂载时的 `textarea.setSelectionRange(...)` 在 WebKit/Safari 中也会隐式聚焦 `<textarea>`。
  - 该问题同样影响点击新会话后立即右键重命名或打开全局搜索的场景，应在 `Composer.tsx` 根治。
- **关键竞态 2：窄屏移动抽屉下双击与抽屉自动关闭冲突**：
  - 在窄屏（`useViewport() === "narrow"`）下，`SidePanel`（`packages/app/src/features/side-panel/index.tsx`）会在每次 `location.key` 变化时自动 `hideMobile()` 并将抽屉置为 `inert={true}`。双击会话行时第 1 击触发导航关抽屉，可能导致第 2 击穿透或 `skipBlurRef` 吞掉 `inert` 引发的 `blur` 使行卡在 `editing` 状态。
  - 因此在窄屏下禁用 `SessionRow` 双击重命名，移动端/窄屏继续通过右键/长按菜单的「重命名」触发。

## 详细设计

### 1. Chat Header（`packages/app/src/features/chat/Header.tsx` & `index.tsx`）

- **`Header.tsx`**：
  - `HeaderProps` 新增可选回调 `onFloat?: () => void`。
  - 定义交互子元素选择器常量 `INTERACTIVE_SELECTOR = "button, a, input, textarea, select, [role='button']"`。
  - 在 `[data-chat-header]` 容器上：
    - 当传入 `onFloat` 时附加 `select-none` 类名，且仅在 `onFloat` 存在时绑定 `onDoubleClick`；
    - handler 先将 `event.target` 规范化为 `Element`（`event.target instanceof Element ? event.target : event.target instanceof Node ? event.target.parentElement : null`），兼容 `Text` 节点目标，仅当 `targetEl?.closest(INTERACTIVE_SELECTOR)` 为空时调用 `onFloat()`。
  - 保持 `[data-chat-header]` 与 `[data-chat-quick-links]` DOM 结构、主题 hook、关闭按钮与快捷链接不变，不新增浮窗图标按钮（与 `FloatingFrame` 保持对称简洁）。
- **`chat/index.tsx`**：
  - 使用 `useFeature("floating-chat")`（并将既有 `floatEnabled` 顺手重命名为 `floatingContentEnabled` 以区分 `floatingChatEnabled`）与 `useDispatchAction()`。
  - 定义稳定的 `handleFloat = useCallback(() => { void dispatchAction("floatSession", { sessionId }); }, [dispatchAction, sessionId])`。
  - 向 `<Header>` 传入 `onFloat={floatingChatEnabled ? handleFloat : undefined}`（当 `hideHeader` 为真时 `<Header>` 不渲染，浮窗内不会触发；窄屏下 `floatingChatEnabled` 为 `false`，自动禁用）。

### 2. SessionRow（`packages/app/src/features/agent-session-list/SessionRow.tsx`）

- **双击进入重命名**：
  - 读取 `const isNarrow = useViewport() === "narrow"`，窄屏下不绑定 `onDoubleClick`（避免与抽屉自动关闭 + `inert` 冲突）。
  - 在 `<TreeRow>` 上（而非外层 `div`，避免受 ContextMenu 影响）绑定：
    - `onClick={(e) => { if (e.detail > 1) return; actions.selectSession(session); }}`：保持单击零延迟切换与键盘激活（`e.detail === 0`），仅跳过双击的第 2 击冗余导航。
    - `onDoubleClick={isNarrow ? undefined : (e) => { e.preventDefault(); startEditing(); }}`：复用现有 `startEditing()` 进入内联编辑并全选输入内容。
  - **首帧输入保护**：双击直接进入编辑态时 `<Input autoFocus>` 会立即获得焦点，若用户在下一帧（`requestAnimationFrame`）到来前开始键入，原有 `rAF` 里的 `input.select()` 会选中并覆盖首字符。新增 `userEditedRef` 在 `onChange` 置为 `true` 时跳过 `rAF` 里的 `focus()/select()`，并在 `useEffect` 清理函数取消挂起的动画帧。
- **右键菜单顺序调整**：
  - 将 `{floatingChatEnabled && (...)}`（「浮窗」/「取消浮窗」）移至 `<ContextMenuItem onClick={startEditing}>{t("common.rename")}</ContextMenuItem>` 之前：
    - 宽屏（支持浮窗）：`浮窗 / 取消浮窗` → `重命名` → 分隔线 → `复制会话 ID` → `导出聊天记录` → 分隔线 → `会话状态` → 分隔线 → `删除`。
    - 窄屏（`floating-chat` 关闭）：`重命名` → 分隔线 → `复制会话 ID` → ...（自动保持「重命名」在首位）。

### 3. Composer 焦点保护（`packages/app/src/features/chat/Composer.tsx`）

- 提取纯判断函数 `isEditableElement(el: Element | null): boolean`，当 `el` 为 `HTMLInputElement`、`HTMLTextAreaElement`、`HTMLSelectElement` 或可编辑内容节点（`el instanceof HTMLElement && (el.isContentEditable || el.getAttribute("contenteditable") === "" || el.getAttribute("contenteditable") === "true")`）时返回 `true`。
- 在 `Composer` 的两处焦点相关 `useEffect` 中加入保护：
  - 挂载时设置光标位置的 `useEffect`：若 `document.activeElement !== textarea && isEditableElement(document.activeElement)` 则跳过 `setSelectionRange`，避免 WebKit/Safari 隐式聚焦抢走焦点。
  - `loading` 就绪聚焦 `useEffect`：消费 `shouldFocusOnReadyRef.current = false` 后，若 `document.activeElement !== textareaRef.current && isEditableElement(document.activeElement)`，则直接返回、不调用 `textareaRef.current?.focus()`。
  - 这样既不破坏正常切换会话时 Composer 自动聚焦（此时焦点在 `body` 或侧边栏 `<button>` 上），又避免抢走正在输入中的重命名 `<Input>` 或弹窗输入框焦点。

### 非目标

- 不在 Chat Header 新增浮窗图标按钮或更改现有 `floatSession` 导航落点。
- 不对 `SessionRow` 单击增加延迟去抖（保持 0ms 切换响应）。
- 不修改 `packages/i18n` 文案（无新增用户可见文案）。
- 不修改 `packages/presets` 主题 hook 或 CSS token。

## 测试与验证计划

### 单元测试（Vitest + Testing Library）

1. **`packages/app/src/features/chat/Header.test.tsx`**：
   - 双击 Header 空白区、Agent 名称、或 `[data-chat-quick-links]` 空白区域触发 `onFloat` 且带 `select-none`。
   - 双击快捷链接按钮（含内部 `Text` 节点）或关闭按钮（含内部 `<svg>`）不触发 `onFloat`。
   - 未传 `onFloat` 时双击无副作用且不加 `select-none`。
2. **`packages/app/src/features/chat/Header.float-gate.test.tsx`**：
   - 验证 `Chat` 在宽屏下双击 Header 派发 `floatSession` 动作，在窄屏下双击 Header 不触发 `floatSession`（遵循 `cleanup()` 先于 `localStorage.clear()` 与 store 清理规则）。
3. **`packages/app/src/features/agent-session-list/SessionRow.test.tsx`**：
   - 更新右键菜单顺序断言：`Float` / `Cancel Float` 位于 `Rename` 之前，窄屏下 `Rename` 位于首位。
   - 宽屏双击会话行进入内联重命名并预填标题（含 `floating={true}` 与无自定义 `title` 回退标题场景）；双击过程中第 2 击不重复调用 `selectSession`；键盘/单击仍正常调用 `selectSession`；编辑态下双击输入框不重置草稿；窄屏下双击不进入编辑态。
4. **`packages/app/src/features/chat/Composer.test.tsx`**：
   - `loading` 从 `true` 变为 `false` 时，以及初始挂载 `loading={false}` 时，若其他 `<input>` 已持有焦点，Composer 不抢焦点；
   - 正向回归：当焦点在非可编辑 `<button>`（模拟侧边栏 `TreeRow` 单击）上时，Composer 仍正常自动聚焦 `<textarea>`。

### Electron E2E（Playwright）

1. **`packages/desktop/e2e/floating-chat.spec.ts`**：
   - 打开聊天页后双击 `[data-chat-header]` 打开浮窗，再双击 `[data-chat-float-titlebar]` 还原回主聊天页。
   - 带 `quickLinks` 配置的 Agent 聊天页中，双击快捷链接按钮不触发浮窗。
2. **`packages/desktop/e2e/agent-list.spec.ts`**：
   - 双击未选中的会话行进入内联重命名、保持焦点不被新加载会话的 Composer 抢走、输入新名称回车保存成功。
