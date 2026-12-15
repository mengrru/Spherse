# ContentBrowser 移动端操作条适配与侧边面板宽度优化

- 日期：2026-12-16
- 状态：设计已评审，进入实现

## 背景与目标

移动端窄屏（`< 768px`，即 `useViewport() === "narrow"`）当前存在三处体验问题：

1. **HTML 文件在关闭标签栏时顶栏溢出**：`ContentBrowser` 现仅在 `viewport === "narrow" && tabsEnabled && view.isHtml` 时隐藏顶部操作条；关闭标签栏（`tabsEnabled === false`）后，完整桌面 Header（返回 + 路径 + 隐形复制/刷新占位 + 预览/源码切换 + 编辑 + 关闭，共 ~324px）全部露出，在 375px 手机屏直接挤压/溢出；而在开启标签栏时虽隐藏了顶栏，与关闭标签栏的体验缺乏统一收口。
2. **非 HTML 文件移动端顶栏拥挤且操作不可达**：`Header` 左侧文字「返回」占 ~62px，中间完整路径 `filePath` 旁挂着两个 `opacity-0 group-hover/header:opacity-100` 的隐形按钮（复制路径、刷新），在触屏既不可见又白占 48px 空间，导致 375px 屏上路径被截断到看不清文件名；同时 `size="icon-sm"`（24×24px）热区偏小。
3. **移动端左侧项目侧边面板偏宽**：PR #205 将 `ProjectPanel` 窄屏宽度从 `w-65`（260px）一次放宽到 `w-80 max-w-[85vw]`（320px / 85vw），在 375px–390px 手机上占屏 82%–85%，右侧遮罩留白仅 56–70px，压迫感明显。

## 已确认的产品决策

1. **HTML 移动端视图**：
   - 窄屏（`narrow`）非编辑态 HTML 文件**一律去掉顶部操作条**（无论 `tabsEnabled` 开或关）。
   - `tabsEnabled === true`（标签栏开启）：逻辑与现有保持一致，**不显示悬浮关闭按钮**（由标签栏的关闭按钮承担关闭职责）。
   - `tabsEnabled === false`（标签栏关闭）：渲染**唯一的悬浮关闭按钮**（右上角、只保留关闭功能，不附带源码/刷新/复制路径等次级操作）。
   - 桌面宽屏（`wide`）行为与样式 100% 保持不变。
2. **非 HTML 移动端顶部操作条**：
   - **保留关闭按钮在外面**，**移除返回按钮**，**其余浏览操作全部收进更多（`⋯`）菜单**（编辑、查找、刷新、复制路径）。
   - 中间标题区仅显示文件名（`fileBasename(filePath)`，完整路径放 `title`），移除隐形 hover 占位按钮。
   - 编辑态保留文件名（带脏标记 `●`）与右侧「取消 / 保存」按钮，隐藏更多菜单与关闭按钮（与桌面编辑态一致）。
   - 桌面宽屏（`wide`）行为与样式 100% 保持不变。
3. **移动端侧边面板宽度**：
   - `ProjectPanel` 窄屏宽度调整为 **`w-72 max-w-[80vw]`**（288px / 80vw），桌面端维持 `md:w-65 md:max-w-none`（260px）。

---

## 一、ContentBrowser 移动端 HTML 视图与悬浮关闭按钮

### 1.1 状态判定与渲染条件

- `packages/app/src/features/tabs/use-tabs-enabled.ts`（并经 `features/tabs/index.ts` 导出）：新增 `useTabsDisabled()`，返回 `useSettingsStore((s) => s.loaded && !s.tabsEnabled)`。
  - 避免首屏/刷新 `settings.loaded === false` 期间（默认 `tabsEnabled: true`）抢先闪现悬浮关闭按钮，待 `loadPrefs` 完成后再按真实偏好精确呈现 `TabBar` 或悬浮关闭按钮。
- `packages/app/src/features/content-browser/index.tsx`：

```ts
const isNarrow = viewport === "narrow";
const hideHeader = isNarrow && view.isHtml && !editor.isEditing;
const showFloatingClose = hideHeader && tabsDisabled;
```

- **宽屏切窄屏的边界防护**：
  - 若用户在桌面宽屏进入 HTML `source` 视图后将窗口缩窄至 `narrow`，此时 Header 隐藏无法切回 `preview`，传给 `ContentBody` 的 `view` 强制以 `htmlView: "preview"` 渲染（`const effectiveView = hideHeader ? { ...view, htmlView: "preview" as const } : view`）。`ContentView` 自身的 `findEnabled` 会在 `isHtml && htmlView === "preview"` 时自动关闭 `FindBar`。
  - 若用户在桌面宽屏已处于 HTML 编辑态（`editor.isEditing === true`）再缩窄窗口，`hideHeader` 为 `false`，保留 Header 中的「取消 / 保存」按钮防止丢稿；退出编辑态后自动切回无顶栏模式。
  - 若 HTML 文件处于加载失败或未找到态，且 `tabsDisabled === true`，悬浮关闭按钮仍保持可见，确保用户有明确出口。
- **不涉及其余挂载点**：
  - `SplitPaneView`（`ReadOnlyContentBrowser`）与 `FloatingContentBrowserContainer` 均受 `viewport: "wide"` 门控，窄屏不挂载。
  - `WelcomePage`、`CustomSidePanel`、`QuickLinkPanel` 本身无 Header，不受影响。

### 1.2 悬浮关闭按钮布局、安全区、对比度与无障碍

- **定位容器与 DOM 顺序**：
  - `FindScopeRoot` 增加 `relative`（`className="relative flex h-full flex-col"`）。
  - 悬浮关闭按钮渲染在 `<ContentBody>` **之前**（配合 `absolute z-20` 稳定绘制在普通流 HTML `iframe` 之上，且键盘 Tab / 读屏可作为容器首个可聚焦出口直达，无需先穿越 iframe 内部）。
- **双壳安全区不叠加与 RTL 对齐**：
  - 在 `packages/app/src/styles.css` `:root` 定义布局安全区偏移变量：
    ```css
    --sp-safe-top: env(safe-area-inset-top, 0px);
    --sp-safe-right: env(safe-area-inset-right, 0px);
    --sp-safe-left: env(safe-area-inset-left, 0px);
    ```
  - 在 `packages/browser/src/pwa.css` 的 `@media (pointer: coarse) { #root { ... } }` 中（`#root` 已消费四边安全区 padding）将上述变量归零（`0px`），消除 `@spherse/browser` PWA 双重叠加；`@spherse/web` 未给 `#root` 加安全区 padding，自然沿用 `env(safe-area-inset-*)`。
  - 按钮水平定位按书写方向绑定对应物理安全区：`ltr:end-[calc(0.75rem+var(--sp-safe-right))] rtl:end-[calc(0.75rem+var(--sp-safe-left))]`，垂直定位 `top-[calc(0.75rem+var(--sp-safe-top))]`。
- **样式、热区与主题合规**：
  - 选用 `variant="ghost"`（避免 `outline` 变体自带的 `dark:bg-input/30` 干扰背景）配合语义 token `border border-border/80 bg-background/80 text-foreground shadow-sm backdrop-blur-sm hover:bg-background/95 active:scale-95`，禁止 `dark:` 与硬编码色值。
  - 视觉尺寸采用紧凑圆形 `size="icon-lg"`（32×32px，`rounded-full`），并通过伪元素 `after:absolute after:-inset-1.5` 扩展触控热区至 44×44px，兼顾小巧少遮挡与高可点性。
  - `z-20`：盖在 HTML `iframe` 之上，低于 `SidePanel` 边缘拉手/遮罩（`z-40`）与抽屉（`z-50`）。
  - 暴露主题钩子 `data-content-browser-float-close`，同步更新 `packages/presets/skills/spherse-create-ui-theme/SKILL.md`。

---

## 二、ContentBrowser 移动端非 HTML 顶部操作条

### 2.1 组件拆分与响应式原语

- 将窄屏顶栏拆为独立文件 `packages/app/src/features/content-browser/NarrowHeader.tsx`（保持 `Header.tsx` 与 `NarrowHeader.tsx` 均低于 150 行软阈值，并把宽屏 `copied` state 收敛在宽屏子组件内，避免条件 Hook）。
- `Header.tsx` 通过 `useViewport() === "narrow"` 分流至 `<NarrowHeader />` 或 `<WideHeader />`；宽屏分支保持零改动。

### 2.2 窄屏布局与交互细则

- **容器**：`flex items-center gap-2 border-b border-border bg-background px-3 py-1.5`
- **左侧**：不渲染 `onBack` 返回按钮。
- **中间文件名**：
  - 使用 `lib/file-name.ts` 的 `fileBasename(filePath)`，完整 `filePath` 放 `title`，保留脏标记 `●`；不渲染隐形 `opacity-0` 复制/刷新占位按钮。
- **右侧操作区（浏览态 `!isEditing`）**：
  - **更多操作菜单**（`DropdownMenu`）：
    - `DropdownMenuTrigger` 采用 Base UI `render={<Button variant="ghost" size="icon-lg" ... />}` 组合，图标 `MoreHorizontalIcon`，`aria-label` 与 `title` 绑定 `content-browser.moreActions`。
    - `DropdownMenuContent` 传入 `align="end" className="w-auto min-w-36"` 覆盖默认 `w-(--anchor-width)` 锁宽，防止长译文被截断；菜单项统一 `className="min-h-9"` 提升触控热区。
    - 菜单项（均按当前可用能力条件渲染，不保留不可达的窄屏 HTML 分支）：
      1. `editing?.isEditable` → `<PencilIcon /> {t("common.edit")}` → `editing.onEnter()`
      2. `findable` → `<SearchIcon /> {t("content-browser.find.placeholder")}` → 置 `openingFindRef.current = true` 并调用 `onFindToggle()`
      3. 刷新 → `<RefreshCwIcon /> {t("content-browser.refresh")}` → `onRefresh()`
      4. 复制路径 → `<CopyIcon /> {t("content-browser.copyPath")}` → `navigator.clipboard?.writeText(filePath).then(() => toast.success(t("content-browser.pathCopied"))).catch(() => {})`
    - **焦点防抢占**：`DropdownMenuContent` 传 `finalFocus` 回调，在通过菜单触发打开 `FindBar` 时返回 `false`，防止菜单关闭收口把焦点从 `FindBar` 输入框抢回 `⋯` 按钮。
  - **关闭按钮（留在外面）**：
    - `Button variant="ghost" size="icon-lg"`（32×32px 热区），图标 `XIcon`，`onClick={onClose}`，`title={t("common.close")}`，`aria-label={t("common.close")}`。
- **右侧操作区（编辑态 `isEditing`）**：
  - 隐藏更多菜单与关闭按钮，渲染 `EditControls` 并传 `size="lg"`（`h-8` = 32px，与浏览态 `icon-lg` 等高），使窄屏浏览/编辑两态顶栏恒定 44px、无纵向跳动且按钮热区一致。

### 2.3 i18n 变更

在 `packages/i18n/src/locales/{zh-CN,zh-TW,en}.ts` 新增 1 个 key（`zh-CN.ts` 补齐 UI 位置与交互注释，其余文案复用既有 key）：

| Key | `zh-CN` | `zh-TW` | `en` |
|---|---|---|---|
| `content-browser.moreActions` | 更多操作 | 更多操作 | More actions |

---

## 三、移动端侧边面板宽度调整

位置：`packages/app/src/features/project-panel/index.tsx`

```diff
- className="flex h-full w-80 max-w-[85vw] shrink-0 flex-col overflow-hidden border-r border-sidebar-border bg-sidebar md:w-65 md:max-w-none"
+ className="flex h-full w-72 max-w-[80vw] shrink-0 flex-col overflow-hidden border-r border-sidebar-border bg-sidebar md:w-65 md:max-w-none"
```

- 375px 屏：`288px`（76.8%），右侧遮罩留白 `87px`（原 56px）；
- 390px 屏：`288px`（73.8%），右侧遮罩留白 `102px`（原 70px）；
- 430px 屏：`288px`（67.0%），右侧遮罩留白 `142px`（原 110px）；
- 桌面宽屏（`>= 768px`）：保持 `md:w-65 md:max-w-none`（260px）不变。

---

## 四、测试与文档同步计划

### 4.1 单元测试（Testing Library + `stubMatchMedia`）
- `packages/app/src/features/content-browser/Header.test.tsx`：
  - 保留全部宽屏用例；
  - 新增窄屏用例：无返回按钮；标题显示 `fileBasename` 且 `title` 为完整路径；外层仅「更多操作」和「关闭」；展开菜单覆盖编辑、查找、刷新、复制路径（成功弹 toast、无编辑/不可查找类型自动隐藏对应项）；编辑态隐藏更多菜单与关闭按钮并显示取消/保存。
- 新增 `packages/app/src/features/content-browser/ContentBrowser.test.tsx`：
  - `loaded: false, tabsEnabled: true` 时窄屏 HTML 不闪现悬浮关闭按钮；
  - 窄屏 + HTML + `tabsEnabled = true`：隐藏 Header、无悬浮关闭按钮；
  - 窄屏 + HTML + `tabsEnabled = false`：隐藏 Header、显示悬浮关闭按钮且点击触发 `onClose`；
  - 窄屏 + 非 HTML：显示窄屏 Header、无悬浮关闭按钮；
  - 宽屏 + HTML：显示完整 Header、无悬浮关闭按钮；
  - 宽屏 HTML 处于 `source` 态缩窄回落 `preview`；处于 `isEditing` 时保留 Header 不丢稿；
  - 窄屏通过「更多操作 → 查找」打开 `FindBar` 后输入框保持获焦。

### 4.2 E2E 更新与验证
- 更新 `packages/desktop/e2e/content-tabs.spec.ts`：覆盖窄屏非 HTML 精简顶栏（更多操作菜单 + 外部关闭、无返回）与窄屏 HTML 在标签栏开启（无顶栏无悬浮关闭）与关闭标签栏（无顶栏有悬浮关闭且点击可关闭）两种路径。
- 更新 `packages/desktop/e2e/agent-list.spec.ts`：在已有 390px 窄屏抽屉用例中补充 `[data-project-panel]` 真实渲染宽度断言（`288px` 且不超过视口 80%），遵守 `.structure.test` 规范红线。

### 4.3 文档同步（doc-sync）
- `docs/official/architecture/frontend.md`（第 40 行与第 51 行）：更新窄屏 HTML 隐藏 Header、标签栏关闭时的悬浮关闭按钮与非 HTML 精简顶栏描述。
- `packages/presets/skills/spherse-create-ui-theme/SKILL.md`：在「项目面板与内容浏览器」表补充 `data-content-browser-float-close` 钩子说明（与 `data-content-float-close` 区分，注明仅在窄屏非编辑 HTML 且关闭标签栏时渲染），并执行 `npm run build --workspace=packages/presets`。
- `docs/dev/backlog.md`：核对移动端文件写验证条目中的 `hideHeader` 描述。
