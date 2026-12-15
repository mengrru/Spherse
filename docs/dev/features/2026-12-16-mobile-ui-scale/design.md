# 移动端整体字号与比例缩放（Root rem Scaling）

- 日期：2026-12-16
- 状态：设计已评审，进入实现

## 背景与目标

移动端（窄屏触屏手机）当前沿用桌面端紧凑比例：shadcn/ui 基础控件普遍为 `text-xs`（12px）+ `h-7`（28px），聊天与文档正文为 `text-sm`（14px），时间戳/徽标等辅助文案低至 `10px–11px`，在手机屏幕上阅读吃力、按钮间距偏紧。

本项目使用 Tailwind CSS v4，绝大多数排版、间距、控件高度、图标尺寸与圆角均基于根 `rem`。本方案通过在移动端统一抬高根元素字号（`html { font-size: 112.5% }`），并把全仓零散写死的 `px` 字号/关键行高/几何尺寸迁移到等值 `rem` 及计算样式，实现**移动端整体 1.125× 等比放大**且**桌面端像素 100% 不变**。

## 已确认的产品决策

1. **缩放档位**：移动端 `html { font-size: 112.5% }`（根 `1rem = 18px`，整体放大 +12.5%）：
   - `text-xs`（按钮/输入框/菜单/Tab）：`12px → 13.5px`
   - 侧边面板列表（`[data-project-panel] --text-xs: 0.8125rem`）：`13px → 14.625px`
   - `text-sm`（聊天/文档正文/输入框）：`14px → 15.75px`
   - `text-base`（编辑器/大号正文）：`16px → 18px`
   - 默认控件高度 `h-7`：`28px → 31.5px`；`h-8`：`32px → 36px`；TabBar `h-9`：`36px → 40.5px`；图标 `size-4`：`16px → 18px`
2. **生效条件**：`@media (max-width: 767px) and (pointer: coarse)`（仅窄屏触屏手机生效，与 `hooks/use-viewport.ts` 的 `(max-width: 767px)` 断点保持严格一致）：
   - 桌面宽屏、桌面 Electron / 浏览器窗口拉窄（`pointer: fine`）、平板宽屏（`>= 768px`）均维持 `100%`（16px）零变化。
   - 写在 `packages/app/src/styles.css` 中，`@spherse/web` 与 `@spherse/browser` 共享 renderer 自动同步生效。

---

## 一、核心 CSS 缩放与字号 Design Token

位置：`packages/app/src/styles.css` 与 `packages/app/src/lib/utils.ts`：

```css
:root {
  --sp-font-size-root: 100%;
  --sp-text-3xs: 0.625rem;
  --sp-text-2xs: 0.6875rem;
  --sp-text-compact: 0.8125rem;
}

@media (max-width: 767px) and (pointer: coarse) {
  :root {
    --sp-font-size-root: 112.5%;
  }
}

@theme inline {
  --text-3xs: var(--sp-text-3xs);
  --text-2xs: var(--sp-text-2xs);
  --text-compact: var(--sp-text-compact);
}

@layer base {
  html {
    font-size: var(--sp-font-size-root);
  }
}
```

- 在 `packages/app/src/lib/utils.ts` 中通过 `extendTailwindMerge({ extend: { theme: { text: ["3xs", "2xs", "compact"] } } })` 注册新增字号标尺，防止 `cn()` 将自定义 `text-*` 误判为颜色类与 `text-muted-foreground` 等冲突。
- `[data-project-panel]` 的 `--text-xs` 与 Sonner Toast 的正文 `font-size` 统一引用 `var(--sp-text-compact)`。

### 级联与布局安全性分析
1. **媒体查询断点不变**：CSS 规范规定 `@media (width >= 48rem)`（Tailwind `md:` / `sm:`）永远以浏览器初始字号（16px）计算，不受 `html { font-size }` 影响，`768px` 断点与 `useViewport()` 保持一致。`@container` 的 `@[560px]/chat` 使用 `px`，同样不受影响。
2. **`body` / `#root` 与 Portal 继承**：`body`、`#root` 均设 `font-size: 100%`，自然继承 `html` 的 `112.5%`；所有 portal 到 `document.body` 的 Base UI 弹窗、菜单、Tooltip 均使用 `rem` 工具类，同步按 1.125× 缩放。
3. **Sonner Toast 同步缩放**：Sonner 运行时注入的无层样式硬编码了 `px`（`font-size: 13px; padding: 16px; gap: 6px;`，按钮 `12px / 24px`，图标 `16px`），不会自动随根字号缩放。在 `packages/app/src/styles.css` 既有无层 `[data-toast-root]` 块下追加等值 `rem` 覆盖（`0.8125rem` / `1rem` / `0.375rem`、按钮 `0.75rem / 1.5rem`、图标 `1rem`），桌面 16px 像素不变、移动端同步 1.125× 放大，且用户 `.spherse/theme.css` 仍可覆盖。
4. **用户主题优先级**：`.spherse/theme.css` 为无层（unlayered）样式表，按 CSS Cascade Layers 规则优先于 `@layer base`，若主题作者显式设置 `html { font-size }` 仍可覆盖。
5. **侧边面板与弹窗视口上限**：
   - `ProjectPanel` 窄屏为 `w-72 max-w-[80vw]`：在 18px 根字号下 `w-72` 为 `324px`，受 `max-w-[80vw]` 兜底约束（375px 屏 `300px` 留白 `75px`，390px 屏 `312px` 留白 `78px`），不会压迫遮罩且为放大后的 14.6px 列表项保留阅读空间。
   - `DialogContent` 窄屏已有 `max-w-[calc(100%-2rem)]` 约束；`AlertDialogContent`（`packages/app/src/components/ui/alert-dialog.tsx`）原仅设 `max-w-xs`（18px 下为 `360px`，在 360px 宽 Android 手机上零留白贴边），同步改为 `data-[size=default]:max-w-[min(20rem,calc(100%-2rem))] data-[size=sm]:max-w-[min(16rem,calc(100%-2rem))]`。
6. **跨源 iframe 边界**：`SandboxedHtmlFrame`（独立 document）不受宿主 `html { font-size }` 影响，保持用户 HTML 自身排版。

---

## 二、硬编码 `px` 对齐清单（桌面像素 100% 等价）

为避免放大后出现「组件几何错位」或「正文放大但局部辅助文字停在原尺寸」，同步把全仓影响缩放一致性的硬编码 `px` 转换为等值 `rem`（`1rem = 16px` 下像素完全不变）：

### 2.1 几何强依赖组件（不改会在 1.125× 下错位）

1. **`Switch`（`packages/app/src/components/ui/switch.tsx`）**：
   - 现状：轨道用 `h-[16.6px] w-[28px]` / `sm: h-[14px] w-[24px]`（硬编码 `px`），内部滑块 Thumb 用 `size-3.5` / `size-3`（`rem`）。当 `1rem = 18px` 时，`size-3.5 = 15.75px` 会超出 `16.6px - 2px border = 14.6px` 轨道高度并横向溢出。
   - 改造：改为等值 `rem` 轨道尺寸：
     - `data-[size=default]:h-[1.0375rem] data-[size=default]:w-7`（16px 下 `16.6px × 28px`，18px 下 `18.675px × 31.5px`，内高 `16.675px > 15.75px` 滑块，内宽 `29.5px = 13.75px + 15.75px` 严丝合缝）
     - `data-[size=sm]:h-3.5 data-[size=sm]:w-6`（16px 下 `14px × 24px`，18px 下 `15.75px × 27px`，内高 `13.75px > 13.5px` 滑块，内宽 `25px = 11.5px + 13.5px` 严丝合缝）
2. **`Composer`（`packages/app/src/features/chat/Composer.tsx`）**：
   - 现状：`<Textarea>` 样式用 `py-2 text-sm leading-5`（全 `rem`），但 `useLayoutEffect` 高度计算写死了常量 `LINE_HEIGHT = 20`、`PADDING_Y = 16`（px）。移动端 `1.125×` 下实际单行高为 `22.5 + 18 = 40.5px`，写死 `36px` 会导致单行态裁切或提前触发 3 行展开箭头。
   - 改造：新增纯 helper `readTextareaMetrics(textarea)`（在 `useLayoutEffect` 中通过 `getComputedStyle(textarea)` 读取实际计算样式）：
     - `lineHeight` 有效且以 `px` 结尾（> 0）时直接采用；若为 `normal` 等非 `px` 值而 `fontSize` 为有效 `px` 时以 `fontSize * 1.25` 估算；均无效（如 jsdom 无样式表）时回退 `DEFAULT_LINE_HEIGHT = 20`。
     - 仅当 `lineHeight` 或 `fontSize` 至少其一为有效 `px`（真实浏览器已加载样式）时，才采纳 `paddingTop + paddingBottom`（避免把用户主题显式 `padding: 0` 误判回退），否则回退 `DEFAULT_PADDING_Y = 16`。
   - 依赖数组补充组件已持有的 `isTouchKeyboard` 与 `useViewport()`，确保即使 `containerWidth` 不变（如外接鼠标切换 `pointer` 或固定宽度容器跨越断点）也能重算高度。
3. **文件树缩进全链路（`tree-row.tsx`、`FileTreeNode.tsx`、`InlineNameInput.tsx`）**：
   - `packages/app/src/components/ui/tree-row.tsx`：`h-[30px]` → `h-7.5`，`paddingInlineStart: depth * 16 + 8` → `` `${depth + 0.5}rem` ``。
   - `packages/app/src/components/file-tree/FileTreeNode.tsx` 与 `InlineNameInput.tsx`：原 `paddingLeft={depth * 16 + 8}` 与 `(depth + 1) * 16 + 8` 改为等值 `rem` + 逻辑属性 `paddingInlineStart`（`` `${depth + 0.5}rem` `` / `` `${depth + 1.5}rem` ``），保持重命名/新建输入框与加载提示和 `TreeRow` 缩进完全对齐且兼容 RTL。
4. **`AlertDialogContent`（`packages/app/src/components/ui/alert-dialog.tsx`）**：
   - `data-[size=default]:max-w-[min(20rem,calc(100%-2rem))] data-[size=sm]:max-w-[min(16rem,calc(100%-2rem))]`，避免 360px 屏贴边或窄屏溢出。

### 2.2 硬编码字号收敛至 Design Token

| 原值 | 替换为 | 16px（桌面） | 18px（移动端） | 涉及范围 |
|---|---|---:|---:|---|
| `text-[10px]` / `text-[0.625rem]` | `text-3xs`（`--sp-text-3xs`） | `10px` | `11.25px` | 全仓 23 处（`badge.tsx`、`button.tsx`、`context-menu.tsx`、`dropdown-menu.tsx`、`native-select.tsx`、`McpDialog`、`MemoryDialog`、`TriggerList`、`DefaultModelField`、`PromptTemplatesDialog`、`ProjectMarketDialog`、`MarketplaceDialog`、`EventLogRow`、`ProjectAvatar`、`ProjectSwitcher`、`skill-panel`；`MemoryDialog` 内 `<Badge>` 去掉冗余字号类） |
| `text-[11px]` | `text-2xs`（`--sp-text-2xs`） | `11px` | `12.375px` | 全仓 20 处（`GlobalErrorBoundary`、`agent-session-list`、`skill-panel`、`user-file-panel`、`ApprovalCard`、`AssistantBubble`、`CommandCard`、`chat/Header`、`ThoughtBlock`、`ToolCards`、`UserBubble`、`GlobalSearchDialog`、`StartSessionPopover`） |
| `text-[13px]` | `text-compact`（`--sp-text-compact`） | `13px` | `14.625px` | `markdown-components.tsx`（chat/document blockquote），并复用于 `[data-project-panel]` `--text-xs` 与 Sonner Toast |
| `text-[15px]` | `text-base`（Tailwind 标准档位，避免单处特例造 token） | `16px` | `18px` | `chat/Header.tsx`（Agent 标题） |

> 刻意保留为 `px` 的项（不改）：1px 边框、焦点环 `ring-[3px]`、滚动条 `--sp-scrollbar-size: 10px`、弹窗宽屏 `sm:max-w-[...px]`、代码块/Diff 的 `max-h-[400px]` / `max-h-[600px]` 上限、`Switch` Thumb `calc(100%-2px)`（对应 `1px` 双边边框）。

---

## 三、验证计划

### 3.1 单元测试（Vitest）
- `packages/app/src/features/chat/Composer.test.tsx`：补充测试，通过包装原始 `window.getComputedStyle`（保留真实 `el.style.height` 供 `toHaveStyle` 断言）仅覆写 `lineHeight: "22.5px"` / `paddingTop: "9px"` / `paddingBottom: "9px"`，验证紧凑态（`<560px`）初始高度为 `40.5px`、宽容器为 `63px`，以及 `padding: 0` 自定义主题与 jsdom 无样式默认回退（`36px` / `56px`）均正确。
- `packages/app/src/components/ui/tree-row.test.tsx`：验证 `TreeRow` 缩进使用 `rem`（`depth=0` → `0.5rem`，`depth=2` → `2.5rem`）。

### 3.2 真实浏览器 E2E 验证（Playwright）
- 在 `packages/browser/e2e/browser-runtime.spec.ts` 新增移动触屏缩放用例：
  - 通过 `browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })`（带 `try/finally` 关闭上下文）验证 `getComputedStyle(document.documentElement).fontSize === "18px"`；
  - 对照组：窄屏非触屏（`390×844`，`hasTouch: false, isMobile: false`）与宽屏触屏（`1024×768`，`hasTouch: true, isMobile: false`）均验证 `fontSize === "16px"`；
  - 在 390×844 移动触屏下验证创建项目后主界面无横向溢出（`document.documentElement.scrollWidth <= window.innerWidth`），并打开侧边抽屉验证 `[data-side-panel-drawer]` 的 `getBoundingClientRect()` 满足 `left >= 0 && right <= window.innerWidth`。
- 受影响的桌面 E2E：`packages/desktop/e2e/agent-list.spec.ts`、`packages/desktop/e2e/content-tabs.spec.ts`、`packages/desktop/e2e/settings.spec.ts`，验证桌面端零回归。

### 3.3 文档同步（doc-sync）
- `docs/official/architecture/theming.md`：在 token / 样式基线节简短补充移动端根字号缩放约定（`@media (max-width: 767px) and (pointer: coarse)` 下 `html { font-size: 112.5% }`）。
- 检查 `packages/presets/skills/spherse-create-ui-theme/SKILL.md` 与 `packages/presets/skills/spherse-create-agent-chat-theme/SKILL.md`（若修改则执行 `npm run build --workspace=packages/presets`）。
- `packages/app/README.md`「样式」节：补充新样式字号/行高优先使用 `rem`（避免硬编码 `px` 破坏移动端根字号缩放）的一句话约定。
