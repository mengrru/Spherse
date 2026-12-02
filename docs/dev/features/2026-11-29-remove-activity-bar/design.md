# 移除 Activity Bar：项目切换收进 ProjectPanel 底部下拉菜单

## 背景

当前左侧栏是「ActivityBar（52px 头像轨 + 底部按钮组）+ ProjectPanel（w-65 内容面板）」的双列结构。ActivityBar 承担：项目头像列表（点击切换、右键菜单）、pin/设置/调试/断开连接按钮、「添加项目」下拉（市场/本地）。52px 窄轨信息密度低（项目名不可见），双列结构让侧栏整体宽度多出一段，移动端抽屉里也是先头像轨再面板的两段布局。

用户决定：干掉 ActivityBar，项目列表（含新建项目）收进下拉菜单，与原 ActivityBar 上的其余按钮一起放到 ProjectPanel 底部。

## 目标形态

### ProjectPanel 底部工具条（新增 `ProjectPanelFooter`）

ProjectPanel（`data-project-panel`）从单列滚动区改为 flex 列：内容区（`CustomSidePanel` 包裹，flex-1 min-h-0）+ 底部工具条（shrink-0，`data-project-panel-footer`，border-t）。自定义侧边面板（iframe）激活时只替换内容区，工具条始终可见。

工具条布局：左端项目切换器（flex-1）+ 右端图标按钮组（DebugTools、WebDisconnectButton、pin 切换、设置齿轮）。

### 项目切换器（新增 `ProjectSwitcher`，共享组件）

触发按钮（`data-project-switcher`）：当前项目头像 + 项目名 + ChevronsUpDown，ghost 样式。下拉内容自上而下：

1. **项目列表**（`project-panel.projects` label）：按 `lastOpened` 降序，每项 = `ProjectAvatar`（保留 `data-project-avatar` / `data-active` 钩子，新增 `size="sm"` 规格）+ 项目名，当前项目带 CheckIcon；点击 navigate（`useProjectActions.handleSelectProject`）
2. **当前项目操作组**（仅 `activeProjectId` 非空时渲染，随 activeProjectId 变化）：
   - 显示自定义/默认侧边面板（沿用原右键菜单门控：path 为空禁用）
   - 设置子菜单（欢迎页/主题/侧边面板，`canEditProject` 门控）
   - 打开项目文件夹（`open-project-folder` feature 门控）
   - 关闭项目
3. **添加项目组**（`open-project` feature 门控，label `project-panel.addProject`）：市场（`project-marketplace` 门控）/ 本地（`handleAddProject`，browser 宿主弹 BrowserCreateProjectDialog）

行为取舍：原来右键非当前项目头像可「打开项目文件夹 / 关闭项目」，现在这组操作只作用于当前项目——切换后再操作。功能不丢失、路径多一步，换取菜单结构扁平（避免项目列表项上再嵌套 submenu 的两层菜单）。

### OnboardingPage 角落工具条

App.tsx 不再在非项目路由渲染裸 ActivityBar（web 宿主本就不渲染）。OnboardingPage 右上角加固定工具条：`projects.size > 0` 时渲染 ProjectSwitcher（对齐 `align="end"`），加设置齿轮与 DebugTools。零项目时切换器不渲染（新建入口已有大卡片）。由此保留：onboarding 下切换/关闭项目（E2E project-close 依赖）、零项目时的设置与调试入口。

### SidePanel

桌面与移动抽屉都只渲染 `<ProjectPanel />`；桌面端传 `pinToggle={{ pinned, onToggle: togglePin }}`，移动抽屉不传（原 ActivityBar 同款约定）。滑动收起逻辑不变（隐藏位移仍为 `-translate-x-full`，现在整块宽度只有 w-65）。

## 实现要点

- `features/activity-bar/` 整目录退役：`use-project-actions.ts`、`ProjectAvatar.tsx` 移入 `features/project-panel/`；`ActivityBar.structure.test.tsx` 由 `ProjectSwitcher.structure.test.tsx` + `ProjectPanelFooter.structure.test.tsx` 接替（自治读 store、feature 门控、不含滑动逻辑三类断言对齐保留）。
- `ProjectPanelFooter` 经可选 `pinToggle` prop 注入（SidePanel 传入），不在 feature 内部触碰 `useSidePanel`（延续 ProjectPanel structure 测试红线）。
- i18n：`activity-bar.*` 全量改名 `project-panel.*`（新增 `projects`、`addProject` 两个 label），三语言同步，`check:i18n` 键平齐校验通过。
- 主题钩子：`data-activity-bar` 删除；新增 `data-project-panel-footer` / `data-project-switcher`；`data-project-avatar`（+ `data-active`）保留（移入下拉菜单项内）。

## 测试与 E2E 影响

- 单测：SidePanel.test（去 activity-bar mock，断言 project-panel）；OnboardingPage.test 新增「有项目时渲染切换器」；两个新 structure 测试。
- E2E（desktop/e2e）：
  - `project-close.spec.ts`：`closeProjectViaActivityBar`（右键头像）→ `closeProjectViaProjectSwitcher`（点 `[data-project-switcher]` → 菜单「关闭项目」）；「头像计数 0」断言改为「onboarding 角落切换器消失」（`[data-project-switcher]` 计 0）。
  - `unsafe-location-guard.spec.ts`：`[data-project-avatar]` 计数前先点开 `[data-project-switcher]`（onboarding 角落或项目内 footer）。
  - `project-marketplace.spec.ts`：原经 ActivityBar「添加项目 → 市场」改为直接点 onboarding 市场卡片；头像计数改为开切换器后计数。

## 文档同步

project-structure.md（目录树、side-panel 描述）、architecture/theming.md（DOM 钩子表）、glossary.md（side panel 词条）、architecture/frontend.md（web 断开连接入口描述）、backlog.md（删 D7 过时条目、更新移动端项目列表待办）、presets theme skill SKILL.md（钩子表与 Activity Bar 头像节）。
