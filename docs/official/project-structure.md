# 项目目录索引

```
spherse/
├── packages/
│   ├── core/                         # @spherse/core — 纯 TS 核心逻辑（cordis fiber + 事件的 Agent 运行时；根入口 browser-safe，Node 专属能力在 /node 子路径）
│   │   ├── README.md                 # 包级守则：架构总览、目录、新增能力步骤、插件作者规则、lint 与测试
│   │   └── src/
│   │       ├── cordis.ts             # 全仓库唯一 cordis 运行时 import 点（精确锁 4.0.0-rc.14）：再导出 Context / Service / symbols 与类型
│   │       ├── fiber-state.ts        # FIBER_STATE / FIBER_STATE_CODE / fiberStateName（cordis 的 const enum 无法经 dist 再导出，自备）
│   │       ├── index.ts              # 根入口导出（browser-safe；导出面由 __tests__/exports.test.ts 钉住）
│   │       ├── errors.ts             # 全部错误类：NotFound / Validation / AccessDenied / Conflict / ModelNotConfigured / MigrationRequired / StoreClosed / ProjectConfig* 与 data 错误（VersionConflict / ManifestStale / UnknownEntry / DataValidation / DataFileCorrupted / ForbiddenKey）；即 /errors 子路径
│   │       ├── types.ts              # 领域类型（AgentProfile / SkillDefinition / ModelSettings / ProviderCatalog 等）
│   │       ├── logger.ts             # 宿主 Logger 结构接口（pino 风格）+ createSilentLogger 兜底 + loggerOf(ctx)（把 store 日志接到 cordis logger）
│   │       ├── host/                 # 装配层：create-agent-host（app ctx + models + logger 桥）、open-project（ProjectComponent：async apply 逐个 await 子组件并校验 ACTIVE）、platform-storage（fs / sessionStore / memoryStore 三个平台服务）、presets（新项目预置 agent）
│   │       ├── services/             # 核心聚合服务
│   │       │   ├── models/           # ModelsService（app 级）：ModelCatalog + configure()（key / 自定义 provider / 图片模型原地更新）+ supportsImageInput() / generateImage() 统一图生图门控 + openai / google / zhipu / seedream 图片 provider
│   │       │   ├── project/          # ProjectService：ProjectConfigStore + SkillStore + 写门面（writeFile / writeBinaryFile / saveAttachment / deleteAttachment / appendFile / createEntry / deletePath / renamePath / copyFileWithin / assertUploadDir / uploadFile）+ upload.ts（文件名清洗 / .spherse 拒绝 / 大小写不敏感去重）+ attachments.ts（魔数校验 / 8-hex 命名 / 防删目录校验）+ AGENTS.md；持有 storage 与 FileWriteMutex；events.ts 声明 fs/changed 事件（按订阅懒启停 fsPort.watch）
│   │       │   ├── access/           # AccessService（register(rule) 返回 disposer、forAgent / serverPolicy）+ path-category / access-policy / denied-paths 纯函数 + file-tool-deps（文件工具的共享依赖与 toProjectRelative）
│   │       │   ├── agents/           # AgentsService（inject project / sessionStore）：AgentStore 聚合、agent CRUD（delete 先跑 beforeDelete 登记的步骤）；events.ts 声明 agent/*（含删除前广播的 agent/deleted 与删除后观察的 agent/delete-completed）与 session/updated 事件
│   │       │   ├── sessions/         # SessionsService（inject agents / models）：会话池、单飞 restore、会话目录查询、runConfig、delete（删会话：不等排空、立即归档）、getActiveSessionEvents；event-log（事务型/流式双路径 + seqCursor）/ fold / search；cordis-events.ts 声明 session/event 与 session/closed
│   │       │   └── session/          # SessionComponent + SessionRunner（pi Agent 唯一持有者）：events.ts（会话级事件契约）、tool-types.ts（TypeBoxAgentTool 桥接类型）、assembly.ts（贡献派发与合并）、dispatch.ts（agent/* 事件派发入口 SessionEvents）、turn-runner.ts（turn 编排）、turn.ts（命名空间工具集 / 上下文区）、with-approval / gates / control-bus、prompt-blocks、status、attachments/
│   │       ├── bridge/               # pi 桥：唯一接触 pi agent loop 的层——agent-construction（构造 Agent、pi 钩子 → 事件、releaseSessionResources）、delta-pipeline（log → sanitizer → persist → sink）、stream、summarize、agent-events
│   │       ├── plugins/              # 14 个能力组件（cordis Component：name / inject / apply）；group-tools.ts 与 group-services.ts 给出内置清单
│   │       │   ├── fs/               # read/write/edit/list/search/move/copy_file + generate_image
│   │       │   ├── skill/            # load_skill + skill-catalog block
│   │       │   ├── render/           # render_card
│   │       │   ├── agent-mgmt/       # manage_agent（写 action 经 withApproval）
│   │       │   ├── interaction/      # ask_user（问答门）
│   │       │   ├── project-config/   # manage_project_config
│   │       │   ├── web-search/       # web_search + 无 key 时隐藏工具的 stream decorator
│   │       │   ├── attachments/      # 图片附件处理器 + context projector
│   │       │   ├── time-perception/  # <time> decorator + preview transform + 提示 block
│   │       │   ├── memory/           # memory-service.ts（MemoryService：provide `memory` 服务，inject agents / project / memoryStore，per-agent 记忆 store）+ 5 个 feature 工具（经 startMemoryService 的服务句柄读写）+ memory-guide / memory-core block
│   │       │   ├── mcp/              # McpService + 连接管理 + client；turn 前合并 mcp__ 命名空间工具与 <mcp-context>（trusted 免审批）；mcp-client.ts 按需动态 import `@modelcontextprotocol/client` 与 Node 侧 stdio client（共享层唯一豁免动态 import lint 的文件）
│   │       │   ├── trigger/          # TriggerService：TriggerManager / scheduler / executor / TimerService / cron（零依赖 5/6 段 cron 解析器）；validation.ts（/trigger/validation 子路径）
│   │       │   ├── data/             # DataService（*.data.json 读写）+ read / query / mutate_data 工具；data 错误类定义在根 errors.ts，types.ts 与 index.ts re-export
│   │       │   └── compaction/       # agent/turn/after 后的上下文压缩（plan / digest / summarize / transform）
│   │       ├── store/                # 端口与全端/browser 实现：fs-port / session-port（全异步）/ memory-port（全异步）/ storage-port + jsonl-session-store（meta.json + 1 MiB 滚动不可变 seq 分片）/ jsonl-memory-store（entries.jsonl op-log + tombstone + compaction）+ opfs-fs-port（DedicatedWorker 下 appendFile 优先 createSyncAccessHandle 原地 O(1) 追加与错误截断回滚、缺 createWritable 时降级 sync handle、内部 per-path/pair/tree 两级并发锁、写原语拦截 watch 与 writable abort 防锁死）；project-config / agent-profile / agent-slug / agent-store / skill / skill-zip（browser-safe fflate + FsPort 技能 zip 安装）/ project-zip（parseMarketplaceProjectZip / parseLocalProjectZip / extractMarketplaceProjectArchive / exportProjectZip）/ trigger / mcp-config
│   │       ├── node/                 # /node 子路径（仅 server / desktop 组合根使用）：node-fs-port、sqlite-migrator（按需动态 import("node:sqlite") 一次性原子迁移存量 sessions.db / memory.db 至 JSONL）、platform-storage（createNodeStorage）、create-project、plugin-loader（外部插件）、marketplace-project（installMarketplaceProjectZip / installMarketplaceProjectZipBytes，统一走 fflate）、node-skill-install（薄包装 skill-zip）、run-command-plugin + run-command/、fs-move、os-path（OS 语义的 isPathInside / resolveOsPath，可注入 OsPathImpl）
│   │       ├── utils/                # paths（POSIX）/ path-safety（toProjectRelativePath 规范化入口 + POSIX 边界函数）/ assert-active（assertActive：装配后校验 fiber ACTIVE）/ file-write-mutex / frontmatter（基于 yaml 的 YAML frontmatter 解析与序列化）/ token-estimate / settle-within / fs-walk / binary-detect / image-mime（PNG/JPEG/WebP/GIF 魔数嗅探与 MIME↔扩展名映射）/ xml-escape / bytes / random / sha256 / zip（fflate 分片流式解压与流式打包 + EOCD/CDH/LFH 完整性校验 + 跨平台文件名编码解码与 NFC 归一化 + SKILL_ZIP_LIMITS / PROJECT_ZIP_LIMITS zip bomb 防护 + parseSingleRootZip / parseProjectZipArchive / extractArchiveToFsPort / packFsPortToZip / sanitizeZipRootFolderName）
│   │       └── __tests__/            # Vitest：cordis/（rc.14 语义探针 + 事后挂载 / 可选组随服务启停）、host/（装配契约与写门面，含 *.browser.test.ts）、services/、plugins/（含 memory/ 的 memory-service 契约、trigger/cron.test.ts）、bridge/、utils/（含 zip.test.ts、frontmatter.test.ts）、store/（端口契约与 Jsonl*Store 不变量，node + browser 双 project；skill-zip.browser.test.ts）、node/（含 sqlite-migrator.test.ts）、exports.test.ts（运行时导出清单 + 类型导出 AST 快照）
│   ├── presets/                      # @spherse/presets — 内置模板与预置静态内容
│   │   ├── README.md                 # 包级守则：sync 产物、presets.json 格式、注入流程与维护守则
│   │   ├── presets.json              # 预置 skill 与 agent 声明配置
│   │   ├── templates/
│   │   │   ├── agent-template.md     # 新 Agent 创建模板源文件
│   │   │   ├── agent-theme-template.css # Agent 聊天窗口主题模板源文件
│   │   │   ├── agents-index-template.md # 新项目 AGENTS.md 模板源文件
│   │   │   └── preset-agents/        # 预置 agent 模板源文件（<dir>.md 完整 profile，由 presets.json 的 presetAgents 声明）
│   │   ├── skills/                   # 内置 skill 源（app 内置只读，通过 SkillStore 内存合并；新项目不再注入到 .spherse/skills/）
│   │   │   ├── spherse-guide/        # Spherse 功能介绍、快速上手、目标导向使用引导与常见问题
│   │   │   │   └── SKILL.md
│   │   │   ├── spherse-create-ui-theme/ # 自定义 UI 主题创建指南
│   │   │   │   └── SKILL.md
│   │   │   ├── spherse-create-agent-chat-theme/ # Agent 聊天窗口主题创建指南
│   │   │   │   └── SKILL.md
│   │   │   ├── spherse-use-ui-sdk/    # window.spherse 注入 SDK 使用指南（action、data CRUD、api 只读 bridge、文件变化事件、运行时上下文）
│   │   │   │   └── SKILL.md
│   │   │   ├── spherse-build-data-app/ # HTML 页面与 Agent 协作的数据型应用建模指南（manifest query/mutation、上下文与写入准确性）
│   │   │   │   └── SKILL.md
│   │   │   ├── spherse-write-html/    # HTML 页面数据读写与 App 能力调用指南（charset、数据外置、window.spherse 调用）
│   │   │   │   └── SKILL.md
│   │   │   └── spherse-create-skill/ # 自定义 skill 创建指南（两层 skill 体系与 SKILL.md 格式）
│   │   │       └── SKILL.md
│   │   ├── services/
│   └── cloud/                        # 独立 Go 云端平台服务（不进 npm workspaces；一期提供 Supabase Auth GitHub OAuth BFF + Postgres 服务端 Session）
│       ├── cmd/cloud/main.go         # 服务装配入口、pgxpool 迁移、JWKS 验签初始化与优雅关停
│       ├── internal/
│       │   ├── config/               # 环境变量加载、启动强校验、TRUSTED_PROXY_CIDRS 与 return_to 防绕过白名单
│       │   ├── crypto/               # AES-256-GCM 多 key 轮换 + AAD 域隔离 + PKCE/随机原语
│       │   ├── db/                   # pgxpool（QueryExecModeExec 兼容 Supavisor 6543）、单事务 pg_advisory_xact_lock 迁移与 migrations/0001_init_cloud_sessions.sql（含 integration_test.go）
│       │   ├── supabase/             # GoTrue REST 客户端（PKCE/Refresh/Logout + token 失效错误码分类）与 ES256/RS256 JWKS 本地验签（ErrJWKSUnavailable）
│       │   ├── session/              # SessionStore 接口 + PostgresStore、SessionManager（singleflight.DoChan + 短事务租约/CAS 刷新 + 先删后通知登出 + 分批 GC）
│       │   └── httpapi/              # Go 1.22+ ServeMux 路由、CORS/有界限流/CSRF/RequireAuth 中间件、/v1/auth/* 与 /healthz、/readyz
│       ├── openapi.yaml              # 云端 HTTP 边界 OpenAPI 3.1 契约（与 @spherse/contracts cloud-auth 对齐）
│       ├── Dockerfile                # 多阶段静态 Go 构建镜像
│       └── go.mod / go.sum           # 独立 Go 模块定义
├── scripts/
│   │   │   └── sync-templates.mjs    # 模板与预置内容同步脚本（.md → .ts 常量 + presets.json → 预置常量 + skills/ → skill 源码常量）
│   │   ├── __tests__/
│   │   │   └── sync-templates.test.ts # sync-templates 输出验证测试
│   │   └── src/
│   │       ├── generated/            # 构建时由 sync-templates.mjs 自动生成（不入版本库）
│   │       │   ├── agent-template.ts
│   │       │   ├── agent-theme-template.ts
│   │       │   ├── presets.ts        # PRESET_SKILLS, PRESET_AGENTS 常量
│   │       │   ├── preset-skills.ts  # PRESET_SKILL_SOURCES 常量
│   │       └── index.ts              # 公开导出：模板内容 + 预置 skill/agent 配置
│   ├── i18n/                         # @spherse/i18n — 纯 TS i18n 基础设施
│   │   ├── README.md                 # 包级守则：翻译基准、逐条注释规范、校验命令
│   │   ├── services/
│   └── cloud/                        # 独立 Go 云端平台服务（不进 npm workspaces；一期提供 Supabase Auth GitHub OAuth BFF + Postgres 服务端 Session）
│       ├── cmd/cloud/main.go         # 服务装配入口、pgxpool 迁移、JWKS 验签初始化与优雅关停
│       ├── internal/
│       │   ├── config/               # 环境变量加载、启动强校验、TRUSTED_PROXY_CIDRS 与 return_to 防绕过白名单
│       │   ├── crypto/               # AES-256-GCM 多 key 轮换 + AAD 域隔离 + PKCE/随机原语
│       │   ├── db/                   # pgxpool（QueryExecModeExec 兼容 Supavisor 6543）、单事务 pg_advisory_xact_lock 迁移与 migrations/0001_init_cloud_sessions.sql（含 integration_test.go）
│       │   ├── supabase/             # GoTrue REST 客户端（PKCE/Refresh/Logout + token 失效错误码分类）与 ES256/RS256 JWKS 本地验签（ErrJWKSUnavailable）
│       │   ├── session/              # SessionStore 接口 + PostgresStore、SessionManager（singleflight.DoChan + 短事务租约/CAS 刷新 + 先删后通知登出 + 分批 GC）
│       │   └── httpapi/              # Go 1.22+ ServeMux 路由、CORS/有界限流/CSRF/RequireAuth 中间件、/v1/auth/* 与 /healthz、/readyz
│       ├── openapi.yaml              # 云端 HTTP 边界 OpenAPI 3.1 契约（与 @spherse/contracts cloud-auth 对齐）
│       ├── Dockerfile                # 多阶段静态 Go 构建镜像
│       └── go.mod / go.sum           # 独立 Go 模块定义
├── scripts/
│   │   │   └── check-i18n.mjs        # locale key 一致性校验脚本
│   │   └── src/
│   │       ├── types.ts              # Locale, SUPPORTED_LOCALES, DEFAULT_LOCALE
│   │       ├── catalog.ts            # 聚合 locale 文件，导出 TranslationKey
│   │       ├── translate.ts          # normalizeLocale, translate, createTranslator
│   │       ├── format.ts             # {var} 插值
│   │       ├── react.tsx             # I18nProvider, useI18n（React 子入口）
│   │       ├── locales/
│   │       │   ├── zh-CN.ts          # 简体中文（canonical catalog）
│   │       │   ├── zh-TW.ts          # 繁體中文
│   │       │   └── en.ts             # English
│   │       ├── __tests__/            # Vitest 单元测试
│   │       └── index.ts              # 主入口：纯函数 API
│   ├── sdk/                          # @spherse/sdk — 注入到 iframe HTML 的 UI SDK 运行时
│   │   ├── services/
│   └── cloud/                        # 独立 Go 云端平台服务（不进 npm workspaces；一期提供 Supabase Auth GitHub OAuth BFF + Postgres 服务端 Session）
│       ├── cmd/cloud/main.go         # 服务装配入口、pgxpool 迁移、JWKS 验签初始化与优雅关停
│       ├── internal/
│       │   ├── config/               # 环境变量加载、启动强校验、TRUSTED_PROXY_CIDRS 与 return_to 防绕过白名单
│       │   ├── crypto/               # AES-256-GCM 多 key 轮换 + AAD 域隔离 + PKCE/随机原语
│       │   ├── db/                   # pgxpool（QueryExecModeExec 兼容 Supavisor 6543）、单事务 pg_advisory_xact_lock 迁移与 migrations/0001_init_cloud_sessions.sql（含 integration_test.go）
│       │   ├── supabase/             # GoTrue REST 客户端（PKCE/Refresh/Logout + token 失效错误码分类）与 ES256/RS256 JWKS 本地验签（ErrJWKSUnavailable）
│       │   ├── session/              # SessionStore 接口 + PostgresStore、SessionManager（singleflight.DoChan + 短事务租约/CAS 刷新 + 先删后通知登出 + 分批 GC）
│       │   └── httpapi/              # Go 1.22+ ServeMux 路由、CORS/有界限流/CSRF/RequireAuth 中间件、/v1/auth/* 与 /healthz、/readyz
│       ├── openapi.yaml              # 云端 HTTP 边界 OpenAPI 3.1 契约（与 @spherse/contracts cloud-auth 对齐）
│       ├── Dockerfile                # 多阶段静态 Go 构建镜像
│       └── go.mod / go.sum           # 独立 Go 模块定义
├── scripts/
│   │   │   ├── build.mjs             # esbuild 将 src/runtime 打包为单文件 IIFE（dist/browser.js），并据此生成 SDK_SOURCE 字符串（dist/source.js）
│   │   │   └── dev.mjs               # watch：runtime 变动重建 browser.js/source.js + tsc --watch
│   │   └── src/
│   │       ├── meta.ts               # SDK_VERSION / SDK_MARK（data-spherse-sdk）/ SDK_FILENAME（__spherse-sdk.js）
│   │       ├── inject-head-script.ts # injectHeadScript() — 幂等 HTML <head> 注入（renderer 与 server 共享）
│   │       ├── types.ts              # 完整 SpherseSdk 公共类型声明（HostInfo / ConfirmOptions / EventPayloads 等）
│   │       ├── index.ts              # 公开导出：meta 常量 + injectHeadScript + export type 全量 SpherseSdk 类型面（零运行时依赖，browser-safe）
│   │       ├── runtime/              # 浏览器运行时（可读 TS，由 esbuild 打包为 IIFE）
│   │       │   ├── index.ts          # 入口：幂等守护（window.__SPHERSE_SDK__）+ 组装 window.spherse（call/fire/getRuntime/getHost + actions/data/api/events/clipboard/download/ui）
│   │       │   ├── messaging.ts      # call/fire + spherse:response 监听（event.source === window.parent、requestId 匹配、10s/60s/300s 超时）
│   │       │   ├── context.ts        # 运行时上下文种子化（window.__SPHERSE__ 同步 / spherse:runtime 异步，校验 event.source === window.parent）
│   │       │   ├── host.ts           # 宿主环境状态缓存（spherse.host 同步 getter + getHost() Promise + revision 单调防乱序）
│   │       │   ├── actions.ts        # 触发型与交互型便捷方法（openFile{float,split}/splitContent/unsplitContent/createSession/sendMessage/uploadFile/clipboard/download/ui.confirm 等）
│   │       │   ├── data.ts           # data.get/set/delete/keys/entries/mutate/query 数据存储接口
│   │       │   ├── api.ts            # api.* 只读 RPC bridge（api.call + agents/sessions(含 listProject/get/messagesPage/search)/content/fileTree 子命名空间）
│   │       │   ├── events.ts         # events.on 订阅 API（file:update{path|prefix} / navigate / host:change / session:update / agent:update）+ spherse:event 分发与 pagehide 清理（校验 event.source === window.parent、深度防逃逸与 .spherse 屏蔽）
│   │       │   └── fetch-proxy.ts    # Browser Opaque 降级模式下的相对 GET/HEAD fetch 代理（校验 event.source === window.parent，按 window.__SPHERSE_FETCH_PROXY__ 开关，经 postMessage 请求宿主读取）
│   │       └── __tests__/
│   │           ├── message-helper.ts          # 测试辅助：以 event.source === window.parent 派发 MessageEvent
│   │           ├── inject-head-script.test.ts # injectHeadScript + 打包产物（SDK_SOURCE）断言
│   │           ├── messaging.test.ts          # postAction/fire/call（resolve/reject/超时/来源校验/并发 requestId 匹配）
│   │           ├── context.test.ts            # 运行时种子化（window.__SPHERSE__ 同步 + spherse:runtime 异步 + waiter 队列）
│   │           ├── host.test.ts               # host/getHost 缓存、revision 乱序保护与失败重试单测
│   │           ├── actions.test.ts            # actions（clipboard/download/ui.confirm/splitContent/openFile 等）单测
│   │           ├── api.test.ts                # api.call 与全部 agents/sessions/content/fileTree 快捷方法单测
│   │           ├── data.test.ts               # data.get/set/delete/keys/entries/mutate/query 单测
│   │           ├── events.test.ts             # 文件（path/prefix + .spherse 屏蔽）/导航/宿主/会话/Agent 事件订阅、定向分发与幂等取消
│   │           └── fetch-proxy.test.ts        # 相对 fetch 代理、204/304 空体处理与绝对 URL 直通单测
│   ├── rpc/                         # @spherse/rpc — RPC 协议运行时（整包 browser-safe；子入口分层隔离 renderer bundle 图：root 只有 client，./host 是连接与派发面，./registry 是两级注册与挂载函数，./methods 是方法组基座，./bus 是共享通道组件，./model-settings 是模型配置单实现，./marketplace 是市场拉取客户端）
│   │   ├── README.md                # 包级守则：入口分层表、方法组放置判据（项目级 / 宿主级 / 可选组）、契约测试与 mountGroup
│   │   └── src/
│   │       ├── index.ts             # root 入口：RpcClient / RpcCallError / TypedRpcClient / createTypedRpcClient 与 RpcTransport 等类型
│   │       ├── client/              # → 子路径 `.`：client（RpcClient：call/sub/snapshot/event 派发 + probe 转发 + onReopen/onClosed）、transport（RpcTransport 接口，WS / postMessage 的统一抽象，probe? 可选）、typed-client（方法名/参数/返回按 rpcMethodSchemas 静态推导，result 运行时 parse）
│   │       ├── host/                # → ./host（宿主与 Worker 的连接 / 派发面）：dispatcher（RpcDispatcher：beforeCall → 项目级索引 → 宿主级表）、connection（RpcConnectionHandler：帧解析/分发/ping-pong/chat sub-unsub/bus sub-unsub/close 帧收口（释放订阅，之后忽略该连接的帧），socket 只要求 send）、errors（RpcAppError + toAppError，后者包内使用不导出）、ports（RpcChatHub / RpcLogger / RpcProjectInfo / RpcBusSource 等端口类型）、version（SERVER_VERSION / API_VERSION）
│   │       ├── registry/            # → ./registry（两级注册与挂载）：registry（RpcRegistry 的 methods / channels 两张表，登记是登记方 fiber 的 effect）、define（defineProjectGroup / defineAppGroup / defineChannel / defineChannels / projectMethodIndex / assertDisjointMethodNames / assertRpcMountable；方法组按对象键直连 rpcMethodSchemas[name].params；子路径只导出其中的 defineProjectGroup / defineAppGroup / defineChannel / projectMethodIndex / assertDisjointMethodNames）、attach（attachAppRpc / attachProjectRpc / closeProject）、bus-source（createRpcBusSource）
│   │       ├── methods/             # → ./methods（browser-safe 方法组基座，16 组）：项目级 sessions-group / agents-group / content-group / settings-project-group / debug-group / skills-group / skills-marketplace-install-group + 可选 mcp-group / memory-group / triggers-group / data-group；宿主级 connection-group / chat-group / settings-global-group / skills-marketplace-group / marketplace-group
│   │       │   └── shared/          # 组间共享辅助：errors（invalidParams / mapMemoryError / toDataAppError 错误映射）、file-content（readFileContent / walkDir）
│   │       ├── marketplace/         # → ./marketplace（browser-safe 市场 HTTP 客户端）：client（createSkillMarketplaceClient / createProjectMarketplaceClient：30s 缓存、in-flight 去重、同源 SSRF 校验、ReadableStream 字节限额、默认不加自定义头免 CORS preflight）、prompts（createPromptMarketplaceClient / promptFallbackChain：语言回退链、整链 404 → AppNotFound）
│   │       ├── bus/                 # → ./bus（共享通道组件）：agent-session-channels（agent / session 两通道合一个组件）、trigger-channel（可选）、fs-watch-channel（订阅 fs/changed，过滤与映射到 fs-watch 通道）、disposers
│   │       ├── model-settings/      # → ./model-settings（模型配置单实现）：normalize（归一化 / key 合并 / applyModelSettings）、store（createModelSettingsStore：applyUpdate 异步且串行）、port（createModelSettingsPort）、run-config-fanout（createRunConfigFanout）
│   │       ├── chat/                # → ./chat（只导出 ChatSessionHub）与 ./chat-wire-projector
│   │       │   ├── index.ts         # ./chat 入口：只导出 ChatSessionHub
│   │       │   ├── chat-session-hub.ts  # ChatSessionHub：channel 注册表（按 SessionsService 句柄身份 + sessionId）+ admission + closeRuntime / close 收口
│   │       │   ├── chat-channel.ts      # ChatChannel：单 session 生命周期状态机、lease 计数、run 序列化
│   │       │   ├── chat-replay.ts       # attach 握手顺序与 open-turn 反向扫描的纯函数
│   │       │   ├── chat-run-snapshot.ts # RunSnapshot：在飞消息窗口 / 执行中工具 / 控制事件的快照压缩
│   │       │   ├── chat-wire-projector.ts # ChatWireProjector：落库事件 → wire 事件翻译（另有 ./chat-wire-projector 子路径）
│   │       │   ├── chat-errors.ts       # RuntimeClosedError / ChannelClosedError
│   │       │   └── classify-run-error.ts # run 错误分类（MODEL_NOT_CONFIGURED / AUTH_ERROR / PERMANENT / TRANSIENT）
│   │       ├── testing.ts           # ./testing 子路径：mountGroup（单组 + 桩服务的挂载辅助；handler 级测试，server 测试也用）
│   │       └── __tests__/           # groups/{project,app}/（每个基座组对真实 core 的契约测试）、marketplace/（marketplace-client 单测）、registry-*.test.ts（注册机制 / 可选组生命周期 / hub 身份）、host/（dispatcher 路由与错误码、连接层帧与订阅）、client/、chat/、model-settings/、bus-channels、method-schema-map（基座 79 / server 专属 1 / browser 专属 6）、exports.test.ts（导出面快照：10 个子路径的运行时导出与类型导出）；不在本包 tsc 范围内
│   ├── contracts/                   # @spherse/contracts — 跨进程边界 wire 协议（HTTP/WS schema + parser）
│   │   └── src/
│   │       ├── index.ts              # 聚合 schemas 与类型 re-export，包唯一入口
│   │       ├── common.ts             # okResponse/errorResponse、parseContract/parseApiResponse
│   │       ├── agents.ts             # AgentProfile/AgentSummary、AgentList/Raw/Create/Update Response、MCP（mcpServerConfig/AgentMcpResponse）、AgentMemory Response
│   │       ├── sessions.ts           # SessionInfo、SessionList/Messages Response、SessionMessagesPage（分页信封）、SessionSearch（消息搜索命中）
│   │       ├── content.ts            # FileEntry、FileEntries、ContentResponse、StatResponse
│   │       ├── file-tree.ts          # FileTreeResponse
│   │       ├── upload.ts             # UploadResponse（{ path, bytes, renamed }）与 UPLOAD_ERROR_CODES（FILE_TOO_LARGE）
│   │       ├── attachments.ts        # MAX_ATTACHMENT_BYTES（5MB）、chatAttachment（含可选正宽高）、attachmentUploadResponse（含 mimeType）、attachmentDeleteRequest、imageExportRequest
│   │       ├── project-zip.ts        # MAX_PROJECT_ZIP_BYTES（100MB）与 PROJECT_ZIP_ERROR_CODES（FILE_TOO_LARGE / MISSING_PROJECT_CONFIG / QUOTA_EXCEEDED）
│   │       ├── settings.ts           # ProviderCatalog、ModelSettingsRequest/Response（write-only key）、AiAccess/WelcomePage/Theme Request/Response
│   │       ├── trigger.ts            # TriggerEntry、TriggerCreate/Update 请求、List/Log Response
│   │       ├── skills.ts             # SkillDefinition（含可选 version）、SkillSummary、SkillListResponse
│   │       ├── marketplace.ts        # MarketplaceSkillEntry、MarketplaceManifestResponse
│   │       ├── project-marketplace.ts # MarketplaceProjectEntry（含 category）、MarketplaceProjectManifestResponse、ProjectMarketplaceInstallRequest（{name, version, destDir?}）与 InstallResponse（{projectRoot, projectId?}）
│   │       ├── prompt-marketplace.ts # MarketplacePromptEntry（含 category 与 content 全文）、MarketplacePromptManifestResponse（含 language）
│   │       ├── debug.ts              # TurnContextSnapshot、SessionEventLog（session 事件日志导出）
│   │       ├── connection.ts         # ConnectionInfoResponse、ProjectListResponse、ProjectInfoResponse（connection 域）+ ProjectMethodCapabilities / ConnectionCapabilitiesResponse（connection.capabilities）
│   │       ├── preview.ts            # PreviewTicketResponse + parsePreviewTicketResponse（POST /api/projects/:projectId/preview-ticket 契约）
│   │       ├── cloud-auth.ts         # 云端认证边界契约（CloudAuthProvider / CloudAuthUser / CloudAuthMeResponse / CloudAuthErrorResponse + parseCloudAuthMeResponse）
│   │       ├── data.ts               # DataRead / DataQuery / DataMutate / DataWrite Response（RPC data.* 结果）
│   │       ├── bus.ts                # bus scope 事件 payload（agent / session / fs-watch / debug / trigger）+ parseTriggerServerEvent
│   │       ├── rpc.ts                # RPC frame envelope（call / sub / unsub / ping / close ↔ result / snapshot / event / pong）+ parser、chatScope / busScope 解析、RpcErrorCode、BUS_CHANNELS、GLOBAL_BUS_PROJECT_ID（进程级 bus scope 的 projectId 约定 `__global__`）
│   │       ├── rpc-methods.ts        # rpcMethodSchemas 与 RpcMethodName：全部 RPC 方法的 params / result schema（TypedRpcClient 与全部 RPC 方法组 params 的单一权威来源）
│   │       ├── websocket.ts          # chat scope 契约：chatServerEvent / chatReplayEvent schema + parseChatServerEvent / parseChatReplayEvent、chatClientMessage（出站消息词汇）、ErrorEventCode；不含心跳（ping / pong 在 rpc.ts 的 frame 层）
│   │       └── __tests__/            # 契约测试（正向通过 / 负向抛 Invalid payload + Fastify coercion 兼容）；connection-capabilities-contract（capabilities schema 与方法表绑定）、rpc-global-bus-scope（GLOBAL_BUS_PROJECT_ID 的 wire 值、scope 往返与 rpc 模块导出面快照）
│   ├── server/                       # @spherse/server — Fastify API 层
│   │   └── src/
│   │       ├── index.ts              # createMultiProjectServer()（选项 auth / port / appVersion / modelSettingsPath / rpcDebug）：创建 logger、Fastify 实例、ChatSessionHub 与 ProjectRegistry；装配模型配置（store / applyModelSettings / fanout / 端口）与两级 RPC（attachAppRpc → assertDisjointMethodNames）；组合 auth / cors / host-guard 中间件；装配中途失败走 rollbackServerStartup；返回 MultiProjectServer（含 close() 唯一关停入口）。导出 ProjectRegistry / createNodeModelSettingsStore / serverCloseBudgetMs / DEFAULT_SERVER_PORT；类型 MultiProjectServer / CreateServerOptions / ServerCloseOptions
│   │       ├── errors.ts             # HttpError 与 badRequest / forbidden / notFound 工厂、errorMessage（全局 errorHandler 的错误来源）
│   │       ├── server-info.ts        # SERVER_VERSION / API_VERSION 再导出 + setAppVersion / getAppVersion（connection info 与宿主级 connection 组的 appVersion 配置读它）
│   │       ├── middlewares/          # 请求边界防护三件套（onRequest hook，均由 index.ts 装配）
│   │       │   ├── auth.ts           # token 与项目级 Scoped Preview Ticket 校验（Bearer/query/__ticket/__auth + timingSafeEqual）+ registerAuthHook
│   │       │   ├── cors.ts           # 认证制 CORS（preflight 反射放行，有效主 token 设 ACAO Origin，有效 preview ticket 设 ACAO *）
│   │       │   └── host-guard.ts     # Host 校验（静态集合 + 动态注册，返回 HostGuard 管理动态 host）
│   │       ├── logger.ts             # createServerLogger()：pino multistream（pretty + debug bus stream），composition root
│   │       ├── preview-tickets.ts    # PreviewTicketManager（项目级只读预览票据签发/校验/吊销，4h TTL，单项目上限 16，timingSafeEqual）+ redactPreviewUrl（日志脱敏）
│   │       ├── registry.ts           # ProjectRegistry：Map<projectId, ProjectRecord{projectId, handle, rpc}>（冻结；handle 是 OpenProjectHandle，rpc 是项目级方法表与通道表），项目 register（createProject → attachProjectRpc，removal barrier + pending 去重）/ remove（closeProject 收口 hub 与项目 fiber，并触发 onProjectRemoved 吊销 preview ticket）
│   │       ├── model-settings.ts    # createNodeModelSettingsStore：模型配置的 Node 文件适配器（同步读写 models.text/image + customProviders + 明文 key，tmp+rename 原子写；文件不存在静默回退默认，读 / 解析 / 归一化失败记 warn 回退默认）；store / 端口 / applyModelSettings 本体在 @spherse/rpc/model-settings
│   │       ├── shutdown.ts           # closeMultiProjectServer()：hub → registry.removeAll → fastify.close → host.dispose 的关停顺序、阶段超时与失败隔离；rollbackServerStartup()（装配失败回滚）；serverCloseBudgetMs()（阶段数 × 超时，供 desktop 推导看门狗）
│   │       ├── marketplace.ts        # 市场域 Node 薄包装（基于 @spherse/rpc/marketplace，注入 User-Agent 与 env URL 覆盖）：skills 单例（SPHERSE_MARKETPLACE_MANIFEST_URL）+ projects 单例（SPHERSE_PROJECT_MARKETPLACE_MANIFEST_URL）+ 服务端 destDir 校验与 installMarketplaceProjectZipBytes 落盘
│   │       ├── prompt-marketplace.ts # 提示词模板市场 Node 薄包装（基于 @spherse/rpc/marketplace 的 createPromptMarketplaceClient，注入 User-Agent 与 env SPHERSE_PROMPT_MARKETPLACE_BASE_URL 覆盖）
│   │       ├── routes/               # 资源面与 connection 路由（业务 API 全部走 /ws/rpc）：preview/download/upload/attachments/images 长期保留 + connection
│   │       │   ├── index.ts          # registerAllRoutes 聚合
│   │       │   ├── connection.ts     # 连接信息、项目列表与项目 info（web 壳 packages/web 仍经 REST 消费，待其切 RPC 后删除）
│   │       │   ├── preview.ts        # HTML 文件预览服务
│   │       │   ├── download.ts       # 任意类型文件下载（GET /api/projects/:projectId/download/*，octet-stream + Content-Disposition attachment，流式；.git/node_modules 段 403）
│   │       │   ├── images.ts         # 图片导出 API（POST /api/projects/:projectId/images/export，将生成的图片复制到项目目标路径）
│   │       │   ├── attachments.ts    # 通用附件上传/删除 API（POST/DELETE /api/projects/:projectId/attachments，图片落盘 .spherse/attachments/）
│   │       │   └── upload.ts         # 通用文件上传 API（POST /api/projects/:projectId/upload/*，multipart 单文件 → 目标目录，per-route 100MB 上限，经 project 写门面 assertUploadDir / uploadFile 落盘）
│   │       ├── rpc/                  # 业务 API 主通道（/ws/rpc：JSON-RPC + 事件双通道；dispatcher / 连接处理器 / 挂载函数与基座组来自 @spherse/rpc，本目录只放宿主专属组、通道与装配）
│   │       │   ├── index.ts          # 域门面：只再导出 handleRpcWebSocket
│   │       │   ├── groups.ts         # server 的 RPC 组与通道清单：projectRpcGroups（基座项目级 10 组 + rpc-skills-install）、projectRpcChannels（均来自 @spherse/rpc/bus：agent+session / trigger / fs-watch）、appRpcGroups（基座宿主级 5 组）、appRpcChannels（debug）与项目级配置
│   │       │   ├── dispatch-inputs.ts # createDispatchInputs：把 registry 与两级方法表汇成 dispatcher 输入（appMethods / projectMethods / resolveProject），/ws/rpc 与调试网关共用
│   │       │   ├── ws-rpc.ts         # 装配：createRpcCore（dispatch 输入 + RpcBusSource + hub）→ rpcDebug 为真时注册调试网关 → /ws/rpc 每连接 RpcDispatcher + RpcConnectionHandler
│   │       │   ├── debug-gateway.ts   # POST /api/rpc-debug：HTTP 直调全部 RPC 方法；仅 CreateServerOptions.rpcDebug === true 时注册（desktop 传 !app.isPackaged），供 curl/Postman、E2E 与契约测试调试
│   │       │   ├── skills-install-group.ts # rpc-skills-install（项目级，inject project）：skills.install（Node 本地 zip 路径安装）
│   │       │   └── debug-channel.ts       # rpc-debug-channel（宿主级 debug 通道）：接入 lib/debug-sink 的 debug 订阅表
│   │       ├── lib/
│   │       │   └── debug-sink.ts     # debug 订阅注册表 + createDebugBusStream（pino multistream 的 debug 订阅广播流，无 Fastify/ws 依赖；logger 与 rpc/debug-channel.ts 共同消费）
│   │       └── __tests__/            # server 单测：路由与 RPC 方法组契约（write-facade-contract / rpc-session-change-events / registry-contract / rpc-channels / ws-rpc 等，不 mock 被测方法）、组合根（create-server：端口绑定回退、启动时按已存模型配置扇出 runConfig）、hub 关停、回滚、鉴权、rpc-debug 网关；测试辅助 test-core.ts（openTestProject：真实 core 项目 + 项目级 RPC）与 rpc-test-support.ts（mountProjectGroup / mountAppGroup / createDispatcher / callMethod）；不在本包 tsc 范围内
│   ├── app/                          # @spherse/app — 共享 React renderer（前端源码，被 desktop/web 消费）
│   │   ├── README.md                 # renderer 架构、状态边界、编码规范与验证清单
│   │   ├── index.html                # renderer 入口 HTML（vite 入口）
│   │   ├── vitest.config.ts          # Vitest 单元测试配置（排除 e2e 目录）
│   │   ├── components.json           # shadcn/ui 配置（Base UI base + Tailwind v4 + alias）
│   │   └── src/
│   │       ├── App.tsx               # App shell：路由 Outlet、设置弹窗、全局初始化（项目恢复、bus 初始化、重连补偿）
│   │       ├── main.tsx              # renderer 入口，挂载 QueryClientProvider 与 RouterProvider
│   │       ├── router.tsx            # React Router Hash Router 路由表
│   │       ├── styles.css            # Tailwind CSS v4 + shadcn 语义 token（单一 token 体系）
│   │       ├── lib/
│   │       │   ├── api.ts            # ApiClient / GlobalApiClient 接口、ApiError、createAuthedFetch、buildWsUrl、附件上传响应 schema（接口与通用件；RPC 实现在 lib/rpc/api-adapter.ts）
│   │       │   ├── semver.ts         # semver 解析与比较（parseSemver/isValidSemver/compareSemver，市场技能版本比较用）
│   │       │   ├── agent-markdown.ts # Agent 定义 Markdown 生成/解析辅助
│   │       │   ├── project-key.ts    # project path → URL projectKey 生成
│   │       │   ├── tool-registry.ts  # 前端权限分组元数据（TOOL_GROUPS：读取文件/写入文件/独立工具）
│   │       │   ├── types.ts          # 前端类型
│   │       │   ├── electron-api.ts   # 全局 Window.electronAPI 类型声明（类型来自 @shared/electron-api）
│   │       │   ├── use-project-navigation.ts # 项目级导航 hook（back 不跨项目边界，模块级 per-project 历史栈，pending back + dropFromProjectNavHistory；栈 key 剥离 ?messageId 定位参数）
│   │       │   ├── route-params.ts    # 聊天定位路由参数（?messageId=<seq>）解析与剥离纯函数
│   │       │   ├── tab-target.ts     # 内容区 tab target 纯函数（key/url/规范化/持久化校验/路径段匹配/邻居选择）
│   │       │   ├── nav-state.ts      # 路由 location.state 约定（closeTab/closedUrl/replaceTab/skipLeaveGuard）解析
│   │       │   ├── file-name.ts      # 文件显示名（basename / 去扩展名，点文件与无扩展名保持原样），tab 与 chat 快捷链接共用
│   │       │   ├── session-title.ts  # 会话显示标题（title 缺省回落 updatedAt 本地时间），侧栏与 tab 共用
│   │       │   ├── use-connection.ts  # useApiClient(projectId) / useGlobalApiClient()（无 projectId 的全局 client，项目市场/提示词模板市场用）/ useConnection() — 基于 app-store connection 派生 ApiClient
│   │       │   ├── categories.ts    # 市场分类 chips 归并/过滤纯函数（deriveCategories/filterByCategory，泛型 { category } 条目），项目市场与提示词模板市场共用
│   │       │   ├── connect-payload.ts # 连接 payload 编解码（桌面端 buildConnectUrl 生成 QR 链接 ↔ web 端 parseConnectPayload 解析 base/token/targetPath）
│   │       │   ├── pwa-update.ts     # PWA 深度刷新（clearStaticCacheAndReload：update → SW 清 workbox 缓存 ack → unregister → reload；web 壳 settings 与版本拦截层经 `@spherse/app/pwa-update` 复用）
│   │       │   ├── urls.ts            # 官网域派生的集中 URL 常量（WEB_APP_URL/DOCS_URL/DOWNLOAD_PAGE_URL）
│   │       │   ├── ws/                # 通用 WS 连接抽象：ws-connection.ts（WsConnection 状态机——idle/connecting/open/waiting-backoff/failed/fatal/closed、心跳 awaitingPongSince、退避重试、probe——发 ping 后 5s 内无任何帧即关闭；RPC 传输 lib/rpc/ws-transport.ts 的底层状态机）
│   │       │   ├── rpc/               # RPC 客户端装配：shared.ts（getSharedRpcClient 动态 token + authority 保护、disposeSharedRpcClient / disposeOtherSharedRpcClients / reconnectSharedRpcClientIfNeeded 与 local runtime 隔离）、ws-transport.ts（RpcWsTransport：WS 版 RpcTransport，maxRetries: 10、fatalCloseCodes、RpcCloseInfo 终态透传、reconnect() 与 failed 态 probe() 恢复）、api-adapter.ts（createRpcApiClient / createRpcGlobalApiClient：RPC 方法 → ApiClient，透传 ApiError.rpcCode，结果经 parseApiResponse）
│   │       │   ├── feature-registry.ts # 四维 Feature Gate 规则表（surface × viewport × pointer × runtimeCapabilities，另支持可选 channels）与 isStaticFeatureEnabled / isFeatureEnabled / matchesRuntimeCapabilities（Fail-Closed） / getFeatureEnv
│   │       │   ├── use-feature.ts     # React Feature Gate hook（按 rule.viewport / rule.pointer / rule.requiresRuntime 按需 useSyncExternalStore 订阅）
│   │       │   ├── host-bridge.ts     # HostBridge 契约（Surface = "desktop" | "web" | "browser"、StartupPolicy、ProjectHostApi.openMode 与各可选宿主子 API，含 auth?: AuthHostApi 与 previewSandbox?: PreviewSandboxHostApi）
│   │       │   ├── html-sandbox.ts   # 内嵌 HTML 沙箱变换纯函数（OPAQUE/CROSS_ORIGIN sandbox 常量、函数 replacer 注入 runtime/SDK/fetch-proxy/base、Browser Opaque 降级 DOMParser 安全资产重写）
│   │       │   ├── trusted-event.ts  # 审批按钮 isTrusted 校验辅助（isTrustedInteraction）
│   │       │   ├── lazy-with-retry.ts # React.lazy 包装器：动态 chunk 加载失败单次延迟重试 + sessionStorage 冷却保护单次刷新
│   │       │   ├── feature-gate.structure.test.ts # 架构守卫：零死 Feature Flag + 禁止业务代码直接访问/解构 bridge.surface
│   │       │   ├── utils.ts          # shadcn/ui cn() 工具
│   │       │   └── localstorage/
│   │       │       └── last-route.ts # per-project lastRoute localStorage helper（spherse:last-route:<projectId>）
│   │       ├── context/
│   │       │   └── project-context.tsx # ProjectProvider / useProjectCtx — project scope 的 ctx 注入（projectId/projectRoot）
│   │       ├── queries/                 # TanStack Query 基础设施：client、key factory（projectQueryKeys 项目级 + marketplaceQueryKeys / connectionQueryKeys 全局）、capabilities（connection.capabilities WeakMap 两级合并解析、prefetchConnectionCapabilities、set/clear facade 与 Fail-Closed QueryCache 按需布尔快照 hook）、project/content/skills/marketplace-projects/marketplace-prompts（含 promptLanguageFromLocale locale→资产语言码映射）/welcome-page/custom-side-panel/theme-settings/triggers 服务端状态
│   │       ├── stores/
│   │       │   ├── app-store.ts          # 打开项目集合、当前项目（含 lastOpened 排序）、Electron IPC 动作
│   │       │   ├── project-data-store.ts # 前端运行时投影（当前仅 initialMessage 交接）
│   │       │   ├── app-ui-store.ts       # 应用级临时 UI 状态（settings 弹窗、全局搜索弹窗 open 状态）
│   │       │   ├── settings-store.ts     # 应用级偏好 store：locale 与 tabsEnabled 走 bridge.prefs、theme/debugTools/closeToTray 走 bridge.desktopPrefs（仅 desktop）
│   │       │   ├── side-panel-store.ts   # side panel pinned/hover 折叠机制（全局 UI 状态，localStorage 持久化）+ 移动端 mobileOpen 滑出态（与桌面解耦）
│   │       │   ├── custom-side-panel-store.ts # 自定义侧边面板激活态（per-project，缺省显示，localStorage spherse:custom-side-panel:active-by-project 仅存显式关闭）
│   │       │   ├── preview-ticket-store.ts # 项目级 Scoped Preview Ticket 内存 store（readyEpoch 防静默续签闪烁、clearProject 随项目关闭清理）
│   │       │   └── bus-store.ts          # bus 域 store：经共享 RPC client（动态 token + 串行绑定锁 + 代次守卫）订阅 bus scope，按 (projectId, channel) 派发并透传 failed/fatal 状态
│   │       ├── layouts/
│   │       │   ├── ConnectionCapabilitiesBridge.tsx # App 级运行期能力同步桥：监听连接/项目集合/重连拉取 connection.capabilities（瞬态错指数退避重试、-32601 停重试、同 baseUrl 换 token 保缓存）写入全局 QueryCache
│   │       │   ├── PreviewTicketBridge.tsx # 项目级 Scoped Preview Ticket 签发/半 TTL 静默续签/退避重试/重连补签桥（挂 ProjectRuntimeBridges）
│   │       │   ├── ProjectScope.tsx      # 项目工作区 layout route（真嵌套路由），挂 ProjectProvider + Outlet 与项目级 hook；注册 Cmd/Ctrl+P 全局搜索快捷键并渲染 GlobalSearchDialog
│   │       │   ├── ProjectRuntimeBridges.tsx # 项目级桥纯挂载 fragment（FeatureGate manager + 各自治 bridge）
│   │       │   └── project-lifecycle.ts  # closeProjectCascade：项目关闭级联清理单一入口（structure test 强制清理面完整）
│   │       ├── hooks/
│   │       │   ├── useSidePanel.ts       # side panel pinned/hover/mobileOpen 状态合并派生 + clickAway props
│   │       │   ├── useCustomTheme.ts
│   │       │   ├── useDismissable.ts
│   │       │   ├── media-query-store.ts # 单例 matchMedia 订阅引擎（同步初值、boundMatchMedia 变更自动重绑、可选 addEventListener?.）
│   │       │   ├── use-viewport.ts     # 统一视口原语：Viewport ("wide" | "narrow"，768px 断点)、useViewport / getViewport / subscribeViewport
│   │       │   ├── use-pointer.ts      # 统一指针原语：Pointer ("fine" | "coarse")、usePointer / getPointer / subscribePointer
│   │       │   ├── use-element-width.ts  # ResizeObserver + useLayoutEffect 同步测量容器宽度（SplitLayout 与 chat Composer 共用）
│   │       │   ├── useAgentBusRefresh.ts # bus agent_updated 事件刷新 agent 列表；useSessionBusRefresh 订阅 session_updated 刷新会话列表（跨端同步）
│   │       │   ├── useBusSubscription.ts # bus 事件订阅 hook
│   │       │   └── useReconnectedSync.ts # bus 重连回调（resync 补偿）
│   │       ├── ui-sdk/
│   │       │   ├── UiSdkBridge.tsx       # 自治集成组件：从 ProjectContext 派生 client，统一挂载 action / event / preview-fetch bridge 与 SdkConfirmDialog
│   │       │   ├── SdkConfirmDialog.tsx  # 宿主确认弹窗（展示容器来源、z-[110] 高于全屏卡片，由 useSdkConfirmStore 驱动）
│   │       │   ├── confirm-store.ts      # 串行独占确认弹窗 store（含项目切换 / iframe 卸载自动取消）
│   │       │   ├── host-snapshot.ts      # 宿主环境快照派生（封装 bridge.surface 读取、theme/locale/viewport/pointer/container/capabilities）
│   │       │   ├── iframe-registry.ts    # SdkIframeRegistry（WeakMap<MessageEventSource, { projectId, baseDir, container, sandboxOrigin }>）、useSdkIframeRef（useLayoutEffect 同步元数据）与 onSdkIframeUnregister
│   │       │   ├── types.ts              # ActionContext, ActionHandler 类型
│   │       │   ├── registry.ts           # registerAction / dispatchAction
│   │       │   ├── rate-limit.ts         # per-iframe WeakMap 频率限制（通用 30/min + 白名单豁免 + download 10/min + ui.confirm 6/min）
│   │       │   ├── respond.ts            # request-response 回复工具（requestId → spherse:response postMessage，按 targetOrigin 定向回包）
│   │       │   ├── use-spherse-message-listener.ts # postMessage → dispatchAction 桥梁（校验 SdkIframeRegistry + 单帧 entry.sandboxOrigin，超限/未知 action 明确回包）
│   │       │   ├── use-preview-fetch-bridge.ts # Browser Opaque 降级模式的 spherse:preview-fetch 代理桥（校验 SdkIframeRegistry + 单帧 entry.sandboxOrigin + 权威 entry.baseDir 解析 + 32 并发限流）
│   │       │   ├── use-dispatch-action.ts # 组件内调用 UI SDK action 的薄 hook（懒拼装 ActionContext 与运行期能力，收敛手拼 ctx）
│   │       │   ├── event/
│   │       │   │   ├── use-event-bridge.ts      # event control listener + fs-watch / session / agent bus 路由 + navigate / host:change 喂送
│   │       │   │   ├── subscription-registry.ts # iframe 订阅、过滤（file:update path/prefix + .spherse 屏蔽）与定向投递（含 navigate / host:change sticky 回放）
│   │       │   │   ├── navigate.ts              # 路由 → navigate payload 派生（welcome/chat/file/browser，瞬态返回 null）
│   │       │   │   ├── types.ts                 # subscribe/unsubscribe/push 协议类型
│   │       │   │   └── file-update.ts           # 文件路径规范化（path/prefix）、.spherse 屏蔽、payload 校验与 300ms 去抖
│   │       │   ├── index.ts              # barrel export + handler side-effect import
│   │       │   └── handlers/
│   │       │       ├── clipboard.ts      # clipboard.writeText（写入系统剪贴板，1MB 上限）
│   │       │       ├── confirm.ts        # ui.confirm（串行独占确认框，confirm_busy 先判不消耗限流配额，300s 超时）
│   │       │       ├── create-session.ts # 创建会话并导航，支持 float 参数直达浮窗（窄屏降级为跳转 chat page）
│   │       │       ├── download.ts       # download（文本/Blob 导出下载，20MB 预检、安全文件名与危险扩展名黑名单，经 host saveBlob）
│   │       │       ├── float-content.ts  # 将指定文件以浮窗打开（窄屏降级为跳转 content page）
│   │       │       ├── float-session.ts  # 将指定会话移入浮窗（窄屏降级为跳转 chat page）
│   │       │       ├── host.ts           # host.get（返回当前 iframe 视角的宿主环境快照）
│   │       │       ├── open-chat.ts      # openChat 工具：按 featureEnv 判定 floating-chat 决定 setFloatingChat 或 navigate 到 chat page
│   │       │       ├── open-file.ts      # 在 Content Browser 打开文件（支持 float 浮窗与 split 分窗，不可用时回落主视图）
│   │       │       ├── send-message.ts   # 向已有会话发送消息并导航，支持 float 参数与 request-response（session_busy / bad_request 反馈）；已浮窗会话不导航；窄屏 float 降级为跳转
│   │       │       ├── split-content.ts  # 在分窗打开文件（content-split-pane 关闭或窄屏回落主视图）
│   │       │       ├── unfloat-content.ts # 关闭指定文件的浮窗
│   │       │       ├── unfloat-session.ts # 取消浮窗
│   │       │       ├── unsplit-content.ts # 关闭内容分窗
│   │       │       ├── data.ts           # data.get/set/delete/keys/entries/mutate/query（大小写无关屏蔽 .spherse）
│   │       │       ├── upload-file.ts    # uploadFile：卡片 Blob 落盘项目目录（按 file-upload 门控，三端开放；扩展名白名单、.spherse 拒绝、后端 file_too_large 透传）
│   │       │       ├── emit-agent-trigger-event.ts # emitAgentTriggerEvent：按 agent-trigger 门控后经 RPC bus.emitTriggerEvent 派发
│   │       │       └── api.ts            # api.call 只读 RPC bridge（13 个 op 白名单，Object.hasOwn 校验，转发 ApiClient）
│   │       ├── features/
│   │       │   ├── agent-trigger/        # Agent 触发器弹窗、表单、列表与运行日志，含 running 运行态 feature store 与 TriggerEventBridge（trigger 域唯一事件接线：查询失效 + 运行态 + 通知）
│   │       │   ├── agent-memory/         # Agent 记忆弹窗（开关 + 核心记忆编辑 + 长期条目搜索/编辑/删除，右键菜单入口）
│   │       │   ├── agent-session-list/   # Agent/session 分组列表，含 SearchFileField 与折叠状态 feature store
│   │       │   ├── agent-dialog/         # Agent 创建/编辑 Dialog（AgentDialogForm 双 tab 表单、ModelConfigField、ToolPicker、PathListField、TimePerceptionField、agent-markdown 序列化）+ PromptTemplatesDialog（提示词模板市场：分类 chips + 卡片网格 + 详情视图 + 一键复制，经全局 marketplace/prompts API 加载）
│   │       │   ├── chat/                 # 对话 feature；model/ 放 Entry 归约、历史合并、MessageGroup 组装与卡片投影，runtime/ 放 session store、link/recovery/lifecycle/queue 等运行时模块，hooks/ 放 UI hooks，lib/ 放 diff/format-time 纯函数，utils/ 放图片压缩（compress-image）；根目录保留页面组件、气泡组件（UserBubble/AssistantBubble/ToolItemView/ThoughtBlock/ToolCards）、runtime context、chat 专属类型与附件 UI（AttachmentBar/MessageAttachments）
│   │       │   ├── content-browser/      # 文件浏览、预览（HTML/markdown/image）、编辑（useLeaveGuard：useBlocker 未保存离开守卫）、复制路径/刷新、冲突提示，ContentQueryBridge 集中处理 fs-watch/reconnect 缓存失效；二进制文件拦截渲染占位卡 UnsupportedFileCard（desktop 经 open-file-external 提供「用默认应用打开」，desktop/web 经 file-download 与 downloadFile/saveBlob 提供「下载」）；ReadOnlyContentBrowser 供分窗只读复用（与 ContentBrowser 共用 Header / ContentBody / useContentViewState），find-scope + FindScopeRoot 限定 Cmd+F 作用域
│   │       │   ├── debug-tools/          # 调试菜单（开发模式或设置开启 debugToolsEnabled 时显示）+ Streaming Log 悬浮面板 + TurnContextDialog（session 事件日志查看器：类型搜索/展开/复制，附当前 turn context 下载）
│   │       │   ├── floating-chat/         # 浮动聊天窗口（Portal overlay、主题隔离），复用 components/floating-frame；含 useFloatingSessionId
│   │       │   ├── floating-content-browser/ # 浮窗内容浏览器（多窗口、复用 ContentView 只读渲染 + components/floating-frame），含 useFloatedFilePaths；从文件树右键「浮窗」触发
│   │       │   ├── global-search/     # 项目内全局搜索弹窗（command palette 风格 Dialog，聊天/文件两组结果；Cmd/Ctrl+P 与 project panel 空白处右键唤出；聊天命中跳转 chat 路由 ?messageId= 定位）
│   │       │   ├── onboarding/           # 新用户引导页（无项目时 `/` 路由）：desktop 展示「打开或创建项目 / 逛逛项目市场」，browser（`openMode === "create-name"`）展示「创建空项目（复用 BrowserCreateProjectDialog）/ 逛逛项目市场 / 导入备份」；右上角工具条（有已打开项目时 ProjectSwitcher + 设置 + DebugTools）保留切换/关闭项目与非项目内设置入口
│   │       │   ├── project-panel/         # 项目侧栏（AgentSessionList/UserFilePanel/SkillPanel 薄组合层 + 底部 ProjectPanelFooter 工具条：ProjectSwitcher 项目切换下拉（项目列表/当前项目操作含 browser 专属「备份当前项目」二级子菜单：完整备份经 FullBackupConfirmDialog 二次警示确认、仅备份分享模板直接导出/添加项目「市场」、按 `openMode` 区分的「从本地打开或创建 / 从本地创建」与 browser 专属「从备份导入」，自治读 app-store、useProjectActions 与 useProjectZipActions，挂各设置与市场 Dialog）+ DebugTools/WebDisconnectButton/pin/设置按钮，pin 经 pinToggle prop 可选注入；use-project-actions/use-project-zip-actions/ProjectAvatar/FullBackupConfirmDialog 同目录），作为 SidePanel 的静态 flex child；激活自定义侧边面板时内容区整体替换为 CustomSidePanel（iframe），footer 始终可见；空白处右键唤出全局搜索
│   │       │   ├── project-market/       # 项目市场 Dialog（顶部分类 chips「全部」+ 动态归并 + 卡片网格；按 bridge.project.openMode 分支：desktop 选目录 → install(destDir) → openProjectAtPath → 导航，browser 一键 install（无 destDir）→ refreshProjects → setActiveProject → 导航，含关窗/重开防串态与并发锁），分类归并/过滤复用 lib/categories
│   │       │   ├── side-panel/           # 项目工作区左侧滑动单元：宽屏（useViewport() === "wide"）渲染 ProjectPanel（含底部工具条）为同一 transform 容器（pinned/hover 滑入滑出，pin 状态经 pinToggle prop 传入）；窄屏（viewport === "narrow"，768px 断点）改为左下角浮动按钮 + 常驻 CSS 滑动面板（translate-x + backdrop，关闭态 inert），由解耦的 mobileOpen 状态控制
│   │       │   ├── user-file-panel/      # Files section（SidebarGroup + AI 读取限制 dialog），复用 base components/file-tree（uploadsEnabled 由 file-upload 门控）
│   │       │   ├── web-disconnect/       # web 断开连接按钮（icon/panel 两种形态 + AlertDialog 确认；内部按 remote-connection && Boolean(bridge.clearConnection) 自门控，断开 = clearConnection + reload；项目面板底部工具条与 web 壳连接页经 `@spherse/app/web-disconnect` 复用）
│   │       │   ├── split-pane/           # 内容区分窗（由 content-split-pane 门控，全端宽屏可用）：target.ts（复用 TabTarget，声明可支持的 kind，当前仅 file）、store.ts（每项目 { target, ratio }，localStorage spherse:content-split）、SplitLayout（左栏恒在 + 分隔条 + 右栏）、SplitPaneView（按 kind 分发，file → ReadOnlyContentBrowser）、SplitRouteBridge（「移动」/「回到主窗口」导航到达后提交）、useOpenSplit / useReturnSplit 等命令 hook
│   │       │   ├── tabs/                 # 内容区标签栏：store.ts（每项目 tab 列表，localStorage spherse:tabs）、TabBar（首页固定首 tab、拖拽排序由 usePointer() === "fine" 门控）、TabContextMenu（右键菜单「关闭其他标签页」，含首页）、TabRouteBridge（路由派生 upsert / 关闭 / 替换）、useCloseActiveTab / useCloseDeletedFileTabs / closeOtherTabs（feature 内部）
│   │       │   ├── skill-panel/          # Skills section（三点菜单：技能市场由 skill-marketplace 门控 / 本地安装由 skill-local-install 门控 / 创建技能全端开放 + CreateSkillDialog + 条件渲染的 MarketplaceDialog + marketplace-state 卡片状态推导），复用 base components/file-tree（rootPath=".spherse/skills"）
│   │       │   ├── settings/             # 设置弹窗（models/image/general/help/about 全平台 + mobile 由 mobile-access 门控 + account 由 cloud-auth 与 bridge.auth 双守门控；AccountPanel 展示 GitHub 登录/账号态/退出；AuthNoticeBridge 挂 App 根消费 OAuth 回调并先验真再提示；general 含 locale 与多标签页开关（通用偏好），theme/debugTools/closeToTray 由 desktop-prefs 与 bridge.desktopPrefs 双守显隐；about 中 UpdateChecker 按 app-updater / pwa-cache-update / remote-connection 分别展示对应端状态；模型配置经 RPC `settings.getModels` / `settings.updateModels`——write-only key：已配置条目输入框禁用、断开后解禁，configured 徽标，disconnect 显式清除；文本 tab 含默认模型 + 思考强度选择 ThinkingLevelField、高级采样参数、自定义 OpenAI 兼容供应商 CustomProviderDialog）、更新检查 hook（useUpdateChecker reducer + 挂载恢复归位，受 app-updater 门控）与 UpdateChecker 组件、UpdateNoticeBridge（自动检测发现新版 → 全局右下角 toast，App 根挂载）、类型与测试
│   │       │   ├── welcome-page/         # 项目首页渲染（HTML iframe / 图片）+ WelcomePageQueryBridge（project.yaml fs-watch/reconnect → welcome-page 查询失效，ProjectRuntimeBridges 挂载）
│   │       │   ├── custom-side-panel/    # 自定义侧边面板：透明 iframe 占满 ProjectPanel（preview 路由 + fs-watch 防抖刷新）+ CustomSidePanelQueryBridge（project.yaml fs-watch/reconnect → custom-side-panel 查询失效，ProjectRuntimeBridges 挂载）
│   │       │   ├── project-settings/     # 项目设置弹窗集合
│   │       │   │   ├── welcome-page-settings/ # 项目首页路径设置弹窗
│   │       │   │   ├── side-panel-settings/   # 自定义侧边面板路径设置弹窗
│   │       │   │   └── theme-settings/        # 项目主题 CSS 编辑弹窗 + ThemeQueryBridge（fs-watch/reconnect → theme-settings 查询失效，ProjectRuntimeBridges 挂载）
│   │       │   └── text-selection-session/ # 划选文本后发起会话；useSelectionSessionHandlers 自取 agents 与可发送的当前会话（左栏 chat 路由 + 浮窗会话）
│   │       ├── pages/
│   │       │   ├── ChatPage.tsx          # Chat 路由 page，从 URL :sessionId 解析 session/agent 后渲染 Chat；?messageId=<seq> 驱动消息定位（useLocateMessage 自动加载+滚动高亮后清参）
│   │       │   ├── ContentBrowserPage.tsx # Content 路由 page，从 ?path= 查询参数渲染 ContentBrowser
│   │       │   ├── OnboardingPage.tsx    # App index 路由 page，re-export onboarding 引导页（无项目时显示）
│   │       │   └── WelcomePagePage.tsx   # Project index 路由 page，渲染 WelcomePage 空状态
│   │       ├── components/
│   │       │   ├── SandboxedHtmlFrame.tsx # 统一内嵌 HTML iframe 隔离渲染组件（Desktop/Web Opaque、Browser 独立 Sandbox Origin 与 Opaque 自动降级；WelcomePage / CustomSidePanel / ContentView 共用）
│   │       │   ├── ui/                   # shadcn/ui 本地基础组件（Base UI 底层原语）与 TreeRow 等通用 UI 样式组件
│   │       │   ├── file-tree/            # 可复用文件树基础组件（FileTree + 树模型 + controller hook + 通用 dialog），支持可选 rootPath/emptyLabel/onFloatFile/floatedFilePaths/uploadsEnabled（拖拽上传：目录行/文件行/空白区三处落点，dnd.ts 同步快照与文件夹过滤；右键菜单「上传文件」点击式入口：目录行→该目录、文件行→父目录，共享隐藏 input），被 user-file-panel 与 skill-panel 共用
│   │       │   ├── floating-frame/       # 通用浮动窗口 chrome（拖拽/调整大小、titlebar、close），由 floating-chat 与 floating-content-browser 复用；hookPrefix 参数生成各自 data-*-float-* 主题钩子
│   │       │   └── markdown-content/     # Markdown 渲染域：MarkdownContent（统一静态渲染组件，plain 模式用于用户消息）、StreamingMarkdown（流式块级 memo + 渐出渲染器）、markdown-components（共享插件与组件映射）、split-markdown-blocks（围栏/列表/引用安全块切分）、rehype-stream-fade（纯只读分词/代码行渐出 rehype 插件）、CodeBlock、markdown-code-text（代码块文本抽取）、remark-plain-structure（plain 模式 remark 插件：list/table/thematicBreak 还原为带字面标记的文本行，保序号/行结构）
│   │       └── test/                    # 组件测试共享工具：render.tsx（renderWithProviders + createTestQueryClient）、capabilities.ts（ALL_RUNTIME_CAPABILITIES + seedFullConnectionCapabilities）、host-bridge.ts（createMockHostBridge）、match-media.ts（stubMatchMedia）、mock-web-socket.ts（createMockWebSocket）、rpc.ts（FakeRpcTransport + installFakeRpc / mockSharedRpcClient：经真实 RpcClient 回放 RPC 帧）、bus.ts（bus 事件 mock：stubMockBusSocket / connectMockBus / emitBusEvent / bumpBusResumedAt / teardownMockBus）、jest-dom.d.ts（vitest matcher 类型入口）
│   ├── desktop/                      # @spherse/desktop — Electron 桌面壳（main/preload/electron 基础设施）
│   │   ├── electron.vite.config.ts   # electron-vite 配置（main + preload + renderer，renderer root 指向 ../app）
│   │   ├── electron-builder.yml      # electron-builder 打包配置（appId、DMG、NSIS、extraResources、publish GitHub Releases）
│   │   ├── playwright.config.ts      # Playwright E2E 测试配置
│   │   ├── vitest.config.ts          # Vitest 单元测试配置（排除 e2e 目录）
│   │   ├── resources/
│   │   │   └── tray/                 # 托盘图标（trayTemplate*.png macOS 模板图、tray*.png Windows/Linux，含源 SVG；打包经 extraResources 只取 PNG）
│   │   ├── shared/
│   │   │   └── electron-api.ts       # Electron IPC 类型契约（renderer 与 main 共享，renderer 经 tsconfig @shared 别名引用）
│   │   ├── electron/
│   │   │   ├── bootstrap.ts          # Electron 入口引导：dev 环境重定向 userData，拿到单实例锁后加载 main（否则退出）
│   │   │   ├── main.ts               # Electron 主进程：app.whenReady 后 fixPath（打包版 PATH 修复）→ await migrateLegacySettings（async，完成后才启动 server）→ ensureServer → 窗口与右键菜单 → 注册全部 IPC → syncTray → 启动延迟静默更新检查；挂关闭至托盘拦截与退出处理
│   │   │   ├── fix-path.ts           # 打包版 PATH 修复：仅 packaged + darwin/linux，spawn 用户登录 shell（$SHELL -lic 'echo $PATH'，TERM=dumb，3s 超时）拉取登录 shell 的 PATH，剥离 ANSI/控制字节后按去重保序前置合并进 process.env.PATH（dev/test/win32 no-op，失败保留原 PATH 不阻断启动）；修复 GUI 进程不继承 shell PATH 导致 stdio MCP server（uvx/npx/python）找不到可执行文件
│   │   │   ├── preload.ts            # contextBridge，IPC 白名单（含更新检查 main→renderer 事件订阅）
│   │   │   ├── updater.ts            # 更新检测：OSS latest.json 清单 + compareVersions + 平台 downloadUrl 解析（三平台统一检测源）；Windows in-app 后台下载：从 manifest URL 派生 generic feed（setFeedURL，arm64 走 latest-arm64.yml channel）→ checkForUpdates → downloadUpdate（CancellationToken），installUpdate 静默安装重启；electron-updater 事件仅转发下载生命周期（progress/downloaded/error）；silent 检测不改写交互状态、downloading/downloaded 期间抑制；startAutoUpdateChecks 调度（启动 5s + 每小时 tick，≥24h 且用户活动时静默检测）
│   │   │   ├── unsafe-location.ts    # 项目路径「易失区」判定：getUnsafeZoneRoot 计算更新时会被覆盖清空的目录（win32 = dirname(process.execPath)，NSIS 卸载器 RMDir /r $INSTDIR 作用域；darwin = .app bundle 目录；dev/linux 无，dev 下 SPHERSE_UNSAFE_ZONE env 可覆盖供 E2E 指定），isInsideUnsafeZone 经 @spherse/core/node 的 isPathInside 判断（OS 语义，可注入 OsPathImpl；打开项目 IPC 弹警告框用）
│   │   │   ├── ipc/                  # IPC handler 注册，按业务域拆分
│   │   │   │   ├── index.ts          # registerAllIpc 聚合
│   │   │   │   ├── guard.ts          # handleMainFrameIpc：全部 ipcMain 通道统一校验 event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame
│   │   │   │   ├── project.ts        # 项目选择（SPHERSE_E2E_SELECT_DIRECTORY seam 可注入测试目录）、server 启停、打开项目持久化、打开项目文件夹（仅允许已打开项目根路径）、用默认应用打开文件（openFileExternal）；confirmUnsafeLocation 对安装目录内路径弹警告框（默认取消），restore-projects 恢复后对存量易失区项目每会话弹一次迁移警告
│   │   │   │   ├── open-file-path.ts # isInsideAnyOpenProject 路径校验辅助（openFileExternal handler 使用，经 @spherse/core/node 的 isPathInside 校验路径在已打开项目内）
│   │   │   │   ├── host-prefs.ts       # 通用偏好（locale）与桌面专属偏好（theme/tabs/debugTools/closeToTray）get/save IPC（save 后 syncTray）
│   │   │   │   ├── updater.ts        # 更新检查 IPC（check/download/install/cancel/get-state/get-app-version/open-external）
│   │   │   │   ├── skill.ts          # 技能 zip 安装原生文件选择器（select-skill-zip）
│   │   │   │   ├── context-menu.ts   # 文本框原生右键菜单：webContents 'context-menu' 事件（isEditable 门控，editFlags 控制 enable，i18n 本地化 undo/redo/cut/copy/paste/selectAll）
│   │   │   │   ├── debug.ts          # 开发模式 debug 动作
│   │   │   │   └── mobile.ts         # 移动端访问 IPC（get/enable/disable/regenerate-token/restart-tunnel/set-mode/set-public-domain）+ tunnel 状态推送；quick 模式自动启动 cloudflared，manual 模式仅暴露端口 + 用户自填域名
│   │   │   ├── tunnel/                # Cloudflare Quick Tunnel 集成（移动端远程访问中继，仅 quick 模式使用）
│   │   │   │   ├── provider.ts        # TunnelProvider / TunnelSession 抽象接口（预留未来扩展）
│   │   │   │   ├── cloudflare-provider.ts # Cloudflare Quick Tunnel 实现：spawn cloudflared tunnel --url、stdout 抓取 *.trycloudflare.com URL、packaged 二进制路径解析
│   │   │   │   └── manager.ts         # TunnelManager 单例：start/stop/restart 状态机 + onStateChange 事件订阅
│   │   │   ├── window.ts             # BrowserWindow 创建与管理（含 will-navigate / setWindowOpenHandler / will-attach-webview 导航与弹窗锁）
│   │   │   ├── quit-handlers.ts      # 退出编排：常规优雅关闭（隧道停止 5s + server 分阶段关闭；看门狗由 gracefulShutdownWatchdogMs() 推导 = 隧道 5s + serverCloseBudgetMs() + 2s 余量，现为 37s）与更新安装快路径（before-quit-for-update——electron-updater 对 Electron 内置 autoUpdater emit——隧道 1s、跳过 server 优雅关闭、app.exit(0) 收尾）双路径
│   │   │   ├── lifecycle.ts          # 唯一退出标志（beginQuit/isQuitting + 更新专用 beginUpdateQuit/isUpdateQuit），供优雅退出与关闭拦截共用
│   │   │   ├── tray.ts               # 关闭至托盘：托盘创建/销毁与菜单（syncTray）、主窗口 close 拦截、showMainWindow（含 macOS Dock 显隐）
│   │   │   ├── server.ts             # server 实例管理（ensure/restart/stop：恒带 serverToken 鉴权、modelSettingsPath 注入与 rpcDebug: !app.isPackaged）+ 动态 host 重放（syncAllowedHosts）
│   │   │   ├── server-assembly.test.ts # server 装配契约测试（真实 @spherse/server + /api/rpc-debug；覆盖 project 写门面与 sessions 服务，不 mock 被测方法）
│   │   │   ├── settings.ts           # electron-store 封装（hostPrefs/mobileAccess/openProjects/lastActiveProject/serverToken 顶层 key）+ applyThemeSource + getModelSettingsPath
│   │   │   └── migrate-legacy-settings.ts # 启动迁移（async）：旧顶层 settings key 拆分到 model-settings.json（经 @spherse/server 的 createNodeModelSettingsStore 异步落盘）/hostPrefs/mobileAccess 后删除（幂等，先触发 serverToken 提升；任一步失败保留旧 settings 待下次重试）
│   │   └── e2e/                      # Playwright E2E 测试
│   │       ├── helpers/
│   │       │   ├── electron.ts       # Electron 应用启动辅助（测试项目创建、app launch）
│   │       │   ├── file-tree.ts      # 文件树 E2E 测试辅助（项目创建、app launch）
│   │       │   ├── chat.ts           # Chat E2E 测试辅助（mock agent 项目、mockRpcChat 在 RPC 轨上 mock chat scope、会话 API）
│   │       │   ├── chat-history.ts   # Chat history E2E 辅助（默认 JSONL event log 播种 + seedLegacySqliteHistorySession 存量迁移测试夹具）
│   │       │   └── rpc-real.ts       # 真实 RPC 轨 E2E 辅助（stub LLM、rpcCall 经 /api/rpc-debug 直调、启动 App 并收集 RPC 帧）
│   │       ├── agent-dialog.spec.ts  # Agent 对话框搜索文件 E2E 测试
│   │       ├── agent-quick-links.spec.ts # 快捷链接 E2E 测试（桌面浮窗存活 / 移动端滑出面板 toggle）
│   │       ├── app-launch.spec.ts    # App 启动验证 smoke test
│   │       ├── close-to-tray.spec.ts # 关闭至托盘 E2E（默认隐藏不退出、单实例二次启动唤回、关闭开关后关窗退出）
│   │       ├── packaged-smoke.spec.ts # 打包产物冒烟测试（SPHERSE_SMOKE=1 门控：启动 electron-builder unpacked 二进制，验证 renderer 挂载 + server /health + 版本号；release CI 在 arch 匹配的 matrix job 上必跑）
│   │       ├── chat-streaming-resilience.spec.ts # Chat streaming 切换 session/后台流式/E2E WebSocket mock
│   │       ├── chat-history-render.spec.ts # Chat history 渲染 E2E 测试（全事件类型 fixture + retried/withdrawn 淘汰语义）
│   │       ├── chat-retry.spec.ts    # Chat 错误与重试 E2E（失败响应的 retry-last；pre-prompt 失败的 error 事件走 resend）
│   │       ├── chat-v2-replay.spec.ts # Chat v2 游标重放 E2E（断线期间的 run 经 since 重放；重放与快照去重）
│   │       ├── chat-withdraw.spec.ts # Chat 撤回 E2E（server 确认后移除末轮；撤回失败不露出重试）
│   │       ├── project-close.spec.ts # 项目关闭 E2E 测试（streaming 中关闭断连 runtime、重启后干净重开）
│   │       ├── unsafe-location-guard.spec.ts # 易失区拦截 E2E 测试（SPHERSE_UNSAFE_ZONE + SPHERSE_E2E_DIALOG_RESPONSE seam：拒绝/确认 open-project、存量项目启动警告）
│   │       ├── project-marketplace.spec.ts # 项目市场 E2E 测试（stub manifest server + SPHERSE_PROJECT_MARKETPLACE_MANIFEST_URL + SPHERSE_E2E_SELECT_DIRECTORY seam：菜单 → 市场 → 下载 → 项目打开）
│   │       ├── prompts-marketplace.spec.ts # 提示词模板市场 E2E 测试（stub server + SPHERSE_PROMPT_MARKETPLACE_BASE_URL：agent dialog 入口 → 模板列表 → 复制 → 详情 → 返回）
│   │       ├── file-tree.spec.ts     # 文件树 E2E 测试（展开折叠、创建删除、溢出截断）
│   │       ├── agent-list.spec.ts              # Agent 列表展开折叠与会话重命名 E2E 测试
│   │       ├── floating-chat.spec.ts            # 浮窗聊天 E2E 测试（浮窗/关闭/拖动/调整大小/项目切换）
│   │       ├── content-split-pane.spec.ts       # 内容区分窗 E2E 测试（header / 右键分窗、拖动比例、重载与切项目恢复、删除结束、分窗划词发送至左栏会话）
│   │       ├── content-tabs.spec.ts            # 内容区标签栏 E2E（打开/切换/关闭、重载恢复、删除文件关 tab、未保存守卫、右键「关闭其他标签页」）
│   │       ├── data-json-selective.spec.ts     # 活网页数据文件 E2E（20 路并行 SDK 写入不丢数据、data.mutate manifest 原子变更、`$` 前缀键拒写）
│   │       ├── floating-content-browser.spec.ts # 浮窗内容浏览器 E2E（右键浮窗、滚动、关闭、多浮窗、HTML 预览、双击标题回主窗口）
│   │       ├── global-search.spec.ts  # 全局搜索 E2E（右键 / 快捷键唤出、分组结果、跳转与定位）
│   │       ├── rpc.spec.ts           # RPC 轨 E2E（启动查询全走 RPC、chat 经 RPC 流式、reload 重放、abort、run_command 审批往返、心跳）
│   │       ├── settings.spec.ts      # 设置 E2E（provider key 经 server API 保存并在重启后保留；连接第二个 provider 不丢已有 key）
│   │       ├── text-selection-session.spec.ts  # 划选会话 E2E 测试
│   │       ├── ui-sdk.spec.ts          # UI SDK postMessage action E2E 测试
│   │       ├── iframe-sandbox-security.spec.ts # 内嵌 HTML iframe 沙箱隔离 E2E（验证 HtmlCard / ContentView opaque origin、parent/IPC/token 阻断与 Scoped Preview Ticket）
│   │       ├── ui-sdk-data-crud.spec.ts # UI SDK data CRUD key-value 持久化 E2E 测试
│   │       ├── ui-sdk-html-card.spec.ts # UI SDK HTML 卡片 E2E（iframe 收到含当前 sessionId 的运行时上下文）
│   │       ├── unsupported-file-download.spec.ts # 不支持文件占位卡 E2E（下载原始字节、保留「用默认应用打开」）
│   │       └── ui-sdk-bridge.spec.ts   # 注入式 @spherse/sdk 桥接 E2E 测试（window.spherse.* 暴露面 / fire 导航 / call 往返 / api.* HTTP 桥接 resolve+reject / navigate 订阅回放）
│   ├── browser/                      # @spherse/browser — 浏览器本地版壳（Web Locks 单实例门禁 + DedicatedWorker 内跑完整 runtime，无 server 进程）
│   │   ├── .env.example              # 本地开发环境变量示例（VITE_CLOUD_API_BASE_URL、VITE_SANDBOX_ORIGIN、VITE_SANDBOX_ALLOWED_HOST_ORIGINS）
│   │   ├── vite.config.ts            # Vite（react + tailwind + browserResourcePlanePlugin：dev/preview 托管 /src/sw/index.ts 与 /sandbox/{bridge.html,sandbox-sw.js} 并对穿透的 api/projects/ 返 404；alias 仅 `@`→app/src 与 `@spherse/i18n` dist；worker 与 build 把 `@modelcontextprotocol/client/stdio` 和 `node:*` 标为 external；worker.format es；产物固定输出 sw.js 与零外链自包含 dist/sandbox/{bridge.html,sandbox-sw.js}；base 由 SPHERSE_BROWSER_BASE 注入）
│   │   ├── src/
│   │   │   ├── main.tsx              # Web Locks 单实例门禁启动（未获锁渲染 SingleInstanceGate；被接管时先置 Worker 终态栓并断开 RPC 客户端、切换暂停页、等待 Worker 优雅关停后释放锁）+ 注入 local transport 工厂 + BrowserHostBridge + createAppRoot + SW 注册（生产 /sw.js module，检测 navigator.serviceWorker 可用性）
│   │   │   ├── SingleInstanceGate.tsx # 多开拦截与被接管暂停页 UI（blocked / taken-over 双模式，「在此标签页接管」「重试」「在此标签页重新打开」，接入 @spherse/i18n 与语义 token）
│   │   │   ├── opfs-lock-retry.ts    # OPFS 跨线程瞬态读/锁错（NoModificationAllowedError / NotReadableError）指数退避重试辅助（供导出与预览共用）
│   │   │   ├── storage-scope.ts      # 从 import.meta.env.BASE_URL 派生 storageKeyScope、opfsStorageScope 与归一化 assetBase（prefs / last-active-project / OPFS 前缀 / Web Lock / cloud-auth BroadcastChannel 共用）
│   │   │   ├── project-export.ts     # exportBrowserProjectZip（段级校验 OPFS 项目路径、只读存在性探测，包装 opfs-lock-retry 后经 core exportProjectZip 按 `full` / `template` 双模式流式打包为 Blob，按 255 UTF-8 字节上限生成 `spherse项目备份-` 前缀下载文件名）
│   │   │   ├── channel.ts            # resolveBrowserChannel：根据 MODE / loopback / BROWSER_ENV / BASE_URL 判定 local / dev / prod 发布通道
│   │   │   ├── auth/cloud-auth.ts    # createBrowserAuthApi：对接 services/cloud /v1/auth/*（credentials: include、@spherse/contracts 校验、初始化期剥离回调参数、BroadcastChannel 跨标签同步与静默刷新；未配 VITE_CLOUD_API_BASE_URL 返回 undefined）
│   │   │   ├── sandbox/              # Browser 2A 独立 Sandbox Origin 预览隔离层：config.ts（VITE_SANDBOX_ORIGIN 解析与本地 localhost↔127.0.0.1 推导）、opfs-preview.ts（OPFS 预览读取、toProjectRelativePath + serverAccessPolicy + ALLOWED_EXTENSIONS + Range/ETag + SVG CSP + opfs-lock-retry 整块快照重试）、bridge.ts（独立 Origin 隐藏桥接帧，经 bridgeSecret + SW ack 投递 MessagePort）、host-sandbox.ts（createBrowserPreviewSandbox：per-tab hostId/bridgeSecret、端口轮换排水、5s 超时自动降级 Opaque 与 cardRegistry）
│   │   │   ├── host-bridge-browser.tsx # BrowserHostBridge（surface "browser"、channel、project.openMode "create-name"、baseUrl=origin、previewSandbox、openExternal 协议白名单、project API 走 RPC browser.* / connection.* 与本地 OPFS ZIP 导入/导出、非 prod 时可选装配 auth）
│   │   │   ├── client/instance-lock.ts # Web Locks 单实例排他锁（400ms 宽限防 F5 误报、按 storageKeyScope 隔离、缺失或 SecurityError/NotSupportedError 时安全降级）+ BroadcastChannel 主动接管协调（共享 tabId 过滤自身广播、pagehide 先停 Worker 再释锁）
│   │   │   ├── client/runtime-transport.ts # RpcWorkerTransport + RuntimeWorker（统一 DedicatedWorker；postMessage 对象帧，structured clone 透传 Blob；处理 spherse-worker-error / 启动超时 / 运行期异常并重置端点以允许重试；幂等 shutdown 协议与 shutDown 终态栓防失锁后复活；pagehide 直接终止 Worker）
│   │   │   ├── worker/               # Runtime DedicatedWorker 侧：index（顶层同步监听 spherse-worker-shutdown 控制帧 + 挂载 self → BrowserRpcApp.create，初始化失败回发 spherse-worker-error 并按引用重置 appPromise）+ rpc-app（每 worker 一个 createAgentHost + 模型配置 store / 端口 + ChatSessionHub + @spherse/rpc/marketplace 三市场客户端注入 + attachAppRpc（含共享 marketplaceGroup） / assertDisjointMethodNames + 幂等 dispose() 优雅关停）+ registry（BrowserProjectRegistry：OPFS 持久注册表，new + await load()；透传项目级 RPC config（挂载共享 skillsMarketplaceInstallGroup）；openProject（OpfsFsPort + 默认 JSONL store）→ attachProjectRpc → 串行 persistUpdate 回写，全部成功才进 records、失败销毁项目 fiber；installFromZip / importFromZip 支持市场与本地 ZIP 解压至 OPFS（跳过旧 SQLite sessions.db* / memory.db*，名称与目录解耦避让 -2..，校验并重生成非法/冲突 projectId，失败完整回滚）；remove 走 closeProject 且不依赖落盘成功；closeAll() 优雅关闭全部已开项目但不修改磁盘注册表）+ opfs-json（按文件名串行队列 + flushOpfsJsonWrites + createWritable/Safari createSyncAccessHandle 降级）+ logger + polyfills（Buffer shim）+ methods/（browser 专属组：attachments-group 的 attachments.*、content-upload-group 的 content.upload（20MB 上限 + QuotaExceededError 映射）、browser-projects-group 的 browser.createProject / importProject / removeProject；index.ts 是 barrel）
│   │   │   ├── __tests__/            # 单测：cloud-auth.node.test.ts、sandbox-config.node.test.ts、opfs-preview.node.test.ts、opfs-lock-retry.node.test.ts、host-groups.node.test.ts、project-registry*.node.test.ts、instance-lock.browser.test.ts、opfs-json.browser.test.ts、marketplace.browser.test.ts、project-import-export.browser.test.ts、worker-rpc*.browser.test.ts、runtime-transport.browser.test.ts、project-registry.browser.test.ts
│   │   │   └── sw/
│   │   │       ├── index.ts          # 宿主资源面 SW：拦截 /api/projects/:id/preview/*，拒绝所有 navigate 与 document/iframe/frame/object/embed 请求（403），仅放行图片/主题 CSS/媒体等非文档子资源走 opfs-preview
│   │   │       └── sandbox-sw.ts     # 独立 Sandbox Origin SW：拦截 /__host/:hostId/api/projects/:projectId/preview/* 与 __card/:cardId，按精确 bridge URL + bridgeSecret 管理 MessagePort 并支持休眠自动续连
│   │   ├── vitest.config.ts          # vitest 双 project：node（*.node.test.ts）与 browser（*.browser.test.ts，playwright chromium）；testTimeout 配在各 project 内
│   │   └── e2e/                      # playwright chromium e2e（真实 SW/OPFS/DedicatedWorker：壳冒烟 + 无 SharedWorker/SW 与未知 hash 启动 + 双标签页 Web Locks 拦截与接管 + 文件上传 + 项目 ZIP 导出/重导入 round-trip + 资源面断言集）
│   ├── web/                          # @spherse/web — Web 版本壳 / 移动端 PWA（GitHub Pages：prod 部署到 /web/ 随发版，dev 分支部署到 /dev/web/；构建产物路径无关，`WEB_ENV=dev` 注入 manifest/title Dev 标识）
│   │   ├── vite.config.ts            # Vite + vite-plugin-pwa（manifest + generateSW app shell precache + cleanupOutdatedCaches + importScripts 注入 sw-update-handler.js）+ manualChunks（vendor-react/vendor-markdown）
│   │   ├── index.html                # 入口 HTML（theme-color / apple-mobile-web-app / viewport-fit=cover 元数据）
│   │   ├── public/                   # PWA 静态资源
│   │   │   ├── favicon.svg
│   │   │   ├── sw-update-handler.js  # SW 消息处理（SPHERSE_CLEAR_STATIC_CACHE：清 workbox-* 缓存 + skipWaiting + ack，消息串与 app/src/lib/pwa-update.ts 成对维护）
│   │   │   └── icons/                # PWA 图标（pwa-192/512、maskable-512、apple-touch-icon，从 desktop/build 派生）
│   │   ├── pages-assets/404.html     # GitHub Pages SPA fallback（/web、/dev/web → 补尾斜杠，其余 → /）
│   │   └── src/                      # Web 版本专属源码
│   │       ├── main.tsx              # 注入 WebHostBridge 调 createAppRoot
│   │       ├── host-bridge-web.tsx   # HostBridge 的 Web 实现（HTTP+localStorage 子集：prefs 走 spherse:prefs 并迁移旧 spherse:settings、token 探活、clearConnection 断开清理）
│   │       ├── version-guard.tsx     # web 版本协商（对比 server /api/connection/info 的 appVersion 与 __SPHERSE_WEB_VERSION__：incompatible 挂拦截层；patch-mismatch 且 web 落后（isWebOutdated）时 toast 附「立即更新」深度刷新）
│   │       ├── version-block-overlay.tsx # 版本不兼容拦截层（「刷新页面」走 pwa-update 深度刷新清缓存重建 SW；重新连接清 localStorage）
│   │       └── pages/
│   │           ├── MobileConnectPage.tsx # 连接页 shell（模式切换、连接流程、URL 参数自动连接、connecting 态）
│   │           └── connect/          # 连接页子模块：ScanPanel（应用内扫码 + 二维码图片识别兜底）、ManualPanel（手动输入表单）、qr-decode.ts（BarcodeDetector/jsQR 解码纯函数）
│   ├── landing/                      # @spherse/landing — GitHub Pages 项目介绍页（自定义域名 spherse.mengru.work）
│   │   ├── vite.config.ts            # 标准 Vite 构建配置（base: "/"，自定义域名根路径部署）
│   │   ├── vitest.config.ts          # 单测配置（jsdom 环境，release.ts 下载链接解析逻辑）
│   │   ├── index.html                # 入口 HTML
│   │   ├── public/                   # 静态资源（截图、主题 CSS）
│   │   │   ├── CNAME                # GitHub Pages 自定义域名声明（内容 spherse.mengru.work）
│   │   │   ├── screenshots/          # 轮播截图 + feature 浮层截图
│   │   │   └── themes/              # 轮播切换时动态加载的主题 CSS（覆盖 --sp-* 变量）
│   │   └── src/
│   │       ├── styles.css            # Tailwind v4 + --sp-* token 体系（从 app 精简复制）
│   │       ├── lib/                  # release.ts（OSS latest.json 解析 + 平台/架构检测选安装包）、changelog.ts（OSS changelog.json 拉取）、urls.ts（GitHub 仓库 URL 常量派生）、docs.ts（content/docs 三语 md 加载与 locale 回退）及单测
│   │       ├── content/
│   │       │   └── docs/             # 文档页长文内容：每篇文章三个 locale 文件（<id>.<locale>.md，以 # 标题开头），不走 i18n catalog
│   │       ├── i18n/                 # landing 专属 i18n（复用 @spherse/i18n 类型与 locale 工具，自建 catalog；只放 UI chrome 文案，长文内容放 content/docs）
│   │       │   ├── index.ts          # useLandingI18n hook + localStorage 持久化
│   │       │   └── locales/          # zh-CN / zh-TW / en 三语
│   │       ├── components/           # 页面组件（Hero、Carousel、FeatureCards、DownloadPage、DocsPage 文档列表、DocsArticlePage 文章页、DocMarkdown、FeatureModal、LanguageSwitcher 等）
│   │       │   └── ui/              # 从 app 复制的 shadcn 组件（button、dialog）
│   │       └── data/                # 轮播与 feature 配置数据
├── services/
│   └── cloud/                        # 独立 Go 云端平台服务（不进 npm workspaces；一期提供 Supabase Auth GitHub OAuth BFF + Postgres 服务端 Session）
│       ├── cmd/cloud/main.go         # 服务装配入口、pgxpool 迁移、JWKS 验签初始化与优雅关停
│       ├── internal/
│       │   ├── config/               # 环境变量加载、启动强校验、TRUSTED_PROXY_CIDRS 与 return_to 防绕过白名单
│       │   ├── crypto/               # AES-256-GCM 多 key 轮换 + AAD 域隔离 + PKCE/随机原语
│       │   ├── db/                   # pgxpool（QueryExecModeExec 兼容 Supavisor 6543）、单事务 pg_advisory_xact_lock 迁移与 migrations/0001_init_cloud_sessions.sql（含 integration_test.go）
│       │   ├── supabase/             # GoTrue REST 客户端（PKCE/Refresh/Logout + token 失效错误码分类）与 ES256/RS256 JWKS 本地验签（ErrJWKSUnavailable）
│       │   ├── session/              # SessionStore 接口 + PostgresStore、SessionManager（singleflight.DoChan + 短事务租约/CAS 刷新 + 先删后通知登出 + 分批 GC）
│       │   └── httpapi/              # Go 1.22+ ServeMux 路由、CORS/有界限流/CSRF/RequireAuth 中间件、/v1/auth/* 与 /healthz、/readyz
│       ├── openapi.yaml              # 云端 HTTP 边界 OpenAPI 3.1 契约（与 @spherse/contracts cloud-auth 对齐）
│       ├── Dockerfile                # 多阶段静态 Go 构建镜像
│       └── go.mod / go.sum           # 独立 Go 模块定义
├── scripts/
│   ├── build-changelog.mjs           # 发版 CI 用：GitHub releases 全量拉取 → 筛选/结构化 → changelog.json（纯函数导出供 desktop 测试）
│   ├── check-bundle-size.mjs         # 构建后各端包体预算检查（解析 index.html 首屏 JS/CSS 与 Browser worker-*.js；默认告警模式，支持 --strict）
│   ├── check-deps.mjs                # 依赖卫生自动守门：无幽灵依赖、prod/desktop app.asar 放置边界、跨包版本一致、@types/node 与 engines/.nvmrc 对齐、workspaces DAG 拓扑无环
│   ├── check-deps.test.mjs           # check-deps.mjs 单元测试（node --test）
│   ├── ensure-workspace-deps.mjs     # 单包 pretest 增量前置构建：按内部 DAG 自动检查并补齐缺失/过期的上游 dist/ 与 presets 生成文件
│   └── ensure-workspace-deps.test.mjs # ensure-workspace-deps.mjs 单元测试（node --test）
├── docs/
│   ├── official/                     # 正式项目文档（始终与代码同步；索引与写作规范见 README.md）
│   │   ├── README.md                 # 按任务路由的索引 + official 写作规范
│   │   ├── architecture/             # 架构文档（按域拆分）
│   │   │   ├── index.md              # 全局概览 + package 边界
│   │   │   ├── core.md               # 作用域树 / 服务清单 / 装配与关闭时序 / 会话运行时 / 数据层
│   │   │   ├── capabilities.md       # 能力插件与事件契约（贡献事件 / 合并规则 / MCP / 外部插件）
│   │   │   ├── security.md           # 访问策略/审批/run_command 安全模型
│   │   │   ├── server.md             # Fastify/contracts/WS/bus
│   │   │   ├── desktop.md            # Electron/设置/模型配置/更新
│   │   │   ├── frontend.md           # 路由/查询缓存/feature 组织
│   │   │   ├── chat.md               # 聊天流式/重试/历史/滚动
│   │   │   ├── ui-sdk.md             # UI SDK 与注入桥
│   │   │   ├── theming.md            # token 体系/三级主题/DOM 入口
│   │   │   └── i18n.md               # i18n 架构
│   │   ├── data-conventions.md       # 数据文件格式与存储约定
│   │   ├── testing.md                # 测试体系：分层、选型规则、验证链
│   │   ├── glossary.md               # 术语表：一词一行 + 权威文档指针
│   │   └── project-structure.md      # 本文件：完整目录索引
│   └── dev/                          # 开发过程文档（容易过时）
│       ├── decisions/                # ADR 决策记录（编号、只追加；索引与规则见 README.md）
│       ├── features/                 # {yyyy-MM-dd-feature-name}/ 下放 spec + plan；2026-10-01-update-dialog-changelog/design.md 记录外部更新弹窗日志设计与验证
│       ├── infra/                    # {yyyy-MM-dd-name}/ 下放基础设施 design + plan
│       ├── bugfix/                   # bugfix 分析与修复思路
│       ├── investigation/            # 调研文档（{yyyy-MM-dd-name}/ 或单文件）
│       └── backlog.md                # 待办事项
├── .github/
│   └── workflows/
│       ├── build-and-release.yml     # Git tag 触发的 CI：mac/win/linux 并行构建 + GitHub Releases 发布 + OSS 镜像/latest.json + publish-changelog 生成上传 changelog.json + 末尾 dispatch deploy-pages 与 deploy-browser-prod 联动 web / browser 生产部署
│       ├── pr-build.yml              # PR 触发的 CI：checkout + npm ci + npm run verify（lint/build/typecheck/单测/i18n check）
│       ├── e2e.yml                   # PR 触发的 CI：macOS runner 跑 Electron E2E 全套（非 required，结果仅供参考；docs-only 跳过）
│       ├── deploy-pages.yml          # main 分支 landing/i18n 变更或发版流水线 workflow_dispatch 触发的 CI：构建并部署到 GitHub Pages（include_web 全量部署前显式拉取 gh-pages 并恢复 dev/web 与 dev/browser；pages-deploy 并发组）
│       ├── deploy-web-dev.yml        # dev 分支 push / 手动触发：构建 web（WEB_ENV=dev）增量部署到 GitHub Pages 的 dev/web/；与 deploy-pages 共享 pages-deploy 并发组串行写 gh-pages
│       ├── deploy-browser-dev.yml    # dev 分支 push / 手动触发：构建 browser（SPHERSE_BROWSER_BASE=/dev/browser/，注入 CLOUD_API_BASE_URL_DEV 与 dev 沙箱配置）增量部署到 GitHub Pages 的 dev/browser/（pages-deploy 并发组），并由独立 job 将 dist/sandbox/ 跨仓库发布至 mengrru/spherse-html-sandbox 的 gh-pages/dev/（html-sandbox-deploy 并发组）
│       ├── deploy-browser-prod.yml   # 手动 workflow_dispatch 或发版 tag 联动触发：构建 browser 生产版（VITE_SANDBOX_ORIGIN=https://htmlsandbox.spherse.app、VITE_SANDBOX_ALLOWED_HOST_ORIGINS=https://spherse.app），原子发布沙箱至 mengrru/spherse-html-sandbox 根目录并经 wrangler 部署主应用至 Cloudflare Pages（项目 spherse，绑定 spherse.app；html-sandbox-deploy 并发组）
│       └── cloud-ci.yml              # services/cloud/** 变更触发的 Go CI：go vet / go test -race / go build / docker build
├── .husky/
│   └── pre-commit                    # Husky pre-commit 钩子（执行 npm run lint）
├── .nvmrc                            # 锁定开发环境 Node.js 版本（22.19.0，与 engines.node 及 CI 对齐）
├── AGENTS.md                         # agent/新成员入口：文档地图 + 命令 + 红线（细节单一权威来源 + 链接）
├── opencode.json                     # opencode 配置
├── eslint.config.js                  # ESLint 9 flat config（全仓库 lint 规则）
├── package.json                      # npm workspace root
└── tsconfig.base.json                # 共享 TypeScript 配置
```
