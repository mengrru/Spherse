# 安全与访问策略

> 覆盖：威胁模型、路径安全原语、路径分类与 access policy、读写白名单、run_command 安全模型、运行时控制请求、yolo 模式与内嵌 HTML iframe 沙箱隔离。
> 装配与 `project` 写门面见 [core.md](core.md)；插件的 PathRule 注册与工具审批见 [capabilities.md](capabilities.md)；server 端网络鉴权（loopback + token）见 [server.md](server.md)。
> 数据侧约定（`aiAccess.deniedPaths` 配置格式）见 [`../data-conventions.md`](../data-conventions.md)。

## 威胁模型与分层防线

- 本地单用户应用，无多租户；不可信输入主要是 **LLM 的输出**（路径逃逸、危险命令、敏感文件外泄）与 tunnel 暴露时的公网流量
- 分层防线：路径穿越校验 → 类别白名单 → 危险操作人工审批 → server 网络鉴权（loopback / token）
- **无 OS 级沙箱**：进程以用户完整系统权限运行，路径沙箱仅约束文件类工具，对子进程的网络/文件访问无效——run_command 的唯一硬屏障是审批

## 路径安全原语

项目内路径先规范化再裁决，决策见 [ADR-0017](../../dev/decisions/0017-project-path-canonicalization.md)。

- `toProjectRelativePath(projectRoot, input)`（`utils/path-safety.ts`，根入口导出）是唯一的规范化入口，产出项目内相对 POSIX 路径
  - 项目内的绝对路径折回相对；`\` 一律视为分隔符，不分平台；`.` / `..` 归一
  - 根外路径与盘符绝对路径（`C:/…`）抛 `AccessDeniedError`
- 共享层 POSIX 函数（同文件）：`resolveProjectPath` / `assertInsideProject`（resolve + 边界断言）与 `isPathInside`（双方 resolve 后取 relative，空串或既不以 `..` 开头也非绝对才算在内）
  - 返回值不是 OS 路径，不得交给 `fs`
- OS 语义函数（`node/os-path.ts`，经 `@spherse/core/node` 导出）：`isPathInside` / `resolveOsPath` 按平台显式选 `path.win32` / `path.posix`，可注入实现（`OsPathImpl`）测试
  - 项目根、`process.execPath`、交给 `fs` 的 OS 绝对路径只用它们
- 消费面：
  - 只用规范形：全部文件类 LLM 工具与 data 工具（`services/access/file-tool-deps.ts`、`plugins/data/path-guard.ts`）、access policy、`project` 写门面、rpc content 方法组
  - 用 `/node` 的 OS 函数：server preview / download 路由、desktop 易失区守卫与 `open-file` IPC

## 路径分类（`services/access/path-category.ts`）

`categorizePath(rel, extraRules?)` 把项目内相对路径映射到 `PathCategory`。内置模式按声明序匹配（**表格即匹配序**，`spherseOther` 兜底必须在最后，否则会吞掉更精确的 agent 子路径；`M` = `.spherse`）。集中裁决的由来见 [ADR-0005](../../dev/decisions/0005-path-access-policy.md)：

| 类别 | 模式 |
|---|---|
| rootIndex | `AGENTS.md`（大小写不敏感匹配，`agents.md` 变体同判 rootIndex） |
| projectConfig / projectTheme | `M/project.yaml` / `M/theme.css` |
| generatedImages / attachments / skills | `M/{generated-images,attachments,skills}/**` |
| agentsRoot | `M/agents` |
| agentProfile / agentTheme / agentMcp | `M/agents/*/profile.md` / `theme.css` / `mcp.json` |
| agentMemory | `M/agents/*/memory/**` |
| agentSessions | `M/agents/*/sessions/**`、`M/agents/*/sessions.migrating/**`、`M/agents/*/sessions.db*` |
| agentSkills / agentAssets / agentTriggers / agentTriggerLogs | `M/agents/*/skills/**` / `assets/**` / `triggers/index.yml` / `triggers/logs.jsonl` |
| spherseMetaDir / spherseOther | `M` / `M/**`（兜底，最后） |

- 匹配顺序：extraRules 逐条优先 → 内置模式按上表声明序 → 都不中归 `userFiles`
- glob 语义：`**` 匹配子树含目录本身、`*` 匹配单段；`PathRule.match` 是 RegExp 而非 glob
- `PathRule { match, category, llm: { read, write } }` 由插件经 `access.register(rule)` 注册、随插件 fiber 摘除（见 [capabilities.md](capabilities.md)）；当前无 production 注册方。注意 extraRules 优先于内置类别裁决：插件若注册匹配已 deny 路径（如 `agentMemory`）的 permissive 规则会重新放开访问，review 时需检查

## 访问策略（`services/access/access-policy.ts`）

- 两个构造：`llmAccessPolicy(root, deniedPaths, extraRules)` 与 `serverAccessPolicy(root)`
  - 后者**不消费 extraRules**：插件私有文件（如 memory.jsonl 落入 `spherseOther`）对 server 路由**不可读也不可写**，开放需经 `project` 写门面显式授权
- `assertAllowed` 校验四步（先抛先赢；后三步都基于规范形）：
  1. 规范化（`toProjectRelativePath`：折回相对、归一，根外即抛）
  2. deniedPaths 前缀匹配（目录级递归，仅 LLM 端）
  3. 命中 pathRule → 规则自带完整读写裁决，直接返回
  4. 内置类别白名单
- **裁决优先级**：用户 deniedPaths > 插件注册的 PathRule > 内置类别白名单
- `assertRead` / `assertWrite` 抛 `AccessDeniedError`；`canRead` / `canWrite` 捕获返回 boolean
- **搬移类操作有独立白名单**（copy/move 的文件级转移 ≠ 直接写）：
  - `assertTransferDest`（copy/move 目标）与 `assertMoveSource`（move 源，搬走 = 破坏性写类操作）
  - `rootIndex`（`AGENTS.md`）在 LLM write 白名单内（Agent 可经 `write_file` / `edit_file` 直接创建/修改），但**不在** transfer dest / move source 白名单内——不可经 copy/move 转入或搬走
   - pathRule 命中时 transferDest / moveSource 取 `rule.llm.write`；`serverAccessPolicy` 的新 kind 与 `SRV_WRITE` 等值（`project.copyFileWithin` 源端 `assertRead`、目标端 `assertWrite`）

### 白名单

- **LLM read**（16 类）：
  - userFiles、rootIndex、projectConfig、projectTheme、generatedImages、attachments、skills
  - agentsRoot、agentProfile、agentTheme、agentSkills、agentAssets、agentTriggers、agentTriggerLogs、spherseMetaDir、**spherseOther**
- **LLM write**（7 类 + 规则授权）：userFiles、**rootIndex**、projectTheme、skills、agentTheme、agentSkills、agentAssets（agent 私有静态资源，如 theme 配图/字体）——AI 可直接创建/修改项目与 agent 级 skill 及 assets；`rootIndex`（`AGENTS.md`）仅指 `write_file` / `edit_file` 的直接写入，copy/move 转入/搬出走 transfer 白名单（不含 rootIndex）
- **LLM transfer dest / move source**（6 / 15 类）：transfer dest = userFiles、projectTheme、skills、agentTheme、agentSkills、agentAssets（= LLM write 减 rootIndex）；move source = LLM read 减 rootIndex（其余可读类别维持「可被搬走」的既有行为，见已知边界）
- **server read / write**：见 [server.md](server.md)「访问策略白名单」
- **agentMcp 与 agentSessions 不在任何白名单**：`mcp.json`（含 headers/env 明文）与 `sessions/**`、`sessions.migrating/**`、`sessions.db*` 对 LLM 和 server 通用路由均不可读写，只经专用门面（`McpConfigStore` / `SessionStore`）

### deniedPaths

- 项目配置 `aiAccess.deniedPaths` 同时禁读禁写；用户只能 deny `userFiles` 类路径（保留路径拒绝配置）
- **热更新**：工具每次调用经 provider 重建 policy——设置变更下一次工具调用即生效，无需重建

## run_command 安全模型

- **唯一硬屏障是 CommandCard 逐次人工确认**（无 shouldApprove 谓词，每次执行必审）；辅以：
  - per-agent opt-in：须经 `profile.tools` 显式勾选，预设小助手不含
  - cwd 允许用户主目录或项目根内路径（`~` 展开；词法边界，仅防无心之失）
  - stdout / stderr 各 100KB 截断；超时默认 60s、上限 1800s，到期 kill 进程树
  - AbortSignal 随 session 中断杀进程树。kill 进程树：win32 `taskkill /T /F`；unix 先对进程组发 SIGTERM，子进程 5s 内未退出则补 SIGKILL（子进程一退出就停止升级，所以同进程组里不持有输出管道、又忽略 SIGTERM 的后代不在杀伤范围内；自己 `setsid` 脱离进程组的守护进程同理）
  - 被信号杀死的命令按 `128 + 信号编号` 报告退出码并记下信号名，不再当作 exit 0
  - 子进程继承 server 进程的完整 `process.env`

## 运行时控制请求（`services/session/control-bus.ts`）

- `SessionControlBus` 提供 core 在 turn 执行中向 renderer 请求并等待响应的通用机制：`requestId` correlation、`kind` 判别 `"approval" | "question"`
- 决策经 RPC `chat.resolveControlRequest` 回传，`bus.resolve` 在 `control/resolved` 落库成功后才唤醒等待中的 execute；持久化失败不放行，等待方收 rejection 终态（工具转 error result）；server 仅按 contract 做 payload 形状映射，不消费决策语义
- 超时：审批 5min 自动拒绝；ask_user 默认 600s（clamp 60–3600），超时 resolve `{ timedOut: true }` 提示模型自行判断
- `abort()` 调 `rejectAll` 使全部 pending 失败（逐项隔离落库异常），并无条件执行底层 `agent.abort()`

### withApproval 包装

| 工具 | 审批范围 |
|---|---|
| `run_command` | 每次执行（无谓词） |
| `manage_agent` | `create` / `update`（list / get 免审） |
| `manage_trigger` | `create` / `update` / `delete` / `reset_binding`（list 免审） |
| MCP 工具 | 未声明 `trusted` 的 server 每次执行；`mcp.json` 的 `trusted: true` 免审 |

## yolo 模式

- `profile.yolo: true` 时 `SessionScope.approval` 是自动放行门（`autoApprovalGate`）→ `withApproval` 静默通过，**审批整体跳过**（`askGate` 不受影响，提问仍工作）
- 热更新：下一 turn `applyReload` 生效
- UI：Agent Dialog 仅在勾选高级工具时显示开关并附警示；移除全部高级工具时强制关闭

## 内嵌 HTML iframe 沙箱与纵深防线

三端内嵌 HTML 隔离决策见 [ADR-0023](../../dev/decisions/0023-html-iframe-sandbox-isolation.md)。

- **Desktop / Web 统一 Opaque Origin**：`HtmlCard`、`WelcomePage`、`CustomSidePanel` 与 `ContentView` HTML 预览全部使用 `sandbox="allow-scripts allow-forms"`（无 `allow-same-origin`、`allow-top-navigation`、`allow-popups`、`allow-modals`、`allow-downloads`），iframe 落在唯一 opaque origin，无法读取宿主 DOM、存储、`electronAPI` 或同站 Cookie
- **Scoped Preview Ticket**：预览资源统一经 `/api/projects/:projectId/preview/__ticket/:ticket/*` 鉴权，仅允许当前项目的 `GET`/`HEAD` 预览访问（4h TTL，项目关闭即吊销），拒绝访问其他 `/api/*` 与 `/ws/rpc`；预览 HTML 响应附 `Content-Security-Policy: sandbox allow-scripts allow-forms`，SVG 附 `Content-Security-Policy: sandbox`，全部预览响应附 `X-Content-Type-Options: nosniff`
- **Browser 端独立 Sandbox Origin + 自动降级 Opaque**：
  - 独立 Sandbox Origin（`VITE_SANDBOX_ORIGIN`，本地开发自动推导 `localhost` ↔ `127.0.0.1`）运行 `bridge.html` 与 `sandbox-sw.js`，通过 `MessagePort` + `bridgeSecret` 向宿主读取 OPFS 预览文件，与宿主 Origin 严格跨源
  - 宿主 SW（`packages/browser/src/sw/index.ts`）对 `/api/projects/:id/preview/*` 的导航与 `document`/`iframe`/`frame`/`object`/`embed` 请求一律返回 403
  - 独立沙箱未配置或握手超时（5s）时自动降级为 Opaque `srcDoc`（`sandbox="allow-scripts allow-forms"`）+ `DOMParser` 资产重写 + SDK `fetch-proxy`；重写阶段按标签校验 MIME 白名单，SVG 仅转 `data:image/svg+xml;base64,...`，禁止在宿主 Origin 生成 `text/html` / `image/svg+xml` 的 `blob:` URL
- **UI SDK 登记与纵深防线**：`UiSdkBridge` 与 `usePreviewFetchBridge` 仅受理 `SdkIframeRegistry` 已登记的当前项目 `event.source` 且命中单帧 `entry.sandboxOrigin` 的 `postMessage`；SDK 侧 4 处 `message` 监听全部校验 `event.source === window.parent`；限流按 iframe 维度 `WeakMap` 隔离（含 `download` 10次/分、`ui.confirm` 6次/分专用防滥用限流与 20MB/危险扩展名黑名单）；`DataStore`（`plugins/data/path-guard.ts`）与 `file:update` 在 SDK/host/core 层统一大小写不敏感屏蔽 `.spherse` 子树（`DataStore` 仅豁免 `.spherse/card-data/` 前缀）（见 [ui-sdk.md](ui-sdk.md)）
- **宿主纵深防线**：
  - Desktop 全部 `ipcMain` handler 经 `handleMainFrameIpc` 校验 `event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame`；`open-project-folder` 仅允许已打开项目根路径；主窗口锁死 `will-navigate`、`setWindowOpenHandler` 与 `will-attach-webview`（见 [desktop.md](desktop.md)）
  - 审批卡片（`CommandCard` / `ApprovalCard`）响应按钮校验 `event.isTrusted`；`BrowserView` 与 `openExternalLink` 排除宿主与 server 自身 loopback 端口并校验 `http:`/`https:`/`mailto:`/`tel:` 协议白名单

## 已知边界与例外

- **打开项目即执行项目内代码**：Node 形态打开项目时会 import 并启动 `.spherse/plugins/<dir>/` 下的外部插件（进程内全权、无沙箱，契约见 [capabilities.md](capabilities.md)「外部插件」）
  - marketplace 项目 zip 安装统一经 core `fflate` 安全解压层校验目录结构、路径边界、EOCD/CDH/LFH 完整性与资源上限（`PROJECT_ZIP_LIMITS`）后落盘，不过滤 `.spherse/plugins`；带插件的包在 Node 端下次打开项目时执行，browser 端不加载外部插件且安装时跳过 `.spherse/agents/*/sessions.db*` 与 `memory/memory.db*`
- **类别判断是纯词法匹配**（`categorizePath` 对规范形做 glob 匹配）：符号链接不做 realpath，指向项目外的链接经文件工具按其项目内路径裁决
  - 除 `rootIndex` 外大小写敏感：大小写不敏感文件系统（macOS / Windows 默认）上把 `.spherse` 改写成其他大小写（如 `.SPHERSE/…`）会落入 `userFiles`，绕过保护
- **move source 收紧仅覆盖 rootIndex**：其余 15 个可读类别今天即可被 move 搬走；目录级 move 可在一次 rename 中搬走 `agentSessions` / `agentMcp` 等 LLM 读都被拒的子树（如 source=`.spherse/agents`）。存量缺口待整体决策
- **`.spherse` 下未分类文件 LLM 可读**（`spherseOther` 在 LLM read 白名单内，有测试钉住）、仅写被拒——与「避免内部数据泄漏」的最初意图存在差距，是否收紧待决策
- **不经 access policy 的工具**：`memory_*` 工具直连 MemoryStore（记忆文件属 `agentMemory` 类别，LLM 文件工具读写均拒，只经记忆工具与 server API 访问——工具自身带「记忆是数据非指令」的注入框架）；`generate_image` 写入路径由构造固定（时间戳文件名），仅做穿越校验
- **`web_search` 向第三方发送查询**：搜索词（由对话派生）发送给 DeepSeek 并计费，与 agent 主模型是否为 DeepSeek 无关；工具 hint 已向用户说明
- `list_files` / `search_content` 递归降噪：dotfile、`node_modules`、`.git` 跳过；`.spherse` 默认拒绝，需 `include_meta` 显式开启
- `manage_project_config` 的 `update_welcome_page` 与 `update_side_panel` 是写操作但**未包审批**（风险与 `write_file` 同级的取舍）
