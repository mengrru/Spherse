# 实施计划

依据：`design.md`（同目录）。每项完成后勾选；括号内为对应的 design 决策 / 章节。步骤 1–7 属于本设计，步骤 8 归 rpc 线。commit 按步骤切分，是否提交由 owner 决定。

## 步骤 1（NC0）：包骨架与 cordis 接入

- [x] 根 `package.json`：`workspaces` 加入 `packages/new-core`（排在 `packages/sdk` 之后、`packages/core` 之前）
- [x] `packages/new-core/package.json`：`@spherse/new-core`，ESM，`sideEffects: false`；scripts 与现 core 一致；`cordis` 精确锁 `4.0.0-rc.14`（D-NC1）
- [x] `packages/new-core/tsconfig.json`：沿用 base + DOM lib，`exclude` 测试目录
- [x] `packages/new-core/vitest.config.ts`：先只有 node project；browser project 随步骤 5 的 `openProject` 冒烟再加
- [x] `src/cordis.ts`：全包唯一的 cordis 运行时 import 点，再导出 `Context` / `Service` / `symbols` 与类型（D-NC1）
- [x] `src/index.ts`：browser-safe 导出面，初始只含 cordis 类型再导出
- [x] `src/__tests__/cordis/rc14-semantics.test.ts`：调研篇 18 项断言各一条用例 + 「不 await 子组件则 init 失败静默」（§9）
- [x] 根 `eslint.config.js`：new-core 共享层禁 `node:*` 与 `cordis`（仅 `src/cordis.ts` 可 import cordis，`src/node/` 可用 `node:*`）；全包禁 `.plugin(`；`plugins/` `node/` `compat/` 禁直接派发；业务目录禁 `ctx.get` / `ctx.reflect.get`（D-NC5 / D-NC7 / D-NC12 / §5）
- [x] 验证：new-core 的 lint / typecheck / test 全绿，根 `eslint` 不回归

## 步骤 2（NC1-a）：领域纯函数与词汇表平移（可平移类）

源为 `packages/core/src`，目标为 `packages/new-core/src`；逻辑与测试原样迁入，只改 import 路径。共享层一律以 `utils/paths` 处理项目内相对路径，不 import `node:*`（D-NC12）。

- [x] `utils/`：`paths`、`settle-within`、`xml-escape`、`binary-detect`、`bytes`、`random`、`sha256`、`fs-walk`、`token-estimate`（原 `context/token-estimate.ts`）
- [x] `utils/path-safety.ts`：`resolveProjectPath` / `assertInsideProject` / `isPathInside` / `isProjectMetaPath` 的 POSIX 实现（原实现依赖 `node:path`，改基于 `utils/paths`）；Windows 路径语义由 `src/node/` 的 OS 路径实现负责，本步只留 TODO 到步骤 3
- [x] `errors.ts`、`types.ts`（领域类型）、`logger.ts`（宿主 `Logger` 结构接口，供 exporter 桥接与 compat 使用）
- [x] `services/sessions/events.ts`（`SessionEventMap`）、`services/sessions/types.ts`（control 事件）、`services/sessions/fold.ts`、`services/sessions/search.ts`
- [x] `services/sessions/digest.ts`：从 `context/compaction.ts` 只迁 fold 依赖的 `wrapDigestContent` 及摘要识别辅助；plan / digest 生成留给步骤 6 的 compaction 插件
- [x] `services/access/`：`path-category`、`denied-paths`、纯裁决部分（`llmAccessPolicy` / `serverAccessPolicy`），`PathRule` 类型归此
- [x] 测试平移：`session/fold`、`context/token-estimate`、`context/compaction` 中仅摘要包裹相关用例、`utils/*`、`access/*`
- [x] 验证：new-core test / lint / typecheck 全绿

## 步骤 3（NC1-b）：存储与端口平移（可平移类）

- [x] `src/store/`：端口接口 `fs-port`、`session-port`、`memory-port`、`storage-port`；browser-safe 实现 `opfs-fs-port`、`idb-session-store`、`idb-memory-store`、`idb-util`
- [x] `src/node/`：`node-fs-port`、`sqlite-session-store`（原 `store/session.ts`）、`sqlite-memory-store`（原 `store/memory.ts`）、`node-skill-install`、`fs-move`；`installMarketplaceProjectZip` 的解压逻辑留到步骤 7 的 loader 同批
- [x] `src/store/`：`project-config`、`agent-profile`、`agent-slug`、`skill`、`trigger`、`mcp-config`；`mcp-config` 不再 import `mcp/`（`normalizeMcpConfig` 的纯函数部分随迁，连接逻辑留步骤 6）
- [x] `SkillStore` 删除 `?? new FileWriteMutex()` 默认分支，mutex 必填（§7）
- [x] `src/services/sessions/legacy-migrate.ts`：依赖 `SessionStorePort`，随本步迁入
- [x] 测试平移：三套端口契约套件（node + browser）、sqlite / IDB store、profile / config / skill / trigger / mcp-config；browser 契约测试随 vitest browser project 启用
- [x] `vitest.config.ts` 增加 browser project（playwright chromium），需先安装浏览器
- [x] 验证：new-core test（含 browser）/ lint / typecheck 全绿

## 步骤 4（NC1-c）：app 级 host 与平台组件

- [x] `host/`：`createAgentHost({ logger? })` → `{ ctx, models, dispose }`；注册 logger exporter 桥接宿主 `Logger`（作者规则 5）
- [x] `services/models/`：`ModelCatalog` 迁入为 `ModelsService`，`configure()` 原地更新 key 与自定义 provider；删除模块级 `defaultCatalog`，`getImageSupportedProviders` / `getImageModels` 改经服务（§7）
- [x] `services/models/`：图片 provider（openai / zhipu / seedream）随迁，改读服务而非模块单例
- [x] 平台组件：`PlatformStorageComponent`（provide `fs` / `sessionStore` / `memoryStore` 三个值）；`src/node/` 提供 `NodeFsPort` / sqlite 工厂 / `installSkillZip` 的默认 storage 工厂
- [x] 测试：`createAgentHost` 单测（exporter 桥接、`dispose`）；`ModelsService` 测试平移（catalog、custom providers、images）
- [x] 验证：new-core test / lint / typecheck 全绿

## 步骤 5（NC1-d）：核心服务与 `openProject`

- [x] `services/project/`：`ProjectService`（`ProjectStore` + 写门面 + config / skills / index / changelog；`[Service.init]` 异步 open / create / presets；disposer 执行 `ProjectStore.close()`；§4.2 依赖声明）
- [x] 互斥锁 key 统一为项目内相对的 POSIX 路径（PM 写门面、`SkillStore`、后续的文件工具同一 key 空间）；`filePath` 字段改相对路径（偏差记录 9）
- [x] `services/agents/`：`AgentsService`（`AgentStore` 聚合、agent 增删改查、按工厂构造 per-agent store）；事件声明 `agents/events.ts`（`agent/created` / `updated` / `deleted` / `config-changed`），观察类用 `parallel` 不 await + `.catch`（§4.3 / §4.4）
- [x] `services/sessions/`：`SessionsService`（会话池、单飞 restore、目录查询、runConfig；构造时捕获 ctx，结构性操作只用该字段——作者规则 4）；事件声明 `sessions/events.ts`（`session/updated` / `event` / `closed`）
- [x] `services/session/`：`SessionComponent` + `SessionRunner` 骨架；`bridge/`：pi `Agent` 构造、直连管线写死为 log → sanitizer → persist → sink、in-flight guard、control bus；`runner.dispose()` = abort → 排空 → `session/closed` → 释放（§4.6 / §4.7）
- [x] `host/`：`ProjectComponent` + `openProject()`（async apply 逐个 `await ctx.use()` 并校验 `state === ACTIVE`；`OpenProjectOptions` 完整签名；D-NC16 / §6）
- [x] `src/node/`：`createProject()` 兼容导出（Node 默认 storage + 全量插件占位）
- [x] 会话装配最小实现：内置 block + 无工具即可构造 `Agent`；贡献事件与合并规则留步骤 6
- [x] 测试：`openProject` Node 冒烟（init 失败 reject 且已打开资源关闭、关闭顺序 会话排空 → sessions → store、子组件未激活时报错）、browser mode 冒烟
- [x] 验证：new-core test（含 browser）/ lint / typecheck 全绿

## 步骤 6（NC2）：能力组件化与贡献事件

- [x] `services/session/events.ts`：7 个贡献事件与 turn 钩子事件的声明；`SessionRunner.assemble()` 派发 + §4.5 合并规则（同名 `ConflictError`、白名单、priority 排序）
- [x] `services/session/`：`TurnStart` / `TurnEnd` 载荷（命名空间工具集、上下文区、`TurnEventAppender`、`summarize()`、token 用量）
- [x] `bridge/`：`beforeToolCall` → `agent/tool/before`（`waterfall`），`afterToolCall` → `agent/tool/after`（观察类，包 try/catch）；`transformContext` 不桥接（D-NC19）
- [x] `plugins/` 15 个组件：fs、skill、changelog、render、agent-mgmt、interaction（core 与 run-command 分属 `plugins/` 与 `src/node/`）、project-config、data、web-search、mcp、trigger、memory、compaction、time-perception、attachments；各自 = `index.ts`（`name` / `inject` / `apply`）+ tools + 私有 store
- [x] 内置 priority 分段（§4.5）；MCP 工具包 `withApproval`、`trusted` 免审批（§7 / D-NC17）；compaction 走 `TurnEnd.summarize`（§7）
- [x] `trigger/validation` 保留子路径导出；`tools/with-approval` 迁为 `services/session/` 内的工具级包装
- [x] 测试：各插件单测平移；重写类（assembly / p2-behaviors / 动态装载）以顺序无关契约测试、生效时机契约测试、装配探针替代；断言「同名覆盖」的用例改为断言报错（§9）
- [x] 验证：new-core test / lint / typecheck 全绿

## 步骤 7（NC3）：兼容门面与消费方切换

前置：server 线已删除 deprecated REST 路由（D-NC14）。

- [x] `compat/`：`ProjectRuntime` / `ProjectManager` / `SessionManager` 同形门面（§4.10 成员表；shutdown 后返回 no-op disposer）——偏差见记录 37
- [x] `compat/host`：`/host` 子路径导出 `HostContext` 类型、`HostServiceKey`、`createAgentHost`（保留到 NC4）——实际落在 `src/host/index.ts`，见记录 37
- [x] `src/node/`：外部插件 loader 以 Component 契约重做（manifest 不变；形状 / 白名单预检 warn 跳过；`init` 失败项目装配失败，§4.9）；`installMarketplaceProjectZip` 迁入
- [x] `packages/server`：`createMultiProjectServer` 以 `createAgentHost()` 取代自建 `appHost`（D-NC18）；`registry.ts` 切到新 `createProject`——见记录 32
- [x] `packages/rpc`：import 切到 new-core（含 `/host`、`/errors`、`/trigger/validation`）——见记录 33
- [x] `packages/browser`：`worker/registry.ts` 切到 `openProject`——见记录 34
- [x] 删除旧 `packages/core` 的 `host/` `plugins/` `kernel/` `assemble.ts` `factory.ts` `project-runtime.ts` 及其测试；包改名 `@spherse/core`（D-NC15）
- [x] 测试：rpc / server / browser / desktop 现有测试迁移到新 core——差异不止 import 路径，伸入旧 core 私有成员的用例已按公开面重写（记录 33–36、39）；renderer 单轨化后 app 单测 173 文件 / 1421 例，e2e 迁移见记录 40
- [x] 验证：根 `npm run verify`（lint 0 error；全量 build / typecheck 通过；单测 core 1814、rpc 156、server 401、app 1421、desktop 280、browser 11、其余包全绿；i18n 检查通过）

## 步骤 8（NC4，归 rpc 线，D-NC20）

- [x] RPC 方法组改为带 `inject` 的组件；可选方法组（memory / triggers）拆到对应插件
- [x] bus 接线与 model settings 归一化下沉为 server / browser 共用组件
- [x] 删除 `compat/` 与 `/host`

三项由 `docs/dev/infra/2026-12-04-nc4-rpc-method-components/`（NC4 的 design 与 plan）完成；可选方法组是 memory / triggers / data 三个。

## 收尾

- [x] 根 `npm run verify` 全绿（lint 0 error；全量 build / typecheck 通过；单测 core 153 文件 / 2019 例、contracts 85、rpc 162、server 390、app 1439、desktop 295、browser 12，其余包全绿；i18n 检查通过）
- [x] doc-sync：project-structure / core.md / capabilities.md / core README / ADR / backlog（design §12）——另含 server.md / desktop.md / index.md / glossary.md / data-conventions.md / security.md / chat.md / frontend.md / testing.md 的旧 core 路径与已删 REST 端点修正、ADR-0016 新增、server README 示例
- [x] code review sub agent + 反馈处理（见下「Code review 处理记录」；修复落在提交 48eca6da、3e66435b 与其后的收尾提交）
- [x] 提交完成，PR 随推送创建（base = dev）

## Code review 处理记录（2026-12-04）

提交 604039d8 之后派四个只读 sub agent 审查（core 服务层与生命周期、core 插件层与 Node 实现、消费方切换与旧 WS 删除），对照 design 与代码现状。反馈处理如下；「未修」项均已在 backlog 或记录 54 中落档。

| 级别 | 发现 | 来源 | 处理 |
|---|---|---|---|
| critical | 访问策略对项目内绝对路径整体失效（可读写其他 agent 的 `mcp.json`、memory、plugins 目录） | dev 既有 | 已修（记录 45） |
| critical | Windows：POSIX `resolveProjectPath` 的返回值被当 OS 绝对路径，内容浏览 / 预览 / 下载 / 上传失效 | 本分支引入 | 已修（记录 46） |
| important | Windows：「安装目录易失区」防数据丢失警告 fail-open | 本分支引入 | 已修（记录 46） |
| important | lint 对动态 import `node:*`、`this.ctx.get`、相对 import `src/node` 不生效 | 本分支 | 已修（记录 50） |
| important | zip-slip 预检分支没有被测试命中 | 本分支 | 已补测（记录 55） |
| important | 导出面宽于「只导出被消费的符号」 | 本分支 | 已修主要部分（记录 50） |
| important | desktop 包没有「不 mock 被测方法」的契约测试（红线） | 本分支 | 已补（记录 53） |
| important | web 恢复探测在 RPC 轨上是空操作 | dev 既有 | 已修（记录 52） |
| important | `rpcMethodSchemas` 有 4 个方法的 result 与实现不符 | dev 既有 | 已修（记录 53） |
| medium | marketplace 项目 zip 安装不过滤 `.spherse/plugins` | dev 既有 | 未修：属 D-P6 信任链的设计问题，需 owner 决定；现状已写入 `security.md` 与 backlog |
| medium | `agent/deleted` 时序反转，门面的 `deleted` 早于数据删除 | 本分支 | 已修（记录 47） |
| medium | `memory` 服务不存在，design 与文档自相矛盾 | 本分支 | 文档按现状改写，服务暂不补（记录 48） |
| medium | `updateIndex` / `appendChangelog` 绕过写门面 | 既有 | 已修（记录 49） |
| medium | 同一 host 两个 project 的会话级事件隔离没有回归测试 | 本分支 | 已补测（记录 55） |
| medium | `/api/rpc-debug` 在打包态仍会注册 | dev 既有 | 已修（记录 51） |
| medium | browser 的 alias / shim 已无人需要 | 本分支遗留 | 已删（提交 3e66435b） |
| medium | 文档与代码不符（约 20 处） | 混合 | 已同步（提交 3e66435b 之后） |
| minor | 约 30 条（关闭时仍派发 `agent/turn/after`、`assertActive` 报错面、函数形态的 `builtin`、日志前缀、MCP 日志泄密、`withApproval` fail-open、死代码、去重等） | 混合 | 选择性修复（记录 49–50）；`run_command` 既有问题、i18n、日志格式化等转入 backlog |

## 实现过程的关键偏差记录（供 review 参考）

1. **lint 规则的组织方式**（步骤 1）：flat config 里后出现的同名规则会整体覆盖先出现的，按「通用规则 + 目录追加规则」分多个对象写会让前者失效；改为每个目录组各给一份完整清单（`ncCommon` / `ncNoDispatch` / `ncNoGet` 组合）。正则型属性选择器的闭合写法是 `name=/…/]`，多一个引号会让 esquery 解析失败。
2. **`ctx.get` 的 lint 选择器**（步骤 1）：按变量名匹配 `ctx` / `home`（作者规则 4 约定的捕获字段名），不是按类型；改名时需同步 `eslint.config.js` 的 `ncNoGet`。
3. **`path-safety` 改为 POSIX 实现**（步骤 2）：与原 `node:path` 实现做差分加随机 fuzz（约 19 万次）零差异；已知差异是相对 `projectRoot` / 相对 `targetPath` 的解析基准从 `process.cwd()` 变为虚拟根 `/`（调用方均传绝对根，browser 无 cwd）；`utils/paths.resolve` 保留尾斜杠，`path-safety` 内补去尾斜杠以保持原语义。
4. **access 的两处边界行为变化**（步骤 2，接受新行为）：`"./"`、`"a/../"` 归一化为 `"."`（原为 `""`，只影响区分二者的自定义 `PathRule`，仓库内零实现者）；盘符相对形式（`"C:x"`、`"a:b"`）被拒绝（原接受），更严格。
5. **digest 拆分**（步骤 2）：`wrapDigestContent` 与 `isDigestMessage` 归 `services/sessions/digest.ts`，`session/status.ts` 也依赖后者，放 services 侧避免 services 反向依赖 plugins；其余 plan / digest 生成函数归 `plugins/compaction/compaction.ts`。
6. **`tools/file-write-mutex.test.ts`**（步骤 2）：随 `utils/file-write-mutex.ts` 迁入 `__tests__/utils/`。
7. **环境**（步骤 3 前置）：`better-sqlite3` 原生二进制从同 lock、同 Node 的 dev-v2 worktree 构建产物复制而来（已验证可加载），未在本 worktree 重新编译；`package.json` 暂不加 `pretest` 的 rebuild 钩子。playwright chromium 已在本机缓存，无需下载。
8. **构造函数签名变化**（步骤 3）：TS 不允许必填参数排在可选参数之后——`SkillStore(fsPort, relSkillDir, skillDir, fileWriteMutex, builtinSources?, additionalSkillDirs = [], zipInstaller?)`；`AgentStore(agentDir, agentId, fsPort, relAgentDir, storage, fileWriteMutex, logger?, onSessionChange?)`，`runProfileLocked` 删掉无 mutex 时不加锁的分支；`SqliteMemoryStore(agentDir, fsPort, relCorePath?, logger?)`。sqlite 文件不再转出 port 类型，也不导出 `SessionStore` / `MemoryStore` 别名。
9. **Windows 下的绝对路径拼接**（步骤 3 暴露，步骤 5 落地）：共享层用 POSIX `join` 拼 OS 绝对路径会得到混合分隔符，`createSkill` 与 `installSkillZip` 对同一 skill 算出的互斥锁 key 可能不同。决定：互斥锁 key 与 `filePath` 字段统一改用项目内相对的 POSIX 路径（互斥锁每 project 一把，相对路径即唯一身份；browser 形态没有绝对路径概念），共享层不再构造任何绝对路径，不给 `FsPort` 增加接口。`filePath` 语义变化需在步骤 7 核对消费方。
10. **其余小项**（步骤 3）：`AgentProfileStore` 删除只写不读的私有字段 `themePath`；`node-skill-install.ts` 的 zip-slip 校验改用文件内基于 `node:path` 的 `isPathInside`（POSIX 版在 Windows 上会把反斜杠路径判成目录外）；`MCP_TOOL_NAME_PREFIX` 等纯函数与配置类型并入 `store/mcp-config.ts`，`McpServerInfo` 留步骤 6；`EMPTY_MCP_CONFIG` 无引用未迁；`SessionEventLog` 归步骤 5，其测试暂用文件内 helper。
11. **`memoryStoreFactory` 的 core.md 位置**（步骤 4）：`SqliteMemoryStore` 第三参传 `<agent 相对项目的 POSIX 路径>/memory/core.md`，保持 `<agentDir>/memory/core.md` 的既有布局（与 `data-conventions.md` 一致），而不是落到项目根。
12. **`FiberState` 不再从 cordis 再导出**（步骤 4 发现，步骤 1 遗留）：它是 cordis 的 `const enum`，tsc 产物里被内联，`dist` 实际不导出。改为自备 `src/fiber-state.ts`（`FIBER_STATE` / `FIBER_STATE_CODE` / `fiberStateName`），测试与宿主代码一律用它。
13. **`ModelsService` 的 API**（步骤 4）：`super(ctx, "models")`，委托 `ModelCatalog` 的既有公开面，新增 `configure({ providerKeys, customProviders })` 原地更新；`ModelsHandle` 即服务实例的窄类型。`getProviderApiKey()` 暂时保留（dev 既有），D-NC7 / D2 的「key 不进插件可达面」留到步骤 6 迁 web-search 与 generate-image 时收窄。
14. **`createAgentHost` 的可处置性**（步骤 4）：root ctx 上只挂 logger exporter，其余挂在 `agent-host` 子组件的 fiber 上；`dispose()` 先销毁该 fiber 再摘 exporter，销毁期间的日志仍能桥接。
15. **项目级日志**（步骤 5 前定）：new-core 内部一律用 `ctx.logger`，`OpenProjectOptions` 不再有 `logger` 选项；项目归属经 cordis logger 的 name 体现，宿主 exporter 可自行加绑定。server 侧每个 project 一个 `logger.child({ projectRoot })` 的绑定在切换时丢失，属可接受的日志形态变化。
16. **作者规则 4 细化**（步骤 5A）：Service 替调用方登记、应随调用方 fiber 摘除的资源（`access.register(rule)`）用方法内的 `this.ctx`（调用方 ctx）登记 effect；为自身做的结构性操作仍只用构造时捕获的 ctx。
17. **步骤 5A 的结构调整**：`AgentStore` / `AgentProfileStore` / `SkillStore` 去掉绝对目录参数，改为项目内相对路径；`installSkillZip(zipPath, projectRoot, relSkillDir, mutex, options?)`；互斥锁 key 统一为相对 POSIX 路径（PM 写门面、`createSkill`、`installSkillZip`、agent profile 锁，经变异验证）；`AgentProfile.filePath` / `SkillDefinition.filePath` 改相对路径；`ProjectStore` 的 `agent_updated` 换成 `agent/created|updated|deleted|config-changed` 与 `session/updated` 事件；presets 在 `agents` 激活后、插件之前运行；新增 `loggerOf(ctx)` 把 store 的 pino 风格日志接到 `ctx.logger`（`trace` 丢弃、`fatal` 映射到 error）。
18. **presets 构建产物**：在 worktree 内执行 `npm run build -w @spherse/presets`（产物在 git 忽略的 `dist/`），new-core 经 workspace 符号链接解析；曾出现的 `packages/new-core/node_modules/@spherse/presets` 临时拷贝已删除。
19. **步骤 5B 的结构调整**：`init` / `initForRestore` 合并为 `SessionRunner.open`（`repairLog` 总是执行，空日志即无操作）；`SessionRunner.dispose()` = abort → 等待 settle → `session/closed` → 释放，关闭开始后拒绝新 turn；`SessionEventLog` 新增 `onCommit`（落库后、通知订阅者前）接 `session/event`；`SessionComponent` 的配置多一个必填 `observer`（`sessions` 私有构造的派发入口），避免把派发暴露成公开方法；sanitizer 由 middleware 改为 `transform(event)`，delta 管线固定为 `dispatchDelta`；删除 `agentRef`、`closeAll`、`sessionExists`；`destroySession` 返回 Promise、`evictAgent` 等待排空、`releaseSession` 同步返回后台排空；runner 在 `await` 之后检查 `fiber.uid === null`，fiber 已开始卸载时直接释放 runner。
20. **`isMissingFileError`**（步骤 5B 发现的浏览器缺陷，已修）：共享层经 FsPort 读文件时，Node 抛 `code === "ENOENT"`、OPFS 抛 `DOMException`（`NotFoundError`）；原先只认前者，浏览器里缺 `AGENTS.md` 会导致会话创建失败。`store/fs-port.ts` 新增 `isMissingFileError`，`ProjectService.readIndex` / `renamePath` 与 `McpConfigStore` 改用它；浏览器冒烟覆盖缺 `AGENTS.md` 的场景。
21. **留到后续步骤的缺口**：① 会话排空没有超时，工具或 stream 不响应 abort 时 project 关闭会一直等待（步骤 6 加上限，超时强制释放并记 error）；② `agent/config-changed` 目前只派发 `mcp`；③ `session-runner.ts`（573 行）与 `sessions-service.ts`（519 行）超过 350 行关注线，步骤 6 拆出装配与 turn 编排；④ `services/models` 值 import pi-ai（provider 侧），「bridge 是唯一值 import pi 的层」应理解为「bridge 是唯一接触 agent loop 的层」；⑤ IDB store 异步打开而 `SessionStoreFactory` 同步，宿主需预热（与 dev 的 lazy store 做法一致）。
22. **步骤 6 的结构**：会话层拆为 `session-runner.ts`（357 行）、`turn-runner.ts`（turn 编排）、`turn-events.ts`、`turn.ts`、`dispatch.ts`、`assembly.ts`（派发与合并规则）、`prompt-blocks.ts`（内置 block）、`agent-config.ts`、`with-approval.ts`、`events.ts`；pi bridge 增加 `summarize.ts` 与 `wireToolHooks`。`mcp-client.ts`（541 行）与 `data/data-store.ts`（452 行）为原样迁入，超过 350 行关注线。
23. **步骤 6 接线**：`BUILTIN_PROJECT_PLUGINS = [...TOOL_PLUGINS, ...SERVICE_PLUGINS]`（11 个工具类插件 + mcp / trigger / data / compaction）；`PROJECT_SERVICES` 追加 `mcp`、`triggers`、`data`（不追加时同一 host 开第二个 project 会报 service 重复注册）；`run_command` 是 Node 专属插件（`src/node/run-command-plugin.ts`），由 `createProject` 默认加入，browser 形态不加载。
24. **`TurnEnd.context` 增加 `maxOutputTokens`**（`number | null`）：compaction 据此恢复「摘要上限不超过模型输出上限」的收窄。
25. **`agent/deleted` 改为在删除数据之前广播**：处理器（trigger 的 `deleteAllForAgent`、mcp 的 `invalidate`）需要 agent 的配置与存储仍在，才能做级联清理；排空会话仍在最前。design §4.6 同步。
26. **memory 两个 block 的 priority**：guide 110、core 100，保持原提示词里 guide 在 core 之前的顺序；两者同为 100 时会按 kind 字典序把 core 排到前面。
27. **`triggers.on()` 经调用方 ctx 登记 effect**：订阅方插件卸载时监听自动摘除，`off(type, handler)` 仍然可用（与作者规则 4 的「替调用方登记」同一种做法）。
28. **步骤 6 的行为变化**（除 design 已记的 6A 各条）：fs 写工具与 data store 的互斥锁 key 改为项目内相对路径；`search_content` 的结果路径改为相对路径；`generate_image` 与 `web_search` 的配置源从环境变量改为 `models.configure(...)`（图片：`image: { defaultModel, providerKeys }`），**不再回退 env**；`<mcp-context>` 不再带哨兵注释，改为上下文区；MCP 合并成功后才记录 revision memo，命名空间冲突抛 `ConflictError`（钩子 warn，本 turn 不挂 MCP 工具，下一 turn 重试）；trigger 的「会话是否存在」改为按持久化记录的 `status === "active"` 判断（重启后 `existing_session` 仍可复用）；`generate_image` 写文件仍直接走 fsPort、不经互斥锁（与旧版一致）。
29. **留到步骤 7 的缺口**：① server 的 `applyModelSettingsToEnv` 要改为 `host.models.configure({ providerKeys, customProviders, image })`，否则切换后 `generate_image` 恒为未配置、`web_search` 恒隐藏；② `src/index.ts` 需再导出 app 在用的卡片详情类型（`RenderCardDetails` 等）、data 错误类、`TriggerService` 类型与 mcp 配置类型；③ `web_search` 插件仍拿到原始 DeepSeek key（请求头与错误脱敏需要），D2 的收窄需要给 `models` 加带鉴权的调用面；④ 非 yolo agent 的每次 MCP 工具调用都会弹审批，需要给可信 server 配 `trusted: true`。
30. **测试基线**：browser project 加了 `optimizeDeps.include`（typebox、cron-parser、mcp client），避免冷缓存时 vite 重载测试；若干早期测试把「内置插件为空」写进了断言，接线后改为显式 `plugins: []`。
31. **REST 删除的保留项**（步骤 7 前置，server 线）：业务面路由删除后保留三个 connection 端点——`GET /api/connection/info`、`GET /api/projects`、`GET /api/projects/:projectId/info`——`packages/web` 壳（`host-bridge-web.tsx` 的 `restoreProjects`、`version-guard.tsx` 的版本协商）仍经 REST 读取，`routes/connection.ts` 标注 deprecated 过渡；dev-only 的 `POST /api/rpc-debug` 网关保留（`rpc/debug-gateway.ts`，非 production 或 `SPHERSE_RPC_DEBUG=1` 注册）。
32. **server 的模型配置不再写 `process.env`**（步骤 7）：`applyModelSettingsToEnv` 改为 `applyModelSettings(models, settings)`，经 `host.models.configure({ providerKeys, customProviders, image })` 原地更新；`CreateServerOptions` 删除 `modelCatalog` 选项（`models` 由 `createAgentHost()` 创建，进程级唯一）；`closeMultiProjectServer` 的阶段顺序变为 hub → registry → fastify → `host.dispose()`。
33. **`RpcRegistry.getImageSupportedProviders()`**（步骤 7）：`RpcRegistry` 端口新增该方法，`settings.imageProviders` 方法改经它取图片 provider 目录（不再依赖模块级目录）；server 由 `ProjectRegistry` 转发 `models.getImageSupportedProviders()`，browser 同形。`RpcProjectContext` 结构不变（`runtime` / `projectManager` / `sessionRuntime` / `triggerManager`）。
34. **browser 的 `generate_image`**（步骤 7）：`worker/model-settings.ts` 的 `applyModelSettings` 改为带 `image: { defaultModel, providerKeys }` 的 `models.configure(...)`（原只设文本 key，`generate_image` 在 browser 形态恒为未配置）；每个 SharedWorker 一个 `createAgentHost()`，`worker/registry.ts` 经 `openProject` + `createProjectRuntime` 打开项目。
35. **新 lint 规则**（步骤 7）：`packages/browser/src`、`packages/rpc/src`（除 `host-bridge.ts`）、`packages/app/src`、`packages/web/src` 的非测试源码禁止 import `@spherse/core/node`（D-NC12：浏览器图谱不得引入 Node 专属导出）。
36. **环境**（步骤 7）：electron 41.10.7 与 `better-sqlite3` 原生二进制按实施记录从 dev-v2 worktree 的安装产物复制而来，未在本 worktree 重新下载 / 编译（doc-sync 时只核对了产物存在：`node_modules/electron/dist`、`better-sqlite3/build/Release/better_sqlite3.node`）。
37. **compat 门面的形状偏差**（步骤 7）：`ProjectManager.onAgentChange` / `onSessionChange` 返回 `void`（与 dev 既有调用方同形），只保留 `off*(handler)`；shutdown 之后调用返回 no-op disposer 并 warn。`/host` 子路径落在 `src/host/index.ts`（导出 `HostContext`、`HostServiceKey`、`createAgentHost`、`ModelsHandle`），不在 `compat/host`。`ProjectRuntime.timerService` 仅为既有测试保留（`stop()` no-op）。
38. **消费方测试的实际结果**（步骤 7）：未做到「除 import 路径外零 diff」——server 测试新增 `packages/server/src/__tests__/test-core.ts`（`openTestProject`：真实 `createAgentHost()` + `createProject` + `createProjectRuntime`）作为统一装配入口；随 REST 删除删去 `sessions-create.test.ts`、`sessions-status-contract.test.ts`，新增 RPC 版 `packages/server/src/__tests__/rpc-sessions-status.test.ts`；rpc 包新增 `packages/rpc/src/__tests__/rpc-settings.test.ts`；`chat-hub-runtime-contract.test.ts`、`registry.test.ts`、`model-settings.test.ts`、`trigger-log-visibility.test.ts`、`shutdown.test.ts`、desktop `server-assembly.test.ts`（改经 `/api/rpc-debug`）等按新装配重写。desktop e2e 迁移由并行任务进行中，本 plan 不记录其结论。
39. **renderer 单轨 RPC**（步骤 7）：删除 localStorage 的 `spherse:rpc-client` 门控与 REST 回退分支、整套业务 REST 客户端（`createApiClient` / `createGlobalApiClient`）、`/ws/bus` 旧分支与旧聊天 WS 链路 `createSessionLink`；保留资源面 HTTP 与 RPC 传输在用的 `ApiError` / `createAuthedFetch` / `buildWsUrl` / `WsConnection`。顺带修了一处既有缺口：`bus-store.initRpcBus` 现在会补订阅在 bus 绑定前注册的 handler（原来先挂载后连接的订阅者永远收不到事件），已加单测。server 的 `/ws/bus` 与 `/ws/projects/:id/chat/…` 自此没有 renderer 消费者，留给 server 线删除。
40. **e2e 迁移**（步骤 7）：辅助函数不再强制 legacy 模式；10 处直接调 REST 的位置改走 RPC（`rpcCall` 经 dev-only `/api/rpc-debug`，或 `mockRpcChat`——代理 `/ws/rpc` 到真实 server、只拦截 chat scope）。`project-close.spec.ts` 的断言由 socket 开关计数改为 chat scope 的 sub / unsub 计数（RPC socket 是共享的）。迁移后实跑 65 例：64 过，1 例是 backlog 已记录的 flaky（`text-selection-session` 的 compact viewport 用例，单跑通过）；未触碰的 spec 未跑。e2e 目录不在任何 eslint `files` 块内（既有缺口），且没有专用 tsconfig。
41. **文档同步**（步骤 7）：`project-structure` / `core.md` / `capabilities.md` / `server.md` / `desktop.md` / `frontend.md` / `chat.md` / `security.md` / `glossary` / `data-conventions` / `testing` / `index` 与 core、server、presets 的 README 已更新；新增 ADR-0016，ADR-0002 标为被取代、ADR-0003 补注激活顺序改由 inject 决定；根 `AGENTS.md` 的 core 一行与契约测试红线改为新说法。未做：`services/` 与 `bridge/` 不得 import `plugins/` 的分层 lint（backlog 已如实记录）。
42. **环境**：Electron 二进制与 Node ABI 的 `better-sqlite3` 二进制都是从同 lock 的 dev-v2 worktree 复制而来；e2e 的 `rebuild-native` 会把 sqlite 重建为 Electron ABI，跑完已恢复 Node 版本并核对 sha256。
43. **旧 WebSocket 端点删除**（server 线，接记录 39）：删除 renderer 已无消费者的两个 legacy 入口——`/ws/bus`（`server/src/bus/ws-bus.ts`）与 `/ws/projects/:projectId/chat/:agentId/:sessionId`（`server/src/chat/ws-chat.ts`）及其域门面 `bus/index.ts`、`chat/index.ts`（后者只剩 re-export，`chat/` 目录随之删除，`ChatSessionHub` 改由组合根、`shutdown.ts`、`rpc/ws-rpc.ts` 直接从 `@spherse/rpc/chat` 引用）。依据：全仓库 grep 确认 renderer 只剩 `/ws/rpc`（`app/src/lib/rpc/ws-transport.ts`），e2e 只拦截 `/ws/rpc`，web / sdk / desktop main 与 preload 均不引用；`middlewares/auth.ts` 的 `/ws/` 鉴权因 `/ws/rpc` 保留。RPC 共用部分全部保留：`bus/bus-channels.ts`（`attachBusChannel`，RPC bus scope 的事件源）、`bus/fs-watcher.ts`、`lib/debug-sink.ts`、chat hub，以及 contracts 的 `chatServerEvent` / `chatReplayEvent` 全族（RPC chat scope 的 event payload）。随端点删除的契约：`CHAT_CLOSE_CODES`（RPC 传输无 fatal close code）、`busClientMessage` / `busServerMessage` 两个旧信封 schema 及其 parser 与派生类型；`@spherse/rpc/chat` 导出面移除只被 ws-chat 使用的 `classifyRunError` 与 `ChatSessionAttachment` / `ChannelCloseReason`。测试：`ws-chat.test.ts`（24 例，全部驱动已删 handler；hub 行为由 rpc 包的 chat-session-hub / chat-channel / rpc-chat / rpc-ws 套件覆盖）删除；`ws-bus.test.ts` 按 `attachBusChannel` 重写为 `bus-channels.test.ts`——保留 20 例共享代码断言，去掉 7 例端点专属（订阅去重、ping/pong、`emit-trigger-event`、非法消息、重复 close）；server 44 文件 / 401 例 → 43 / 369。顺带清理步骤 7 遗留的 contracts 孤儿 schema（RPC 方法各自内联定义 params，schema 与派生类型均零消费者）：`agentCreateRequest` / `agentUpdateRequest` / `agentMcpUpdateRequest` / `agentMemoryUpdateRequest` / `agentMemoryEntryUpdateRequest` / `sessionCreateRequest` / `sessionRenameRequest` / `sendMessageRequest` / `contentCreateRequest` / `contentSaveRequest` / `contentRenameRequest` / `skillCreateRequest` / `skillInstallRequest` / `skillMarketplaceInstallRequest` / `dataReadRequest` / `dataMutateRequest` / `dataRawSetRequest` / `dataRawDeleteRequest`，连同派生类型、index re-export 与契约用例（contracts 6 文件 / 101 例 → 5 / 84）；bus 事件 payload schema 纳入 `bus.ts` 的 `schemas`，原信封用例中的 payload 校验断言改到 payload schema 上。保留待定：`chatClientMessage` / `ChatClientMessage` / `parseChatClientMessage`（类型仍被 app 的 RPC session link 当出站动作类型使用，按 contracts README「parser 随 schema 成套导出」整体保留）、`chatServerEvent` 的 `pong` 变体、`parseTriggerServerEvent`、`errorResponse`。文档：server README、contracts README、architecture 的 server / chat / frontend / security / ui-sdk、glossary、testing、project-structure 同步为「`/ws/rpc` 是唯一 WebSocket 入口」，backlog 删除已失效的「chat WS close reason 截断」条目并修正两处指向 ws-chat 的表述；ADR 未回改（ADR-0011 的 close code 族表述已过时）。

44. **rebase 到远端 dev**（`480ef4a2`，#194 移除 ActivityBar）：文本冲突只有 `e2e/project-close.spec.ts` 一处（关闭项目的入口从 ActivityBar 头像换成 ProjectPanel 底部的切换器，与本分支新增的「关闭前订阅数」一行并存）。自动合并里有一处语义冲突——`OnboardingPage.test.tsx` 对 `use-connection` 的整体 mock 缺 `useApiClient`，而上游新增的角标 `ProjectSwitcher` 会调用它——补 mock 后通过。全量 e2e 另暴露上游漏改的一处：`e2e/floating-chat.spec.ts` 仍用 `getByTitle(项目名)` 找 ActivityBar 头像，改为经 `[data-project-switcher]` 的下拉菜单切换。
45. **路径规范化入口**（review 修复；ADR-0017）：`toProjectRelativePath(projectRoot, input)` 是唯一入口——项目内绝对路径折回相对、`\` 一律视为分隔符（不分平台）、`.` / `..` 归一后仍在根内才接受、根外与盘符绝对路径拒绝；deniedPaths / `PathRule` / 类别 / 互斥锁 key / FsPort 读写只用规范形。修复 dev 既有的策略绕过：`assertAllowed` 对项目内绝对路径整体失效（相对化得 `null`，deniedPaths 与类别判断被跳过），agent 可读写 `.spherse/` 下其他 agent 的 `mcp.json`、memory 与 plugins 目录。行为变化：mac / Linux 上文件名含反斜杠的文件经工具不可达；Windows 盘符绝对路径入参被拒。修订记录 4（盘符形式）；记录 3 的「零差异」只对归一化输入成立——尾斜杠与 `..` 输入下 `utils/paths` 与 `node:path.posix` 有 12 处差异，现有调用方都传归一化路径。
46. **OS 路径函数**（review 修复；ADR-0017）：`/node` 导出 `isPathInside` 与新增的 `resolveOsPath`，显式按平台选 `path.win32` / `path.posix`，可注入实现（`OsPathImpl`），macOS 上可用 `path.win32` 测试。消费方切换：rpc 的 content 方法组改用 `toProjectRelativePath` 取相对路径；server 的 preview / download / upload 用 `resolveOsPath`；desktop 的 `open-file` 与易失区守卫用 OS 版 `isPathInside`。修订记录 9、42：POSIX 化在 Windows 上曾导致内容浏览 / 预览 / 下载 / 上传失效、「安装目录易失区」防数据丢失警告 fail-open——已修，仍未在 Windows 真机验证。
47. **删除时序**（review 修复）：新增观察类事件 `agent/delete-completed`（数据删除之后派发），门面 `onAgentChange` 的 `deleted` 与 server / browser 的总线映射改由它触发；`agent/deleted` 仍在删除数据之前广播（插件清理依赖）。删除编排下沉：`AgentsService.beforeDelete(step)` 登记排空步骤（`sessions` 登记 `evictAgent`），`delete()` 先跑完这些步骤再广播、删数据——直接调用服务方法也安全。修订记录 32 中「`agent/deleted` 改为在删除数据之前广播」的对外通知面。
48. **`memory` 不是服务**：design §4.1 / §4.2 / §4.8 把 `memory` 列为 memory 插件 provide 的服务、并以 `inject: ["memory"]` 作可选依赖示例。实现里记忆读写归 `AgentsService`，memory 插件只 inject `agents` 并贡献工具与 block；`PROJECT_SERVICES` 与外部插件白名单都不含 `memory`，第三方插件无法表达对它的可选依赖。暂不补：等出现真实的第三方需求再决定补服务还是维持现状；文档已按现状改写。
49. **其余 core 修复**：会话关闭导致的 abort 不派发 `agent/turn/after`（否则 compaction 会发一次注定超过 10s 排空上限的摘要请求）；`withApproval` 的 gate 改必填（去掉 fail-open 分支）；`updateIndex` / `appendChangelog` 走写门面并持互斥锁（新增写门面 `appendFile`）；`SkillStore.get` 恢复 skill 目录包含校验（`name` 来自 LLM）；`assertActive` 移到 `utils/` 并只报未就绪的依赖；`createProject` 的 `plugins` 函数形态拿到含 `run_command` 的 Node 内置清单（`openProject` 的函数形态仍是 browser 清单）；`SessionsService` 去掉未使用的 `project` inject；logger 输出带 `[组件名]` 前缀——修订记录 15：name 是 fiber 的组件名而非项目标识，多 project 进程的日志仍无法按项目归属；MCP 配置丢弃条目的 warn 日志只记 server 名与原因（不再输出 env / headers）；data 错误类定义上移到 `errors.ts`（`errors.ts` 不再反向依赖 `plugins/`）；文件工具共享依赖移到 `services/access/file-tool-deps.ts`（`plugins/*` 之间恢复互不 import）。
50. **lint 与导出面**：共享层禁动态 import `node:*` 与相对 import `src/node`——`plugins/mcp/mcp-client.ts` 显式豁免（它靠动态 import 引入 Node 侧的 MCP stdio client，browser 形态下该插件不可用）；禁 `ctx` / `home` / `<任意>.ctx` 的 `.get`（修订记录 2）；去掉 `packages/rpc/src/host-bridge.ts` 的多余豁免（修订记录 35）；lint 覆盖 `.js` / `.mjs`。导出面：`ProjectManager` / `Context` / `Service` 改类型导出；根入口删除 `symbols`、`FIBER_STATE`、`FIBER_STATE_CODE`、`fiberStateName`、`isProjectMetaPath`、`FileWriteMutex`、`createDataStore`；`/node` 删除 `SqliteSessionStore`、`installSkillZip`、`createNodeStorage`、`loadExternalPlugins`、`runCommandPlugin`；事件契约类型与 cordis 类型作为「插件作者 API」例外保留；`exports.test.ts` 钉住全部子路径并核对 `package.json`；`HostServiceKey.hub` 删除。
51. **rpc-debug 显式开关**：`CreateServerOptions.rpcDebug`（默认关闭），desktop 传 `!app.isPackaged`。原 `NODE_ENV !== "production"` 门控在打包态并不成立（打包进程不设 `NODE_ENV`，其余判断打包态的地方都用 `app.isPackaged`），网关会在发行版注册——记录 39 的「dev-only」自此由显式开关保证；`SPHERSE_RPC_DEBUG` 不再被代码读取。server 装配中途失败走 `rollbackServerStartup`；`serverCloseBudgetMs()` 供 desktop 推导关闭看门狗（37s；原 30s 已小于 5s + 3 × 10s 的最坏耗时）。
52. **恢复探测**：RPC 轨此前没有 web 恢复探测——`resumeProbe` / `link.probe` 只是 `connect()`，对 open 状态直接 resolve，删除旧轨后彻底成了空壳。现在 `RpcClient.probe()` → `RpcTransport.probe()` → `RpcWsTransport.probe()` → `WsConnection.probe()`：连接 open 时发一帧 ping，5s 内无任何帧则关闭，走既有退避重连与重订阅。
53. **contracts 与 desktop 契约测试**：修正 4 个方法的 result schema（`sessions.listByAgent` 为数组 | 分页、`sessions.rename` / `triggers.resetBinding` 返回实体、`agents.getTheme` 为 string），schema-map 测试补 result 层（81 个方法的出站样本）；删除旧 WS 端点的心跳遗留——chat scope 的 `ping` / `pong` 变体与 `parseChatClientMessage`，app 的出站消息类型本地化到 `features/chat/runtime/session-link.ts`。desktop 包补了 `project` 写门面与 `sessions` 服务的契约测试（`electron/server-assembly.test.ts`，真实 server + 真实 core）。
54. **未修、已转入 backlog 的 review 项**：路径类别判断的已知绕过（大小写不敏感文件系统上的 `.SPHERSE`、符号链接不做 realpath、Windows 尾随点 / 空格）；`run_command` 的既有问题（继承完整 env、只发 SIGTERM、被信号杀死报告为 exit 0、尾块截断不置位）；core 内面向用户的中文硬编码（i18n 红线）；marketplace zip 的加固点与「安装不过滤 `.spherse/plugins`」（待 owner 决定）；e2e 目录不在 lint / typecheck 范围；日志适配器的 `%s` 与 `err` 序列化；若干未验证的并发疑点（`session/closed` 迟到、`createSession` 与删 agent 并发、`fsPort.rm` 失败后 store 残留）。详见 `docs/dev/backlog.md`。
55. **review 补测与全量 e2e**：新增 `__tests__/host/session-event-isolation.test.ts`（同一 host 两个 project，14 个会话级事件互不串；变异验证逐个命中过滤点）；zip-slip 预检的三处测试改为真正命中 `zip entry escapes extraction directory`（对 adm-zip 条目直接赋 `entryName`，绕过 `addFile` 的归一化；原用例改名为「`..` 条目被 adm-zip 归一成散落的顶层文件」并收紧断言）。adm-zip 0.6.0 的 `extractAllTo` 自带路径 sanitize，预检是纵深防御。全量 e2e 共 113 例（另 1 例为打包冒烟，跳过）：第一轮 112 过——`floating-chat.spec.ts` 的「切换项目清空悬浮聊天」失败，系 #194 漏改的 spec（记录 44），修后通过；第二轮 112 过——`ui-sdk-bridge.spec.ts:267` 失败一次（第一轮通过、单跑 4/4 通过），判为疑似 flaky 并记入 backlog；第三轮 113 全过。
