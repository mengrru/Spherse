# 各端包体积优化方案设计

## 1. 背景与基线

基于 PR #217 全仓审计（`docs/dev/backlog.md`「拆分前端超大 JS 产物」）及 2026-12-11 在当前 `dev` 基线上的实测构建与 `electron-builder --dir` 打包数据，各端存在显著的包体冗余与首屏未分割问题（单位均采用 1024 进制 KiB / MiB，gzip level 9）：

| 端 | 关键产物 | 基线 Raw | 基线 Gzip | 核心问题 |
|---|---|---:|---:|---|
| **Browser** | `assets/index-*.js`（SharedWorker 主块） | 2,507.7 KiB | 452.2 KiB | 导入 `pi-ai/providers/all`（27 个未用 provider 636 KiB JSON）；顶层静态 import `@modelcontextprotocol/client`+`zod`（~452 KiB）；`cron-parser`+`luxon`（~215 KiB）；双 YAML 解析器（`yaml` + `gray-matter`/`js-yaml`）；静态打入 `PRESET_SKILL_SOURCES` |
| **Browser** | `assets/main-*.js`（主入口） | 1,702.5 KiB | 511.6 KiB | 无路由/弹窗代码分割；未配 `manualChunks`；静态导入 `project-export`（泄漏 `yaml`+`fflate` ~43 KiB）与 Desktop 专属 `qrcode`（~33 KiB） |
| **Browser** | `dist/` 合计（52 文件） | 5,653.4 KiB | 1,329.4 KiB | 含 ~15 个未启用 provider 的无用 lazy chunk；`sandbox/bridge.html` 与 `sandbox-sw.js` 未压缩 |
| **Web** | 首屏 JS 合计（`index` + `vendor-react` + `vendor-markdown`） | 1,787.7 KiB | 536.9 KiB | `qr-decode.ts` 静态导入 `jsqr`（~133 KiB）；无路由/弹窗懒加载（连接页也加载 chat/markdown/settings/`qrcode`） |
| **Desktop** | `renderer/assets/index-*.js` | 1,629.0 KiB | 485.5 KiB | 单体 JS，无路由/弹窗懒加载与 vendor 分块 |
| **Desktop** | `Spherse.app/.../app.asar`（13,179 文件） | 95.50 MiB | 17.18 MiB | **53.27 MiB（57.8%，7,078 文件）为非运行时冗余**：`*.map`（31.70 MiB）、`node_modules/**/*.ts`（13.91 MiB）、`*.d.ts`（7.33 MiB）、测试目录（3.49 MiB）、`@spherse/*` 非 `dist` 文件（3.51 MiB） |
| **Landing** | `assets/index-*.js` | 475.3 KiB | 151.0 KiB | 首页静态导入 `/docs` 专用的 `react-markdown` + `remark-gfm`（~140 KiB raw / ~45 KiB gz） |

## 2. 目标与范围

本期实施已确认的「选项 1（高 ROI 快赢 + 核心依赖治理）+ 告警模式包体预算检查」：

1. **Core / SharedWorker 依赖瘦身**（P0-2、P0-3、P1-1、P1-2、P1-3）
   - `pi-ai` 按需注册 17 个 `ENABLED_PROVIDERS`，移除 `providers/all`
   - `@modelcontextprotocol/client` 改为首次连接时动态 `import()`
   - 自研零依赖轻量 5/6 段 cron 解析器替换 `cron-parser`（消除 `luxon`）
   - 用 `yaml` + 轻量 frontmatter 工具替换 `gray-matter`（消除 `js-yaml`/`esprima` 及 Rollup `eval` 警告）
   - `@spherse/presets` 增加 `./skills` 子路径，`SkillStore` 异步按需加载 `PRESET_SKILL_SOURCES`
2. **前端代码分割与泄漏清理**（P0-4、P0-5、P0-6）
   - 切断 3 处明显依赖泄漏：`jsqr`（Web）、`project-export`（Browser）、`qrcode`（App）
   - `packages/app` 路由级与重型弹窗/面板 `React.lazy()` 代码分割
   - `packages/browser` 与 `packages/desktop` renderer 补齐 `manualChunks`；`browser` sandbox 产物开启 esbuild `minify`
   - `packages/landing` 路由级 `React.lazy()` 拆分（`/explore`、`/download`、`/docs`、`/docs/:docId`）
3. **Desktop `app.asar` 打包瘦身**（P0-1）
   - `packages/desktop/electron-builder.yml` 精确过滤非运行时文件
   - 为内部 workspace 包补齐 `package.json` `"files": ["dist"]`
4. **包体预算告警门禁**
   - 新增 `scripts/check-bundle-size.mjs` 与根 script `check:bundle`，并在 `.github/workflows/pr-build.yml` 中接入（超预算仅输出 warning，不阻塞退出码）

### 不做的事（显式边界）
- 不压缩/替换 `packages/landing/public/screenshots/*.png`（已确认本 PR 暂不做视觉素材改动）。
- 不改 `@spherse/i18n` 三语同步 API 为异步加载（P1-4 留后续）。
- 不取消 `electron-vite` main 的 `externalizeDepsPlugin()` 打包后端依赖（P2-1 风险较高，留后续）。
- 不改动 `@spherse/core` 对外导出契约（`packages/core/src/__tests__/exports.test.ts` 快照保持一致）。

---

## 3. 详细设计

### 3.1 `pi-ai` 按需注册 17 个已启用 Provider（P0-2）

- **现状**：`packages/core/src/services/models/catalog.ts` 导入 `@earendil-works/pi-ai/providers/all` 的 `builtinModels()`，触发全部 44 个 provider JSON（1,053 KiB）及所有关联 lazy API chunk 被打入 Browser 产物。
- **改动**：
  - 从 `@earendil-works/pi-ai/models` 导入 `createModels(options)`，显式导入并注册 `ENABLED_PROVIDERS` 对应的 17 个 provider 工厂：
    `openaiProvider`、`anthropicProvider`、`googleProvider`、`deepseekProvider`、`zaiProvider`、`zaiCodingCnProvider`、`minimaxProvider`、`minimaxCnProvider`、`xiaomiProvider`、`xiaomiTokenPlanCnProvider`、`qwenTokenPlanCnProvider`、`moonshotaiProvider`、`moonshotaiCnProvider`、`xaiProvider`、`openrouterProvider`、`kimiCodingProvider`、`opencodeGoProvider`（各自从 `@earendil-works/pi-ai/providers/<id>` 导入）。
  - 保持 `ENABLED_PROVIDERS`、`ENABLED_IMAGE_PROVIDERS`、`createZhipuImagesProvider()`、`createSeedreamImagesProvider()`、`withOpenaiImages()` 及 `authContext` 逻辑完全不变。
  - 在 `model-providers-catalog.test.ts` 保持所有 17 个 provider + 4 个图片 provider 断言全绿；更新 `model-providers.test.ts` 的 `vi.mock` 目标从 `@earendil-works/pi-ai/providers/all` 迁至 `@earendil-works/pi-ai/models`（不影响 `@earendil-works/pi-ai` 根入口的 `defaultProviderAuthContext`/`createProvider`/`envApiKeyAuth`）。
- **风险与验证**：后续若向 `ENABLED_PROVIDERS` 新增 provider，需同步在 `catalog.ts` 注册列表添加对应工厂；`model-providers-catalog.test.ts` 已有逐条断言 `for (const id of ENABLED_PROVIDERS) expect(catalog[id]).toBeDefined()`，可自动防漏。

### 3.2 MCP Client 懒加载（P0-3）

- **现状**：`packages/core/src/plugins/mcp/mcp-client.ts` 顶层静态导入 `{ Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"`，导致未配置任何 MCP server 时 SharedWorker 仍必须加载 ~452 KiB 的 MCP client + Zod v4。
- **改动**：
  - 改为 `import type { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"`；
  - 新增内部缓存加载器 `loadMcpClientModule`，将 `.catch((err) => { mcpModulePromise = undefined; throw err; })` 直接挂在缓存 Promise 上，仅在 `buildTransport` / `connectMcpServer` 建立连接时触发加载。
- **影响**：不改变任何对外导出、MCP 连接行为或错误语义；Browser SharedWorker 零 MCP 场景免下载 MCP + Zod chunk。

### 3.3 零依赖轻量 Cron 解析器替换 `cron-parser`（P1-1）

- **现状**：`packages/core/src/plugins/trigger/validation.ts` 与 `scheduler.ts` 仅使用 `CronExpressionParser.parse(cron, { currentDate })` 实现 `isValidCron(cron)` 和 `getNextCronDate(cron, now)`，无时区参数，却引入 `cron-parser` v5 + `luxon`（Browser Worker ~215 KiB min，Desktop `app.asar` 4.38 MiB raw / 1.73 MiB 过滤后）。
- **改动**：
  - 新增 `packages/core/src/plugins/trigger/cron.ts`（纯 TS、零依赖、browser-safe），实现标准 5 段（`min hour dom month dow`）与 6 段（`sec min hour dom month dow`）cron 解析与下次本地触发时间计算：
    - 支持常用预设别名：`@yearly`/`@annually`、`@monthly`、`@weekly`、`@daily`/`@midnight`、`@hourly`。
    - 支持语法：`*`、`?`（在 dom/dow 中等价 `*`）、单值、范围 `a-b`、步长 `*/n` 与 `a-b/n` 与 `a/n`（Vixie 语义：`a..max/n`）、逗号列表 `a,b,c`、月份名 `JAN–DEC`、星期名 `SUN–SAT`（大小写不敏感）、`0` 与 `7` 均表示周日（先展开范围如 `5-7`/`FRI-SUN` 再归一 `7 -> 0`）。
    - 严格数字正则 `/^\d+$/` 与范围校验（秒 0–59、分 0–59、时 0–23、日 1–31、月 1–12、周 0–7），非法 token / 越界 / 反向范围 / 步长 ≤ 0 一律拒绝。
    - DOM/DOW 匹配遵循标准 Vixie cron 语义：两者皆受限时取 OR，仅其一受限时取 AND。
    - `nextDate(now)` 用 `new Date(y, m - 1, d, h, min, sec, 0)` 构造候选并回验本地字段（跳过 DST 春跳空洞、避免 `setMonth` 月末溢出）、保证 `candidate.getTime() > now`（防 DST 秋回重复触发），设置 8 年上限（覆盖闰年 2 月 29 日），永不死循环。
  - 先编写完备单元测试 `packages/core/src/__tests__/plugins/trigger/cron.test.ts`（覆盖 5/6 段、别名、闰年 2/29、跨月/跨年、DOM+DOW 组合、`5-7`/`FRI-SUN`/`a/n`、DST 与非法表达式），再实现 `cron.ts`，从 `packages/core/package.json` 移除 `cron-parser`，并同步移除 `packages/core/vitest.config.ts` 的 `optimizeDeps.include` 中的 `"cron-parser"`。

### 3.4 统一 YAML Frontmatter 解析，移除 `gray-matter`（P1-2）

- **现状**：`packages/core` 已直接依赖 `yaml`（259 KiB），同时又依赖 `gray-matter`（引入 `js-yaml`、`esprima` 且触发 Rollup `Use of eval` 警告），仅在 7 个文件中用于解析与序列化 `---` YAML frontmatter。
- **改动**：
  - 新增 `packages/core/src/utils/frontmatter.ts`，基于 `yaml` 提供：
    - `parseFrontmatter(raw: string): { data: Record<string, unknown>; content: string }`：剥离 UTF-8 BOM，兼容 `\r\n` 与 `\n`；支持 `---` 后可选水平空白、0 行空 frontmatter（`---\n---\nbody`）及 EOF 无尾换行的结束符（`---\nname: a\n---`）；无 frontmatter 或空 frontmatter 返回 `{ data: {}, content }`；YAML 解析结果非普通对象（数组/原始值/null）返回 `{}`，YAML 语法错误抛出异常（保持 `skill-zip.ts` 错误处理语义）。
    - `stringifyFrontmatter(content: string, data: Record<string, unknown>): string`：先递归剥离 `undefined` 键再判空；若为空对象则直接返回补尾换行的 `content`；否则以 `YAML.stringify(cleaned, { lineWidth: 0 })`（禁止 80 列折行）输出 `---\n${yaml}---\n${content}`（非空内容保障尾换行，与 `gray-matter` 行为等价）。
  - 先编写 `packages/core/src/__tests__/utils/frontmatter.test.ts` 验证边界（BOM、CRLF、空 frontmatter、无 frontmatter、正文含 `---` 分隔线、中文/多行字符串、round-trip 幂等、非法 YAML 抛错），再迁移 7 处调用并从 `packages/core/package.json` 移除 `gray-matter`。
  - 注意：`packages/core/src/__tests__/plugins/tools/manage-agent.test.ts` 也直接引用了 `gray-matter`，一并迁至 `parseFrontmatter`；移除 `gray-matter` 后显式在 `packages/desktop/package.json` 的 `devDependencies` 补齐测试所用的 `js-yaml` 与 `@types/js-yaml`（修复原幽灵依赖，不进入生产打包）。

### 3.5 `@spherse/presets` 技能源懒加载（P1-3）

- **现状**：`packages/core/src/services/project/project-service.ts` 顶层静态导入 `PRESET_SKILL_SOURCES`（118.5 KiB raw / 41.2 KiB gz），使其在 SharedWorker 启动首屏即被打包。
- **改动**：
  - `packages/presets/package.json` 新增 `"sideEffects": false` 与 subpath export `"./skills": { "types": "./dist/generated/preset-skills.d.ts", "import": "./dist/generated/preset-skills.js" }`（保留根导出 `PRESET_SKILL_SOURCES` 兼容既有测试与外部引用）。
  - `packages/core/src/store/skill.ts` 的 `SkillStore` 构造参数 `builtinSources` 扩展支持 `readonly PresetSkillSource[] | (() => Promise<readonly PresetSkillSource[]>)`，内部缓存 in-flight `Promise<SkillDefinition[]>`（reject 时清空缓存以允许重试），首次调用 `list()` / `get()` 时按需加载。
  - `project-service.ts` 改为传 `() => import("@spherse/presets/skills").then((m) => m.PRESET_SKILL_SOURCES)`，去掉对 `PRESET_SKILL_SOURCES` 的顶层静态导入。

### 3.6 前端依赖泄漏清理与代码分割（P0-4、P0-5、P0-6）

1. **三处依赖泄漏（P0-4）**：
   - `packages/web/src/pages/connect/qr-decode.ts`：`jsQrFromImageData` 改为异步并内部按需缓存 `import("jsqr")`（reject 清缓存）；同步更新 `decodeImageFile` 与 `ScanPanel.tsx` 调用点（`await` 后校验 `cancelled`）；同时在 `MobileConnectPage.tsx` 对 `ScanPanel` 做 `React.lazy()`。
   - `packages/browser/src/host-bridge-browser.tsx`：`exportProjectZip` 回调内改为 `const { exportBrowserProjectZip } = await import("./project-export.js")`，消除 `browser:main` 中的 `yaml` 与 `fflate`。
   - `packages/app/src/features/settings/MobileAccessPanel.tsx`：将顶层 `import QRCode from "qrcode"` 改为 `QrImage` 的 `useEffect` 内动态 `const { default: QRCode } = await import("qrcode")` 并补 `cancelled` 卸载保护。
2. **`packages/app` 路由级、浮窗/分屏与弹窗级 `React.lazy()`（P0-5）**：
   - 路由级（`packages/app/src/router.tsx`）：`ProjectScope`、`OnboardingPage`、`WelcomePagePage`、`ChatPage`、`ContentBrowserPage`、`BrowserPage` 全部改为 `React.lazy()`，且 `ProjectScope` 与各子路由各自包裹独立 `<Suspense fallback={null}>`（确保子路由切换不卸载 `SidePanel`/`TabBar`，且 `MobileConnectPage`/`OnboardingPage` 首屏不拉取 `ProjectScope` 树）。
   - 切断阻止拆分的静态 barrel/容器链（Design Review C2）：
     - `ApprovalNoticeBridge.tsx` 直接从 `../floating-chat/use-floating-session-id` 导入 `useFloatingSessionId`（不再经 `../floating-chat` barrel 拉入 `Chat`）；
     - `ProjectRuntimeBridges.tsx` 直接从 `../features/agent-trigger/TriggerEventBridge` 导入 `TriggerEventBridge`（同步更新 `ProjectRuntimeBridges.test.tsx` mock 路径），避免拉入 `TriggerDialog`；
     - `FloatingChatManager.tsx` 懒加载 `FloatingChatContainer`、`FloatingContentBrowserManager.tsx` 懒加载 `FloatingContentBrowserContainer`、`BrowserManager.tsx` 懒加载 `FloatingBrowserContainer`、`SplitLayout.tsx` 懒加载 `SplitPaneView`（均在激活态下才挂载）。
   - 弹窗级（仅在打开态条件挂载，避免 `open={false}` 预拉取 chunk，包裹 `<Suspense fallback={null}>`）：
     - `App.tsx`：`SettingsModal`
     - `ProjectScope.tsx`：`GlobalSearchDialog`
     - `AgentSessionDialogs.tsx`：`AgentDialog`、`TriggerDialog`、`McpDialog`、`MemoryDialog`、`SessionStatusDialog`（同步更新 `AgentRow.capabilities.test.tsx` 改用 `await screen.findByTestId`）
     - `DebugMenu.tsx`：`LogPanel`、`TurnContextDialog`
     - `SkillPanel`：`CreateSkillDialog`（条件挂载）与 `MarketplaceDialog`（首次打开后 sticky mount 保留安装态）
     - `OnboardingPage.tsx` 与 `ProjectSwitcher.tsx`：`ProjectMarketDialog`（首次打开后 sticky mount，保留下载进行中关闭重开状态与防重入不变量），`ProjectSwitcher.tsx` 内同步懒加载 `WelcomePageSettingsDialog`、`ThemeSettingsDialog`、`SidePanelSettingsDialog`
3. **构建分块与压缩配置（P0-5）**：
   - `packages/browser/vite.config.ts`：
     - `worker.rollupOptions.output = { entryFileNames: "assets/worker-[hash].js" }` 明确区分 SharedWorker 入口块（避免与懒加载 `index-*.js` 命名冲突）；
     - `build.rollupOptions.output.manualChunks`（先归一化 `\` 为 `/`）拆分 `vendor-react`（含 `react`/`react-dom`/`scheduler`/`react-router`）、`vendor-ui`（`@base-ui/`/`@floating-ui/`）、`vendor-markdown`（`react-markdown`/`remark-*`/`rehype-*`/`unified`/`micromark`/`mdast-*`/`hast-*`）——验证 `dist/sw.js` 不引入任何 `vendor-*` chunk；
     - `compileBridgeHtml()` 与 `compileSandboxSwJs()` 的 `transformWithEsbuild` 开启 `minify: true`。
   - `packages/desktop/electron.vite.config.ts`：renderer 侧补充同样的 `manualChunks`（含 `scheduler` 与 Windows 路径归一化）。
   - `packages/web/vite.config.ts`：补齐 `scheduler`、`/hast-`、Windows 路径归一化，并视实测拆分 `vendor-ui`。
4. **`packages/landing` 路由懒加载（P0-6 JS 部分）**：
   - `packages/landing/src/App.tsx` 将 `CasesPage`、`DownloadPage`、`DocsPage`、`DocsArticlePage` 改为 `React.lazy()` + `<Suspense>`，彻底把 `react-markdown` + `remark-gfm`（~140 KiB raw / ~45 KiB gz）移出首页首屏。

### 3.7 Desktop `app.asar` 过滤与 workspace `"files"` 收口（P0-1）

- 为 `@spherse/core`、`@spherse/rpc`、`@spherse/server`、`@spherse/contracts`、`@spherse/i18n`、`@spherse/sdk`、`@spherse/presets` 的 `package.json` 统一配置 `"files": ["dist"]`（保持 npm 发布规范）；同时由于 `electron-builder` v26 复制 workspace `node_modules` 时不读取各子包 `package.json` 的 `"files"` 字段，必须在 `electron-builder.yml` 中显式排除 `@spherse/*` 下的非 `dist` / `package.json` 文件。
- `packages/desktop/electron-builder.yml` 的 `files` 明确追加非运行时排除规则：
  ```yaml
  files:
    - dist/**/*
    - package.json
    - "!**/*.map"
    - "!**/*.d.ts"
    - "!**/*.d.mts"
    - "!**/*.d.cts"
    - "!**/*.tsbuildinfo"
    - "!**/node_modules/@spherse/*/!(dist|node_modules|package.json)"
    - "!**/node_modules/@spherse/*/!(dist|node_modules)/**"
    - "!**/node_modules/**/{.vite,.vite-temp}/**"
    - "!**/node_modules/**/*.{ts,tsx,mts,cts}"
    - "!**/node_modules/**/{test,tests,__tests__,__mocks__,docs,example,examples}/**"
    - "!**/node_modules/**/*.{md,markdown}"
  ```
  - 已通过实测验证：`app.asar` 内仅有 10 个第三方包在 `src/` 下存放运行时 `.js`/`.json`（`bowser`/`debug`/`luxon`/`node-fetch`/`protobufjs` 等），因此**仅排除 `*.ts/*.tsx/*.mts/*.cts`**，绝不一刀切排除 `**/src/**`。
  - 需通过 `npm run pack -w @spherse/desktop` + `packages/desktop/e2e/packaged-smoke.spec.ts` 端到端验证打包后的 Electron 应用启动、Fastify 服务与前端渲染完全正常。

### 3.8 包体预算检查脚本（告警模式）

- 新增 `scripts/check-bundle-size.mjs`（零外部依赖，仅用 Node 内置 `fs`/`path`/`zlib`）：
  - 解析各端 `dist/index.html` 中的 `<script type="module">`、`<link rel="modulepreload">`、`<link rel="stylesheet">` 来准确统计真实首屏加载 JS/CSS，并按 `assets/worker-*.js` 精确定位 Browser SharedWorker 入口块，同时统计各端总 dist 体积（raw + gzip）。
  - 对照内嵌的预算表（设为优化后实测值 + 15% 缓冲），打印清晰 Markdown/ASCII 表格；
  - 任一项超标时打印 `::warning::`（GitHub Actions 注解格式）与终端高亮告警，但进程仍返回退出码 `0`（支持 `--strict` 参数供未来按需切硬门禁）。
- 根 `package.json` 增加 `"check:bundle": "node scripts/check-bundle-size.mjs"`；
- `.github/workflows/pr-build.yml` 在 `npm run verify` 之后追加 `npm run check:bundle` 步骤。

---

## 4. 验证计划

1. **单元测试**：
   - 先写后实现的纯逻辑测试：`packages/core/src/__tests__/plugins/trigger/cron.test.ts`、`packages/core/src/__tests__/utils/frontmatter.test.ts`。
   - 全仓 `npm run verify`（lint + build + typecheck + 全 workspace 单测 + check:i18n）。
2. **体积前后对比实测**：
   - 运行 `npm run build` + `npm run check:bundle` 记录 Browser / Web / Desktop renderer / Landing 优化前后 raw + gzip 对比表。
   - 运行 `npm run pack -w @spherse/desktop` 实测 `app.asar` 文件数与体积前后对比。
3. **受影响 E2E 验证**：
   - Desktop：`npm run test:smoke -w @spherse/desktop`（真实打包版 `packaged-smoke.spec.ts`，验证 `app.asar` 过滤与代码分割后桌面包完整可用）+ 关键路由/弹窗 E2E。
   - Browser：`npm run test:e2e -w @spherse/browser`（验证 SharedWorker 按需 provider / MCP 懒加载 / 路由与弹窗懒加载 / 沙箱压缩在真实浏览器下正常）。
