# ADR-0020：三端术语统一为 `Surface`、退役 `HostCapabilities` 并收口为四维 Feature Gate

- 状态：accepted（演进自 ADR-0006）
- 日期：2026-12-06
- 影响：`packages/app`（`HostBridge`、`feature-registry`、`use-feature`、`use-viewport`、`use-pointer`、`media-query-store`、UI SDK 及各 feature 消费点）、`packages/desktop`、`packages/web`、`packages/browser`

## 背景

ADR-0006 引入 `HostBridge` + `HostCapabilities` 支撑 desktop/web 两壳复用；随着 browser 本地版作为第三壳落地以及桌面窄窗、平板触屏等形态出现，原有体系暴露三类结构问题：
1. 功能开关分散在 `feature-registry`、`HostCapabilities`、9 处手写 `bridge.kind === ...` 以及 `useIsMobile` / `useIsCoarsePointer` 之间，同一类功能缺乏单一真相源；
2. 空间与输入能力（浮窗、分窗、划词、Tab 拖拽）被错误耦合到宿主类型而非视口/指针维度；
3. `HostKind` 用 `"electron"` 指代 `packages/desktop`，与包名和文档术语割裂；且 `browser` 壳有 7 项缺失后端支撑的功能（技能/提示词市场、文件上传/下载、关闭项目、`run_command`、`stdio` MCP）裸露在 UI 中。

## 决策

- **统一术语为 `Surface`**：`HostKind ("electron" | "web" | "browser")` 改名为 `Surface ("desktop" | "web" | "browser")`，`HostBridge.kind` 改名为 `surface`，与 `packages/{desktop,web,browser}` 一一对齐。
- **退役 `HostCapabilities`，收口为四维声明式 Feature Gate**：`HostBridge` 仅保留宿主通道与同功能实现策略（新增 `ProjectHostApi.openMode`、`HostBridge.startup`）；全部 29 项功能开关集中于 `FEATURE_RULES`，按 `surface × viewport × pointer × runtimeCapabilities?` 四维求值（`runtimeCapabilities` 预留给后续接入 `connection.capabilities`）。`useFeature` 静态按 `rule.viewport`/`rule.pointer` 按需向 `useSyncExternalStore` 订阅，避免纯 surface 特征在缩放时重渲染。
- **统一响应式与输入原语**：基于单例 `media-query-store` 收敛为 `useViewport()`（`"wide" | "narrow"`，768px 断点）与 `usePointer()`（`"fine" | "coarse"`），取代 `useIsMobile` 与 `useIsCoarsePointer`；浮窗与分窗解耦为 `ALL_SURFACES` + `viewport: "wide"`，划词与 Tab 拖拽解耦为 `pointer: "fine"`。
- **架构结构守卫**：`feature-gate.structure.test.ts` 强制零死 Feature Flag，并禁止白名单（6 个门控基建文件）外的业务代码直接访问或解构 `surface`。

## 后果

- 正：三端 × 宽窄屏 × 指针的开关矩阵收口至单一真相源；`browser` 壳缺失后端的功能全部干净隐藏并入 backlog 逐项推进；宽屏 `web` 解锁浮窗/分窗，窄屏 `desktop` 自动降级不丢视图。
- 负：三壳与 `packages/app` 间 `HostBridge` 契约变化需同步升级；与可选子 API 对应的 feature 在消费点需保持 `useFeature(...) && Boolean(bridge.xxx)` 双守。

## 原始记录

- `docs/dev/infra/2026-12-06-feature-gate-and-surface-infra/`（design + plan）
