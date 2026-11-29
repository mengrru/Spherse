# 项目目录索引

```
spherse/
├── packages/
│   ├── core/                         # @spherse/core — 纯 Node.js 核心逻辑（微内核 + Capability 架构）
│   │   └── src/
│   │       ├── types.ts              # 共享类型与 provider catalog / 模型配置（ModelSettings）类型定义
│   │       ├── logger.ts             # pino Logger 类型与 createSilentLogger 内部兜底工厂
│   │       ├── factory.ts            # assembleProject() 唯一装配点（defaultCapabilities 列表、Capability.init 接线；createProject 兼容导出）——新增能力 = 此处一行；外部插件装载与合并（用户 override → builtin → external，冲突剔除）也在此
│   │       ├── marketplace-project.ts # installMarketplaceProjectZip(zipPath, destDir)：市场项目 zip 校验（单一顶层目录/zip-slip/顶层名规则）+ tmp 解压 + 目标自动重命名（{name}-{n} 从 2 起）+ 原子移入，返回 {projectRoot, folderName}
│   │       ├── presets.ts            # initPresets()：新项目预置 agent 注入（core 内唯一 presets import）
│   │       ├── project-manager.ts    # ProjectManager：数据访问门面（server 不得见 store 实例）+ 写入门面（writeFile/writeBinaryFile/createEntry/deletePath/copyFileWithin = resolve+policy+per-path mutex）
│   │       ├── project-runtime.ts    # ProjectRuntime：轻量协调层（capability 生命周期遍历：onAgentDeleted/onAgentConfigChanged/shutdown；triggerManager/timerService 为 derived getter；loadCapability/unloadCapability 动态装载——先验后发；capabilities getter = 贡献快照）；pluginLoadReport 外部插件装载诊断
│   │       ├── host/                # cordis 宿主（全仓库唯一 import cordis 处）：context.ts（HostContext/HostServiceKey/createHostContext）、services.ts（registerCoreServices/registerRuntimeServices）、capability-plugin.ts（插件包装：init 成功 push 贡献、ready promise 自管 init 错误、dispose 即 pull）、contributions.ts（CapabilityContributions 收集器，copy-on-write 快照，spherse/capabilities 服务值）
│   │       ├── plugins/             # 外部 capability 插件装载（仅 factory 动态 import，browser 模块图不可达）：manifest.ts（TypeBox schema）+ loader.ts（发现→manifest 校验→isPathInside 逃逸核验→import→14 成员形状校验→id 冲突，全部失败 warn 跳过）
│   │       ├── kernel/               # 内核：零 I/O 纯组合子（capabilities 与 session 的公共契约层）
│   │       │   ├── capability.ts     # Capability 接口（tools/contextBlocks/turnHooks/attachmentProcessors/pathRules/eventMiddlewares/init/onAgentDeleted/onAgentConfigChanged/shutdown）+ TurnMiddlewareSource
│   │       │   ├── ports.ts          # SessionPort / ToolHost / SessionView（窄视图）/ StoreRegistry（含 forAgent 作用域）/ KernelServices（PathRule 定义在 access/path-category.ts，kernel 仅 type 引用）
│   │       │   ├── gates.ts          # ApprovalGate / AskGate 端口（session control 请求的类型源）
│   │       │   ├── event-pipeline.ts # EventMiddleware + createEventPipeline（横切组合律）
│   │       │   ├── turn-hooks.ts     # TurnHooks（beforeTurn/afterTurn/onReload）+ composeTurnHooks
│   │       │   └── context-block.ts  # 开放 ContextBlock { kind, render() } + serializeBlocks
│   │       ├── capabilities/         # 能力模块（只依赖 kernel 类型；每个目录自足）
│   │       │   ├── fs/               # read/write/edit/list/search/move/copy_file + generate_image
│   │       │   ├── skill/            # load_skill 工具 + skill-catalog context block（三层 skill 合并）
│   │       │   ├── changelog/        # append_changelog 工具
│   │       │   ├── render/           # render_card 工具（render capability）
│   │       │   ├── agent-mgmt/       # manage_agent 工具（工具名校验用运行时 toolCatalog）
│   │       │   ├── interaction/      # run_command / ask_user 工具（经 kernel gates）
│   │       │   ├── project-config/   # manage_project_config 工具（项目级配置：欢迎页设置）
│   │       │   ├── trigger/          # TriggerManager + TimerService（只见 SessionPort，循环依赖消解）
│   │       │   ├── mcp/              # McpConnectionManager（per-server 缓存 + revision 自愈合并）+ turnHooks + mcp-context block
│   │       │   ├── attachments/      # image processor 贡献 + contextProjector（convertToLlm 前剥 _attachments/空 image block）
│   │       │   ├── compaction/       # maybeCompactLog 纯变换（transform.ts）+ capability
│   │       │   ├── time-perception/ # streamDecorators 贡献（<time> 前缀注入）+ previewTransforms（debug snapshot 重放）+ 提示 block；感知时间数学在 time-perception.ts
│   │       │   ├── memory/           # memory capability（featureTools 5 工具 + memory-guide/core block；MemoryStore 在 store/memory.ts）
│   │       │   ├── web-search/       # web_search 工具接线 + streamDecorator（无 DeepSeek key 时从出站请求 tools 中隐藏）
│   │       │   ├── shared/           # llmPolicyOf 等跨能力共享工具
│   │       │   └── builtin.ts        # builtinToolCapabilities()：纯工具类 capability 集合
│   │       ├── session/              # 会话运行时（kernel 抽象的编排实例化）
│   │       │   ├── agent-runner.ts   # AgentRunner：turn 编排（sendMessage/retry/abort；in-flight guard；对具体能力零 import）
│   │       │   ├── agent-assembly.ts # 从 profile 构造 Agent（capability tools 聚合 + 身份 blocks + capability contextBlocks 组装 systemPrompt）
│   │       │   ├── session-manager.ts # SessionManager：纯 session 池（直接持 AgentRunner；hot-reload 标记；RunConfig 派发）
│   │       │   ├── runtime.ts        # RuntimeDeps（冻结）+ createRuntimeDeps 装配函数 + RunConfigHolder
│   │       │   ├── control-bus.ts    # SessionControlBus（requestId + kind 判别；swapEventSink 栈恢复）
│   │       │   ├── approval-gate.ts / ask-gate.ts # bus 薄适配器
│   │       │   ├── model-resolver.ts # resolveFor / resolveOrThrow（catalog 注入）
│   │       │   ├── events.ts / event-log.ts # SessionEvent 词汇表 + append-only SessionEventLog 门面
│   │       │   ├── fold.ts           # events → AgentMessage 投影 + open-turn repair
│   │       │   ├── search.ts         # 消息搜索纯函数（文本抽取 / snippet / LIKE 转义 / 命中类型）
│   │       │   ├── legacy-migrate.ts # messages/compactions → events 按会话幂等迁移
│   │       │   ├── read-context-files.ts # profile 声明 context 文件读取（注入 systemPrompt 的 preloaded block；access policy 过滤）
│   │       │   ├── event-middlewares.ts # log/persist（session 层不变量）
│   │       │   ├── system-message.ts # leading system message 保留/改写/剥离（pi-agent-core 1.3 transcript system messages 适配）
│   │       │   ├── log-agent-event.ts # agent event → pino 日志映射
│   │       │   └── status.ts / types.ts
│   │       ├── store/                # 存储层抽象（不持有运行时状态；磁盘真相）
│   │       │   ├── project.ts        # ProjectStore 聚合根（EventEmitter；agents Map；AGENTS.md/CHANGELOG.md）
│   │       │   ├── agent-store.ts    # per-agent 聚合（profile/sessions/triggers/skills/mcp lazy getter）
│   │       │   ├── session.ts        # SQLite session 持久化（events 主写；messages/compactions legacy 只读；searchMessages 趈息搜索）
│   │       │   ├── trigger.ts / skill.ts / mcp-config.ts / memory.ts / agent-profile.ts / agent-slug.ts / project-config.ts
│   │       ├── tools/                # AgentTool 实现体（capability 的实现层，无注册表）
│   │       │   ├── read/write/edit/list/search/move/copy-file.ts、run-command.ts、ask-user.ts、manage-agent.ts、manage-trigger.ts、manage-project-config.ts、emit-trigger-event.ts、load-skill.ts、render-card.ts、generate-image.ts、web-search.ts（经 DeepSeek Anthropic 端点 server web_search）、append-changelog.ts、memory-core-append.ts、memory-core-replace.ts、memory-save.ts、memory-recall.ts、memory-delete.ts、with-approval.ts、json-check.ts
│   │       ├── trigger/              # TriggerManager（门面：CRUD+事件+委派）/ scheduler（时间调度状态）/ executor（fire 执行+日志）/ TimerService / template / validation
│   │       ├── access/               # path-category（内置 PATH_PATTERNS + PathRule 类型 + 注册规则优先，rootIndex 大小写不敏感）/ access-policy（llm/server 工厂，read/write/transferDest/moveSource 四种裁决，优先级 deniedPaths > pathRules > 白名单）/ denied-paths
│   │       ├── context/              # context window 管理域（跨层共享纯函数）：compaction（planCompaction/sanitizeToolCallPairs）/ token-estimate
│   │       ├── attachments/          # 附件域：AttachmentProcessor 端口 + image-processor + sanitizer（base64 卫生不变量）+ strip/sanitize
│   │       ├── mcp/                  # mcp-client（连接与工具适配）/ mcp-connection-manager / config / types / json-schema-to-typebox
│   │       ├── model-providers/      # ModelCatalog 类（per-runtime 实例，所有权在组合根；统一 Models 集合，chat 与 image 模型同库）+ zhipu/openai/seedream images（openai 为 builtin provider 包装）+ index（仅 images 静态目录导出）
│   │       ├── utils/                # file-write-mutex（全链路唯一实例）/ fs-walk / path-safety / binary-detect / xml-escape / settle-within（shutdown 等待有界化）/ fs-move（moveDirAtomic：rename + EXDEV cp/rm 兜底，skill 安装与市场项目安装共用）
│   │       ├── __tests__/            # Vitest 单元测试（kernel/capabilities/session/access/tools 分组）
│   │       └── index.ts              # 公开导出（显式清单，按外部消费面收紧）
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
│   │   ├── scripts/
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
│   │   ├── scripts/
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
│   │   ├── scripts/
│   │   │   ├── build.mjs             # esbuild 将 src/runtime 打包为单文件 IIFE（dist/browser.js），并据此生成 SDK_SOURCE 字符串（dist/source.js）
│   │   │   └── dev.mjs               # watch：runtime 变动重建 browser.js/source.js + tsc --watch
│   │   └── src/
│   │       ├── meta.ts               # SDK_VERSION / SDK_MARK（data-spherse-sdk）/ SDK_FILENAME（__spherse-sdk.js）
│   │       ├── inject-head-script.ts # injectHeadScript() — 幂等 HTML <head> 注入（renderer 与 server 共享）
│   │       ├── index.ts              # node-facing 公开导出（meta 常量 + injectHeadScript，零依赖，browser-safe）
│   │       ├── runtime/              # 浏览器运行时（可读 TS，由 esbuild 打包为 IIFE）
│   │       │   ├── index.ts          # 入口：幂等守护（window.__SPHERSE_SDK__）+ 组装 window.spherse（call/fire/getRuntime + actions/data/api/events）
│   │       │   ├── messaging.ts      # call/fire + spherse:response 监听（requestId 匹配，10s 超时）
│   │       │   ├── context.ts        # 运行时上下文种子化（window.__SPHERSE__ 同步 / spherse:runtime 异步）
│   │       │   ├── actions.ts        # 触发型便捷方法（openFile/createSession/float* 等）
│   │       │   ├── data.ts           # data.get/set/delete 键值存储
│   │       │   ├── api.ts            # api.* 只读 HTTP bridge（api.call + agents/sessions/content/... 子命名空间）
│   │       │   └── events.ts         # events.on 订阅 API（file:update / navigate）+ spherse:event 消息分发与 pagehide 清理
│   │       └── __tests__/
│   │           ├── inject-head-script.test.ts # injectHeadScript + 打包产物（SDK_SOURCE）断言
│   │           ├── messaging.test.ts          # postAction/fire/call（resolve/reject/超时/并发 requestId 匹配）
│   │           ├── context.test.ts            # 运行时种子化（window.__SPHERSE__ 同步 + spherse:runtime 异步 + waiter 队列）
│   │           └── events.test.ts             # 文件/导航事件订阅、定向分发与幂等取消
│   ├── rpc/                         # @spherse/rpc — RPC 协议运行时（三层子路径隔离 renderer bundle 图：root 仅 client/transport，./host 引 core 值、./methods 引方法链——root 若引 context 会把 core 的 mcp/stdio 链拖进浏览器 bundle）
│   │   └── src/
│   │       ├── context.ts           # RpcContext/RpcChatHub/RpcRegistry/RpcModelSettings 端口 + RpcAppError + defineRpcMethod + RpcDispatcher + SERVER/API_VERSION（经 ./host 导出）
│   │       ├── connection.ts        # RpcConnectionHandler：帧解析/分发/ping-pong/chat sub-unsub（socket 只要求 send；经 ./host 导出）
│   │       ├── client.ts            # RpcClient：call/sub/snapshot/event 派发 + RpcCallError（保留错误码）+ onReopen（root 导出）
│   │       ├── transport.ts         # RpcTransport 接口（WS / postMessage 传输的统一抽象；root 导出）
│   │       ├── host.ts              # ./host 入口：context + connection（服务端/Worker 宿主用）
│   │       ├── methods-index.ts     # ./methods 入口：八组 browser-safe 方法基座（sessions/agents/triggers/debug/chat/connection/bus + content/settings）+ buildBaseMethodRegistry（宿主装配共用；放置判据与 eslint 守门见 rpc README）
│   │       ├── methods/             # browser-safe 方法组：sessions/agents/triggers/debug/chat/connection
│   │       └── testing.ts           # ./testing 子路径导出：createRpcHarness 等测试助手（server 与本包测试共用）
│   ├── contracts/                   # @spherse/contracts — 跨进程边界 wire 协议（HTTP/WS schema + parser）
│   │   └── src/
│   │       ├── index.ts              # 聚合 schemas 与类型 re-export，包唯一入口
│   │       ├── common.ts             # okResponse/errorResponse、parseContract/parseApiResponse
│   │       ├── agents.ts             # AgentProfile、AgentCreate/Update、MCP（mcpServerConfig/AgentMcpResponse/AgentMcpUpdateRequest）Request/Response
│   │       ├── sessions.ts           # SessionInfo、SessionList/Messages Response、SessionMessagesPage（分页信封）、SessionSearch（消息搜索命中）、rename 请求
│   │       ├── content.ts            # FileEntry、ContentResponse、create/save 请求
│   │       ├── file-tree.ts          # FileTreeResponse
│   │       ├── upload.ts             # UploadResponse（{ path, bytes, renamed }）
│   │       ├── settings.ts           # ProviderCatalog、ModelSettingsRequest/Response（write-only key）、AiAccess/WelcomePage/Theme Request/Response
│   │       ├── trigger.ts            # TriggerEntry、TriggerCreate/Update 请求、List/Log Response
│   │       ├── skills.ts             # SkillDefinition（含可选 version）、SkillList/Create/Install Request 响应与请求 schema
│   │       ├── marketplace.ts        # MarketplaceSkillEntry、MarketplaceManifestResponse、SkillMarketplaceInstallRequest（{name, version}）
│   │       ├── project-marketplace.ts # MarketplaceProjectEntry（含 category）、MarketplaceProjectManifestResponse、ProjectMarketplaceInstallRequest（{name, version, destDir}）与 InstallResponse（{projectRoot}）
│   │       ├── prompt-marketplace.ts # MarketplacePromptEntry（含 category 与 content 全文）、MarketplacePromptManifestResponse（含 language）
│   │       ├── debug.ts              # TurnContextSnapshot、SessionEventLog（session 事件日志导出）
│   │       ├── websocket.ts          # ChatClientMessage/ChatServerEvent/ChatReplayEvent（协议 v2：session_ready/replay_events/user_message/turn_retried、close code 族）+ parser
│   │       └── __tests__/            # 契约测试（正向通过 / 负向抛 Invalid payload + Fastify coercion 兼容）
│   ├── server/                       # @spherse/server — Fastify API 层
│   │   └── src/
    │   │       ├── index.ts              # createMultiProjectServer()，创建 logger、Fastify 实例并注册 ProjectRegistry；组合 auth / cors / host-guard 中间件；返回 MultiProjectServer（含 close() 唯一关停入口）
│   │       ├── middlewares/          # 请求边界防护三件套（onRequest hook，均由 index.ts 装配）
│   │       │   ├── auth.ts           # token 校验（Bearer/query/preview-path 提取 + timingSafeEqual）+ registerAuthHook
│   │       │   ├── cors.ts           # 认证制 CORS（preflight 反射放行，token 有效才设 ACAO）
│   │       │   └── host-guard.ts     # Host 校验（静态集合 + 动态注册，返回 HostGuard 管理动态 host）
│   │       ├── logger.ts             # createServerLogger()：pino multistream（pretty + debug WS），composition root
    │   │       ├── registry.ts           # ProjectRegistry：Map<projectId, ProjectContext>，项目 register/remove（removal barrier + onRuntimeRemoved 观察者）
    │   │       ├── model-settings.ts    # ModelSettingsStore：模型配置唯一持久化点（models.text/image + customProviders + 明文 key，tmp+rename 原子写）+ applyModelSettingsToEnv（env 注入 + custom providers 注册）
    │   │       ├── shutdown.ts           # closeMultiProjectServer()：hub → registry → fastify 关停顺序、阶段超时与失败隔离
│   │       ├── marketplace.ts        # 市场域 service 工厂（createMarketplaceServiceImpl 参数化 manifest schema / zip 上限 / 超时 / tmp 前缀）：skills 单例（OSS spherse/skills/manifest.json，env SPHERSE_MARKETPLACE_MANIFEST_URL 覆盖，50MB）+ projects 单例（spherse/projects/manifest.json，env SPHERSE_PROJECT_MARKETPLACE_MANIFEST_URL 覆盖，100MB/300s）；均含 30s 内存缓存 + zip 下载（同源 SSRF 校验、流内计数）
│   │       ├── prompt-marketplace.ts # 提示词模板市场 service（OSS spherse/prompts/{lang}.json，env SPHERSE_PROMPT_MARKETPLACE_BASE_URL 覆盖，5MB 上限含流式计数）：语言回退链（zh-cn → [zh-cn, en-us]；其它 zh-* → [L, zh-cn, en-us]；其余 → [L, en-us, zh-cn]）+ 按请求语言 30s 缓存与 in-flight 去重，整链 404 → 404
│   │       ├── routes/               # REST 路由，按业务域拆分（业务面 deprecated 观察期——RPC 已是主通道；资源面 preview/download/upload/attachments/images 长期保留）
│   │       │   ├── index.ts          # registerAllRoutes 聚合
│   │       │   ├── agents.ts         # Agent 查询与 raw 内容读取
    │   │       │   ├── agent-write.ts    # Agent 创建/更新/删除
    │   │       │   ├── agent-mcp.ts      # Agent MCP 连接器配置读写（GET/PUT /api/projects/:projectId/agents/:id/mcp）
│   │       │   ├── agent-memory.ts   # Agent 记忆配置与长期记忆条目 CRUD（GET/PUT /agents/:id/memory、GET/PUT/DELETE /agents/:id/memory/entries）
│       │       │   ├── sessions.ts       # Session 创建/查询/重命名/删除、消息读取与消息搜索（GET /sessions/search）
│   │       │   ├── content.ts        # 内容浏览、读取、保存、删除、新建文件/目录
│   │       │   ├── file-tree.ts      # 面向 agent context 选择的项目文件列表
│   │       │   ├── preview.ts        # HTML 文件预览服务
│   │       │   ├── download.ts       # 任意类型文件下载（GET /api/projects/:projectId/download/*，octet-stream + Content-Disposition attachment，流式；.git/node_modules 段 403）
│   │       │   ├── skills.ts         # Skill 列表、详情与创建/安装路由
│   │       │   ├── marketplace.ts    # 技能市场路由（GET /marketplace/skills 代理 manifest；POST /skills/marketplace-install 按 {name, version} 下载 zip 并覆盖安装）
│   │       │   ├── project-marketplace.ts # 项目市场全局路由（无 projectId 前缀，零项目可用）：GET /api/marketplace/projects 代理 manifest；POST /api/marketplace/projects/install 按 {name, version, destDir} 下载 zip → core installMarketplaceProjectZip 解压落盘 → 返回 {projectRoot}（注册仍走 renderer 的 open-project IPC）
│   │       │   ├── prompt-marketplace.ts # 提示词模板市场全局路由：GET /api/marketplace/prompts?language=<lang>（语言码格式校验，非法 400），service 侧整链 404 → 404、上游故障 → 502
│   │       │   ├── settings.ts       # 文本/图片 Provider 列表（GET /api/settings/providers、/image-providers）+ 全局模型配置读写（GET/PUT /api/settings/models，write-only key）+ 项目 settings API（AI 读取禁止列表、欢迎页、主题 CSS）
│   │       │   ├── images.ts         # 图片导出 API（POST /api/projects/:projectId/images/export，将生成的图片复制到项目目标路径）
│   │       │   ├── attachments.ts    # 通用附件上传/删除 API（POST/DELETE /api/projects/:projectId/attachments，图片落盘 .spherse/attachments/）
│   │       │   ├── upload.ts         # 通用文件上传 API（POST /api/projects/:projectId/upload/*，multipart 单文件 → 目标目录，per-route 100MB 上限，同名大小写不敏感自动重命名，落盘走 PM writeBinaryFile）
│       │       │   ├── trigger.ts         # 触发器 CRUD 与手动触发（/triggers、/trigger-logs、/run）
│       │       │   └── debug.ts         # Debug 路由（dev only）：turn-context 导出 + session 事件日志读取（?agentId=）
│   │       ├── rpc/                  # 业务 API 主通道（/ws/rpc：JSON-RPC + 事件双通道；与 browser 版 SharedWorker 共用 @spherse/rpc 基座）
│   │       │   ├── ws-rpc.ts          # 装配：appHost 方法组注册（registerRpcMethodGroups）→ RpcContext{resolveProject/registry/modelSettings/hub/bus} → 每连接 RpcDispatcher + RpcConnectionHandler
│   │       │   ├── model-settings-port.ts # RpcModelSettings 端口：sanitize → ModelSettingsStore；apply → 持久化 + env 注入 + registry fan-out
│   │       │   └── methods/           # Node 专属方法组（skills/marketplace——service env 覆盖与 zip 下载流；放置判据见 rpc README）+ registry 合并（基座八组 + 宿主组）
│   │       ├── chat/                  # chat WS legacy 挂载（hub/channel/replay/projector 等七件实现已下沉 @spherse/rpc/chat）
│   │       │   ├── index.ts            # 域门面（re-export handleChatWebSocket + ChatSessionHub）
│   │       │   └── ws-chat.ts          # WebSocket 对话流端点（/ws/projects/:projectId/chat/:agentId/:sessionId，?since= 游标重放；RPC 模式下走 /ws/rpc chat scope）
│   │       ├── bus/                  # bus 域（全局多路复用 bus WebSocket，trigger/agent/session/fs-watch/debug 按 projectId×channel 订阅；对外经 index.ts 导出 handleBusWebSocket）
│   │       │   ├── ws-bus.ts           # 端点 + BusConnectionHandler（订阅生命周期、trigger/agent/session payload 转发）
│   │       │   └── fs-watcher.ts       # 按项目引用计数的共享 fs.watch（多订阅者共享 1 个 OS watcher）；过滤决策基于 core categorizePath 的 watched-category 集合 + node_modules/.git 段级降噪
│   │       └── lib/
│   │           └── debug-sink.ts     # debug 订阅注册表 + createDebugBusStream（pino multistream 的 WS 广播流，无 Fastify/ws 依赖；logger 与 bus 域共同消费）
│   ├── app/                          # @spherse/app — 共享 React renderer（前端源码，被 desktop/web 消费）
│   │   ├── README.md                 # renderer 架构、状态边界、编码规范与验证清单
│   │   ├── index.html                # renderer 入口 HTML（vite 入口）
│   │   ├── vitest.config.ts          # Vitest 单元测试配置（排除 e2e 目录）
│   │   ├── components.json           # shadcn/ui 配置（Base UI base + Tailwind v4 + alias）
│   │   └── src/
│   │       ├── App.tsx               # App shell：Activity Bar、设置弹窗、全局初始化
│   │       ├── main.tsx              # renderer 入口，挂载 QueryClientProvider 与 RouterProvider
│   │       ├── router.tsx            # React Router Hash Router 路由表
│   │       ├── styles.css            # Tailwind CSS v4 + shadcn 语义 token（单一 token 体系）
│   │       ├── lib/
│   │       │   ├── api.ts            # HTTP/WS 客户端封装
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
│   │       │   ├── ws/                # 通用 WS 连接抽象：ws-connection.ts（WsConnection 状态机——idle/connecting/open/waiting-backoff/failed/fatal/closed、心跳 awaitingPongSince、退避重试、probe；bus 与 chat（PR3 起）共用）
│   │       │   ├── utils.ts          # shadcn/ui cn() 工具
│   │       │   └── localstorage/
│   │       │       └── last-route.ts # per-project lastRoute localStorage helper（spherse:last-route:<projectId>）
│   │       ├── context/
│   │       │   └── project-context.tsx # ProjectProvider / useProjectCtx — project scope 的 ctx 注入（projectId/projectRoot）
│   │       ├── queries/                 # TanStack Query 基础设施：client、key factory（projectQueryKeys 项目级 + marketplaceQueryKeys 全局）、project/content/skills/marketplace-projects/marketplace-prompts（含 promptLanguageFromLocale locale→资产语言码映射）/welcome-page/custom-side-panel/theme-settings/triggers 服务端状态
│   │       ├── stores/
│   │       │   ├── app-store.ts          # 打开项目集合、当前项目（含 lastOpened 排序）、Electron IPC 动作
│   │       │   ├── project-data-store.ts # 前端运行时投影（当前仅 initialMessage 交接）
│   │       │   ├── app-ui-store.ts       # 应用级临时 UI 状态（settings 弹窗、全局搜索弹窗 open 状态）
│   │       │   ├── settings-store.ts     # 应用级偏好 store：locale 与 tabsEnabled 走 bridge.prefs、theme/debugTools/closeToTray 走 bridge.desktopPrefs（仅 desktop）
│   │       │   ├── side-panel-store.ts   # side panel pinned/hover 折叠机制（全局 UI 状态，localStorage 持久化）+ 移动端 mobileOpen 滑出态（与桌面解耦）
│   │       │   ├── custom-side-panel-store.ts # 自定义侧边面板激活态（per-project，缺省显示，localStorage spherse:custom-side-panel:active-by-project 仅存显式关闭）
│   │       │   └── bus-store.ts          # 全局多路复用 WebSocket 连接 store
│   │       ├── layouts/
│   │       │   ├── ProjectScope.tsx      # 项目工作区 layout route（真嵌套路由），挂 ProjectProvider + Outlet 与项目级 hook；注册 Cmd/Ctrl+P 全局搜索快捷键并渲染 GlobalSearchDialog
│   │       │   ├── ProjectRuntimeBridges.tsx # 项目级桥纯挂载 fragment（FeatureGate manager + 各自治 bridge）
│   │       │   └── project-lifecycle.ts  # closeProjectCascade：项目关闭级联清理单一入口（structure test 强制清理面完整）
│   │       ├── hooks/
│   │       │   ├── useSidePanel.ts       # side panel pinned/hover/mobileOpen 状态合并派生 + clickAway props
│   │       │   ├── useCustomTheme.ts
│   │       │   ├── useDismissable.ts
│   │       │   ├── use-mobile.ts
│   │       │   ├── use-coarse-pointer.ts # (pointer: coarse) 探测触摸主输入（软键盘场景，chat Composer 回车换行）
│   │       │   ├── useAgentBusRefresh.ts # bus agent_updated 事件刷新 agent 列表；useSessionBusRefresh 订阅 session_updated 刷新会话列表（跨端同步）
│   │       │   ├── useBusSubscription.ts # bus 事件订阅 hook
│   │       │   └── useReconnectedSync.ts # bus 重连回调（resync 补偿）
│   │       ├── ui-sdk/
│   │       │   ├── UiSdkBridge.tsx       # 自治集成组件：从 ProjectContext 派生 client，统一挂载 action/event bridge
│   │       │   ├── types.ts              # ActionContext, ActionHandler 类型
│   │       │   ├── registry.ts           # registerAction / dispatchAction
│   │       │   ├── rate-limit.ts         # 外部调用频率限制（含白名单豁免）
│   │       │   ├── respond.ts            # request-response 回复工具（requestId → spherse:response postMessage）
│   │       │   ├── use-spherse-message-listener.ts # postMessage → dispatchAction 桥梁
│   │       │   ├── event/
│   │       │   │   ├── use-event-bridge.ts      # event control listener + fs-watch 路由 + navigate 路由喂送
│   │       │   │   ├── subscription-registry.ts # iframe 订阅、过滤与定向投递（含 navigate 订阅即回放）
│   │       │   │   ├── navigate.ts              # 路由 → navigate payload 派生（welcome/chat/file/browser，瞬态返回 null）
│   │       │   │   ├── types.ts                 # subscribe/unsubscribe/push 协议类型
│   │       │   │   └── file-update.ts           # 文件路径规范化、payload 校验与 300ms 去抖
│   │       │   ├── index.ts              # barrel export + handler side-effect import
│   │       │   └── handlers/
│   │       │       ├── create-session.ts # 创建会话并导航，支持 float 参数直达浮窗（web 端降级为跳转 chat page）
│   │       │       ├── float-content.ts  # 将指定文件以浮窗打开（web 端降级为跳转 content page）
│   │       │       ├── float-session.ts  # 将指定会话移入浮窗（web 端降级为跳转 chat page）
│   │       │       ├── open-chat.ts      # openChat 工具：按 hostKind 决定 setFloatingChat 或 navigate 到 chat page
│   │       │       ├── open-file.ts      # 在 Content Browser 打开文件
│   │       │       ├── send-message.ts   # 向已有会话发送消息并导航，支持 float 参数与 request-response（session_busy 反馈）；已浮窗会话不导航；web 端 float 降级为跳转
│   │       │       ├── unfloat-content.ts # 关闭指定文件的浮窗
│   │       │       ├── unfloat-session.ts # 取消浮窗
│   │       │       ├── data.ts           # data.get/set/delete key-value 持久化
│   │       │       ├── upload-file.ts    # uploadFile：卡片 Blob 落盘项目目录（扩展名白名单、.spherse 拒绝、全部宿主可用）
│   │       │       └── api.ts            # api.call 只读 HTTP bridge（op 白名单转发 ApiClient，agents/sessions/content/fileTree）
│   │       ├── features/
│   │       │   ├── agent-trigger/        # Agent 触发器弹窗、表单、列表与运行日志，含 running 运行态 feature store 与 TriggerEventBridge（trigger 域唯一事件接线：查询失效 + 运行态 + 通知）
│   │       │   ├── agent-memory/         # Agent 记忆弹窗（开关 + 核心记忆编辑 + 长期条目搜索/编辑/删除，右键菜单入口）
│   │       │   ├── agent-session-list/   # Agent/session 分组列表，含 SearchFileField 与折叠状态 feature store
│   │       │   ├── agent-dialog/         # Agent 创建/编辑 Dialog（AgentDialogForm 双 tab 表单、ModelConfigField、ToolPicker、PathListField、TimePerceptionField、agent-markdown 序列化）+ PromptTemplatesDialog（提示词模板市场：分类 chips + 卡片网格 + 详情视图 + 一键复制，经全局 marketplace/prompts API 加载）
│   │       │   ├── chat/                 # 对话 feature；model/ 放 Entry 归约、历史合并、MessageGroup 组装与卡片投影，runtime/ 放 session store、link/recovery/lifecycle/queue 等运行时模块，hooks/ 放 UI hooks，lib/ 放 diff/format-time 纯函数，utils/ 放图片压缩（compress-image）；根目录保留页面组件、气泡组件（UserBubble/AssistantBubble/ToolItemView/ThoughtBlock/ToolCards）、runtime context、chat 专属类型与附件 UI（AttachmentBar/MessageAttachments）
│   │       │   ├── content-browser/      # 文件浏览、预览（HTML/markdown/image）、编辑（useLeaveGuard：useBlocker 未保存离开守卫）、复制路径/刷新、冲突提示，ContentQueryBridge 集中处理 fs-watch/reconnect 缓存失效；二进制文件拦截渲染占位卡 UnsupportedFileCard（桌面端经 HostCapabilities.openFileExternal 提供「用默认应用打开」，全端经 ProjectHostApi.downloadFile / saveBlob 提供「下载」）；ReadOnlyContentBrowser 供分窗只读复用（与 ContentBrowser 共用 Header / ContentBody / useContentViewState），find-scope + FindScopeRoot 限定 Cmd+F 作用域
│   │       │   ├── debug-tools/          # 调试菜单（开发模式或设置开启 debugToolsEnabled 时显示）+ Streaming Log 悬浮面板 + TurnContextDialog（session 事件日志查看器：类型搜索/展开/复制，附当前 turn context 下载）
│   │       │   ├── floating-chat/         # 浮动聊天窗口（Portal overlay、主题隔离），复用 components/floating-frame；含 useFloatingSessionId
│   │       │   ├── floating-content-browser/ # 浮窗内容浏览器（多窗口、复用 ContentView 只读渲染 + components/floating-frame），含 useFloatedFilePaths；从文件树右键「浮窗」触发
│   │       │   ├── global-search/     # 项目内全局搜索弹窗（command palette 风格 Dialog，聊天/文件两组结果；Cmd/Ctrl+P 与 project panel 空白处右键唤出；聊天命中跳转 chat 路由 ?messageId= 定位）
│   │       │   ├── onboarding/           # 新用户引导页（无项目时 `/` 路由）：打开或创建项目 / 打开项目市场（复用 project-market Dialog）；右上角工具条（有已打开项目时 ProjectSwitcher + 设置 + DebugTools）保留切换/关闭项目与非项目内设置入口
│   │       │   ├── project-panel/         # 项目侧栏（AgentSessionList/UserFilePanel/SkillPanel 薄组合层 + 底部 ProjectPanelFooter 工具条：ProjectSwitcher 项目切换下拉（项目列表/当前项目操作/添加项目「市场/本地」，自治读 app-store 与 useProjectActions，挂各设置与市场 Dialog）+ DebugTools/WebDisconnectButton/pin/设置按钮，pin 经 pinToggle prop 可选注入；use-project-actions/ProjectAvatar 同目录），作为 SidePanel 的静态 flex child；激活自定义侧边面板时内容区整体替换为 CustomSidePanel（iframe），footer 始终可见；空白处右键唤出全局搜索
│   │       │   ├── project-market/       # 项目市场 Dialog（顶部分类 chips「全部」+ 动态归并 + 卡片网格；下载 = selectDirectory → 全局 install API → openProjectAtPath → 导航打开），分类归并/过滤复用 lib/categories
│   │       │   ├── side-panel/           # 项目工作区左侧滑动单元：桌面端渲染 ProjectPanel（含底部工具条）为同一 transform 容器（pinned/hover 滑入滑出，pin 状态经 pinToggle prop 传入）；移动端（useIsMobile 768px 断点）改为左下角浮动按钮 + 常驻 CSS 滑动面板（translate-x + backdrop，关闭态 inert），由解耦的 mobileOpen 状态控制
│   │       │   ├── user-file-panel/      # Files section（SidebarGroup + AI 读取限制 dialog），复用 base components/file-tree
│   │       │   ├── web-disconnect/       # web 断开连接按钮（icon/panel 两种形态 + AlertDialog 确认；内部按 bridge.kind==="web" 自 gating，断开 = clearConnection + reload；项目面板底部工具条与 web 壳连接页经 `@spherse/app/web-disconnect` 复用）
│   │       │   ├── split-pane/           # 内容区分窗：target.ts（复用 TabTarget，声明可支持的 kind，当前仅 file）、store.ts（每项目 { target, ratio }，localStorage spherse:content-split）、SplitLayout（左栏恒在 + 分隔条 + 右栏）、SplitPaneView（按 kind 分发，file → ReadOnlyContentBrowser）、SplitRouteBridge（「移动」/「回到主窗口」导航到达后提交）、useOpenSplit / useReturnSplit 等命令 hook
│   │       │   ├── tabs/                 # 内容区标签栏：store.ts（每项目 tab 列表，localStorage spherse:tabs）、TabBar（欢迎页固定首 tab、拖拽排序移动端禁用）、TabContextMenu（右键菜单「关闭其他标签页」，含欢迎页）、TabRouteBridge（路由派生 upsert / 关闭 / 替换）、useCloseActiveTab / useCloseDeletedFileTabs / closeOtherTabs（feature 内部）
│   │       │   ├── skill-panel/          # Skills section（三点菜单：技能市场/创建/安装技能 + CreateSkillDialog + MarketplaceDialog + marketplace-state 卡片状态推导），复用 base components/file-tree（rootPath=".spherse/skills"）
│   │       │   ├── settings/             # 设置弹窗（models/image/general/help/about 全平台 + mobile 按 capability 门控；general 含 locale 与多标签页开关（通用偏好），theme/debugTools/closeToTray 按 desktopPrefs 显隐；about 无 updater 通道时（web）显示 web 与桌面端版本；模型配置经全局 API client 走 server GET/PUT /api/settings/models——write-only key：已配置条目输入框禁用、断开后解禁，configured 徽标，disconnect 显式清除；文本 tab 含默认模型 + 思考强度选择 ThinkingLevelField、高级采样参数、自定义 OpenAI 兼容供应商 CustomProviderDialog）、更新检查 hook（useUpdateChecker reducer + 挂载恢复归位）与 UpdateChecker 组件、UpdateNoticeBridge（自动检测发现新版 → 全局右下角 toast，App 根挂载）、类型与测试
│   │       │   ├── welcome-page/         # 项目欢迎页渲染（HTML iframe / 图片）+ WelcomePageQueryBridge（project.yaml fs-watch/reconnect → welcome-page 查询失效，ProjectRuntimeBridges 挂载）
│   │       │   ├── custom-side-panel/    # 自定义侧边面板：透明 iframe 占满 ProjectPanel（preview 路由 + fs-watch 防抖刷新）+ CustomSidePanelQueryBridge（project.yaml fs-watch/reconnect → custom-side-panel 查询失效，ProjectRuntimeBridges 挂载）
│   │       │   ├── project-settings/     # 项目设置弹窗集合
│   │       │   │   ├── welcome-page-settings/ # 项目欢迎页路径设置弹窗
│   │       │   │   ├── side-panel-settings/   # 自定义侧边面板路径设置弹窗
│   │       │   │   └── theme-settings/        # 项目主题 CSS 编辑弹窗 + ThemeQueryBridge（fs-watch/reconnect → theme-settings 查询失效，ProjectRuntimeBridges 挂载）
│   │       │   └── text-selection-session/ # 划选文本后发起会话；useSelectionSessionHandlers 自取 agents 与可发送的当前会话（左栏 chat 路由 + 浮窗会话）
│   │       ├── pages/
│   │       │   ├── ChatPage.tsx          # Chat 路由 page，从 URL :sessionId 解析 session/agent 后渲染 Chat；?messageId=<seq> 驱动消息定位（useLocateMessage 自动加载+滚动高亮后清参）
│   │       │   ├── ContentBrowserPage.tsx # Content 路由 page，从 ?path= 查询参数渲染 ContentBrowser
│   │       │   ├── OnboardingPage.tsx    # App index 路由 page，re-export onboarding 引导页（无项目时显示）
│   │       │   └── WelcomePagePage.tsx   # Project index 路由 page，渲染 WelcomePage 空状态
│   │       ├── components/
│   │       │   ├── ui/                   # shadcn/ui 本地基础组件（Base UI 底层原语）与 TreeRow 等通用 UI 样式组件
│   │       │   ├── file-tree/            # 可复用文件树基础组件（FileTree + 树模型 + controller hook + 通用 dialog），支持可选 rootPath/emptyLabel/onFloatFile/floatedFilePaths/uploadsEnabled（拖拽上传：目录行/文件行/空白区三处落点，dnd.ts 同步快照与文件夹过滤；右键菜单「上传文件」点击式入口：目录行→该目录、文件行→父目录，共享隐藏 input），被 user-file-panel 与 skill-panel 共用
│   │       │   ├── floating-frame/       # 通用浮动窗口 chrome（拖拽/调整大小、titlebar、close），由 floating-chat 与 floating-content-browser 复用；hookPrefix 参数生成各自 data-*-float-* 主题钩子
│   │       │   └── markdown-content/     # Markdown 渲染域：MarkdownContent（统一渲染组件，plain 模式用于用户消息）、CodeBlock、markdown-code-text（代码块文本抽取）、remark-plain-structure（plain 模式 remark 插件：list/table/thematicBreak 还原为带字面标记的文本行，保序号/行结构）
│   │       └── test/                    # 组件测试共享工具：render.tsx（renderWithProviders + createTestQueryClient）、host-bridge.ts（createMockHostBridge）、mock-web-socket.ts（createMockWebSocket：readyState/closeSpy/instances 收集）、bus.ts（MockWebSocket bus harness：connectMockBus/emitBusEvent/bumpBusResumedAt）、jest-dom.d.ts（vitest matcher 类型入口）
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
  │   │   │   ├── main.ts               # Electron 主进程：启动时 fixPath（打包版 PATH 修复）→ restoreEnvFromSettings → 组装窗口、IPC、项目 server 管理、启动延迟静默更新检查
  │   │   │   ├── fix-path.ts           # 打包版 PATH 修复：仅 packaged + darwin/linux，spawn 用户登录 shell（$SHELL -lic 'echo $PATH'，TERM=dumb，3s 超时）拉取登录 shell 的 PATH，剥离 ANSI/控制字节后按去重保序前置合并进 process.env.PATH（dev/test/win32 no-op，失败保留原 PATH 不阻断启动）；修复 GUI 进程不继承 shell PATH 导致 stdio MCP server（uvx/npx/python）找不到可执行文件
  │   │   │   ├── preload.ts            # contextBridge，IPC 白名单（含更新检查 main→renderer 事件订阅）
  │   │   │   ├── updater.ts            # 更新检测：OSS latest.json 清单 + compareVersions + 平台 downloadUrl 解析（三平台统一检测源）；Windows in-app 后台下载：从 manifest URL 派生 generic feed（setFeedURL，arm64 走 latest-arm64.yml channel）→ checkForUpdates → downloadUpdate（CancellationToken），installUpdate 静默安装重启；electron-updater 事件仅转发下载生命周期（progress/downloaded/error）；silent 检测不改写交互状态、downloading/downloaded 期间抑制；startAutoUpdateChecks 调度（启动 5s + 每小时 tick，≥24h 且用户活动时静默检测）
  │   │   │   ├── unsafe-location.ts    # 项目路径「易失区」判定：getUnsafeZoneRoot 计算更新时会被覆盖清空的目录（win32 = dirname(process.execPath)，NSIS 卸载器 RMDir /r $INSTDIR 作用域；darwin = .app bundle 目录；dev/linux 无，dev 下 SPHERSE_UNSAFE_ZONE env 可覆盖供 E2E 指定），isInsideUnsafeZone 经 @spherse/core 的 isPathInside 判断（打开项目 IPC 弹警告框用）
│   │       │   ├── ipc/                  # IPC handler 注册，按业务域拆分
│   │       │   │   ├── index.ts          # registerAllIpc 聚合
│   │       │   │   ├── project.ts        # 项目选择（SPHERSE_E2E_SELECT_DIRECTORY seam 可注入测试目录）、server 启停、打开项目持久化、打开项目文件夹（shell.openPath）、用默认应用打开文件（openFileExternal）；confirmUnsafeLocation 对安装目录内路径弹警告框（默认取消），restore-projects 恢复后对存量易失区项目每会话弹一次迁移警告
│   │   │   │   ├── open-file-path.ts # isInsideAnyOpenProject 路径校验辅助（openFileExternal handler 使用，校验路径在已打开项目内）
│   │   │       │   │   ├── host-prefs.ts    # 通用偏好（locale）与桌面专属偏好（theme/tabs/debugTools/closeToTray）get/save IPC（save 后 syncTray）
│   │   │   │   ├── updater.ts        # 更新检查 IPC（check/download/install/cancel/get-state/get-app-version/open-external）
│   │   │   │   ├── skill.ts          # 技能 zip 安装原生文件选择器（select-skill-zip）
│   │   │   │   ├── context-menu.ts   # 文本框原生右键菜单：webContents 'context-menu' 事件（isEditable 门控，editFlags 控制 enable，i18n 本地化 undo/redo/cut/copy/paste/selectAll）
│   │   │   │   ├── debug.ts          # 开发模式 debug 动作
│   │   │   │   └── mobile.ts         # 移动端访问 IPC（get/enable/disable/regenerate-token/restart-tunnel/set-mode/set-public-domain）+ tunnel 状态推送；quick 模式自动启动 cloudflared，manual 模式仅暴露端口 + 用户自填域名
│   │   │   ├── tunnel/                # Cloudflare Quick Tunnel 集成（移动端远程访问中继，仅 quick 模式使用）
│   │   │   │   ├── provider.ts        # TunnelProvider / TunnelSession 抽象接口（预留未来扩展）
│   │   │   │   ├── cloudflare-provider.ts # Cloudflare Quick Tunnel 实现：spawn cloudflared tunnel --url、stdout 抓取 *.trycloudflare.com URL、packaged 二进制路径解析
│   │   │   │   └── manager.ts         # TunnelManager 单例：start/stop/restart 状态机 + onStateChange 事件订阅
  │   │   │   ├── window.ts             # BrowserWindow 创建与管理
  │   │   │   ├── quit-handlers.ts      # 退出编排：常规优雅关闭（隧道 5s + server 分阶段 + 30s 看门狗）与更新安装快路径（before-quit-for-update——electron-updater 对 Electron 内置 autoUpdater emit——隧道 1s、跳过 server 优雅关闭、app.exit(0) 收尾）双路径
  │   │   │   ├── lifecycle.ts          # 唯一退出标志（beginQuit/isQuitting + 更新专用 beginUpdateQuit/isUpdateQuit），供优雅退出与关闭拦截共用
│   │   │   ├── tray.ts               # 关闭至托盘：托盘创建/销毁与菜单（syncTray）、主窗口 close 拦截、showMainWindow（含 macOS Dock 显隐）
│   │       │   ├── server.ts             # server 实例管理（ensure/restart/stop，恒带 serverToken 鉴权 + modelSettingsPath 注入）+ 动态 host 重放（syncAllowedHosts）
│   │       │   ├── settings.ts           # electron-store 封装（hostPrefs/mobileAccess/openProjects/lastActiveProject/serverToken 顶层 key）+ applyThemeSource + getModelSettingsPath
│   │       │   └── migrate-legacy-settings.ts # 启动迁移：旧顶层 settings key 拆分到 model-settings.json/hostPrefs/mobileAccess 后删除（幂等，先触发 serverToken 提升）
│   │   └── e2e/                      # Playwright E2E 测试
│   │       ├── helpers/
│   │       │   ├── electron.ts       # Electron 应用启动辅助（测试项目创建、app launch）
│   │       │   ├── file-tree.ts      # 文件树 E2E 测试辅助（项目创建、app launch）
│   │       │   ├── chat.ts           # Chat E2E 测试辅助（mock agent 项目、WS mock、会话 API）
│   │       │   └── chat-history.ts   # Chat history E2E 辅助（event log fixture + sessions.db 播种）
│   │       ├── agent-dialog.spec.ts  # Agent 对话框搜索文件 E2E 测试
│   │       ├── agent-quick-links.spec.ts # 快捷链接 E2E 测试（桌面浮窗存活 / 移动端滑出面板 toggle）
│   │       ├── app-launch.spec.ts    # App 启动验证 smoke test
│   │       ├── close-to-tray.spec.ts # 关闭至托盘 E2E（默认隐藏不退出、单实例二次启动唤回、关闭开关后关窗退出）
│   │       ├── packaged-smoke.spec.ts # 打包产物冒烟测试（SPHERSE_SMOKE=1 门控：启动 electron-builder unpacked 二进制，验证 renderer 挂载 + server /health + 版本号；release CI 在 arch 匹配的 matrix job 上必跑）
│   │       ├── chat-streaming-resilience.spec.ts # Chat streaming 切换 session/后台流式/E2E WebSocket mock
│   │       ├── chat-history-render.spec.ts # Chat history 渲染 E2E 测试（全事件类型 fixture + retried/withdrawn 淘汰语义）
│   │       ├── project-close.spec.ts # 项目关闭 E2E 测试（streaming 中关闭断连 runtime、重启后干净重开）
│   │       ├── unsafe-location-guard.spec.ts # 易失区拦截 E2E 测试（SPHERSE_UNSAFE_ZONE + SPHERSE_E2E_DIALOG_RESPONSE seam：拒绝/确认 open-project、存量项目启动警告）
│   │       ├── project-marketplace.spec.ts # 项目市场 E2E 测试（stub manifest server + SPHERSE_PROJECT_MARKETPLACE_MANIFEST_URL + SPHERSE_E2E_SELECT_DIRECTORY seam：菜单 → 市场 → 下载 → 项目打开）
│   │       ├── prompts-marketplace.spec.ts # 提示词模板市场 E2E 测试（stub server + SPHERSE_PROMPT_MARKETPLACE_BASE_URL：agent dialog 入口 → 模板列表 → 复制 → 详情 → 返回）
│   │       ├── file-tree.spec.ts     # 文件树 E2E 测试（展开折叠、创建删除、溢出截断）
│   │       ├── agent-list.spec.ts              # Agent 列表展开折叠与会话重命名 E2E 测试
│   │       ├── floating-chat.spec.ts            # 浮窗聊天 E2E 测试（浮窗/关闭/拖动/调整大小/项目切换）
│   │       ├── content-split-pane.spec.ts       # 内容区分窗 E2E 测试（header / 右键分窗、拖动比例、重载与切项目恢复、删除结束、分窗划词发送至左栏会话）
│   │       ├── text-selection-session.spec.ts  # 划选会话 E2E 测试
│   │       ├── ui-sdk.spec.ts          # UI SDK postMessage action E2E 测试
│   │       ├── ui-sdk-data-crud.spec.ts # UI SDK data CRUD key-value 持久化 E2E 测试
│   │       └── ui-sdk-bridge.spec.ts   # 注入式 @spherse/sdk 桥接 E2E 测试（window.spherse.* 暴露面 / fire 导航 / call 往返 / api.* HTTP 桥接 resolve+reject / navigate 订阅回放）
│   ├── browser/                      # @spherse/browser — 浏览器本地版壳（P3：SharedWorker 内跑完整 runtime，无 server 进程）
│   │   ├── vite.config.ts            # Vite（react + tailwind + `node:path`→`@spherse/core/paths` alias + Node-only 动态目标 external；worker.format es；sw 独立入口固定输出 sw.js；base 由 SPHERSE_BROWSER_BASE 注入——默认 /，子路径部署（/dev/browser/）时 SW scope/资源面前缀/OPFS·IDB·localStorage 存储隔离前缀全部从 import.meta.env.BASE_URL 派生）
│   │   ├── src/
│   │   │   ├── main.tsx              # 注入 local transport 工厂 + BrowserHostBridge + createAppRoot + SW 注册（生产 /sw.js module）
│   │   │   ├── host-bridge-browser.tsx # BrowserHostBridge（kind browser、baseUrl=origin、project API 走 RPC browser.* / connection.*）
│   │   │   ├── client/runtime-transport.ts # RpcSharedWorkerTransport（postMessage 对象帧，structured clone 透传 Blob）
│   │   │   ├── worker/               # SharedWorker 侧：index（onconnect）+ rpc-app（RpcContext 组装/端口适配）+ registry（OPFS 持久注册表 + assembleProjectCore + OPFS/IDB storage 注入）+ model-settings + bus（trigger/agent/session 三通道）+ methods/（browser 版 content/settings/skills/attachments + browser.createProject）
│   │   │   └── sw/index.ts           # 资源面 SW：拦截 /api/projects/:id/preview/*（__auth 剥离、SDK 保留路由、HTML 注入、Range/ETag、白名单 403、OPFS 读）
│   │   └── e2e/                      # playwright chromium e2e（真实 SW/OPFS/SharedWorker：壳冒烟 + 资源面断言集）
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
├── scripts/
│   ├── rebuild-native.mjs            # Electron native dependency rebuild
│   └── build-changelog.mjs           # 发版 CI 用：GitHub releases 全量拉取 → 筛选/结构化 → changelog.json（纯函数导出供 desktop 测试）
├── docs/
│   ├── official/                     # 正式项目文档（始终与代码同步；索引与写作规范见 README.md）
│   │   ├── README.md                 # 按任务路由的索引 + official 写作规范
│   │   ├── architecture/             # 架构文档（按域拆分）
│   │   │   ├── index.md              # 全局概览 + package 边界
│   │   │   ├── core.md               # 内核/会话运行时/store/PM 门面
│   │   │   ├── capabilities.md       # 能力模块与工具聚合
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
│       ├── build-and-release.yml     # Git tag 触发的 CI：mac/win/linux 并行构建 + GitHub Releases 发布 + OSS 镜像/latest.json + publish-changelog 生成上传 changelog.json + 末尾 dispatch deploy-pages 联动 web 部署
│       ├── pr-build.yml              # PR 触发的 CI：checkout + npm ci + npm run verify（lint/build/typecheck/单测/i18n check）
│       ├── e2e.yml                   # PR 触发的 CI：macOS runner 跑 Electron E2E 全套（非 required，结果仅供参考；docs-only 跳过）
│       ├── deploy-pages.yml          # main 分支 landing/web/i18n 变更或发版流水线 workflow_dispatch 触发的 CI：构建并部署到 GitHub Pages（include_web 全量部署前从 gh-pages 恢复 dev/web）
│       └── deploy-web-dev.yml        # dev 分支 push / 手动触发：构建 web（WEB_ENV=dev）增量部署到 GitHub Pages 的 dev/web/；与 deploy-pages 共享 concurrency 串行写 gh-pages
├── .husky/
│   └── pre-commit                    # Husky pre-commit 钩子（执行 npm run lint）
├── AGENTS.md                         # agent/新成员入口：文档地图 + 命令 + 红线（细节单一权威来源 + 链接）
├── opencode.json                     # opencode 配置
├── eslint.config.js                  # ESLint 9 flat config（全仓库 lint 规则）
├── package.json                      # npm workspace root
└── tsconfig.base.json                # 共享 TypeScript 配置
```
