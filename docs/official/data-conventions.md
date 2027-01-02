# 数据约定

> 覆盖：项目内数据文件的路径布局、格式与存储不变量——`.spherse/` 树、`project.yaml`、agent / trigger / skill 定义、分 Chunk JSONL 会话与记忆数据；以及应用级数据分区。
> 运行机制（事件投影、compaction、MCP、触发器调度）见 `architecture/` 对应域文件；预置模板见 `packages/presets/README.md`；访问控制见 `architecture/security.md`。

## 应用级数据

settings 按分区持久化（见 [ADR-0015](../dev/decisions/0015-settings-partitioned-persistence.md)）：

| 数据 | 位置 | 格式与不变量 |
|---|---|---|
| 模型配置 | server 侧 `model-settings.json`（desktop 由 `CreateServerOptions.modelSettingsPath` 注入，缺省纯内存）；browser 侧 OPFS `${storageScope()}spherse-model-settings.json` | `{ text, image, customProviders }`（core `ModelSettings`）；含明文 API key，永不经 API 回传（`settings.getModels` 只回 `configured` 布尔并合并云供应商 `spherse` 运行态）；`providers.spherse` 不落盘且 `customProviders` 禁 `"spherse"`；desktop/server 走 tmp+rename 原子写，browser 经 `opfs-json.ts` 委托 `@spherse/storage/opfs` 单队列 `OpfsFsPort`；desktop `reset-app-data` 一并删除 |
| desktop host prefs | electron-store `settings.json` 顶层 `hostPrefs` | `{ locale, tabsEnabled, theme, debugToolsEnabled, closeToTray }`，经 general（`locale`+`tabsEnabled`+`theme`）与 desktop（`debugToolsEnabled`+`closeToTray`）两条 IPC 读写 |
| mobileAccess | 同文件顶层 `mobileAccess` | `{ enabled, mode?, publicDomain? }`（token 存于顶层 `serverToken`） |
| serverToken / openProjects / lastActiveProject | 同文件顶层 key | host 侧数据；`serverToken` 为 server 鉴权唯一凭据 |
| web / browser 通用偏好与项目索引 | web：`localStorage` `spherse:prefs`（`web-dev.spherse.app` / `web.spherse.app` 独立 Origin 隔离）；browser：OPFS `${storageScope()}spherse-registry.json` 与 `localStorage` `spherse:prefs${scope}` / `spherse:last-active-project${scope}` | 通用偏好 `{ locale, tabsEnabled, theme }`（`theme` 缺省 `"system"`，web 旧 key `spherse:settings` 首读迁移删除）；browser 项目索引持久化于 OPFS（含 `projects` 与延迟清理队列 `pendingDeletes?`） |
| browser 云同步本地基线 | OPFS `${storageScope()}spherse-sync/{dirName}.{a,b}.json` | A/B 双槽交替落盘（单调递增 `generation`，读时取较高合法槽防撕裂），不落入 `.spherse/`；删除本地项目时随目录清理 |
| legacy `settings` key | — | 旧版本顶层 `settings` 由 `migrate-legacy-settings.ts` 幂等拆分后删除 |

## 项目目录布局

项目是独立文件夹：`.spherse/`（系统数据）+ 用户自定义内容目录。

```text
project-root/
├── .agents/skills/                # 可选：兼容的 project-level skill 发现目录
│   └── <skill-name>/SKILL.md
├── .spherse/
│   ├── project.yaml
│   ├── theme.css                  # 可选：用户自定义全局主题时才存在
│   ├── agents/
│   │   └── {agent-slug}/
│   │       ├── profile.md
│   │       ├── theme.css          # 可选：agent 聊天窗口主题
│   │       ├── mcp.json           # 可选：MCP 连接器配置
│   │       ├── sessions/          # 惰性：首次创建会话时创建，每会话一目录
│   │       │   └── {session-id}/
│   │       │       ├── meta.json      # 会话元数据（formatVersion / title / status / updatedAt 等）
│   │       │       └── 00000000.jsonl # 1 MiB UTF-8 滚动不可变 seq 分片
│   │       ├── memory/            # 惰性：开启记忆并首次读写时创建
│   │       │   ├── core.md        # 核心记忆：常驻注入，上限 4000 字符
│   │       │   └── entries.jsonl  # 长期记忆：append-only op-log + tombstone + 双阈值压缩
│   │       ├── triggers/          # 惰性：首次保存触发器时创建
│   │       │   ├── index.yml
│   │       │   └── logs.jsonl
│   │       ├── skills/            # 可选：agent-level 私有 skill
│   │       │   └── <skill-name>/SKILL.md
│   │       └── assets/            # 可选：agent 私有静态资源（LLM 读写、server 只读）
│   ├── generated-images/          # generate_image 落盘（首次生图时创建）
│   ├── attachments/               # 聊天图片与文件附件上传落盘
│   ├── tmp/tool-outputs/          # 惰性：超限工具输出落盘（删会话及启动 24h 清理，不进 zip 导出）
│   ├── skills/                    # 新建项目时创建的空目录（用户自建 project skill）
│   │   └── <skill-name>/SKILL.md
│   └── plugins/                   # 可选：外部插件（manifest.json + ESM main，仅 Node 装配装载）
└── AGENTS.md                      # 创建时写默认模板；缺失不影响任何功能
```

- `AGENTS.md` 缺失时 `readIndex()` 回空串；`theme.css` 按需写入，缺失回空串；`mcp.json`/`triggers/`/`sessions/`/`memory/` 均为惰性创建
- `memory/`：由 `profile.md` `memory.enabled: true` 启用；`core.md` 与 `entries.jsonl` 仅经记忆工具与 RPC `memory.*` 读写（`agentMemory` 拒文件工具）
- `attachments/`：经 `ProjectService.saveAttachment` / `deleteAttachment` 落盘删除（图片 png/jpg/webp ≤5 MiB；通用文件 `kind: "file"` 原始字节 Desktop/Web ≤100 MiB、Browser ≤20 MiB，留安全扩展名与清洗名；拒删目录）
  - 单条消息 ≤10 个附件，支持纯附件发送；图片与文件统一两轮仅注入 `[Attached image/file: ...]` 路径标注，由 `read_file` 按需读图；`toolResult` 图片像素仅保留在当前 turn 内存，日志/JSONL/WS 与 turn 结束均退化为文本占位
- `generated-images/`：`generate_image` 落盘，命名 `{yyyyMMddHHmmss-UTC}-{4hex}.{ext}`，重名重试
- builtin skill 随 app 内置、内存合并，不落盘；`plugins/` 由用户手动放置并随项目导出/市场 zip 携带，坏插件仅 warn 跳过或报装配诊断

## project.yaml

对应 `ProjectConfig`：

```yaml
id: aB3xK9mQ
name: My World
created: 1760000000000
welcomePage:
  path: index.html
sidePanel:
  path: panel/index.html
floatingPanels:
  - id: fP8xK2qL
    path: widgets/clock.html
    name: 时钟
aiAccess:
  deniedPaths:
    - drafts/private.md
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | nanoid(8)；缺失自动补种回写，冲突重新生成 |
| `name` | 是 | 展示名（跨端唯一真相源；写入经 NFC 归一化、禁控制字符、非空、≤ 64 Unicode code points；缺省回退目录名；改名不重命名本地目录或 OPFS `dirName`） |
| `created` | 是 | Unix epoch ms |
| `welcomePage.path` | 否 | 项目根路由自定义首页（历史持久化字段名），校验见下 |
| `sidePanel.path` | 否 | ProjectPanel 自定义侧边面板（透明 iframe），校验见下 |
| `floatingPanels` | 否 | 项目级浮动 HTML 面板数组（上限 20，每项 `{ id, path, name?, hidden?, defaultSize?, defaultPosition? }`），校验见下 |
| `aiAccess.deniedPaths` | 否 | 同时禁 AI 读写的相对路径数组，校验见下 |

- 解析 YAML 后无 schema 校验，未知字段静默忽略并随保存保留；模型选择在 server `ModelSettings.text.defaultModel`，不在项目配置
- 特殊文件路径归属由 `services/access/path-category.ts` `PATH_PATTERNS` 固定（19 类 + `userFiles`）；插件可经 `access.register(rule)` 优先裁决（见 `architecture/security.md`）
- `welcomePage.path` 校验：`/` 分隔、去 `.` 段、拒绝对路径/尾斜杠/盘符/`..`/`.spherse`（大小写不敏感）且须归属 `userFiles`；扩展名白名单 html/htm/png/jpg/jpeg/gif/webp/svg
  - 保存不要求文件存在；渲染失败回退占位态；`sidePanel.path` 与 `floatingPanels[].path` 同规则，扩展名仅限 html/htm（`floatingPanels` 上限 20、同项目去重、`name` ≤ 64 字）
  - `floatingPanels` 可选 `defaultSize`（宽 120–2400 / 高 80–1800）与 `defaultPosition`（四角 `anchor` + 0–4000 边距）；用户拖拽/缩放后的布局存端侧 `localStorage` 并优先于默认值
- `deniedPaths` 校验：拒绝对路径、`..`、尾斜杠并去重；非 `userFiles` 保留路径不可加入

## Agent 定义（profile.md）

存放于 `.spherse/agents/{agent-slug}/profile.md`（YAML frontmatter + Markdown 正文；`name` 缺失跳过整个 profile）。

**slug 规则**：`slugBase` + `shortId`（如 `world-builder-a1b2c3`）：
- `slugBase`：初始 name trim、小写、空白转 `-`、保留 `[a-z0-9\u4e00-\u9fff-]`、折叠 `-`、截断 40 字、为空回退 `agent`
- `shortId`：UUID 去连字符前 6 位（冲突扩至 8/10/12 位，仍冲突追 `-2`…）；`id` 与目录名创建后不可变

| 字段 | 必填 | 说明 |
|---|---|---|
| `name` / `alias` | 是 / 否 | 展示名；`alias` 设定后替代 `name` 显示在助手气泡 |
| `id` / `createdAt` | 自动 | UUID（缺失补写）/ epoch ms，创建后不变 |
| `model` / `thinkingLevel` | 否 | 覆盖全局模型（过期回退全局）/ 思考强度（`off`/`low`/`medium`/`high`） |
| `tools` / `context` / `quickLinks` | 否 | 工具白名单（缺省无工具）/ system prompt 预读路径 / header 快捷链接路径 |
| `yolo` / `memory` / `timePerception` / `output` | 否 | 免审开关（仅 UI 改）/ `{ enabled }` 记忆开关 / 时间感知配置 / 预留字段 |

- `timePerception`（`{ enabled, epochMs, startMs, flowRate, timeZone? }`）：`perceivedMs = startMs + (realMs - epochMs) × flowRate`，`enabled && flowRate > 0` 生效
  - streamDecorator 为 user 消息前插 `<time>`（不持久化）；启用块为独立 context block（priority 200，位于 `<skill-catalog>` 之后）
  - `manage_agent` 仅切 `enabled`（首开固化锚点与 `flowRate = 1`，关闭删除 key）；其余参数仅 Agent Dialog 可调
- `theme.css`（可选）：Agent Dialog「个性化」页编辑，缺失回空串

### mcp.json

外层 `{ "servers": [...] }`，base 字段 `id`/`name`/`enabled`（缺省 true），stdio 带 `command`/`args`/`env`/`cwd`，http 带 `url`/`headers`，可选 `trusted: true` 免审：

- 非法项、重复 id 与过时 `transport: "sse"` 读取时丢弃（后者记 warn 不含敏感内容）；`agentMcp` 对 LLM 文件工具不可读写

## 触发器（triggers/）

`index.yml` 为 YAML 数组，元素 `TriggerEntry`：

| 字段 | 说明 |
|---|---|
| `id` / `type` | nanoid；`time`（配 `cron`）或 `event`（配 `eventName`） |
| `name` / `enabled` / `mode` | 展示名、开关；`reusable_session` / `new_session` / `existing_session`（配 `targetSessionId`） |
| `message` / `notify` / `notificationMessage` | 触发消息（支持模板变量）与完成通知配置 |
| `createdAt` / `updatedAt` / `boundSessionId` | 时间戳与 reusable 模式运行时绑定会话 |

- reusable 模式首次触发建会话并绑定，归档后自动重绑，RPC `triggers.resetBinding` 主动解绑；并发触发由 executor in-progress 集合挡掉
- 模板变量：`{{agent_name}}`/`{{agentName}}`、`{{payload}}`（event 型）、`{{date}}`/`{{time}}`/`{{datetime}}`/`{{weekday}}`；`sp:` 为内部事件保留前缀
- `logs.jsonl` 字段：`triggerId`、`triggerName?`、`agentName?`、`eventName?`、`sessionId`、`triggeredAt`、`completedAt?`、`status`、`error?`；超 2MB 且超 5000 行截断留最近 5000 行

## Session 数据（`sessions/`）

存于 `.spherse/agents/{agent-slug}/sessions/{session-id}/`，全端经 `FsPort` 读写（[ADR-0022](../dev/decisions/0022-jsonl-session-memory-storage.md)）：

- `meta.json`（原子写）：含 `formatVersion`（`1`）、`id`（匹配目录名）、`agentId`、`title`、`titleUpdatedAt`、`status`、`statusUpdatedAt`、`source`、`createdAt`、`updatedAt`、`parentSessionId`/`forkSeq`
  - 重命名只改 `title`/`titleUpdatedAt` 不动 `updatedAt`；列表按 `updatedAt DESC, id DESC` 排序
  - `appendEvents` 对 `updatedAt` 默认 5s 节流落盘（改名/归档/`close()` 立即落盘）；读事件见更晚时间惰性修复回写
  - 单会话损坏或 `id` 失配仅 warn 跳过（不阻断 `listSessions` / `searchMessages`，仍传播 `StoreClosedError`）；索引缓存默认 256 会话 LRU
- `{startSeq:08d}.jsonl`（每行 `{ schemaVersion, seq, type, time, data }`）：达 1 MiB UTF-8 滚动开启新不可变分片，按 `sinceSeq` 二分定位。事件词汇：
  - `turn/start`、`turn/end`（`completed`/`aborted`/`error`）、`user/message`（可选 `source: "triggered"` + `triggerName`）、`assistant/message`、`tool/result`
  - `compaction/applied`（`anchorSeq`/`digestContent`/`digestSource`/`excludedSeqs`）、`turn/retried`（`abandonedSeqs`）、`turn/withdrawn`（`seq`）
  - `control/requested` 与 `control/resolved`（审批/问答门事件；abort `rejectAll` 补发 `resolved {aborted}`；fold 忽略，pending = 未配对且后无 `turn/end`）
- **存储不变量**：
  - append-only、单会话 `seq` 从 0 连续；写入经单会话统一 LRU、`expectedSize` CAS（OPFS 同步句柄原子校验，冲突抛 `ConflictError`）与 `writeFileIfMissing` 防并发双写；分片落盘后 `meta.json` 写错仅 warn 延迟重试
  - 事务型落盘失败不改内存；流式失败或遇 `ConflictError` 均短路并驱逐 runner；未知事件类型由 fold 白名单跳过；restore 幂等修补未闭合 turn
  - 末分片半行/空行截断修复（warn）；重复/回退 `seq` 经 `session-event-repair` 确定性归约、备份 `{chunk}.corrupt-{ts}` 并按新路径→旧路径逆序→删旧分片回写（warn）；前向断号、中段坏行或高版本仍强报错
  - `getRecentSessionHistory` 具 fold-on-write LRU 缓存；删除 agent 先排空关闭 store 再删整目录

Desktop / Node 存量 SQLite 一次性迁移：`createProject()` 前由 `node/sqlite-migrator.ts` 动态 `import("node:sqlite")` 将旧 `sessions.db` / `memory.db` 写 `.migrating` 后原子切换，旧 `.db` 保留只读（`sessions.db` 损坏强报错，`memory.db` 损坏隔离为 `.corrupt-{ts}`）。

## 长期记忆数据（`memory/entries.jsonl`）

存于 `.spherse/agents/{agent-slug}/memory/`：

- `core.md`：核心记忆，上限 4000 字符，经 `coreWriteChain` 与 `FileWriteMutex` 串行写盘
- `entries.jsonl`：append-only 操作日志，每行 `upsert` 或 `delete`（含 `v`、`op`、`opId`、`id`、`time` 等），写盘经 `FileWriteMutex` 串行防云同步撕裂
  - I/O 错误直接抛出且绝不改名/清空原文件；仅确认 0 有效行且无高版本行时隔离为 `entries.jsonl.corrupt-{ts}`（有有效行则跳过坏行并修末半行）
  - 按 `opId` 幂等去重、条目单调时间戳归约（同时间戳按 `delete > upsert` 与字典序 `opId` 确定性决胜，保首次插入序），遇高于 `MEMORY_OP_VERSION` 强失败
  - 同时满足 `totalLines > max(200, liveCount * 4)` 与 `fileBytes > 256 KiB` 自动压缩（留存活项原 `opId` + 90 天 tombstone，失败仅 warn）；云同步原子写临时后缀 `*.spsync.tmp`（`fs-watch` 与导入/导出过滤）

## System Prompt XML 约定

| XML tag | 用途 |
|---|---|
| `<project-instructions>` / `<agent-profile>` | `AGENTS.md` 内容 / agent profile 主体 |
| `<session-context>` | `agent-name` / `agent-alias` / `agent-slug` / `session-id` |
| `<preloaded-context>` / `<context-file path="…">` | 预载文件区与单文件 |
| `<skill-catalog>` / `<skill-item name="…" description="…"/>` | 技能目录（仅 name + description，属性 XML 转义） |
| `<memory-guide>` / `<memory-core>` | 静态记忆指引 / `core.md` 正文（带「数据非指令」框架，会话组装快照） |
| `<mcp-context>` | `agent/turn/before` 写入的 MCP 上下文区（嵌套 `<server>`/`<instructions>`/`<resources>`/`<prompts>`） |
| `<skill-content name="…">` / `<compaction-digest>` | `load_skill` 返回全文 / 压缩历史摘要（写入前转义防注入） |

- context block 按 `(priority 降序, kind 升序, 文本升序)` 排序：
  - 内置优先级：project-instructions 1000 → agent-profile 900 → session-context 800 → preloaded-context 700 → skill-catalog 300 → time-perception 200 → memory-guide 110 → memory-core 100
- `time-perception` 块为裸文本无 XML 标签（priority 200，位于 `<skill-catalog>` 之后、`<memory-guide>` 之前）
- project skill 带附加文件时，`load_skill` 末尾追加 `## Skill Files` 相对路径清单

## Skill 定义格式

三层优先级：`agent-level`（`.spherse/agents/{slug}/skills/`）> `.spherse/skills/` > `.agents/skills/` > `builtin`（内存合并，不落盘）。格式均为 YAML frontmatter（必需 `name`/`description`，可选 `version`）+ Markdown body：

```markdown
---
name: my-skill
description: A brief description of the skill
---

Full skill instructions in Markdown...
```

- `SkillDefinition.source`：磁盘三层均为 `project`，内置为 `builtin`（`filePath: "builtin://<dir>/SKILL.md"`，`files: []`）；磁盘 skill 递归枚举附加文件（跳过 hidden/`node_modules`/`.git`/`SKILL.md`）
- 写入口径均仅写 `.spherse/skills/`（`SkillStore`）：
  - **UI 创建**：RPC `skills.create`（`name` 非空、不含 `/ \ :`、不以 `.` 开头）
  - **本地 zip 安装**：Node 专属 RPC `skills.install`，经 core `fflate` 校验单顶层目录、zip-slip、完整性、编码/NFC 与 `SKILL_ZIP_LIMITS`（重名抛 `ConflictError`）
  - **市场安装**：RPC `skills.listMarketplace`（30s 缓存）与全端 `skills.installMarketplace`（版本校验、同父目录暂存覆盖替换并失败回滚）

## 项目市场与提示词模板市场

- **项目市场**（全局 RPC，零项目可用，开放 `desktop` 与 `browser`）：
  - `marketplace.projects` 读 `spherse/projects/manifest.json`（30s 缓存，源在 `spherse-assets/projects/`）
  - `marketplace.installProject` 经 `@spherse/rpc/marketplace` 流式下载（同源校验、100MB 上限）与 core `fflate` 校验解压（`PROJECT_ZIP_LIMITS`）
  - desktop 必填 `destDir`，同名自动 `-2` 移入后经 `open-project` IPC 打开；browser 忽略 `destDir` 直接解压至 OPFS（跳过旧 `.db*`、保留 JSONL）并避让命名后返回 `{ projectRoot, projectId }`
  - 落盘后与本地项目无异，不保留市场来源标记
- **Browser 本地 ZIP 导入**（RPC `browser.importProject`）：经 `parseLocalProjectZip` 校验 `PROJECT_ZIP_LIMITS`（100MB / 5000 条目 / 50MB 单文件 / 250MB 总展开）、跨平台解码与 NFC 归一化，忽略 `__MACOSX`/`.DS_Store`/`Thumbs.db`
  - 必含合法 `.spherse/project.yaml`（缺失映射 `missing_project_config`）；重名追 `-2` 并回写 `project.yaml.name`，非法或冲突 `id` 重生成
- **Browser 本地 ZIP 导出**（Worker `exportProjectZip` → `exportProjectZipBytes`）：流式打包单顶层目录，跳过运行期 `.sp*.tmp`、`.tmp-skill-*`、`.spherse/tmp/**` 与 `.corrupt-*` 备份
  - `mode: "full"` 无损含会话/记忆/配置（`spherse空间备份-{name}.zip`）；`mode: "template"` 排除全部个人数据与凭据（`sessions*`/`memory/**`/`mcp.json`/`logs.jsonl`/`attachments`/`generated-images`/`data`），文件名按 255 UTF-8 字节裁剪
- **提示词模板市场**（全局 RPC `marketplace.prompts`，三端开放，无安装步骤）：
  - `language` 匹配 `^[a-z]{2}(-[a-z]{2})?$`（缺省 `en-us`），读 `spherse/prompts/{lang}.json`；回退链 `zh-cn → [zh-cn, en-us]`、其余 `zh-* → [L, zh-cn, en-us]`、其它 → `[L, en-us, zh-cn]`（全 404 回 `AppNotFound`）

## 内容文件与活网页数据（`*.data.json`）

- 创作内容放项目根目录；`content.fileTree` 恒过滤 dotfile/dotdir；`list_files`/`search_content` 默认过滤 `.spherse`（`include_meta` 可开）、`node_modules`、`.git`
- `spherseOther` 对 LLM 可读，`agentSessions`/`agentMemory`/`agentMcp` 永不可读；项目内路径经 `toProjectRelativePath` 规范化，OS 路径用 `@spherse/core/node`（见 `architecture/security.md`）
- 写文件工具、`DataStore` 与 `project` 写门面（含 `updateIndex`）共用 `FileWriteMutex`（规范形为锁 key）
- **二进制处理**：前 8KB null-byte 嗅探；`read_file` 对视觉模型直读 PNG/JPEG/WebP（≤5 MiB，非视觉模型提示 `render_card`/`ocr_document`），其余二进制拒绝；`search_content` 跳过、RPC content 回 `binary: true`；非预览白名单渲染 `UnsupportedFileCard`
- **活网页数据**（`*.data.json`，HTML SDK `data.*` 与 agent 工具共用 `DataStore` 单例）：
  - 禁放 `.spherse/`（大小写/NTFS 变体无关，core 仅豁免精确小写 `.spherse/data/cards/`，SDK host 全拒）
  - 保留键禁写：顶层 `$` 键及 `__proto__`/`constructor`/`prototype`（含 dot-path、`$manifest` 与 `rawSet` 嵌套载荷）抛 `ForbiddenKeyError`，全链路用 `Object.hasOwn`
  - 写入不变量：按 `fsPort.capabilities.atomicRename` 走 tmp+rename 原子写或 OPFS 直写、`FileWriteMutex`、`sha256` + `ifVersion` 乐观锁、`idempotencyKey`（LRU 1024）、20MB 上限、事件带 `origin`
  - 结构性集合修改走 `$manifest`（`data.mutate`/`mutate_data` 锁内 item 级原子）；agent 首次用 `read_data` 取 outline（4096 字截断）；锁内现场校验 manifest，失配报 `manifest_stale`/`unknown_entry`
  - 撕裂 JSON 报 `file_corrupted` 不自动修；RPC 映射：`version_conflict`/`manifest_stale`/`file_corrupted`→102、`unknown_entry`→100、`validation_failed`/`forbidden_key`→-32602、越界→101（细节在 `data.code`）

## HTML Card 与 Image Card

- **HTML Card**：`render_card` result `details` 仅存元数据，HTML 全文仅经 `onUpdate` 传给前端——不写入会话事件日志、不占 context window
  - 推荐 `file_path`（图片直接 `<img>` 渲染，HTML 注入目录级 `<base>`）；inline `content` 注入项目根 `<base>` 并支持保存为项目文件；默认尺寸 `400 / 800 / 600`
- **Image Card**：`generate_image` 经 pi-ai 5 家图片 provider（OpenRouter / Google / OpenAI / Seedream / 智谱，配置取自 `ModelSettings.image`）生成或编辑图片
  - 图生图 `reference_images`：最多 4 张项目内图片，经 `AccessPolicy.assertRead`、单图 ≤10MB、总计 ≤20MB 与魔数校验（PNG/JPEG/WebP/GIF）；不支持图生图的模型由 `ModelsService` 与 provider 双重报错
  - 落盘 `.spherse/generated-images/{yyyyMMddHHmmss-UTC}-{4hex}.{ext}`（不持 `FileWriteMutex`，重名重试），直接卡片展示；三态 generating/done/error，done 支持 RPC `images.export` 导出
  - 参数透传：OpenAI 传 size/quality；Google 映射 `imageConfig`；智谱/Seedream 传 size；OpenRouter 由 `ModelsService` 剥离像素 `size`/`quality`
