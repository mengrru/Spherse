# 安全与访问策略

> 覆盖：威胁模型、路径安全原语、路径分类与 access policy、读写白名单、run_command 安全模型、运行时控制请求、yolo 模式与内嵌 HTML iframe 沙箱隔离。
> 装配与 `project` 写门面见 [core.md](core.md)；插件的 PathRule 注册与工具审批见 [capabilities.md](capabilities.md)；server 端网络鉴权见 [server.md](server.md)。
> 数据侧约定（`aiAccess.deniedPaths` 配置格式）见 [`../data-conventions.md`](../data-conventions.md)。

## 威胁模型与分层防线

- 本地单用户应用，无多租户；不可信输入主要是 **LLM 输出**（路径逃逸、危险命令、敏感文件外泄）与 tunnel 暴露时的公网流量
- 分层防线：路径穿越校验 → 类别白名单 → 危险操作人工审批 → server 网络鉴权（loopback / token）
- **无 OS 级沙箱**：进程以用户完整系统权限运行，路径沙箱仅约束文件类工具，对子进程无效——`run_command` 的唯一硬屏障是审批

## 路径安全原语

项目内路径先规范化再裁决，决策见 [ADR-0017](../../dev/decisions/0017-project-path-canonicalization.md)。

- `toProjectRelativePath(projectRoot, input)`（`utils/path-safety.ts`，根入口导出）是唯一规范化入口，产出项目内相对 POSIX 路径
  - 项目内绝对路径折回相对；`\` 一律视为分隔符；`.` / `..` 归一；根外与盘符绝对路径抛 `AccessDeniedError`
- 共享层 POSIX 函数（同文件）：`resolveProjectPath` / `assertInsideProject` 与 `isPathInside`；返回值不是 OS 路径，不得交给 `fs`
- OS 语义函数（`node/os-path.ts`，`@spherse/core/node`）：`isPathInside` / `resolveOsPath` 显式选 `path.win32` / `path.posix`（支持注入 `OsPathImpl` 测试）；项目根、`process.execPath` 与 `fs` 绝对路径只用它们
- 消费面：
  - 只用规范形：文件类 LLM 工具与 data 工具（`services/access/file-tool-deps.ts`、`plugins/data/path-guard.ts`）、access policy、`project` 写门面、rpc content 方法组
  - 用 `/node` OS 函数：server preview / download 路由、desktop 易失区守卫与 `open-file` IPC

## 路径分类（`services/access/path-category.ts`）

`categorizePath(rel, extraRules?)` 把项目内相对路径映射到 `PathCategory`（表格即声明匹配序，`spherseOther` 兜底须在最后；`M` = `.spherse`）。由来见 [ADR-0005](../../dev/decisions/0005-path-access-policy.md)：

| 类别 | 模式 |
|---|---|
| rootIndex | `AGENTS.md`（与全部内置模式一致，大小写及 Windows 尾点/空格/ADS 无关） |
| projectConfig / projectTheme | `M/project.yaml` / `M/theme.css` |
| generatedImages / attachments / skills | `M/{generated-images,attachments,skills}/**` |
| agentsRoot | `M/agents` |
| agentProfile / agentTheme / agentMcp | `M/agents/*/profile.md` / `theme.css` / `mcp.json` |
| agentMemory | `M/agents/*/memory/**` |
| agentSessions | `M/agents/*/sessions/**`、`M/agents/*/sessions.migrating/**`、`M/agents/*/sessions.db*` |
| agentSkills / agentAssets / agentTriggers / agentTriggerLogs | `M/agents/*/skills/**` / `assets/**` / `triggers/index.yml` / `triggers/logs.jsonl` |
| toolOutputs | `M/tmp`、`M/tmp/tool-outputs/**`（超限工具输出落盘，仅 LLM 只读） |
| spherseMetaDir / spherseOther | `M` / `M/**`（兜底，最后） |

- 匹配顺序：`extraRules` 逐条优先 → 内置模式按上表声明序 → 未命中归 `userFiles`；全部内置模式与 `PathRule.match` 均在 `normalizePolicyPath` 归一路径（大小写不敏感，剥离每段 Windows NTFS 尾点/空格与 `:stream` 后缀；仅用于裁决，不改 `FsPort` 原始规范形）上匹配
- glob 语义：`**` 匹配子树含目录本身、`*` 匹配单段；`PathRule.match` 是 `RegExp`（裁决时自动附加 `i` 并剥离有状态 `g`/`y` 标志）
- `PathRule { match, category, llm: { read, write } }` 由插件经 `access.register(rule)` 注册并随 fiber 摘除（当前无生产注册方）
  - `extraRules` 优先于内置类别：review 时须警惕匹配已 deny 路径（如 `agentMemory`）的 permissive 规则

## 访问策略（`services/access/access-policy.ts`）

- 两个构造：`llmAccessPolicy(root, deniedPaths, extraRules)` 与 `serverAccessPolicy(root)`
  - 后者不消费 `extraRules`：插件私有文件对 server 路由不可读写，开放须经 `project` 写门面显式授权
- `assertAllowed` 五步校验（先抛先赢；后四步基于规范形）：
  1. 规范化（`toProjectRelativePath`）
  2. 项目根写/搬移拦截：`canonical === ""` 且非只读（`write`/`transferDest`/`moveSource`）直接拒绝，防止删除或搬移整个项目根
  3. `deniedPaths` 前缀匹配（目录级递归，大小写及 NTFS 尾点/ADS 无关，仅 LLM 端；`moveSource` 额外拦截任何 `deniedPaths` 祖先目录）
  4. 命中 `PathRule` 直接返回其读写裁决
  5. 内置类别白名单
- **裁决优先级**：项目根非只读禁止 > 用户 `deniedPaths` > 插件 `PathRule` > 内置类别白名单；`assertRead` / `assertWrite` 抛 `AccessDeniedError`，`canRead` / `canWrite` 返回 boolean
- **搬移操作独立白名单**：`assertTransferDest`（copy/move 目标）与 `assertMoveSource`（move 源）独立于直接写；`move_file` 搬移目录时在有序双键互斥锁内递归校验全部子孙条目的 `assertMoveSource` 与 `assertTransferDest`
  - `rootIndex`（`AGENTS.md`）允许 LLM `write_file`/`edit_file` 直接写入，但不允许经 copy/move 转入或搬走
  - `PathRule` 命中时 transferDest / moveSource 取 `rule.llm.write`；`serverAccessPolicy` 下二者等值于 `SRV_WRITE`

### 白名单与 deniedPaths

- **LLM read**（17 类）：`userFiles` / `rootIndex` / `projectConfig` / `projectTheme` / `generatedImages` / `attachments` / `skills` / `agentsRoot`
  - 以及 `agentProfile` / `agentTheme` / `agentSkills` / `agentAssets` / `agentTriggers` / `agentTriggerLogs` / `toolOutputs` / `spherseMetaDir` / `spherseOther`
- **LLM write**（7 类 + 规则授权）：`userFiles`、`rootIndex`（仅直接写入）、`projectTheme`、`skills`、`agentTheme`、`agentSkills`、`agentAssets`
- **LLM transfer dest / move source**（6 / 6 类）：二者对齐写类集合（LLM write 减 `rootIndex`），禁止搬移任何非可写 `.spherse` 元数据或容器目录（`spherseMetaDir`/`agentsRoot`/`spherseOther`/`projectConfig`/`agentProfile` 等）
- **server read / write**：见 [server.md](server.md)「访问策略白名单」
- **`agentMcp` 与 `agentSessions` 不在任何白名单**：`mcp.json` 与 `sessions/**` / `sessions.migrating/**` / `sessions.db*` 对通用读写均拒，只经专用 store 访问
- `aiAccess.deniedPaths` 同时禁读禁写，只允许配置 `userFiles` 路径；工具每次调用经 provider 重建 policy 实现热更新

## run_command 与运行时控制请求

- **`run_command` 硬屏障是 CommandCard 逐次人工确认**（无 `shouldApprove` 谓词），辅以：
  - per-agent opt-in（须经 `profile.tools` 勾选，预设小助手不含）；`cwd` 限用户主目录或项目根内（词法边界）
  - stdout / stderr 各 100KB Head+Tail 截断（30% 首 + 70% 尾）；超时默认 60s、上限 1800s，子进程继承 server 完整 `process.env`
  - 超时或 `AbortSignal` 杀进程树：win32 `taskkill /T /F`；unix 对进程组发 SIGTERM，5s 后仍存则补 SIGKILL（忽略 SIGTERM 或 `setsid` 脱离进程组的后代不在此列）
  - 被信号终止的命令按 `128 + 信号编号` 报告退出码并记录信号名
- **运行时控制请求**（`services/session/control-bus.ts`）：`SessionControlBus` 支撑 turn 期间向 renderer 请求审批/问答（`requestId` 关联，`kind: "approval" | "question"`）
  - 决策经 RPC `chat.resolveControlRequest` 回传，`bus.resolve` 在 `control/resolved` 落盘后唤醒等待方（落盘失败则 rejection 终态）；server 只按 contract 映射形状
  - 超时：审批 5min 自动拒绝；`ask_user` 默认 600s（clamp 60–3600），超时返回 `{ timedOut: true }`；`abort()` 调 `rejectAll` 并无条件 `agent.abort()`

### withApproval 包装与 yolo 模式

| 工具 | 审批范围 |
|---|---|
| `run_command` | 每次执行（无谓词） |
| `manage_agent` | `create` / `update`（list / get 免审） |
| `manage_trigger` | `create` / `update` / `delete` / `reset_binding`（list 免审） |
| MCP 工具 | 未声明 `trusted` 的 server 每次执行；`mcp.json` 中 `trusted: true` 免审 |

- `profile.yolo: true` 时 `SessionScope.approval` 换为 `autoApprovalGate` 跳过审批（`askGate` 不受影响）；下一 turn `applyReload` 生效；Agent Dialog 仅在勾选高级工具时暴露开关

## 内嵌 HTML iframe 沙箱与纵深防线

三端内嵌 HTML 隔离决策见 [ADR-0023](../../dev/decisions/0023-html-iframe-sandbox-isolation.md)。

- **Desktop / Web 统一 Opaque Origin**：`HtmlCard`、`WelcomePage`、`CustomSidePanel`、`FloatingPanels` 与 `ContentView` HTML 预览全部采用 `sandbox="allow-scripts allow-forms"`
  - 无 `allow-same-origin` / `allow-top-navigation` / `allow-popups` / `allow-modals` / `allow-downloads`，无法触达宿主 DOM、存储、`electronAPI` 或同站 Cookie
- **Scoped Preview Ticket**：预览资源经 `/api/projects/:projectId/preview/__ticket/:ticket/*` 鉴权（仅当前项目 `GET`/`HEAD`，4h TTL，关项目吊销），拒绝访问其他 `/api/*` 与 `/ws/rpc`
  - 响应头：全部附 `X-Content-Type-Options: nosniff`；HTML 附 `Content-Security-Policy: sandbox allow-scripts allow-forms`；SVG 附 `Content-Security-Policy: sandbox`
- **Browser 端独立 Sandbox Origin + 自动降级 Opaque**：
  - 独立 Sandbox Origin（`VITE_SANDBOX_ORIGIN`，本地开发自动推导 `localhost` ↔ `127.0.0.1`）运行 `bridge.html` 与 `sandbox-sw.js`，经 `MessagePort` + `bridgeSecret` 读 OPFS 预览文件
  - 宿主 SW（`packages/browser/src/sw/index.ts`）对 `/api/projects/:id/preview/*` 的导航与 `document`/`iframe`/`frame`/`object`/`embed` 请求一律回 403
  - 独立沙箱未配置或握手超时（5s）自动降级 Opaque `srcDoc` + `DOMParser` 资产重写 + SDK `fetch-proxy`；SVG 仅转 `data:image/svg+xml;base64,...`，禁在宿主 Origin 生成 `text/html`/`image/svg+xml` 的 `blob:` URL
- **UI SDK 登记与限流防线**（详表见 [ui-sdk.md](ui-sdk.md)）：
  - `UiSdkBridge` 单点路由（`use-sdk-message-router.ts`）仅受理 `iframe-registry.ts` 已登记当前项目且命中单帧 `entry.sandboxOrigin` 的 `postMessage`；SDK 侧 4 处监听均校验 `event.source === window.parent`
  - 限流结合 iframe 维 `WeakMap` 与全局上限：`download` 10 次/分（全局 30/分、50MB 与危险扩展名黑名单）、`ui.confirm` 5 次/分 + 3s 取消冷却
  - `DataStore`（`plugins/data/path-guard.ts`）与 UI SDK 大小写及 NTFS 变体无关屏蔽 `.spherse`（core 仅豁免精确小写 `.spherse/data/cards/`，host 全部拒绝）
  - `DataStore` 全链路用 `Object.hasOwn` 杜绝原型链查找，禁止 `__proto__`/`constructor`/`prototype` 键（含 `rawSet` 嵌套载荷）
- **宿主纵深防线**：
  - Desktop `ipcMain` 经 `handleMainFrameIpc` 校验主帧；`open-project-folder` 限已打开项目根；`download-file` 清洗建议文件名（去路径/控制符/BiDi）；主窗口锁导航与弹窗（见 [desktop.md](desktop.md)）
  - 不可信附件隔离：`/preview/`（server 与 browser OPFS）及 `render_card(file_path)` 均对 `.spherse/attachments/`（大小写不敏感）仅放行光栅图片（`png`/`jpg`/`jpeg`/`webp`），拒绝对上传 HTML/SVG/JS 注入 UI SDK 或预览执行
  - 审批卡片按钮校验 `event.isTrusted`；`BrowserView` 与 `openExternalLink` 排除宿主/server loopback 端口并校验 `http:`/`https:`/`mailto:`/`tel:` 白名单

## 已知边界与例外

- **打开项目即执行项目内代码**：Node 形态打开项目时加载 `.spherse/plugins/<dir>/` 外部插件（无沙箱，见 [capabilities.md](capabilities.md)）
  - 市场项目 zip 安装经 core `fflate` 校验路径边界、结构完整性与 `PROJECT_ZIP_LIMITS` 后落盘，不过滤 `.spherse/plugins`；browser 端不加载外部插件且跳过 `sessions.db*` / `memory.db*`
- **纯词法类别匹配**：`categorizePath` 不做符号链接 `realpath`（所有内置模式、`PathRule` 与 `deniedPaths` 均已大小写与 Windows 尾点/ADS 无关）
- **部分免走通配策略的工具**：`memory_*` 工具直连 `MemoryStore`（`agentMemory` 对文件工具读写均拒）；`generate_image` 对 `reference_images` 执行 `policy.assertRead`，仅固定输出路径（`.spherse/generated-images/`）跳过 `assertWrite`
- **`deepseek-tools` 外发边界**：`web_search`/`image_search`/`fetch_url`/`ocr_document` 将查询、公开 URL（禁 localhost/私网/凭据）及经 `assertRead` + 扩展名/魔数校验的本地图片（≤32 MiB）/文档（≤100 MiB）发往 DeepSeek 并计费，与主模型无关；工具 hint 已告知用户
- `list_files` / `search_content` 默认跳过 dotfile、`node_modules`、`.git` 与 `.spherse`（`.spherse` 须 `include_meta` 开启）
- `manage_project_config` 的 `update_name`、`update_welcome_page`、`update_side_panel` 与 `add/update/remove_floating_panel` 豁免审批（风险与 `write_file` 同级）
