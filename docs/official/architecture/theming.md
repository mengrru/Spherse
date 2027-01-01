# 主题与样式

> 覆盖：`--sp-*` token 体系架构、三级主题层叠与注入链、可主题化 DOM 入口、模板与 skill 同步契约。
> 日常样式编码规则（Tailwind 用法、语义 token、RTL、portal 约束）见 `packages/app/README.md`「样式」，本文不重复。
> 变更 DOM 入口 / 聊天布局 / token 时须同步 presets 下模板与两个 theme skill（见「同步契约」节）。

## token 体系

- 所有 design token 统一 `--sp-*` 命名空间，定义在 `styles.css` 的 `:root`（附 `color-scheme: light`）；全仓不挂 `.dark` class
- 暗色模式用 `@media (prefers-color-scheme: dark)` 与 `[data-theme="dark"]` 同名覆盖（附 `color-scheme: dark`）；借 `:where()` 保持 `(0, 1, 0)` 特异性以兼容用户 `.spherse/theme.css`
- 全端（Desktop / Browser / Web）「外观」存 `GeneralPrefs.theme`：Desktop 同步 `nativeTheme.themeSource`，renderer 待 `prefsLoaded` 后同步 `html[data-theme]`、`colorScheme` 与 `theme-color`
- Browser / Web 在各自 `index.html` `<head>` 内联同步防 FOUC 脚本，首帧读 `localStorage` 应用显式 `light` / `dark`（`system` 时由 CSS 媒体查询原生跟随 OS）
- 组件 Tailwind 类名（`bg-background` 等）保持不变：Tailwind v4 `@theme inline` 桥接层（`--color-background: var(--sp-background)`）解析到源变量
- token 分组：背景/容器、主色/交互、弱化、边框/输入/ring、状态（destructive / success / warning / diff-added）、sidebar 族、字号、圆角与滚动条——清单见 `styles.css` 与 `spherse-create-ui-theme` skill
- 新增业务 token 的注册方式：`:root` 加 `--sp-{name}` + `@theme inline` 加 `--color-{name}` 映射
- 暗色适配契约：业务组件不写 `dark:` 修饰符（shadcn 源码保留的 `dark:` 因无 `.dark` class 而惰性）
- **字号与移动端缩放 token**：`:root` 声明 `--sp-font-size-root`（默认 `100%`，窄屏触控 `112.5%`）与 `--sp-text-{3xs,2xs,compact}`，映射为 `text-3xs/2xs/compact`（`lib/utils.ts` 扩展 `twMerge`）

## 三级主题层叠

| 级 | 文件 | 注入方式 | 作用域 |
|---|---|---|---|
| ① App defaults | `styles.css` `:root` | 构建内联 | 全局 |
| ② Project theme | `.spherse/theme.css` | `<link>` 挂 `document.head` | 全局 UI 变量 + chat 默认样式双角色 |
| ③ Agent theme | `.spherse/agents/{slug}/theme.css` | `<link>` 渲染在 chat 容器内 | 当前 agent 的聊天窗口 |

- 优先级实现是纯 DOM 顺序：相同特异性下后载入者胜出——agent theme 的 `<link>` 在 body 内，自然覆盖 project theme 的 chat 规则
- 两级用户主题（②③）均从 preview 路由以 `<link>` 载入：相对 `url()` 引用的图片/字体按 theme.css 自身 URL 解析（project → `.spherse/`，agent → agent 目录），项目内资源可直接引用

## project theme 注入链

- `useCustomTheme`（挂 ProjectScope）：`<link id="custom-theme-link">` 挂 head，`?t=<ms>-<seq>` 破缓存；`requiresPreviewTicket` 为真时等待 `usePreviewTicketStatus(projectId)` 就绪并嵌 `__ticket/<ticket>/`
- fs-watch 严格匹配 `.spherse/theme.css`、重连或同项目 ticket 刷新 → 同项目双 `<link>` 原子热替换（保留已加载旧链标 `data-custom-theme-stale`，新链 `onload` 后按竞态序号清理旧链、`onerror` 双清，杜绝 FOUC）；切项目或卸载时立即清理全部主题链
- `ThemeQueryBridge` 独立负责把 `.spherse/theme.css` 事件失效为设置 dialog 的 query 缓存（与 `<link>` 无关）
- `data-app-root` 与 `data-chat-root`（自带 `position: relative; overflow: hidden; container: chat / inline-size`）的 `::before`/`::after` 预设为绝对定位且 `pointer-events: none`，供主题叠装饰不挤布局

## agent theme 注入链

- `useAgentTheme`：订阅 `useAgentThemeStore` 中 `(projectId, slug)` 单调版本号，经 `getPreviewUrl('.spherse/agents/{slug}/theme.css', revision)` 构造稳定 href（受 `usePreviewTicketStatus` 门控），同周期切会话复用缓存防 FOUC
- 失效与刷新：`ThemeQueryBridge` 监听 `fs-watch` 精准匹配 `.spherse/agents/<slug>/theme.css`（250ms 防抖）及重连递增版本；`updateProjectAgent`/`deleteProjectAgent` 同步递增；关项目经 `closeProjectCascade` 清理并抬升重开下界
- **原生 CSS nesting 约定**：全部规则嵌套于顶层 `[data-chat-root] { ... }`（变量与 background 也写在块内），浏览器原生处理嵌套与 `@media`；暗色适配在块内嵌 `@media (prefers-color-scheme: dark)`（兼容手动切换外观时辅以 `:root[data-theme="dark"] &`）
- 单独定制浮动窗 chrome：文件顶层再加独立 `[data-chat-float-root] { ... }` 块（floating 的 chat-root 嵌套在 float-root 内，两个块都命中）

## 可主题化 DOM 入口

| 钩子 | 定义位置 | 用途 |
|---|---|---|
| `data-app-root` | `App.tsx` / GlobalErrorBoundary | 整窗根，全局装饰锚点 |
| `data-chat-root` | `features/chat/index.tsx` | 聊天窗口根（agent theme 作用域，`@container/chat` 560px 容器查询根与 `::before`/`::after` 定位锚点） |
| `data-chat-header` / `-messages` / `-message[data-role]` / `-bubble` | Header / MessageList / UserBubble·AssistantBubble | 聊天结构四层（`-messages` 为通栏滚动容器，内层含 `max-w-4xl` 居中阅读列 wrapper） |
| `data-chat-thought` | ThoughtBlock | turn 级「思考过程」折叠块（无卡片工具调用，位于文本气泡之前） |
| `data-chat-cards` | ToolCards | 卡片组容器（按所属消息时序与文本气泡交错的 html/image/image_search/command/approval/question 卡） |
| `data-chat-quick-links` / `data-chat-quick-link-panel` | Header / QuickLinkPanel | header 快捷链接按钮行与移动端滑出面板 |
| `data-chat-turn-collapse` | TriggerTurnGroup | trigger 对话轮折叠摘要条（按钮） |
| `data-chat-composer` / `-composer-input` | Composer | 输入区外层与外框 |
| `data-chat-float-root` / `-titlebar` / `-close` | FloatingFrame（动态 `data-{prefix}-float-*`） | 浮窗 chrome，前缀 chat / browser / content 三实例 |
| `data-md-code` / `data-md-code-inline` / `data-md-quote` / `data-md-img` | CodeBlock / MarkdownContent | Markdown 元素（chat 与 document 视图共用，作用域由主题作者用父选择器表达） |
| `data-content-doc` | ContentView | 文档视图容器 |
| `data-project-panel` / `data-content-browser` / `data-content-browser-float-close` | project-panel / content-browser | 两大面板区域及窄屏 HTML 无标签栏时的悬浮关闭按钮 |
| `data-project-panel-footer` | ProjectPanelFooter | 项目面板底部工具条（切换器 + 图标按钮组） |
| `data-project-switcher` | ProjectSwitcher | 项目切换下拉触发按钮（面板 footer 与 onboarding 右上角） |
| `data-tab-bar` / `data-tab-scroll` / `data-tab`（值为 kind，+ `data-active`） / `data-tab-drop-indicator` | TabBar / TabShell | 内容区左栏顶部标签栏、横向滚动标签列表（首页标签固定在滚动区外）、单标签与拖拽插入指示条 |
| `data-split-layout` / `data-split-main` / `data-split-divider`（拖动中 + `data-dragging`） / `data-split-pane` | SplitLayout | 内容区横向容器、左栏（恒在）、分隔条与右侧分窗（右栏内容区根仍为 `data-content-browser`） |
| `data-toast-root` | `components/ui/sonner.tsx` | 全局 toast 视口锚点 |
| `data-text-selection-toolbar` / `data-text-selection-popover` | `features/text-selection-session/` | 文档划词后的快捷工具条与发起会话浮层（Portal 到 `document.body`） |
| `data-project-avatar`（+ `data-active`） | ProjectAvatar | 项目切换下拉菜单项内项目头像（菜单经 `data-project-switcher` 触发，位于 `data-project-panel-footer`） |

部分钩子有 structure 测试守卫（Header / ProjectPanel / sonner / CodeBlock 等）。

## 主题设置 UI

- **项目主题**：`ProjectSwitcher` 下拉菜单 → 项目设置 → 主题（`ThemeSettingsDialog`）；经 RPC `settings.getTheme` / `settings.updateTheme` 读写 `.spherse/theme.css`（缺失回空串），fs-watch 双路生效
- **agent 主题**：Agent Dialog 个性化 tab；create / update 携 `themeContent`（仅显式提供才写文件）

## toast 主题化（特例）

sonner 在运行时注入**无层（unlayered）CSS**，按 Cascade Layers 规则永远赢过 `@layer` 内的 Tailwind 工具类：

- 修复形态：`styles.css` 用无层高特异性规则把 `--normal-bg/text/border` 指向 `--sp-*`，并将 `[data-sonner-toast][data-styled='true']` 及其 `[data-icon]`/`[data-button]` 的 `px` 尺寸改为等值 `rem` 以随移动端缩放
- 用户 theme 仍可经 `[data-toast-root]` 前缀 + sonner 原生后代选择器覆盖（覆盖上述尺寸属性时带上 `[data-styled='true']` 以匹配特异性）

## 同步契约

变更 DOM 入口、聊天布局或新增可主题化选择器 / token 时，必须同步：

1. `packages/presets/templates/agent-theme-template.css`（经 sync 脚本生成常量）
2. `packages/presets/skills/spherse-create-agent-chat-theme/SKILL.md`（agent 级选择器手册）
3. `packages/presets/skills/spherse-create-ui-theme/SKILL.md`（项目级变量与区域选择器手册）

## 已知事项

- 两条 theme href 构造路径不统一：project theme 手写 URL + `?t=`，agent theme 走 `getPreviewUrl` + `?v=`——语义等价（preview 路由 + 时间戳破缓存），实现各自维护
- `@custom-variant dark`（`styles.css` 定义的 `.dark` class 变体）是死配置：全仓库无人挂 `.dark` class，暗色依赖 `data-theme` 手动覆写与 `prefers-color-scheme` 跟随系统
- Browser / Web 端无法由 JS 改写浏览器原生 `prefers-color-scheme`：若用户自定义 `.spherse/theme.css` 或 Agent `theme.css` 仅写了 `@media (prefers-color-scheme: dark)` 而未补充 `[data-theme]` 覆写，则在「手动外观 ≠ OS 外观」时该媒体查询仍跟随 OS
- `AGENT_THEME_TEMPLATE` 常量经 sync 脚本生成并导出，但当前无运行时消费方——模板仅作为参考物料存在
