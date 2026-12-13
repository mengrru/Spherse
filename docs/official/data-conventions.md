# 数据约定

> 覆盖：项目内数据文件的路径布局、格式与存储不变量——`.spherse/` 树、project.yaml、agent / trigger / skill 定义、分 Chunk JSONL 会话与记忆数据文件；以及应用级数据（模型配置、host prefs）的分区归属。
> 运行机制（事件投影、compaction、MCP 连接生命周期、触发器调度）见 `architecture/` 对应域文件；本文只记录「什么数据、放在哪、什么格式、什么不变量」。
> 预置模板与 presets.json 见 `packages/presets/README.md`；访问控制 category 语义见 `architecture/security.md`。

## 应用级数据

settings 按分区持久化（决策见 [ADR-0015](../dev/decisions/0015-settings-partitioned-persistence.md)）：

| 数据 | 位置 | 格式与不变量 |
|---|---|---|
| 模型配置 | server-owned `model-settings.json`（desktop 上在 userData，路径由 host 经 `CreateServerOptions.modelSettingsPath` 注入；缺省路径 = 纯内存）；browser 本地版存 OPFS `spherse-model-settings.json` | `{ text, image, customProviders }`（core `ModelSettings`）；含**明文 API key**，永不经 API 回传（`settings.getModels` 只返回 per-provider `configured` 布尔，并合并内置云供应商 `spherse` 运行时登录态）；`providers.spherse` 永不落盘且 `customProviders` 禁止使用保留 ID `"spherse"`；写入方式随宿主：desktop / server 侧 tmp+rename 原子写，browser 侧经 `packages/browser/src/worker/opfs-json.ts` 按文件名串行队列写入（优先 `createWritable` 并在异常 `abort()`，Safari 缺 `createWritable` 时降级 `createSyncAccessHandle`）；desktop 的 reset-app-data 一并删除 |
| desktop host prefs | electron-store `settings.json` 顶层 `hostPrefs` | `{ locale, tabsEnabled, theme, debugToolsEnabled, closeToTray }`，缺省值见 desktop.md；经 general（locale+tabsEnabled）与 desktop（其余三项）两条 IPC 通道读写 |
| mobileAccess | 同文件顶层 `mobileAccess` | `{ enabled, mode?, publicDomain? }`（token 已并入顶层 `serverToken`，迁移时剥离） |
| serverToken / openProjects / lastActiveProject | 同文件顶层 key | 与 prefs 无关的 host 数据；`serverToken` 是 server 鉴权唯一凭据 |
| web 通用偏好 | localStorage `spherse:prefs`（`/dev/web` 带后缀） | `{ locale, tabsEnabled }`；旧的 `spherse:settings` 首读迁移后删除 |
| legacy `settings` key | — | 已发布版本的旧顶层 `settings` key 由 desktop 启动迁移（`migrate-legacy-settings.ts`）拆分后删除，幂等 |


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
│   │       │       ├── meta.json      # 会话元数据（原子写，字段含 formatVersion / title / status / updatedAt 等）
│   │       │       └── 00000000.jsonl # 1 MiB UTF-8 滚动不可变 seq 分片（00000000.jsonl、00000412.jsonl…）
│   │       ├── memory/            # 惰性：开启记忆并首次读写时创建
│   │       │   ├── core.md        # 核心记忆：常驻注入，上限 4000 字符
│   │       │   └── entries.jsonl  # 长期记忆：append-only op-log（upsert/delete tombstone + 双阈值压缩）；I/O 读错直抛不删原文件，仅明确全文件损坏时隔离为 entries.jsonl.corrupt-{ts} 后重建
│   │       ├── triggers/          # 惰性：首次保存触发器时创建
│   │       │   ├── index.yml
│   │       │   └── logs.jsonl
│   │       ├── skills/            # 可选：agent-level 私有 skill
│   │       │   └── <skill-name>/SKILL.md
│   │       └── assets/            # 可选：agent 私有静态资源（theme 配图、字体等），LLM 读写、server 只读
│   ├── generated-images/          # generate_image 落盘（首次生图时创建）
│   ├── attachments/               # 聊天图片上传落盘
│   ├── skills/                    # 新建项目时创建的空目录（用户自建 project skill）
│   │   └── <skill-name>/SKILL.md
│   └── plugins/                   # 可选：外部插件（<dir>/manifest.json + ESM main，default export 为 cordis Component；仅桌面/server 装配时装载，见 architecture/capabilities.md「外部插件」）
└── AGENTS.md                      # 创建时写默认模板；缺失不影响任何功能
```

- `AGENTS.md` 缺失时 `readIndex()` 返回空串，agent system prompt 仅由 profile 与 skill / context 组成
- `theme.css`（项目级与 agent 级）均按需写入；不存在时读取为空串、UI 用默认样式
- `mcp.json`、`triggers/`、`sessions/`、`memory/` 均为惰性创建：首次写入或首次访问才落盘
- `memory/`：profile.md frontmatter `memory.enabled: true` 时 agent 获得记忆工具；`core.md` 与 `entries.jsonl` 只经记忆工具与 RPC `memory.*` 方法读写，LLM 文件工具经 `agentMemory` 类别拒绝（读写均禁）
- `attachments/`：经 `ProjectService.saveAttachment` / `deleteAttachment` 统一落盘与删除（Server HTTP `POST/DELETE /api/projects/:projectId/attachments` 与 Browser RPC `attachments.*` 共用），按魔数校验仅允许 png / jpg / webp、≤5MB，统一命名 `{epoch-ms}-{8hex}.{ext}`，拒绝删除附件目录本身；多模态 base64 仅在本轮 LLM 调用（及失败重试 `retryLastTurn` 重新读取）期间存在，持久化前被 sanitizer 剥离，JSONL 仅保存 `_attachments` 路径引用（含可选 `width` / `height`），`attachmentContextProjector` 在 `convertToLlm` 阶段向 LLM 注入 `[Attached image: <path>]` 路径标注而不污染原始文本
- `generated-images/`：`generate_image` 自动保存，命名 `{yyyyMMddHHmmss-UTC}-{4hex}.{ext}`，重名冲突时重试
- builtin skill 随 app 内置、`SkillStore` 内存合并，不写入磁盘（见「Skill 定义格式」）
- `plugins/`：用户手动放置（无安装工具）；目录随项目导出/迁移携带（项目自带能力可分发），市场安装的项目 zip 原样落盘、同样可携带该目录；坏插件只产生 warn 跳过或装配失败诊断，无静默数据改动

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
aiAccess:
  deniedPaths:
    - drafts/private.md
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | nanoid(8)。创建时生成；legacy 项目读取缺失时自动补种回写；registry 检测 id 冲突时重新生成 |
| `name` | 是 | 展示名 |
| `created` | 是 | Unix epoch ms |
| `welcomePage.path` | 否 | 项目根路由的自定义首页（历史持久化字段名 `welcomePage`），校验见下 |
| `sidePanel.path` | 否 | ProjectPanel 的自定义侧边面板（透明 iframe），校验见下 |
| `aiAccess.deniedPaths` | 否 | 同时禁止 AI 工具读写的项目相对路径数组，校验见下 |

- 解析为 YAML 后裸 cast，core 侧无 schema 校验；残留未知字段（如老项目的 `defaultModel`）静默忽略，随下次保存原样保留
- 模型选择不在项目配置：由 server 侧模型配置（`ModelSettings.models.text.defaultModel`）决定
- 特殊文件路径归属由 `@spherse/core` 的 `services/access/path-category.ts` 中 `PATH_PATTERNS` 固定（18 类 + `userFiles` 兜底），不可配置；插件可经 `access.register(rule)` 声明优先裁决（见 `architecture/security.md`）
- `welcomePage.path` 校验：`/` 分隔、按段归一（去除冗余 `.` 段）、拒绝绝对路径、尾部斜杠、Windows 盘符路径（`C:` 等）、`..`、大小写不敏感的 `.spherse` 前缀，扩展名白名单 html / htm / png / jpg / jpeg / gif / webp / svg（文件名须含扩展名且非点文件），必须归类为 `userFiles`（即排除 `.spherse/**`、AGENTS.md）；保存时不要求文件存在；渲染时 settings 查询失败或资源加载失败回退占位态
- `sidePanel.path` 校验：同 `welcomePage.path` 规则，仅扩展名白名单为 html / htm；保存时不要求文件存在；渲染时配置缺失或资源不可达自动回落默认面板
- `deniedPaths` 校验：拒绝绝对路径、`..` 与尾部斜杠并去重；保留路径（一切非 `userFiles` 类别）不可加入——它们由 access policy 白名单另行控制

## Agent 定义（profile.md）

存放于 `.spherse/agents/{agent-slug}/profile.md`，Markdown + YAML frontmatter；基于 `yaml` 的自研 frontmatter 工具解析、core 侧无 schema 校验，`name` 缺失时整个 profile 被跳过。

**slug（目录名）规则**：`slugBase` 与 `shortId` 拼接，形如 `world-builder-a1b2c3`。

- `slugBase`：由初始 name 派生——trim、小写、空白转连字符、仅保留 `[a-z0-9\u4e00-\u9fff-]`（兼容中文名）、折叠连续连字符、去首尾、截断 40 字符、为空回退 `agent`
- `shortId`：agent UUID 去连字符前 6 位；目录名冲突时依次加长到 8 / 10 / 12 位，仍冲突追加 `-2` / `-3`… 后缀
- `id` 恒由 `crypto.randomUUID()` 生成；目录名与 id 创建后不变，`manage_agent` 更新亦不改

frontmatter 字段：

| 字段 | 必填 | 说明 |
|---|---|---|
| `name` | 是 | 展示名称 |
| `alias` | 否 | 设定后代替 `name` 显示在助手消息气泡；未设或留空回退 `name` |
| `id` | 自动 | UUID；读取缺失时自动生成并回写 |
| `createdAt` | 自动 | epoch ms；创建时生成后不变 |
| `model` | 否 | 覆盖全局默认模型；所选模型已不在模型列表（过期）时回退全局默认 |
| `thinkingLevel` | 否 | 覆盖全局思考强度，取值 `off` / `low` / `medium` / `high`；非法值忽略、未设回退全局设置 |
| `tools` | 否 | 允许的工具名列表；缺省不分配任何工具 |
| `context` | 否 | 项目根内相对路径列表，构建 system prompt 时预读注入；access policy 不可读的路径静默跳过 |
| `quickLinks` | 否 | 项目根内相对路径列表，渲染为聊天窗口 header 快捷链接按钮（桌面开文件浮窗、移动端 header 下方滑出面板）；`manage_agent` 全量替换（语义同 `context`），Agent Dialog 亦可改 |
| `yolo` | 否 | 自动放行：true 时危险工具跳过审批门，文件访问策略不受影响；仅 Agent Dialog 可改，`manage_agent` 不管理 |
| `timePerception` | 否 | 时间感知配置，见下 |
| `memory` | 否 | `{ enabled }`：true 时 agent 获得记忆工具与记忆注入（`agentMemory` 数据见上目录树）；经记忆 dialog 修改，`manage_agent` 不管理 |
| `output` | 否 | 预留字段，当前无消费方 |

`timePerception`：`{ enabled, epochMs, startMs, flowRate, timeZone? }`。

- 感知时间由纯函数 `perceivedMs = startMs + (realMs - epochMs) × flowRate` 从消息真实时间戳推导；streamDecorator 对 wire 上带时间戳的 user 消息前插 `<time>` 标签（不持久化）；生效条件 `enabled && flowRate > 0`
- 启用标记是独立 context block（`<session-context>` 之后）
- `manage_agent` 只切换 `enabled`：首次开启固化 `epochMs = startMs = 写入时刻, flowRate = 1` 的默认配置（防锚点漂移），关闭即删除整个 key
- 锚点、起点、流速、时区仅 Agent Dialog 可调

`theme.css`（同目录，可选）：Agent Dialog「个性化」页编辑，新建初始为空白，presets 模板仅作参考物料；缺失读取为空串、聊天窗口用全局默认样式。

### mcp.json

外层为对象 `{ "servers": [...] }`，每项一个 server：

```json
{ "id": "uuid", "name": "search", "enabled": true, "transport": "http", "url": "https://…" }
```

- base 字段：`id` / `name` / `enabled`（缺省 true）；stdio 型带 `command` 与可选 `args` / `env` / `cwd`，http 型带 `url` 与可选 `headers`
- 可选 `trusted: true`：该 server 的工具免审批；缺省时每次 MCP 工具调用都经审批门（yolo agent 一律免审批）
- 由 agent 右键「连接器（MCP）」对话框管理；非法项与重复 id 静默丢弃，文件不存在视为无连接器；`transport: "sse"` 条目为已移除的非法项——读取时丢弃并记 warn（只含 server 名与原因，不记条目内容），下次整表保存后从文件消失
- 可能含 `headers` / `env` 敏感信息：`agentMcp` category 对 LLM 工具不可读写
- 连接生命周期、工具合并与命名见 `architecture/capabilities.md`「MCP」

## 触发器（triggers/）

`index.yml` 为 YAML 数组，元素 `TriggerEntry`：

| 字段 | 说明 |
|---|---|
| `id` | nanoid，创建时生成（LLM 经 `manage_trigger`、UI 经 RPC `triggers.create`） |
| `type` | `time`（配 `cron`）或 `event`（配 `eventName`） |
| `name` / `enabled` | 展示名与开关 |
| `mode` | `reusable_session`（UI 新建默认）/ `new_session` / `existing_session`（配 `targetSessionId`） |
| `message` | 触发时发送的消息，支持模板变量 |
| `notify` / `notificationMessage` | 完成后 renderer 通知与可选自定义内容 |
| `createdAt` / `updatedAt` | epoch ms |
| `boundSessionId` | 仅运行时写入：reusable 模式的绑定会话 |

- reusable 模式：首次触发新建会话并绑定；绑定会话归档后（按 `status: active` 判定）下次触发自动重绑；RPC `triggers.resetBinding` 主动解绑
- 模板变量：`{{agent_name}}`（别名 `{{agentName}}`）、`{{payload}}`（仅 event 型）、`{{date}}` / `{{time}}` / `{{datetime}}` / `{{weekday}}`（本地时区）；未知变量原样保留；`sp:` 前缀为内部事件保留
- 同一 trigger 的并发触发被 executor 的 in-progress 集合挡掉

执行日志追加写入 `logs.jsonl`，每行一个 JSON，字段：`triggerId`、`triggerName?`、`agentName?`、`eventName?`、`sessionId`、`triggeredAt`、`completedAt?`、`status`（running / success / failed）、`error?`。

- 轮转：文件超过 2MB 且超过 5000 行时截断保留最近 5000 行

调度语义：`time` 型由 TimerService 每 10 分钟轮询 cron 命中（实际执行可延迟数分钟），`event` 型收到用户事件即时触发；磁盘是唯一真相源，每 tick / 事件都重新读取配置。机制见 `architecture/capabilities.md`。

## Session 数据（`sessions/`）

每个 agent 的会话存放在 `.spherse/agents/{agent-slug}/sessions/{session-id}/` 下，Desktop 与 Browser 统一基于 `FsPort` 读写（决策见 [ADR-0022](../dev/decisions/0022-jsonl-session-memory-storage.md)）：

- `meta.json`（列表元数据，支持原子 rename 时 tmp+rename 原子落盘）：`formatVersion`（当前 `1`）、`id`（须匹配目录名）、`agentId`、`title`、`titleUpdatedAt`、`status`（`active` / `archived`）、`statusUpdatedAt`、`source`（`manual` / `triggered`）、`createdAt`、`updatedAt`、`parentSessionId` / `forkSeq`（会话分支预留）
  - `title` 是可选用户可编辑标题——重命名只更新 `title` 与 `titleUpdatedAt` 不动 `updatedAt`，列表按 `updatedAt DESC, id DESC` 排序，保持「最近活动」语义
  - `appendEvents` 对 `meta.json` 的 `updatedAt` 写盘按默认 5s 节流（内存立即可见，trailing 定时落盘；`updateSessionTitle` / `archiveSession` / `close()` 立即落盘）；读事件时若发现最后一条事件的 `time > meta.updatedAt`，惰性修复并回写 `meta.json`；单个损坏或 `meta.id !== 目录名` 的会话目录仅记 warn 跳过，不阻断 `listSessions`；`searchMessages` 对单会话读取异常亦记 warn 跳过不拖垮健康会话检索（仍传播 `StoreClosedError`）；会话索引缓存（`chunkCache` / `lastSeqCache` / `metaPersistedAt`）按默认 256 会话 LRU 上限淘汰并在归档时清理
- `{startSeq:08d}.jsonl`（append-only 事件分片，每行一个 JSON 信封 `{ schemaVersion, seq, type, time, data }`）：单分片达到 1 MiB UTF-8 后下一次写入滚动开启以首事件 `seq` 命名的新分片（如 `00000000.jsonl` → `00000412.jsonl`）；已写满的历史分片不可变，按 `sinceSeq` 游标重放时二分定位起始分片。当前事件词汇表：
  - `turn/start`、`turn/end`（reason: completed / aborted / error）
  - `user/message`（data 可选 `source: "triggered"` + `triggerName`，trigger 发送标记；absent = 手动发送）、`assistant/message`、`tool/result`
  - `compaction/applied`（anchorSeq、digestContent、digestSource、excludedSeqs）
  - `turn/retried`（abandonedSeqs）、`turn/withdrawn`（seq）
  - `control/requested`（requestId、kind、toolCallId、toolName、args）与 `control/resolved`（requestId、kind、approval 的 approved/reason / question 的 answer/timedOut、可选 aborted）——审批/问答 gate 事件；abort 路径的 `rejectAll` 补发 `resolved {aborted}`；fold 白名单不含它们（消息投影忽略），pending 投影 = requested 未配对 resolved 且其后无 turn/end

存储不变量（fold 投影与控制事件语义见 `architecture/core.md`「会话运行时」）：

- **append-only**：消息与控制事件只追加；compaction、retry、withdraw 均以重启点事件表达，不修改或删除历史分片
- **seq 连续**：session log 内从 0 连续，`open` 校验损坏即抛；事务型写（`appendAndFlush` / `appendBatchAndFlush`）落盘失败不改内存；流式写（`append` / `appendBatch`）异步串行落盘，落盘失败短路后续写入、触发 abort 并在结算后驱逐分叉 runner
- **尾部半行容错与强版本守卫**：仅最后一个分片的末尾半行或尾随空行允许在读取时自动截断重写修复（记 warn）；非末行损坏或空行立即抛错；遇到高于当前 `EVENT_SCHEMA_VERSION` / `SESSION_META_FORMAT_VERSION` 的文件拒绝读取并提示升级
- **可重建**：运行时消息数组是 fold 投影缓存，可随时丢弃重建；分页读取（`getRecentSessionHistory`）另有 `sessions` 服务的 fold-on-write 缓存（按 session 键控、事件数版本号失效、LRU 上限，覆盖未激活 session），缓存条目视为不可变
- **正向兼容**：未知事件类型被 fold 白名单过滤跳过；additive 事件不升 schema version
- **崩溃恢复幂等**：restore 为未闭合 turn 持久化补写合成 error toolResult 与 aborted `turn/end`，二次恢复不再追加

存量 SQLite 一次性自动迁移（仅 Desktop / Node）：`createProject()` 打开项目前经 `node/sqlite-migrator.ts` 扫描各 agent 目录——存在旧 `sessions.db` 且尚无 `sessions/`、或存在旧 `memory/memory.db` 且尚无 `memory/entries.jsonl` 时，按需动态 `import("node:sqlite")` 将数据（含更早 `messages`/`compactions` 历史表、未 checkpoint 的 `-wal` 事务及 `profile.md` 缺 `id` 对齐）写入 `.migrating` 临时路径后原子 `rename` 切换；旧 `.db` 文件保留只读不删除。`sessions.db` 损坏强报错不静默丢历史；`memory.db` 损坏隔离为 `memory.db.corrupt-{ts}` 并生成空 `entries.jsonl`。

删除 agent 时先异步排空并关闭该 agent 的 `JsonlSessionStore` / `JsonlMemoryStore`，再删除整个 agent 目录，`sessions/`、`memory/` 与 profile、theme、mcp 配置一起移除。

## 长期记忆数据（`memory/entries.jsonl`）

每个 agent 的长期记忆与核心记忆同置于 `.spherse/agents/{agent-slug}/memory/`：

- `core.md`：核心记忆，上限 4000 字符，经 `coreWriteChain` 串行写盘
- `entries.jsonl`：append-only 操作日志，每行 JSON 为 `upsert`（`{ v, op: "upsert", opId, id, time, content, tags, kind, source, createdAt, updatedAt }`）或 `delete`（`{ v, op: "delete", opId, id, time }`）
  - 读错与损坏隔离：`readFile` 遇到非 `ENOENT` 的 I/O / 锁 / 权限错误时记 error 直接抛出、绝不重命名或清空原文件（`loaded` 保持 `false` 可重试）；仅在成功读出内容且确认全文件 0 条有效行且存在非法行（且无高于 `MEMORY_OP_VERSION` 的行）时隔离为 `entries.jsonl.corrupt-{ts}` 并重置为空态（若存在有效行则跳过坏中间行并原子修复尾部半行）
  - 重放语义：按 `opId` 幂等去重，按条目单调时间戳归约（同毫秒内 `update` / `delete` 保证 `max(now, prevUpdatedAt + 1)`），保留首次插入序 `order`；遇到高于 `MEMORY_OP_VERSION` 的行强失败且不污染内存状态
  - 自动压缩：同时满足 `totalLines > max(200, liveCount * 4)` 与 `fileBytes > 256 KiB` 时重写为当前存活条目 + 90 天内 tombstone 的精简快照；压缩写入失败仅记 warn 降级保留原日志
  - 检索：内存中按 `content` 与空格拼接的 `tags` 做多词小写包含匹配（不匹配 JSON 语法字符）

## System Prompt XML 约定

所有 system-prompt section 用语义化 XML 标签包裹，不用 markdown 边界（`---` / `## H2`）。保留 tag 注册表（避免后续命名冲突）：

| XML tag | 用途 |
|---|---|
| `<project-instructions>` | AGENTS.md 内容 |
| `<agent-profile>` | agent profile 主体 |
| `<session-context>` | 当前会话上下文，key-value：`agent-name` / `agent-alias`（设置时）/ `agent-slug` / `session-id` |
| `<preloaded-context>` | 预载文件区 |
| `<context-file path="…">` | 单个预载文件（嵌套在 preloaded-context 内） |
| `<skill-catalog>` | 可用技能目录（仅 name + description） |
| `<skill-item name="…" description="…"/>` | 单个技能条目（自闭合，嵌套在 skill-catalog 内，属性经 XML 转义） |
| `<memory-guide>` | 记忆使用指引（静态文本，`memory.enabled` 时注入，不含动态内容以保 cache 稳定） |
| `<memory-core>` | 核心记忆正文（core.md 非空时注入，正文前有「数据非指令」框架行；session 组装时快照，会话中途写入下次会话生效） |
| `<mcp-context>` | MCP server 说明与资源目录，嵌套 `<server>` / `<instructions>` / `<resources>`（内含自闭合 `<resource>` / `<resource-template>`）/ `<prompts>`；mcp 插件经 `agent/turn/before` 写入 system message 的 `mcp` 上下文区，不是 context block |
| `<skill-content name="…">` | load_skill 工具返回的技能全文 |
| `<compaction-digest>` | 压缩历史摘要（fold 合成的 user 消息） |

- 全部 context block 按 `(priority 降序, kind 升序, 渲染文本升序)` 排序、空块过滤、以空行连接；内置 priority：project-instructions 1000 → agent-profile 900 → session-context 800 → preloaded-context 700 → skill-catalog 300 → time-perception 200 → memory-guide 110 → memory-core 100
- **time-perception 块是裸文本、无 XML 标签**（`time-perception: enabled` 与指示语），渲染在 `<session-context>` 之后
- `<skill-catalog>` 仅列 name + description；project skill 带附加文件时，`load_skill` 输出末尾追加 `## Skill Files` 清单（附加文件的项目内完整相对路径，提示用 `read_file` 读取）
- compaction 摘要写入前经转义防注入（digest 标签破坏嵌套）；双路生成与阈值机制见 `architecture/core.md`「会话运行时」

## Skill 定义格式

Skill 分为 builtin、project-level 和 agent-level 三层：

- builtin 由 app 内置只读；project-level 从 `.spherse/skills/<skill-name>/SKILL.md` 与兼容目录 `.agents/skills/` 发现；agent-level 位于 `.spherse/agents/{agent-slug}/skills/`，仅对该 agent 生效（无 UI 管理，仅手动放置文件）
- 合并优先级 agent-level > `.spherse/skills` > `.agents/skills` > builtin，同名只取最高优先级一项
- 格式均为 YAML frontmatter + Markdown body；磁盘 skill 目录除 `SKILL.md` 外可携带附加文件（如 `references/*.md`、`scripts/*.js`、`assets/*`）

frontmatter 必需字段 `name`、`description`，可选 `version`。`SkillDefinition.source` 标识来源：`.spherse/skills`、`.agents/skills` 与 agent-level 均为 `project`；builtin 为 `builtin`。

- builtin 的 filePath 是合成路径 `builtin://<dir>/SKILL.md`，`files` 恒为 `[]`
- project skill 的 `filePath` 是项目内相对 POSIX 路径（如 `.spherse/skills/<skill-name>/SKILL.md`），`files` 为附加文件的项目内相对 POSIX 路径数组，解析时递归枚举填充（跳过 hidden / `node_modules` / `.git`，排除 `SKILL.md`）
- Markdown body 作为完整 instructions 由 `load_skill` 按需加载

写入口径（三种均只以 `.spherse/skills` 为目标；`.agents/skills` 仅作兼容发现源，不在 SkillPanel 展示或管理；写逻辑在 `SkillStore`，经 `project` 服务暴露）：

- **UI 创建**：RPC `skills.create`（params：projectId / name / description / instructions）；name 非空、不含 `/ \ :`、不以 `.` 开头
- **本地 zip 安装**：RPC `skills.install`（Node 专属，params：projectId / zipPath 绝对路径）；统一经 core `fflate` 解压层校验（单一顶层目录、zip-slip、EOCD/CDH/LFH 完整性、跨平台文件名编码解码与 NFC 归一化、`SKILL_ZIP_LIMITS` zip bomb 限额、合法 `SKILL.md` 且 frontmatter name 与文件夹名一致）；同名冲突抛 `ConflictError`、不覆盖
- **市场安装**：RPC `skills.listMarketplace` 拉取远端 manifest（30s 缓存），`skills.installMarketplace`（全端共用，params：projectId / name / version，版本不匹配报错提示刷新）；强制 overwrite——基于 `FsPort` 在同父目录暂存/备份替换、失败回滚，兼容 Node 与 Browser OPFS

## 项目市场

项目市场（Project Marketplace）的浏览与安装走**全局共享 RPC 方法组**（无 `projectId`，零项目时可用，`desktop` 与 `browser` 开放）：

- `marketplace.projects` 拉取远端 manifest（`spherse/projects/manifest.json`，30s 缓存，客户端实现在 `@spherse/rpc/marketplace`；发布侧为独立仓库 spherse-assets 的 `projects/` 目录，项目源根 `meta.json` 定义 name/description/version/category，打包 zip 时排除顶层 meta.json）
- `marketplace.installProject`（params：`{ name, version, destDir? }`；版本不匹配报错）：统一经 `@spherse/rpc/marketplace` 下载 zip（同源 SSRF 校验、流式 100MB 上限）与 core `fflate` 安全解压（单一顶层目录、zip-slip、EOCD/CDH/LFH 完整性、跨平台文件名编码解码与 NFC 归一化、`PROJECT_ZIP_LIMITS` 限额）
  - **desktop（server）**：`destDir` 必填 → tmp 解压 → `destDir` 下同名自动重命名（`{name}`、`{name}-2`…）→ 原子移入，返回 `{ projectRoot }`；renderer 拿到 `projectRoot` 后复用 `open-project` IPC（含易失区确认）注册并打开
  - **browser（DedicatedWorker）**：忽略 `destDir`，直接解压至 OPFS 项目目录（跳过老版本遗留 `.spherse/agents/*/sessions.db*` 与 `memory/memory.db*`；新版 JSONL `sessions/` 与 `memory/entries.jsonl` 原样保留）、显示名与 OPFS 目录名分别独立避让重名/孤儿目录（`-2`..`-100`）、注册并打开后返回 `{ projectRoot, projectId }`；renderer 经 `refreshProjects` + `setActiveProject` 一键打开
- **Browser 本地项目 ZIP 导入/导出**：
  - **导入（RPC `browser.importProject`）**：经 core `parseLocalProjectZip` 校验 `PROJECT_ZIP_LIMITS`（100MB 压缩包 / 5000 条目 / 50MB 单文件 / 250MB 总展开）、跨平台解码文件名（bit 11 UTF-8 / Info-ZIP `0x7075` / 归档级 UTF-8 与 GB18030 探测 / Windows-1252 回退）并统一 NFC 归一化、忽略 `__MACOSX/` / `.DS_Store` / `Thumbs.db`、兼容单一顶层目录自动剥离、平铺 zip 与 Windows `\` 分隔符；严格要求包含合法 YAML 对象的 `.spherse/project.yaml`（缺失抛 `ProjectConfigNotFoundError` 映射 `missing_project_config`）；候选名按 `project.yaml.name > zip 顶层目录名 > .zip 文件名 > "project"` 取值并在重名追加 `-2` 后同步写回 `project.yaml.name`；非法或冲突的 `project.yaml.id` 自动重生成
  - **导出（`exportBrowserProjectZip` → core `exportProjectZip`）**：流式读取同源 OPFS 项目目录并打包为带单一规范顶层目录（`{rootFolderName}/`）的 `.zip`，支持 `mode: "full" | "template"`（缺省 `"full"`），两模式均自动跳过运行期瞬时文件（`.spdata.tmp` / `.spmeta.tmp` / `.sptrim.tmp` / `.spmem.tmp`）与 `.spherse/.tmp-skill-*` 暂存目录；`full` 无损包含 JSONL 聊天记录、记忆与配置，下载名 `spherse项目备份-{name}.zip`；`template` 排除全部运行期个人数据与凭据（`.spherse/agents/*/sessions*`、`sessions.db*`、`memory/**`、`mcp.json`、`triggers/logs.jsonl` 与 `.spherse/{attachments,generated-images,data}/**`，大小写不敏感），仅保留静态非隐私项目资产，下载名 `spherse项目备份-{name}-template.zip`（下载文件名按 255 UTF-8 字节上限安全裁剪）
- 落盘后的项目与手动打开/创建的本地项目无区别（无市场来源标记，v1 不做已安装/更新判断）

## 提示词模板市场

提示词模板市场（Prompt Template Marketplace）供 Agent dialog 浏览/复制预制提示词，走**全局共享 RPC 方法**（三端开放，实现在 `@spherse/rpc/marketplace`），无安装步骤（内容全量内联）：

- `marketplace.prompts`（params：可选 `language`，小写资产语言码如 `zh-cn`、`en-us`，须匹配 `^[a-z]{2}(-[a-z]{2})?$`，缺省 `en-us`），由 renderer 从 app locale 映射（`zh-CN→zh-cn`、`zh-TW→zh-tw`、`en→en-us`）
- OSS 路径 `spherse/prompts/{lang}.json`，每语言一个大 JSON：`{ schemaVersion, generatedAt, language, prompts: [{ id, title, description, category, content }] }`，只包含拥有该语言版本的模板（整包回退）
- 客户端侧语言回退链：`zh-cn → [zh-cn, en-us]`；其它 `zh-*`（zh-TW 用户）→ `[L, zh-cn, en-us]`；其余 → `[L, en-us, zh-cn]`（en-us 缺省默认、zh-cn 兜底）；整链 404 → `AppNotFound`（100，客户端展示空态），上游故障 → `InternalError`（-32603）
- 发布侧为独立仓库 spherse-assets 的 `prompts/` 目录：每个模板一个目录（`{lang}.md` 正文 + `meta.{lang}.json` 标题/简介/类别，语言码同上）；构建时语言并集各生成一个大 JSON 全量覆盖上传；meta 按条目回退（zh 系 `L → zh-cn → en-us`，其余 `L → en-us → zh-cn`），链耗尽构建报错

```markdown
---
name: my-skill
description: A brief description of the skill
---

Full skill instructions in Markdown...
```

## 内容文件

- 创作内容使用项目根目录下的普通文件，优先 Markdown / YAML / HTML 等人类可读格式
- 可见性过滤：文件树方法（RPC `content.fileTree`）恒过滤 dotfile / dotdir（含 `.spherse`，无开关）；`list_files` / `search_content` 默认过滤 `.spherse`（参数 `include_meta`，默认 false）与 `node_modules` / `.git`
- 读写权限语义（category 白名单、LLM 与 server 两套 policy、插件 `PathRule` 优先裁决）见 `architecture/security.md`
- 可读性边界：`spherseOther`（`.spherse/**` 兜底）对 LLM 可读；`agentSessions`（`sessions/**`、`sessions.migrating/**`、`sessions.db*`）、`agentMemory`（`memory/**`）与 `agentMcp`（`mcp.json`）永不可读
- 路径规范形：项目内路径先经 `@spherse/core` 的 `toProjectRelativePath` 规范化——项目内绝对路径折回相对、`\` 视为分隔符、`.` / `..` 归一，根外与盘符绝对路径拒绝；策略裁决、互斥锁 key 与 `FsPort` 入参只用规范形。OS 路径判断另用 `@spherse/core/node` 的 `resolveOsPath` / `isPathInside`（规则与消费面见 `architecture/security.md`「路径安全原语」）
- **相对路径约定**：core 对外的 `filePath` 字段（`AgentProfile`、`SkillDefinition`）与 `search_content` 结果里的 `file` 一律是项目内相对 POSIX 路径（规范形），不带项目根、不用反斜杠；browser 形态没有绝对路径概念，共享层不构造 OS 绝对路径
- 并发写：会写文件的 agent tools、DataStore 与 `project` 写门面共享 `project` 服务持有的 `FileWriteMutex`，锁 key 取规范形
  - `AGENTS.md` 更新（`updateIndex`）经写门面并持这把锁
- **二进制处理**：`read_file` / `search_content` 以 null-byte 启发式（前 8KB 采样）检测二进制——`read_file` 拒绝读取并返回提示（图片引导 `render_card`），`search_content` 静默跳过；RPC content 方法同样嗅探，二进制返回 `binary: true` + 空 content
  - 白名单文本格式（md / html / 图片含 ico）走专属 viewer，其余二进制渲染 `UnsupportedFileCard` 占位卡（`desktop` 经 `open-file-external` 提供「用默认应用打开」；`desktop` / `web` 经 `file-download` 提供「下载」——桌面端 `download-file` IPC 另存、Web 端 download 路由取回原始字节，见 `architecture/server.md` download 路由；`browser` 壳暂未提供下载通道，按钮由门控隐藏）

## 活网页数据文件（`*.data.json`）

「活网页」的数据载体：HTML 页面（UI SDK `data.*` action）与 agent（`read_data` / `query_data` / `mutate_data`）共同读写，两侧汇入 core `DataStore` 单例。SDK 侧 action 语义与限流见 `architecture/ui-sdk.md`。

- 命名约定 `{页面名}.data.json`、与 HTML 同级（约定，代码不强制）；不得位于 `.spherse/` 下——例外前缀 `.spherse/data/cards/` 仅对 agent 工具与 RPC `data.*` 方法开放，SDK host 侧一律拒绝，当前无生产写入方
- 顶层 `$` 前缀键为平台保留（如 `$manifest`）：SDK 写入拒绝、`data.keys` / `data.entries` 不返回、dot-path 寻址不可达、core `writeRaw` 抛 `ForbiddenKeyError`
- 写入不变量：tmp + rename 原子落盘、`FileWriteMutex` 锁内读-改-写、sha256 内容哈希 version + `ifVersion` 乐观锁、`idempotencyKey` 幂等（LRU 1024）、单文件 20MB 上限、变更事件携带 `origin`（sdk / agent）
- **写入粒度约定**：集合的结构性增删改走 `data.mutate`（SDK）/ `mutate_data`（agent）同一套 manifest 入口（锁内 item 级原子，并发互不覆盖）；`data.set` 仅适合单值 / 低冲突数据，整值覆盖并发写入
- agent 首次接触文件用 `read_data`（不带 path）获取 outline：结构大纲 + `$manifest` 入口签名（`name!` / `name?` 标注必填 / 可选，超 4096 字符截断）
  - 无 manifest 的存量文件降级为 outline + dot-path 局部读（数组默认 20 条分页、上限 100）+ `edit_file` / `write_file` 整文件改
- `$manifest` 由页面生成时的 agent 同源产出（`spherse-build-data-app` / `spherse-write-html` skill 约束）：
  - `queries` 声明等值过滤 / sort / dir / identity 游标分页；`mutations` 声明 append / update / remove / set + fields 类型校验 + auto 补全 uuid / nowIso + match 定位
  - 执行时锁内现场校验 manifest 健康，失配报 `manifest_stale` / `unknown_entry`（附 valid names），不信任缓存健康度
- 损坏（撕裂 JSON）报 `file_corrupted`，不自动修复；RPC `data.*` 方法把 core 的 data 错误映射为 `RpcAppError`（code 随 data 返回）：version_conflict 409、unknown_entry 404、manifest_stale 409、validation_failed 400、forbidden_key 400、file_corrupted 422

## HTML Card

`render_card` 的 result `details` 只存元数据（`cardType` / `title` / `file_path` / 尺寸），HTML 全文仅经 `onUpdate`（`tool_execution_update`）传给前端——不持久化到 DB、不占 context window。

| 来源 | 参数 | 行为 |
|---|---|---|
| 项目文件（推荐） | `file_path` | HTML 读全文注入；图片（png / jpg / jpeg / gif / webp / svg / ico）不做文本读取，前端直接 `<img>` 渲染 |
| inline | `content` | 自包含 HTML（无外部资源引用） |

- base 注入：file 模式为 `${apiBase}/preview/{dir}/`（文件所在目录），inline 模式为 `${apiBase}/preview/`（项目根）——相对资源按文件系统目录关系解析
- 尺寸参数默认 height 400 / max_width 800 / max_height 600
- 历史恢复：inline 来源从 tool call 的 `arguments.content` 重建；HTML 文件来源经 preview URL 重新加载；图片来源仅凭 `details.file_path` 按扩展名识别直接渲染
- inline 卡片提供「保存为项目文件」按钮

## Image Card

`generate_image` 接收 `prompt`（及可选 `reference_images` / `size` / `quality`），经 pi-ai 图片生成 provider（OpenRouter / Google / OpenAI / Seedream / 智谱；模型与 provider key 取自模型配置的图片分组 `models.image`，由宿主经 `models.configure({ image })` 原地写入 `models` 服务，不再读 env）生成或编辑图片。

- 图生图（`reference_images`）：支持最多 4 张项目内参考图（聊天附件 `.spherse/attachments/*`、历史生成图 `.spherse/generated-images/*` 或普通项目图片），经 `AccessPolicy.assertRead`（遵守 `aiDeniedPaths`）、单图 ≤10MB、总计 ≤20MB 与魔数校验（PNG / JPEG / WebP / GIF）后转 base64 发送；OpenRouter 原生透传、OpenAI `gpt-image-*` 走 `/images/edits` multipart、Google Gemini 走 `generateContent` `inlineData`（跳过 `thought: true` 草稿图）、Seedream 走 `image` data URI/数组；不支持图生图的模型（如 `dall-e-3`、`glm-image` 及 OpenRouter text-only 模型）由 `ModelsService` 与 provider 双重拦截明确报错
- 保存到 `.spherse/generated-images/{yyyyMMddHHmmss-UTC}-{4hex}.{ext}`——UTC 时间戳 + 随机 hex 避免并发冲突、重名重试，不使用 `FileWriteMutex`；成功返回 content 含存储路径，自动以卡片展示（无需再调 `render_card`）
- 参数按 provider 透传：OpenAI 写入 size 与 quality；Google 按模型将 `size` 归一化为 `imageConfig`（`aspectRatio` / 3.x `imageSize`）；智谱与 Seedream 仅写入 size；OpenRouter 由 `ModelsService` 剥离 `size` 与 `quality`（pi-ai 1.8 起 OpenRouter 已消费 `"1K"/"2K"/"4K"` 格式的 `size`，暂不把像素尺寸透传过去）；留空用模型默认值
- 卡片三态 generating / done / error：done 经 preview URL 加载，右上角导出按钮（`POST .../images/export` 复制到用户选择的项目内路径）；未配置模型、模型解析失败或取消（`aborted`）落 error 态
