---
name: spherse-create-agent-chat-theme
description: Use when creating or editing an agent-level Spherse chat window theme.css for custom chat backgrounds, headers, message bubbles, avatars, composer inputs, markdown blocks, or placeholder text.
---

# Agent Chat Theme

Agent chat themes live in the agent directory as `theme.css` (`.spherse/agents/{agent-slug}/theme.css`).

## 写法：原生 CSS Nesting

用**原生 CSS nesting** 编写，最外层包裹 `[data-chat-root] { ... }`，所有规则嵌套其中。Electron 渲染进程跑在现代 Chromium 上（Chrome 112+ 起原生支持 CSS nesting）。主题以 `<link rel="stylesheet">` 从空间 preview 路由载入（与空间级主题一致），**不做任何转换**。

```css
[data-chat-root] {
  /* 根级变量 */
  --sp-background: #0c0b12;

  /* 嵌套选择器——自动作用域到 chat 内 */
  [data-chat-header] { border-bottom: 1px solid #2a2932; }
  [data-chat-bubble] { border-radius: 12px; }
}
```

不要把根级变量 / 背景声明写在最外层之外。它们必须落在 `[data-chat-root] { ... }` 内，才能作用于聊天窗口。

## 层叠关系

聊天主题遵循三级层叠（低 → 高优先级）：

1. **App defaults**（`styles.css`）— 内置 `:root` / `--sp-*` 变量
2. **Space theme**（空间级 `.spherse/theme.css`，通过 `document.head` 的 `<link>` 注入）— 可覆盖 UI 变量，也可写 `[data-chat-root] { ... }` 块，作为**所有** chat 窗口的全局默认样式
3. **Agent theme**（本文件，chat 容器内后载入的 `<link>`）— 相同特异性下覆盖 space theme 的 chat 规则

优先级原理：agent theme 的 `<link>` 渲染在 chat 容器内，DOM 顺序上比 space theme 的 `<link>`（位于 `document.head`）更靠后。CSS 层叠规则下，相同特异性的规则后者胜出，因此 agent theme 自然覆盖 space theme 的 chat 规则。

> 想给所有 agent 设统一聊天默认样式，优先写进空间级 `.spherse/theme.css` 的 `[data-chat-root] { ... }` 块；单个 agent 覆盖默认值，写在本文件里。

## 选择器速查

| 目标 | 选择器 |
|------|--------|
| Chat 根级颜色变量 | 在 `[data-chat-root] { ... }` 内声明 `--sp-*` 变量 |
| Chat 根级渐变/图片背景 | 在 `[data-chat-root] { ... }` 内写 `background:` / `background-image:` |
| Header | `[data-chat-header]` |
| Header 快捷链接按钮 | `[data-chat-quick-links]`（按钮行）/ `[data-chat-quick-links] button`（单个按钮） |
| 移动端快捷链接滑出面板 | `[data-chat-quick-link-panel]` |
| 消息外层行 | `[data-chat-message][data-role="user"]` 或 `[data-role="assistant"]` |
| 消息气泡 | `[data-chat-bubble]` |
| 思考过程折叠块 | `[data-chat-thought]`（turn 级「思考过程」折叠块：无卡片工具调用收于块内折叠区，位于文本气泡之前） |
| 卡片组容器 | `[data-chat-cards]`（html/image/command 等卡片，按所属消息时序与气泡交错） |
| Trigger 对话轮折叠摘要条 | `[data-chat-turn-collapse]` |
| 助手头像 | `[data-chat-message][data-role="assistant"]::before` |
| Composer 外层 | `[data-chat-composer]`（窄容器 `<560px` 下为透明容器，勿直接设 background/border-top） |
| 输入框外框 | `[data-chat-composer-input]`（窄容器下为带阴影的圆角胶囊卡片，输入区背景/边框写这里） |
| 文本输入区文字 | `[data-chat-composer] textarea` |
| Placeholder | `[data-chat-composer] textarea::placeholder` |
| 代码块 | `[data-md-code]` |
| 行内代码 | `[data-md-code-inline]` |
| 引用块 | `[data-md-quote]` |

> **滚动条**：在 `[data-chat-root] { ... }` 内覆盖 `--sp-scrollbar-*` 变量（`--sp-scrollbar-thumb` / `--sp-scrollbar-thumb-hover` / `--sp-scrollbar-size` / `--sp-scrollbar-track`）即可只改变聊天窗口的滚动条外观；变量与默认值详见 `spherse-create-ui-theme` skill 的「滚动条」一节。agent theme 的 `<link>` 在 DOM 中比空间主题更靠后，相同特异性下自然覆盖空间级滚动条设置。

## 完整选择器参考

所有可用 `data-*` 钩子（嵌套在 `[data-chat-root] { ... }` 内使用）：

| 钩子 | 作用对象 |
|------|---------|
| `data-chat-root` | 聊天窗口根容器（最外层包裹，`position: relative; overflow: hidden; container: chat / inline-size`；`::before`/`::after` 默认 `position: absolute; pointer-events: none`） |
| `data-chat-header` | 顶部 header |
| `data-chat-quick-links` | Header 快捷链接按钮行 |
| `data-chat-quick-link-panel` | 移动端快捷链接滑出面板 |
| `data-chat-messages` | 消息列表滚动区（内部含 `max-w-4xl` 居中阅读列 wrapper，调消息间距请选 `[data-chat-messages] > div`） |
| `data-chat-message` + `data-role="user"`/`"assistant"` | 单条消息外层 |
| `data-chat-bubble` | 消息气泡（内容容器） |
| `data-chat-thought` | turn 级「思考过程」折叠块（无卡片工具调用） |
| `data-chat-cards` | 卡片组容器（按所属消息时序与气泡交错） |
| `data-chat-turn-collapse` | Trigger 对话轮折叠摘要条（按钮） |
| `data-chat-composer` | 输入区外层（宽容器 `≥560px` 贴底通栏，窄容器 `<560px` 透明容器） |
| `data-chat-composer-input` | 输入框外框（窄容器 `<560px` 为带阴影的圆角胶囊卡片，宽容器对齐 `max-w-4xl` 居中） |
| `data-chat-float-root` | 浮动窗根容器 |
| `data-chat-float-titlebar` | 浮动窗标题栏 |
| `data-chat-float-close` | 浮动窗关闭按钮 |
| `data-md-code` | 代码块（`<pre>`） |
| `data-md-code-inline` | 行内代码（`<code>`） |
| `data-md-quote` | 引用块（`<blockquote>`） |
| `data-md-img` | Markdown 图片（`<img>`） |

> 以上钩子均在聊天窗口 DOM 内，可嵌套在 `[data-chat-root] { ... }` 中定制。
>
> 其它可主题化区域（空间面板 `data-project-panel`、内容浏览器 `data-content-browser`、文档视图容器 `data-content-doc`）在聊天窗口 DOM 之外，**不受 agent theme 影响**，请在空间级 `.spherse/theme.css` 中定制，详见 `spherse-create-ui-theme` skill。

## 头像

助手头像用 `[data-chat-message][data-role="assistant"]::before` 实现（`content` 占位 + `background` 画图）。注意：消息外层行 `[data-chat-message]` 是 **flex 布局**（`flex items-start`），`::before` 作为第一个 flex item 默认停在气泡**左上角**。

尖角在左下角（如 `border-radius: 18px 18px 18px 4px`）时，给头像加 `align-self: flex-end` 与尖角对齐；在左上角则保持默认：

```css
[data-chat-message][data-role="assistant"]::before {
  /* ...尺寸、圆角、背景... */
  align-self: flex-end;
}
```

## 容器布局与 Composer（窄容器适配）

`[data-chat-root]` 建立了 CSS 命名容器 `chat`（`container-type: inline-size`，自带 `position: relative; overflow: hidden`，其 `::before`/`::after` 默认 `position: absolute; pointer-events: none`，可直接叠聊天区纹理/装饰而不会挤压 flex 布局）。聊天布局按**容器自身宽度 `560px`**（而非视口宽度）切换，浮动聊天窗、窄分栏与移动端均自动进入窄容器布局：

- **宽容器（`≥560px`）**：消息列与输入框内核按 `max-w-4xl`（`896px`）居中，`[data-chat-composer]` 是贴底通栏（背景 + 上边框），`[data-chat-composer-input]` 是其中的输入框外框，附件与发送按钮位于输入框下方一行。
- **窄容器（`<560px`）**：`[data-chat-composer]` 是**透明 padding 容器**（无背景、无边框、含安全区留白），`[data-chat-composer-input]` 变为带阴影的圆角胶囊卡片，附件与发送按钮与输入框同行，整体更扁。
- **消息操作栏与时间**：全宽度统一常驻于气泡 / 卡片下方（流式期间保留等高占位），避免流式结束时侧边操作区出现导致气泡宽度跳变。

因此定制输入区背景/边框/圆角时**写在 `[data-chat-composer-input]` 上**，宽/窄两种布局下都正确；对 `[data-chat-composer]` 设置 `background` / `border-top` 只适合宽容器通栏效果，确需时请包裹 `@container chat (min-width: 560px)`，避免在浮窗或窄分栏中把透明容器染成实心条。消息列表 `[data-chat-messages]` 保持通栏承载滚动条，内部有一层 `max-w-4xl` 居中阅读列 wrapper；若需调整消息间 `gap`，应作用于 `[data-chat-messages] > div`。

## 引用图片与字体

主题以 `<link>` 从空间 preview 路由载入，CSS 中相对 `url()` 的解析基址为 agent 目录 `.spherse/agents/{agent-slug}/`。因此本地图片、字体等资源可以用相对路径正常引用。

- **素材放在 agent 的 assets 目录**：推荐把图片/字体放进 `.spherse/agents/{agent-slug}/assets/`（该目录对你开放读写），theme.css 用相对路径引用：
  ```css
  [data-chat-root] {
    background-image: url(./assets/bg.png);
  }
  ```
  注意 agent 目录根下的其它未归类文件（如直接放 `bg.png` 在 agent 目录）你无法写入；SVG 等文本素材可直接 `write_file` 创建，PNG/JPG 等二进制文件你无法直接生成，需要用户手动放入。
- **引用空间内其它位置的文件**：用 `../` 逐级跳出 agent 目录（`../` 到 `.spherse/agents/`，`../../` 到 `.spherse/`，`../../../` 到空间根）：
  ```css
  [data-chat-root] {
    background-image: url(../../../assets/welcome.png);   /* 空间根 assets/ 下 */
  }
  ```
- **远程 URL**：`url(https://example.com/texture.png)` 照常工作，不受影响。
- **字体**：`@font-face` 中的 `src: url(...)` 同样按上述规则解析。

> 不要使用从空间根开始的绝对路径（如 `url(/assets/x.png)`）——它不会解析到空间文件。始终用相对路径（`./`、`../`）或完整远程 URL。

## 示例

```css
[data-chat-root] {
  --sp-background: #0c0b12;
  --sp-foreground: #e2ddd4;
  --sp-primary: #c9a04a;
  --sp-primary-foreground: #0c0b12;
  --sp-card: rgba(18, 17, 28, 0.88);
  --sp-card-foreground: #e2ddd4;
  --sp-border: rgba(201, 160, 74, 0.12);
  --sp-muted-foreground: #7a7a8a;
  --sp-input: rgba(93, 169, 179, 0.2);
  --sp-ring: rgba(201, 160, 74, 0.4);

  /* 聊天窗口根级背景（渐变/图片直接写在根块内） */
  background: radial-gradient(ellipse at 20% 50%, rgba(201, 160, 74, 0.04) 0%, transparent 50%), linear-gradient(180deg, #0c0b12 0%, #11101a 50%, #0e0d16 100%);

  [data-chat-header] {
    color: #e2ddd4;
    background: rgba(12, 11, 18, 0.92);
    border-color: rgba(201, 160, 74, 0.12);
  }

  [data-chat-message][data-role="assistant"] {
    position: relative;
  }

  [data-chat-message][data-role="assistant"]::before {
    content: '';
    display: block;
    width: 36px;
    height: 36px;
    margin-right: 8px;
    flex-shrink: 0;
    /* 气泡尖角在左下角（border-radius: 18px 18px 18px 4px），头像沉底对齐尖角 */
    align-self: flex-end;
    border-radius: 50%;
    background: radial-gradient(circle at 40% 35%, #e2c87a 0%, #c9a04a 40%, #8a6a2a 100%);
    box-shadow: 0 0 12px rgba(201, 160, 74, 0.3), inset 0 -2px 4px rgba(0, 0, 0, 0.3);
  }

  [data-chat-message][data-role="user"] [data-chat-bubble] {
    color: #0c0b12;
    background: linear-gradient(135deg, #c9a04a 0%, #b8893a 100%);
    border-radius: 18px 18px 4px 18px;
  }

  [data-chat-message][data-role="assistant"] [data-chat-bubble] {
    color: #e2ddd4;
    background: rgba(24, 23, 36, 0.9);
    border: 1px solid rgba(201, 160, 74, 0.08);
    border-radius: 18px 18px 18px 4px;
  }

  [data-chat-composer-input] {
    background: rgba(255, 255, 255, 0.03);
    border-color: rgba(201, 160, 74, 0.08);
  }

  [data-chat-composer] textarea {
    color: #e2ddd4;
  }

  [data-chat-composer] textarea::placeholder {
    color: #7a7a8a;
  }

  [data-md-code] {
    background: rgba(0, 0, 0, 0.3);
    border: 1px solid rgba(93, 169, 179, 0.15);
    border-radius: 8px;
  }

  [data-md-quote] {
    border-left: 3px solid rgba(201, 160, 74, 0.4);
    background: rgba(201, 160, 74, 0.04);
    border-radius: 0 8px 8px 0;
    padding: 8px 16px;
  }
}
```

## 暗色适配

在 `[data-chat-root] { ... }` 内嵌套 `@media (prefers-color-scheme: dark) { ... }`，dark mode 自动跟随 OS 切换，且作用域天然限定在 chat 内，不污染全局。若需在 Browser / Web 端同样跟随「设置 → 通用 → 外观」手动切换亮/暗色，配合 `:root[data-theme="dark"] [data-chat-root]` 与 `:root:not([data-theme="light"])` 覆写：

```css
[data-chat-root] {
  /* light 值 */
  --sp-background: #f5f5f5;
  --sp-foreground: #171717;

  /* dark mode — 跟随 OS 偏好（非手动亮色时生效） */
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) & {
      --sp-background: #1a1a2e;
      --sp-foreground: #e8e8e8;
      [data-chat-bubble] { border-color: #333; }
    }
  }

  /* 手动暗色覆写（Browser / Web 端与 OS 偏好不同时生效） */
  :root[data-theme="dark"] & {
    --sp-background: #1a1a2e;
    --sp-foreground: #e8e8e8;
    [data-chat-bubble] { border-color: #333; }
  }
}
```

> 一份 `theme.css` 可以同时定义 light + dark 调色板，无需为暗色单独建文件。

## 浮动窗口（Floating Chat）

同一份 `theme.css` 同时覆盖 inline 与 floating chat：`[data-chat-root]` 块作用于两者（floating 模式下 `data-chat-root` 嵌套在 `data-chat-float-root` 内）。若需单独定制浮动窗的 chrome，在文件**顶层**再加一个 `[data-chat-float-root] { ... }` 块（不要嵌套在 `[data-chat-root]` 内）。

| 选择器 | 说明 |
|--------|------|
| `[data-chat-float-root]` | 浮动窗口容器。定制 border、border-radius、box-shadow、background、backdrop-filter |
| `[data-chat-float-titlebar]` | 标题栏。定制 background、text color、padding |
| `[data-chat-float-close]` | 关闭按钮。定制图标颜色、hover 态 |

示例：

```css
[data-chat-float-root] {
  border-radius: 12px;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);
  backdrop-filter: blur(12px);
  background: rgba(30, 30, 40, 0.95);
  border: 1px solid rgba(255, 255, 255, 0.1);

  [data-chat-float-titlebar] {
    background: rgba(0, 0, 0, 0.3);
    color: #e0e0e0;
  }

  [data-chat-float-close]:hover {
    background: rgba(255, 255, 255, 0.15);
  }
}
```

## 常见错误

- 把根级变量 / 背景声明写到 `[data-chat-root] { ... }` 之外——它们不会作用于聊天窗口。所有规则都要嵌套在根块内。
- 用位置选择器（如 `> div`、`> div:first-child`）选气泡或输入框——这些会随 DOM 结构变化失效。改用命名钩子 `[data-chat-bubble]` / `[data-chat-composer-input]`。
- 在 agent theme 里改侧边栏变量。Agent theme 只影响聊天窗口，不影响空间侧边栏；侧边栏变量应写在空间级 `.spherse/theme.css`。
- 头像停留在气泡左上角、与左下角的尖角错位——消息行是 flex 布局，头像默认在行顶；尖角在左下时需给头像加 `align-self: flex-end`（见「头像」一节）。
- 重复定义同一 `::before` 头像规则。如非有意覆盖，每条规则只写一次。
