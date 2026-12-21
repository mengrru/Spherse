# UI 主题菜单覆盖、按钮统一、弹窗内边距、设置字号与高度上限修复

- 日期：2026-12-21
- 状态：已完成实现与审查

## 背景与已确认方案

针对 5 项 UI 与主题体验细节问题，完成全仓核查、用户确认与设计评审后，确定如下最终方案：

### 1. 自定义主题菜单覆盖与钩子补齐

- **根因**：
  1. 共享菜单基于 `@base-ui/react`（Portal 挂 `document.body`，正常继承 `:root` 的 `--sp-*` token）；但 `packages/presets/skills/spherse-create-ui-theme/SKILL.md` 遗漏了 `DropdownMenu` / `ContextMenu` / `Select` / `Combobox` 的 `data-slot` 与状态说明，导致按 skill 写自定义主题时菜单被直接跳过。
  2. `packages/app/src/components/ui/context-menu.tsx` 存在两处细节缺陷：`ContextMenuSubTrigger` 漏写 Base UI 的 `data-popup-open:` 高亮类与 `data-disabled:` 禁用类；`ContextMenuSubContent` 将 `className="shadow-lg"` 写在 `{...props}` 之前而未用 `cn()` 合并外部类名。
  3. 文本划词自定义 Portal 浮层 `TextSelectionToolbar` / `StartSessionPopover` 缺少语义主题钩子（`SelectionHighlightOverlay` 仅做选区底色叠加，非浮层 chrome，保持现状）。
- **方案**：
  1. 修复 `packages/app/src/components/ui/context-menu.tsx`：`ContextMenuSubTrigger` 补齐 `data-popup-open:bg-accent data-popup-open:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50`；`ContextMenuSubContent` 改用 `cn("shadow-lg", className)`。
  2. 为 `TextSelectionToolbar.tsx` 增加 `data-text-selection-toolbar`、为 `StartSessionPopover.tsx` 增加 `data-text-selection-popover`。
  3. 在 `packages/presets/skills/spherse-create-ui-theme/SKILL.md` 中精简补充：
     - 「菜单（DropdownMenu / ContextMenu）」节：主/子菜单容器（`dropdown-menu-content` / `dropdown-menu-sub-content` / `context-menu-content` / `context-menu-sub-content`）、子项/分组/分隔线/快捷键、`[data-open]` / `[data-highlighted]` / `[data-popup-open]` / `[data-checked]` / `[data-unchecked]` / `[data-disabled]` / `[data-variant="destructive"]`、Portal 独立作用域与 `ring-foreground/10` 描边提示。
     - 「下拉选择器（Select / Combobox / NativeSelect）」节：核心容器/项/触发器 `data-slot` 与 `[data-selected]` / `[data-highlighted]`，注明原生 `<select>` 弹层受浏览器限制。
     - 更新「提示与气泡」节末尾说明（移除与新增钩子冲突的旧排除句），简短列出 `data-text-selection-toolbar` / `data-text-selection-popover`。
  4. 同步 `docs/official/architecture/theming.md` 的「可主题化 DOM 入口」表（新增 `data-text-selection-toolbar` / `data-text-selection-popover`），并重新构建 `@spherse/presets` 触发 `sync-templates.mjs` 同步生成产物。

### 2. 设置 > 帮助「查看文档」按钮标准化

- **方案**：与下方「创建引导项目」按钮保持完全一致，将 `HelpPanel.tsx` 的手写样式 `<a>` 改为标准 `<Button type="button" variant="outline" className="mt-1" onClick={() => void bridge.openExternal(DOCS_URL)}>`；更新 `HelpPanel.test.tsx` 断言为 `button` 并验证点击调用 `bridge.openExternal(DOCS_URL)`。

### 3. `AgentDialog` 水平内边距对齐全仓标准

- **方案**：
  - `AgentDialog.tsx`：`DialogContent` 使用 `flex h-[80dvh] flex-col overflow-hidden sm:max-w-[600px]`。
  - `AgentDialogForm.tsx`：移除 `TabsList` 的 `mx-4` 与两处 `TabsContent` 的 `px-4`，在可滚动 `TabsContent` 上新增 `-mx-1 px-1 py-0.5` 防止聚焦环贴边裁剪，视觉边缘严格对齐 `DialogContent` 的 `p-4`（16px）。
  - `personalization` tab：`TabsContent` 补充 `overflow-y-auto`，移除 `FieldGroup` 与主题 `<Field>` 上的 `min-h-0`（保留 `flex-1`），并给主题 `<Textarea>` 增加 `field-sizing-fixed`，避免超矮屏下 flex 压缩与 `field-sizing-content` 冲突。

### 4. 设置选项标题字号收敛（统一 `text-xs` 体系）

- **方案**：
  1. `SectionTitle.tsx`：默认类名改为 `"text-xs font-medium leading-none"`（移除原默认 `mb-2`，避免与 10+ 处 `<Field>` 的 `gap-2` 或 `flex-col gap-4` 叠加成双倍间距）；`HelpPanel.tsx` 移除已冗余的 `className="mb-0"`；仅在无父级 `gap` 的 `settings/index.tsx`「模型供应商」处显式加 `mb-2`。
  2. `ThinkingLevelField.tsx`：移除内层 `FieldLabel` 的 `text-sm`，保留 `className="leading-none"` 与 `InfoTooltip` 垂直对齐。
  3. 5 处手写开关行标题（`settings/index.tsx` ×3、`MobileAccessPanel.tsx` ×1、`CustomProviderDialog.tsx` ×1）：由 `text-sm font-medium leading-none` 改为 `text-xs font-medium leading-none`。
  4. 防倒挂联动：将 `HelpPanel.tsx`、`AccountPanel.tsx`（loading / signedOutDesc / error）、`UpdateChecker.tsx`（版本号 / desktopVersion / error / downloading / releaseNotes 小标题）、`MobileAccessPanel.tsx`（`tunnelStatus` 值）、`settings/index.tsx`（空状态 / loading）的 `text-sm` 正文/状态统一收口为 `text-xs`；`ModelProviderItem.tsx` 与 `CloudProviderCard.tsx` 供应商名称收口为 `text-xs font-medium`（与全仓卡片标题一致）。

### 5. 弹窗高度上限与滚动布局加固

- **方案**：
  1. `packages/app/src/components/ui/dialog.tsx`：`DialogContent` 增加视口高度安全兜底 `max-h-[calc(100dvh-2rem)] overflow-y-auto`（与 `max-w-[calc(100%-2rem)]` 对称）。
  2. `GlobalSearchDialog.tsx`：显式改为 `top-[12%] flex max-h-[76dvh] translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-xl`，列表改为 `min-h-0 flex-1 overflow-y-auto`，避免与基座居中高度/滚动规则冲突。
  3. `CustomProviderDialog.tsx`：`DialogContent` 改为 `flex max-h-[85dvh] flex-col overflow-hidden sm:max-w-[480px]`；`DialogHeader` / `DialogFooter` 加 `shrink-0`；中间 `FieldGroup` 放进 `<div className="min-h-0 flex-1 overflow-y-auto -mx-1 px-1 py-0.5">`；两个 `Textarea` 增加 `max-h-36 overflow-y-auto`（models）与 `max-h-28 overflow-y-auto`（headers）。
  4. 同类 5 处弹窗同步加固：
     - `CreateSkillDialog.tsx`、`FloatingPanelsSettingsDialog`、`AiReadDenylistDialog.tsx`：`flex max-h-[85dvh] flex-col overflow-hidden` + header/footer `shrink-0` + 中间内容区 `min-h-0 flex-1 overflow-y-auto -mx-1 px-1 py-0.5`。
     - `ThemeSettingsDialog`：`flex h-[80dvh] flex-col overflow-hidden sm:max-w-[640px]` + header/footer `shrink-0` + 中间区 `flex min-h-0 min-w-0 flex-1 flex-col gap-4` + `Textarea` `min-h-0 flex-1 field-sizing-fixed overflow-auto font-mono text-xs`。
     - `SessionStatusDialog.tsx`（无 footer，保留默认 `sm:max-w-sm`）：`flex max-h-[85dvh] flex-col overflow-hidden` + header `shrink-0` + 主体包裹 `min-h-0 flex-1 overflow-y-auto`。
  5. 既有 5 处固定高度 `flex-col` 弹窗（`SettingsModal`、`McpDialog`、`MemoryDialog`、`TriggerDialog`、`TurnContextDialog`）：同步补充 `overflow-hidden` 避免继承基座双滚动条，header/footer/工具条补齐 `shrink-0`，`h-[80vh]`/`h-[85vh]` 统一为 `dvh`（`TurnContextDialog` 列表补 `min-h-0`）。

## 验证计划

1. 更新/补充组件单测覆盖 5 项修复与回归点。
2. 运行全量 `npm run verify`。
