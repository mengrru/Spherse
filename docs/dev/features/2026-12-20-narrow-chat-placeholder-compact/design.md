# 窄屏 Chat Input Placeholder 精简优化

## 背景与目标

聊天输入框（`Composer`）当前的 placeholder 包含括号内的换行快捷键提示（如「输入消息... (Shift+Enter 换行)」）。在窄屏、窄聊天容器（如 420px 悬浮聊天窗）或触屏键盘下，一方面输入框宽度有限容易截断 placeholder，另一方面触屏环境下 `Enter` 本身直接换行、`Shift+Enter` 提示并不适用。

本次优化在窄屏、窄容器或触屏下切换为不含括号换行提示的精简版 placeholder，宽屏非触屏桌面场景保持原完整提示。

## 现状核查

1. **全仓 Chat Input Placeholder 盘点**：
   - 全仓仅 `packages/app/src/features/chat/Composer.tsx` 的 `chat.composerPlaceholder` 包含换行快捷键括号提示，默认 / streaming / loading 态共用此 key。
   - 现有三语译文：
     - `zh-CN` (`packages/i18n/src/locales/zh-CN.ts`): `"输入消息... (Shift+Enter 换行)"`
     - `zh-TW` (`packages/i18n/src/locales/zh-TW.ts`): `"輸入訊息... (Shift+Enter 換行)"`
     - `en` (`packages/i18n/src/locales/en.ts`): `"Type a message... (Shift+Enter for new line)"`
   - 其他输入框（`chat.questionInputPlaceholder`、`text-selection.supplementPlaceholder`、`agent-dialog.refsPlaceholder`）均无换行提示，无需改动。
2. **既有响应式原语**：
   - `Composer.tsx` 已接入三个响应式状态，无需新增 hook 或依赖：
     - 容器宽度：`isCompact = containerWidth > 0 && containerWidth < CHAT_NARROW_BREAKPOINT`（`560px`，与 `@container/chat` 单行胶囊布局一致，覆盖手机端与 420px 桌面浮窗）；
     - 视口宽度：`viewport = useViewport()`（`narrow` 为 `< 768px`）；
     - 触屏指针：`isTouchKeyboard = usePointer() === "coarse"`（触屏下 `Enter` 插入换行而非发送）。
3. **既有 E2E 影响评估**：
   - `packages/desktop/e2e/text-selection-session.spec.ts` 与 `packages/desktop/e2e/ui-sdk.spec.ts` 在桌面宽屏主聊天页断言 `getByPlaceholder("输入消息... (Shift+Enter 换行)")`。桌面宽屏非触屏场景维持完整文案，不受影响。

## 详细设计

### 1. `@spherse/i18n` 三语精简文案

不采用正则截断，新增独立 key `chat.composerPlaceholderCompact`，严格保留原主干与标点风格：

| Locale | Key | Value |
|---|---|---|
| `zh-CN` | `chat.composerPlaceholderCompact` | `"输入消息..."` |
| `zh-TW` | `chat.composerPlaceholderCompact` | `"輸入訊息..."` |
| `en` | `chat.composerPlaceholderCompact` | `"Type a message..."` |

在基准文件 `packages/i18n/src/locales/zh-CN.ts` 为该 key 添加位置/状态注释，并同步细化既有 `chat.composerPlaceholder` 注释，明确两者互补分工（宽屏非触屏桌面 vs 窄屏/窄容器/触屏）。

### 2. `Composer.tsx` 判定与切换

在 `packages/app/src/features/chat/Composer.tsx` 中计算：

```ts
const isCompactPlaceholder = isCompact || viewport === "narrow" || isTouchKeyboard;
```

`<Textarea>` 的 `placeholder` 改为：

```tsx
placeholder={t(isCompactPlaceholder ? "chat.composerPlaceholderCompact" : "chat.composerPlaceholder")}
```

边界行为：
- 宽容器（`>= 560px`）+ 宽视口（`>= 768px`）+ 细指针（`fine`）：展示 `chat.composerPlaceholder`（完整文案含换行提示）。
- 窄容器（`< 560px`，如桌面 420px 浮窗或手机主聊天区）：`isCompact === true`，展示 `chat.composerPlaceholderCompact`。
- 窄视口（`< 768px`，含 `560px–767px` 区间容器 ≥ 560px 场景）：`viewport === "narrow"`，展示 `chat.composerPlaceholderCompact`。
- 触屏设备（`pointer: coarse`，含宽屏平板横屏）：`isTouchKeyboard === true`，展示 `chat.composerPlaceholderCompact`。
- `useElementWidth` 在 `useLayoutEffect` 中同步读取 `getBoundingClientRect().width` 并在浏览器绘制前重渲染，因此正常可见挂载的 420px 桌面浮窗不会出现首帧闪烁；在 `useLayoutEffect` 执行前的初次 render 或容器真实宽度为 `0px`（尚未布局）时，`isCompact` 为 `false`，此时 `viewport` 与 `isTouchKeyboard` 仍经 `useSyncExternalStore` 同步生效（宽屏桌面默认完整文案，窄视口或触屏直接显示精简文案）。

### 非目标

- 不修改聊天 DOM 结构、CSS token、主题 hook 或其他非聊天输入框 placeholder。
- 不修改现有 `Enter` / `Shift+Enter` 键盘发送/换行行为。

## 测试与验证计划

1. **组件单元测试（`packages/app/src/features/chat/Composer.test.tsx`）**：
   - 统一使用 `src/test/match-media.ts` 的 `stubMatchMedia`（`setViewport` / `setPointer`），并在独立 `describe` 块的 `afterEach`（或 `try/finally`）中调用 `restore()`，避免全局 `window.matchMedia` 状态跨用例泄漏。
   - 宽容器 + 宽视口 + 细指针默认展示完整 placeholder（含 `(Shift+Enter 换行)`）。
   - 窄容器（`559px` 精简 vs `560px` 完整，宽视口细指针）精确按 `560px` 断点动态切换。
   - 窄视口（`viewport === "narrow"`，即使容器宽 `>= 560px`）展示精简 placeholder，切回宽视口后恢复完整 placeholder。
   - 触屏指针（`pointer: coarse`，即使宽容器 + 宽视口）展示精简 placeholder，切回 `fine` 后恢复完整 placeholder。
   - `containerWidth === 0` 兜底：宽视口细指针展示完整文案，窄视口或粗指针直接展示精简文案。
   - 抽验英文 locale（`en`）：确认窄态展示 `"Type a message..."`、宽态展示 `"Type a message... (Shift+Enter for new line)"`。
2. **全量验证**：
   - 运行 `npm run verify`（覆盖 `lint`、`check:deps`、`check:docs`、`check:hygiene`、`test:scripts`、全包 `build`/`typecheck`/`test` 及 `check:i18n`）。
