# 修复文件树右键重命名内联输入框闪现即消失问题

> 日期：2026-12-25
> 类型：bugfix
> 涉及包：`@spherse/app`（回归 E2E 涉及 `@spherse/desktop`、`@spherse/browser`）

## 1. 现象与根因

在文件树（`UserFilePanel` 与 `SkillPanel`）中右键任意文件或文件夹并点击「重命名」，内联输入框会短暂闪现后立刻消失，焦点跳回页面中先前聚焦的控件，无法完成重命名。

端到端排查确认 RPC / Contracts / Core（`ProjectService.renamePath` + `AccessPolicy`）/ Storage（`NodeFsPort` 与 `OpfsFsPort`）链路均正常；根因位于前端焦点管理与内联输入生命周期交互：

1. **卸载替换触发 `FloatingFocusManager` 卸载清理**：
   - `FileTreeNode.tsx`（`FileRow` 与 `DirectoryNode`）在 `renaming?.path === item.path` 时，于同一次 React commit 中直接卸载 `<FileTreeContextMenu>` 并原位挂载 `<InlineNameInput>`。
   - `<FileTreeContextMenu>` 基于 `@base-ui/react/context-menu`，其 `MenuPopup` 默认向 `FloatingFocusManager` 传入 `returnFocus = true`（仅受 `finalFocus` 覆盖）。
2. **`FloatingFocusManager` 卸载微任务抢走新输入框焦点**：
   - 卸载时 `FloatingFocusManager` 的 `useIsoLayoutEffect` cleanup 同步运行：菜单 DOM 已被移除，`activeEl = document.activeElement` 为 `document.body`；且 Base UI `ContextMenuTrigger` 通过虚拟 `anchor` 定位、不注册 `domReference`，因此 `getReturnElement()` 恒回退到 Base UI 全局栈 `previouslyFocusedElements` 中最近一个仍挂载的焦点元素（如另一文件行、聊天输入框、标签页或任意先前聚焦控件），并排入 `queueMicrotask(() => tabbableReturnElement.focus({ preventScroll: true }))`。
   - 由于闭包中捕获的 `activeEl === document.body`，该微任务里的保护判断恒为 `true`，会在 `<InlineNameInput>` 聚焦后无条件把焦点拉走。
3. **`InlineNameInput` 无挂载期失焦保护**：
   - `InlineNameInput.tsx` 绑定了裸回调 `onBlur={() => onCancel()}`，焦点被抢后立刻触发 `cancelRename()` → `setRenaming(null)`，输入框立即卸载。
   - 关联缺陷：①「新建文件/文件夹」虽不卸载菜单、通常受 100ms 退出动画掩护，但在动画跳过或 `prefers-reduced-motion` 下仍存在同源焦点归还竞态；② `InlineNameInput` 未守卫 `e.nativeEvent.isComposing`（IME 组合回车误提交）且未 `e.preventDefault()`；③ `useFileTreeController` 的 `cancelRename` / `cancelCreate` 未守卫异步提交进行中（`inFlight`）态，请求飞行期间失焦会提前关闭编辑态。

## 2. 修复方案

### 2.1 `FileTreeContextMenu.tsx`：根因层按动作抑制 `finalFocus`（并保留外部焦点守卫）

- 在 `FileTreeContextMenu` 中维护 `skipReturnFocusRef = useRef(false)` 与 `popupRef = useRef<HTMLDivElement>(null)`；
- 在 `<ContextMenu onOpenChange={(open, details) => { ... }}>` 中：打开时复位 `skipReturnFocusRef.current = false`，`!open && details.reason === "outside-press"` 时置 `skipReturnFocusRef.current = true`；
- 点击「重命名」「新建文件」「新建文件夹」「删除」（会打开 `DeleteConfirmDialog`）项时先置 `skipReturnFocusRef.current = true`，再调用对应回调；
- 向 `<ContextMenuContent ref={popupRef} finalFocus={() => ...}>` 传入函数式 `finalFocus`：
  - 若 `skipReturnFocusRef.current` 为真，返回 `false`；
  - 复现 Base UI `#2607` 守卫（因为函数式 `finalFocus` 会令 Base UI 内部 `hasExplicitReturnFocus = true` 而跳过默认外部焦点检查）：若 `document.activeElement` 存在、非 `document.body` 且不在 `popupRef.current` 内，返回 `false`（防止 100ms 退出动画结束后把焦点从弹窗/外部输入/分窗拉回文件行）；
  - 其余情况返回 `true`，保留 `Escape` 或常规菜单动作后的标准无障碍焦点归还。

### 2.2 `InlineNameInput.tsx`：纵深防御与输入体验补齐（对齐 `SessionRow.tsx` 与 `Composer.tsx`）

- 引入 `skipBlurRef = useRef(true)`（初始即为 `true`，覆盖 React 19 commit 阶段 `autoFocus` 与被动 `useEffect` 之间的微任务窗口）、`userEditedRef = useRef(false)`、`composingRef = useRef(false)` 与双 `requestAnimationFrame`（卸载时取消 rAF 并复位 `skipBlurRef`）：
  - `<Input autoFocus ...>` 配合挂载 `useEffect`：再次置 `skipBlurRef.current = true`（兼容 React 19 StrictMode 双挂载）并立即执行一次 `focus()` + `select()`（避免首帧 rAF 前键入只追加不替换），首帧 rAF 若 `!userEditedRef.current` 再补一次 `focus()` + `select()`，次帧 rAF 解除 `skipBlurRef`；
  - `onChange` 置 `userEditedRef.current = true`，避免用户在首帧 rAF 前快速键入的内容被 `select()` 覆盖；
  - `onBlur` 在 `skipBlurRef.current === true` 时忽略。
- IME 组合与键盘处理：
  - 跟踪 `onCompositionStart` / `onCompositionEnd` 写入 `composingRef`，`onKeyDown` 检查 `e.nativeEvent.isComposing || composingRef.current`（兼容 Safari/WebKit）；
  - 对 `Enter` 与 `Escape` 调用 `e.preventDefault()`。

### 2.3 `useFileTreeController.ts`：提交飞行中防失焦取消与跨项目 epoch 守卫

- 维护 `projectEpochRef = useRef(0)` 与 `createInFlight = useRef(false)`（对齐 `renameInFlight`）：
  - `projectId` 变化时递增 `projectEpochRef.current += 1`，复位 `renameInFlight.current = false` / `createInFlight.current = false` 与编辑状态；
  - `submitRename` / `submitCreate` 入口捕获 `epoch = projectEpochRef.current`，`await rpc.call(...)` 返回后若 `projectEpochRef.current !== epoch` 立即早退（不改新项目状态、不触发旧项目 toast 或缓存失效）；
  - RPC 成功返回后即清除对应 `inFlight.current = false`（不拖到 `invalidateProjectFileQueries` refetch 结束），`finally` 中仅在 `projectEpochRef.current === epoch` 时兜底复位；
  - `requestRename`/`cancelRename` 在 `renameInFlight.current` 为真时早退，`requestCreate`/`cancelCreate` 在 `createInFlight.current` 为真时早退。

## 3. 回归测试与验证计划

1. **组件集成测试（`packages/app/src/components/file-tree/FileTree.rename.test.tsx`）**：
   - 先聚焦外部按钮 / 另一文件行 / 先前菜单栈，再右键文件/目录 → 点击「重命名」→ 经过微任务与 rAF 后输入框持续保持挂载且聚焦 → 键入新名回车提交 `content.rename`；
   - 目录（含已展开目录）重命名；
   - 键盘激活菜单项（`ArrowDown` + `Enter` 触发重命名与新建文件，验证 `Enter` 不泄漏进新输入框且无退出动画竞态）；
   - 菜单复用：新建文件 → `Escape` 取消 → 同一行再次右键 → `Escape` 关闭仍正常归还焦点；
   - 点击「删除」打开 `AlertDialog` 后，菜单关闭不把焦点抢离弹窗；点击菜单外部输入框/按钮，焦点留在外部控件不被抢回；
   - `InlineNameInput` 挂载前微任务阶段 `blur` 不取消、rAF 后真实 `blur` 取消、首帧 rAF 前快速输入不被 `select()` 覆盖、IME `isComposing` / `compositionstart` 回车不误提交、RPC 飞行中失焦不提前取消且失败后保持编辑态。
2. **Controller 单测（`packages/app/src/components/file-tree/hooks/useFileTreeController.test.tsx`）**：
   - 补充 `cancelRename` / `cancelCreate` 在异步请求飞行中忽略取消、`submitCreate` 并发防抖与失败保态、以及 `projectId` 切换打断飞行中 rename/create 的 epoch 隔离用例。
3. **Electron E2E（`packages/desktop/e2e/file-tree.spec.ts`）**：
   - 新增右键重命名文件（先点击其他节点建立真实焦点栈并断言 `expect(input).toBeFocused()`）与右键重命名已展开目录用例。
4. **Browser E2E（`packages/browser/e2e/browser-runtime.spec.ts`）**：
   - 在本地项目默认侧边面板中新增文件树右键重命名端到端用例（先聚焦其他行，断言 `expect(input).toBeFocused()` 并验证 OPFS 持久化）。
5. **全量验证**：`npm run verify` + Electron `file-tree.spec.ts` + Browser `browser-runtime.spec.ts`。

## 4. Design Review 反馈处理

- **Critical-1**（函数式 `finalFocus` 绕过 Base UI `#2607` 外部焦点守卫，会抢走 `DeleteConfirmDialog` 与菜单外点击的焦点）→ 已采纳，§2.1 增加 `popupRef` 外部焦点守卫、`onDelete` 与 `outside-press` 抑制，并补回归测试。
- **Important-2**（`InlineNameInput` `skipBlurRef` 需初始化为 `true` 以覆盖 commit `autoFocus` 到 `useEffect` 间的微任务窗口）→ 已采纳，§2.2 初始为 `true` 并在 `useEffect` 重置兼容 StrictMode。
- **Important-3**（`inFlight` 跨 `projectId` 切换锁死/泄漏、横跨 `invalidateProjectFileQueries` 持锁、`requestRename`/`requestCreate` 未守卫）→ 已采纳，§2.3 引入 `projectEpochRef`、RPC 后立即释放锁及入口守卫。
- **Important-4 & Medium-6**（测试覆盖补齐：Delete 弹窗焦点、外部点击、pre-rAF blur、快速输入、键盘激活、菜单复用、E2E `toBeFocused()` 与默认侧边面板前提）→ 已全部吸收进 §3。
- **Medium-5**（Safari/WebKit IME 需同步监听 `compositionstart`/`compositionend`）→ 已采纳，§2.2 对齐 `Composer.tsx`。
- **Minor-7**（`SessionRow.tsx` 同款 `skipBlurRef = useRef(false)` 后续可跟进）→ 超出本次范围，doc-sync 阶段视情况记入 backlog。
