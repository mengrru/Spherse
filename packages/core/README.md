# @spherse/core

纯 TS 核心逻辑：基于 cordis（精确锁 `4.0.0-rc.14`）的 Agent 运行时——作用域树、服务、能力插件与 pi bridge。本文是 core 的开发守则，新代码必须遵守、review 时以此为准。架构细节见 `docs/official/architecture/core.md` 与 `docs/official/architecture/capabilities.md`（按任务路由查 `docs/official/README.md`），目录索引见 `docs/official/project-structure.md`。

## 架构总览

```
createAgentHost()        app ctx：logger（exporter 桥接宿主 Logger）+ models      一个进程一个
  └─ openProject()       project fiber（PROJECT_SERVICES 逐个 isolate）            每 project 一个
       ├─ 平台服务        fs / sessionStore / memoryStore（Node 或 browser 实现）
       ├─ 核心服务        project → access → agents → sessions
       ├─ 能力插件 ×N     plugins/*（Component：name / inject / apply）
       └─ session fiber   SessionRunner ── bridge/ ── pi Agent                     每会话一个
                              │ 贡献与钩子事件 agent/*、事实事件 session/*
                              └─ SessionEventLog（消息唯一真相）
```

- **`cordis.ts`**：全仓库唯一的 cordis 运行时 import 点；插件作者 `import type { Context, Service, Component } from "@spherse/core"`，不直接依赖 cordis 包
- **`host/`**：装配层。`createAgentHost` 建 app ctx 与 `models`；`openProject` 的 `ProjectComponent.apply` 逐个 `await ctx.use(子组件)` 并校验 ACTIVE
- **`services/`**：核心聚合服务 `models` / `project` / `access` / `agents` / `sessions` / `session`；事件契约跟着发起方走（`services/session/events.ts`、`services/sessions/cordis-events.ts`、`services/agents/events.ts`、`services/project/events.ts`）；文件工具的共享依赖在 `services/access/file-tool-deps.ts`
- **`plugins/`**：14 个能力组件，只依赖 cordis 的 ctx、服务与事件；`group-tools.ts` / `group-services.ts` 给出内置清单；能力插件自带的数据服务由插件自己 provide（`mcp` / `triggers` / `data` / `memory`，各在 `plugins/<name>/` 的 `*-service.ts`）；data 错误类定义在根 `errors.ts`，`plugins/data/types.ts` re-export
- **`bridge/`**：唯一接触 pi agent loop 的层（构造 `Agent`、delta 直连管线、pi 钩子 → 事件、摘要请求）
- **`store/`**：领域存储端口（全异步 `SessionStorePort` / `MemoryStorePort`；底层 `FsPort` 与 `ConflictError` 复用 `@spherse/storage`）、全端共享的 JSONL 实现（`JsonlSessionStore` 含 `expectedSize` CAS / `writeFileIfMissing` 并发写守卫与 `session-event-repair` 重复 `seq` 自愈备份、`JsonlMemoryStore`）及基于 `FsPort` 的安全 ZIP 安装与导出（`skill-zip` / `project-zip`）；**`node/`**：Node 实现（存量 `.db` 的 `node:sqlite` 一次性迁移器 `sqlite-migrator` / 外部插件 loader / `run_command` / `createProject` / OS 路径函数；`NodeFsPort` 复用 `@spherse/storage/node`）
- **`utils/`**：`paths`（POSIX）、`path-safety`（项目内路径规范化与边界校验）、`zip`（基于 `fflate` 的 browser-safe 分片解压、流式打包与 zip bomb 限额防护）、`assert-active`、`file-write-mutex`、`token-estimate`、`digest`、`settle-within` 等纯函数

依赖方向：`plugins → services ← bridge`，`host` 在顶层装配，`node` 只被 `/node` 子路径引用；`plugins/*` 不互 import，且只经 `ctx` / 服务 / 事件交互（禁新增直连 `services/` 内部函数），`utils/` 不反向依赖 `services/`（由 `eslint.config.js` 与 `architecture-boundaries.test.ts` 守门）。

## 包形态

| 子路径 | 内容 | 使用方 |
|---|---|---|
| `.` | browser-safe 值导出（错误类含 `StoreClosedError` / `ConflictError`、`openProject` / `createAgentHost` / `createStoragePlugin` / `assertActive`、`SPHERSE_CLOUD_PROVIDER_ID` / `SPHERSE_CLOUD_DEFAULT_MODEL`、`MAX_PROJECT_NAME_LENGTH` / `normalizeProjectName`、路径安全函数、`serverAccessPolicy` / `categorizePath`、`parseMarketplaceProjectZip` / `parseLocalProjectZip` / `extractMarketplaceProjectArchive` / `exportProjectZip` / `sanitizeZipRootFolderName`、`SKILL_ZIP_LIMITS` / `PROJECT_ZIP_LIMITS` 等）与全部公开类型（`AgentHost` / `ModelsHandle` / `StoragePlugin` / `FsPort` / `CloudProviderConfig` / `CloudAuthStatus` / `SessionsService` / `TriggerService` / `MemoryService` / `McpService` / `SafeZipArchive` / `ProjectExportMode` / `ProjectUpdatedPayload`、`Context` / `Service` 等） | 全部消费方 |
| `/node` | `createProject`、`installMarketplaceProjectZip`、`installMarketplaceProjectZipBytes`、`isPathInside`、`resolveOsPath`（类型 `CreateProjectOptions` / `OpenProjectHandle` / `OsPathImpl`） | 仅 server / desktop 组合根 |
| `/errors` | 根错误类 + project-config 与 data 错误 | rpc 方法组 |
| `/paths` | POSIX 路径函数 | browser 壳 |
| `/trigger/validation` | cron 与事件名校验 | rpc 方法组 |

- 根入口必须保持 browser-safe：共享层禁 `node:*`，lint 守门（见「Lint」）
- 导出面由 `src/__tests__/exports.test.ts` 钉住：它核对 `package.json` `exports` 的全部子路径、快照各入口的运行时导出，并用 AST 快照类型导出、与运行时导出名交叉核对；增删导出或子路径必须同步该测试与 `package.json`，新增导出先查消费面
- 「只导出被消费符号」有一个例外：cordis 类型（`Context` / `Service` / `Component` / `Events` / `Fiber`）与各服务 `events.ts` 的事件契约类型是插件作者 API，即使仓库内无消费方也导出

## 新增能力

1. **先问归属**：它是「能力」（可选、可组合、贡献工具 / 知识 / 钩子）还是「不变量」（安全、持久化语义）？后者不要做成插件（见「不变量不做插件」）
2. **新目录 `plugins/<name>/`**，`index.ts` 导出 Component：

   ```ts
   export const myPlugin = {
     name: "my-plugin",
     inject: ["project", "access"],
     apply(ctx: Context) {
       ctx.on("agent/tools", (scope, tools) => {
         tools.push(createMyTool(ctx.project, ctx.access.forAgent(scope.profile)));
       });
     },
   } satisfies Component;
   ```

3. **订阅自己要贡献的事件**（载荷是 `scope` 加单一类型的数组，向数组 push；完整清单见 capabilities.md）：

   | 要贡献 | 订阅 |
   |---|---|
   | 工具（受 `profile.tools` 白名单） | `agent/tools` |
   | feature 门控工具（白名单之外） | `agent/feature-tools` |
   | system prompt 知识块 | `agent/context-blocks` |
   | 出站请求流改写 / 上下文投影 / debug 预览重放 | `agent/stream-decorators` / `agent/context-projectors` / `agent/preview-transforms` |
   | 附件类型 | `agent/attachment-processors` |
   | turn 级行为（命名空间工具、上下文区、压缩） | `agent/turn/before`（`TurnStart`）/ `agent/turn/after`（`TurnEnd`；会话关闭导致的 abort 不派发）/ `agent/context/compact`（`CompactionRequest`） |
   | 工具调用否决 | `agent/tool/before`（`waterfall`，必须 `return next()`） |
   | agent 删除前的级联清理（仍能读到配置）/ 配置变更的级联清理 | `agent/deleted` / `agent/config-changed` |
   | agent 删除完成后的观察（如刷新列表） | `agent/delete-completed`（数据删除之后才派发） |
   | 项目文件变更观察 | `fs/changed`（由 `project` 按订阅懒启停 `fsPort.watch`，仅项目作用域，不支持 `global`） |

4. **inject 只声明白名单内的服务**：`models` 与 `PROJECT_SERVICES`（fs / sessionStore / memoryStore / project / access / agents / sessions / mcp / triggers / data / memory）；项目级依赖经 `ctx.<service>` 读，不用 `ctx.get`
5. **priority**：block / decorator / projector / previewTransform 需要确定先后就声明不同的 `priority`（内置分段见 capabilities.md），未声明取 100
6. **冲突规则**：同名工具（`agent/tools` 之间、feature 工具之间）在会话装配时抛 `ConflictError`；`mcp__` 前缀是保留命名空间
7. **需要暴露服务**：定义 `Service` 子类（`static inject` + `super(ctx, "<name>")`），由插件的 `apply` 内 `ctx.use(...)` 启动、`await` 后校验 ACTIVE，句柄取启动 fiber 的 `ctx.<name>`（`startXxxService(ctx)` 的写法，见 trigger / data / memory）；服务名必须加进 `host/open-project.ts` 的 `PROJECT_SERVICES`，否则同一 host 开第二个 project 会报服务重复注册
8. **注册**：加进 `plugins/group-tools.ts` 或 `group-services.ts`（进入 `BUILTIN_PROJECT_PLUGINS`）；Node 专属插件放 `node/`，由 `createProject` 加入，browser 形态不加载
   - `plugins` 函数形态拿到的 `builtin`：`openProject` 是 `BUILTIN_PROJECT_PLUGINS`，`createProject` 是它加上 `run_command`（外部插件始终追加在函数返回值之后）；数组形态则完全接管，`createProject` 不再装载外部插件
9. **测试随能力走**：`__tests__/plugins/<name>/`；装配级断言（合并规则、顺序无关）放 `__tests__/host/session-assembly.test.ts`，插件组接线放 `__tests__/plugins/group-*.test.ts`
10. **产品化是独立 feature**：app tool-registry、i18n 三语、presets 默认模板不塞进插件目录

## 插件作者规则

1. disposer 内不再解析服务，因为 dispose 后的 ctx 上读依赖会抛错且异常只进 logger；需要的数据在 effect 建立时捕获
2. turn 钩子自行兜底、监听器不阻塞事件管线，因为 turn 钩子与决策类异常会向上抛并让 turn 失败
3. 监听器用闭包里的 `ctx`、不依赖 `this`，因为 `this` 是每次派发新建的 Proxy（读 `#field` 会抛错）；服务不用 `#private` 字段
4. Service 内为自身做的结构性操作（`use` 子组件、`provide`、给自身登记 effect）只用构造时捕获的 ctx（字段名约定 `home`），因为方法内的 `this.ctx` 是调用方 ctx，用它建出的 fiber 会挂到调用方插件下；替调用方登记、应随调用方 fiber 摘除的资源（`access.register(rule)`、`triggers.on()`）才用方法内的 `this.ctx`
5. 日志统一用 `ctx.logger`（printf 风格），因为 cordis logger 经 `createAgentHost` 的 exporter 桥接到宿主，输出带 `[组件名]` 前缀（name 是 fiber 的组件名，不是项目标识）；宿主 `Logger`（pino 风格）只在 exporter 桥接出现
6. 事件只由发起它的 service 派发，业务代码不直接 `ctx.emit` / `ctx.parallel`；可选依赖按 capabilities.md「可选依赖」处理，业务代码不用 `ctx.get`
7. 贡献事件的监听器先构造完再一次性 push，因为失败监听器已 push 的条目会保留；工具名全局唯一；需要确定先后就声明不同的 priority
8. `agent/tool/before` 的监听器必须 `return next()`，因为 cordis `waterfall` 下不调用 `next` 等于静默放行并跳过后面的监听器；要否决就返回 `{ block: true, reason }`
9. 不持有 `TurnStart` 及其 `tools` 的引用，因为 `TurnStart.tools` 是会话级的长生命周期对象，插件只能在 turn 钩子内通过它替换自己的命名空间
10. 需要审批的工具经 `withApproval(tool, scope.approval, shouldApprove?)` 包装，`gate` 必填（没有缺省放行）；审批不迁到 `agent/tool/before`，它只做否决

## 关键约定

- **不变量不做插件**：路径穿越校验、写互斥、in-flight guard、event log、persist-before-callback、附件 sanitizer 钉在 `project` / `sessions` / `session` 内，依赖一律 required
- **路径规则**：项目内路径先经 `utils/path-safety.ts` 的 `toProjectRelativePath(projectRoot, input)` 规范化成项目内相对 POSIX 路径，它是唯一的规范化入口
  - 规范形规则：项目内的绝对路径折回相对；`\` 一律视为分隔符，不分平台；`.` / `..` 归一后仍在根内才接受；根外路径与盘符绝对路径（`C:/…`）抛 `AccessDeniedError`
  - 策略裁决、互斥锁 key 与 `FsPort` 入参只用规范形，因为同一个文件不论怎么写都必须得到同一裁决、同一把锁（[ADR-0017](../../docs/dev/decisions/0017-project-path-canonicalization.md)）
  - `resolveProjectPath` / `assertInsideProject` 与根入口的 `isPathInside` 是 POSIX 语义的共享层函数，返回值不是 OS 路径，不得交给 `fs`
  - OS 语义判断只在 `/node/os-path.ts`：`resolveOsPath(projectRoot, rel)`（项目根 + 规范形 → OS 绝对路径）与 `isPathInside`，显式按平台选 `path.win32` / `path.posix`，可注入 `OsPathImpl` 测试；项目根、`process.execPath`、交给 `fs` 的 OS 绝对路径只用它们
  - 互斥锁 key 与 `filePath` 字段（`AgentProfile`、`SkillDefinition`）统一用规范形，因为互斥锁每 project 一把、browser 形态没有绝对路径概念
  - 边界判断禁止 `startsWith` 前缀写法
- **写项目文件的两条路径**（共用一把 `FileWriteMutex`、同一套 policy）：
  - `project` 写门面：`writeFile` / `writeBinaryFile` / `saveAttachment` / `deleteAttachment` / `appendFile` / `createEntry` / `deletePath` / `renamePath` / `copyFileWithin` / `assertUploadDir` / `uploadFile`，每条 = 规范化 + `serverAccessPolicy` 断言 + per-path 锁 + `fsPort`（上传门面额外显式大小写与 Windows 尾点/ADS 无关拒绝 `.spherse` 子树并在目录互斥锁内串行查重落盘；附件门面额外校验图片魔数与 `.spherse/attachments/` 子文件约束，拒绝删目录）；`updateIndex`（`AGENTS.md`）经它落盘。消费方是宿主侧写入：server 资源面路由（upload / attachments）与 `images.export` 组、rpc 的 content 方法组（含 `attachments.delete`）与 browser 的 `attachments.upload` / `content.upload` 方法组
  - 直接经 `fsPort`：LLM 文件工具（`plugins/fs/tools/*`）用 `services/access/file-tool-deps.ts` 的 `FileToolDeps` / `FileWriteToolDeps`（`projectRoot` / `fsPort` / agent policy / `mutex`）自行规范化、断言后直写——`write_file` / `edit_file` / `move_file` / `copy_file` 持锁，`generate_image` 写二进制且不持锁（时间戳文件名）
  - 同样直写 `fsPort` 的还有 `DataStore`（持锁按 `fsPort.capabilities.atomicRename` 决定 tmp + rename 原子写或直写）、store 层与 `AgentsService` / `ProjectService`（`.spherse/` 下由代码拼出的固定布局文件：profile / mcp.json / triggers / project.yaml / skills / 新项目骨架；profile、skill 与 `project.yaml` 写入持锁）
- **`FileWriteMutex` 全链路一把**：由 `project` 服务创建唯一实例注入；任何构造器都不得默认 `new FileWriteMutex()`
- **models 是稳定服务**：运行期禁止 re-provide；key 与自定义 provider 经 `models.configure()` 原地更新；core 不得新增模块级可变导出
- **会话持久化语义**：业务代码只通过 `SessionEventLog` 的事务型 `appendAndFlush` / `appendBatchAndFlush` 或流式 `append` / `appendBatch` 追加事实，不直接改写分片；fold、repair、retry、compaction 的控制事件语义统一维护在 `services/sessions` 与 compaction 插件，不得在 server / app 重复实现
- **Runner 并发语义**：同一 session 并发 `sendMessage` / `retryLastTurn` 抛 `ValidationError`（in-flight guard）；新调用路径必须经 `SessionRunner` / `TurnRunner`，不得绕过
- **access 裁决优先级**：deniedPaths > 插件注册的 PathRule > 内置类别白名单；PathRule 仅作用于 LLM 端
- **导出面**：`index.ts` 显式清单，只导出外部实际消费的符号；类型源是各服务的 `events.ts`，不从别的再导出壳 import
- **工具参数类型**：`@sinclair/typebox` 定义参数的工具返回 `services/session/tool-types.ts` 的 `TypeBoxAgentTool<typeof Params, TDetails>`（pi-agent-core 1.5+ 原生 `AgentTool` 仅从 `pi-schema` / TypeBox 1.x 推导 `params`），异构工具集合与包装签名使用 `AgentTool<any>`
- **测试不伸私有**：直接构造被测对象（如 `SessionRunner.open(deps)`），不从服务里挖私有字段；修改已有模块后必须补对应测试

## Lint（根 `eslint.config.js`）

| 范围 | 规则 | 守的是什么 |
|---|---|---|
| `src/**` 静态 import（除 `node/`、`__tests__/`、`cordis.ts`） | 禁 `node:*`、禁直接 import `cordis` | 根入口 browser-safe；cordis 只经 `src/cordis.ts` 接入 |
| 共享层静态 import `src/node/`（相对路径、`@spherse/core/node` 与 `@spherse/storage/node`；`cordis.ts` 同样受限） | 禁 | Node 实现只经 `/node` 子路径交给 server / desktop 组合根 |
| `src/cordis.ts` | 禁 `node:*` | 唯一 import 点自身保持 browser-safe |
| `src/node/**`、`src/__tests__/**` | 禁直接 import `cordis` | 同上 |
| 全包（含 `__tests__`） | 禁 `ctx.plugin(` | `plugin` 已 deprecated，统一 `ctx.use` |
| `plugins/`、`node/` | 禁直接派发（`emit` / `parallel` / `serial` / `bail` / `waterfall`） | 事件只由发起它的 service 派发 |
| `plugins/`、`services/`、`bridge/`、`host/` | 禁 `.get`：调用对象是名字以 `ctx` 结尾（不区分大小写）或为 `home` 的变量，或以这类名字结尾的成员（`this.ctx`、`x.home`）；`ctx.reflect.get` 单独禁 | 依赖经 `inject` 声明；改名捕获字段时同步该选择器 |
| 共享层动态 import（`src/**` 除 `node/`、`__tests__/`） | 禁 `import("node:*")`、相对 `node/` 及 `@spherse/{core,storage}/node`；唯一豁免 `plugins/mcp/mcp-client.ts` | 动态引入同样会把 Node 模块拖进 browser 图谱 |
| browser / rpc / app / web / desktop renderer 的非测试源码（`.ts` / `.tsx` / `.js` / `.mjs`） | 禁 `@spherse/{core,storage}/node`（静态与动态 `import()`）、禁直接 import `cordis` | 浏览器图谱不得引入 Node 专属导出；cordis 运行时只经 `@spherse/core` 使用 |
| `packages/rpc/src/**`（测试除外） | 禁 `node:*`、`@spherse/{core,storage}/node`、直接 import `cordis`（静态与动态 `import()` 都禁） | rpc 整包 browser-safe（DedicatedWorker 直接打包），组件写成对象组件 |
| `src/utils/**` | 禁引入 `services/` / `plugins/` / `bridge/` / `host/` | `utils/` 为底层纯函数层，防止反向依赖 |
| `src/services/**`、`src/bridge/**`、`src/store/**` | 禁引入 `plugins/`（`services/project/` 另禁引入 `session/` / `sessions/` / `agents/`） | 守住单向依赖方向，防止反向耦合 |
| core 以外的全部包（`packages/*/src/**`、`packages/desktop/electron/**`，测试除外） | 禁直接 import `cordis` | 同上：cordis 运行时只经 `@spherse/core` 使用 |

- `plugins/mcp/mcp-client.ts` 的豁免：它经动态 import 引入 `@modelcontextprotocol/client/stdio` 与 `node:process`（Node 侧的 MCP stdio client），browser 形态下该分支不可达、vite 把两者标为 external

## 测试

```bash
npm test --workspace=packages/core                      # node + browser 两个 project
npm test --workspace=packages/core -- --project node    # 只跑 node project
npm run test:watch --workspace=packages/core
npm run test:cov --workspace=packages/core
```

- **cordis rc.14 语义探针**（`src/__tests__/cordis/`）：`rc14-semantics.test.ts` 是调研篇 18 项断言各一条用例，另含「disposer 内解析服务会抛错」、「不 await 子组件时 init 失败静默」与「`internal/listener` + `symbols.isolate` 懒监听隔离」；`late-mount-optional-groups.test.ts` 钉住项目打开后在 `handle.ctx` 上直接挂载组件、可选组随能力服务装卸而启停、项目间事件隔离与级联销毁；rc 升级时最先变红
- **browser-mode 测试**：vitest project `browser`（playwright chromium）只收 `*.browser.test.ts`——`openProject` 冒烟、工具插件组接线、data 服务插件、写门面（`host/project-service.browser.test.ts`：经 `@spherse/storage/opfs` 的 `updateIndex` / `appendFile` 与规范形）、store 端口契约（session / memory 与 node 侧共用同一套契约套件；OPFS 驱动与同步句柄测试已迁入 `packages/storage`）与 OPFS 技能 zip 安装（`store/skill-zip.browser.test.ts`）
- **装配契约**：`src/__tests__/host/session-assembly.test.ts`（合并规则、顺序无关、SessionScope）、`session-turn-hooks.test.ts`（turn 钩子与工具否决）、`open-project.test.ts`（init 失败 reject、关闭顺序、子组件未激活报错）、`session-drain-timeout.test.ts`，同目录 `open-project.browser.test.ts` 为 browser 形态冒烟
- **路径与写门面**：`utils/path-safety.test.ts`（规范形与拒绝规则）、`utils/image-mime.test.ts`（图片魔数嗅探）、`node/os-path.test.ts`（注入 `path.win32` 验证 OS 版 `isPathInside` / `resolveOsPath`）、`plugins/tools/canonical-paths.test.ts`（文件工具按规范形寻址、裁决与取锁）、`plugins/data/tools-policy.test.ts`、`host/project-service.test.ts`（写门面的策略、rename、`updateIndex` / `appendFile` 持锁）、`services/project/upload.test.ts`（上传文件名清洗、大小写不敏感去重、`.spherse` 拒绝与同目录并发上传互斥）、`services/project/attachments.test.ts`（附件魔数校验、8-hex 命名、防删目录与越界拒绝）
- **装配校验**：`utils/assert-active.test.ts`——`assertActive` 只报未就绪的依赖
- **能力服务**：`plugins/memory/memory-service.test.ts`（per-agent 惰性 store、删 agent 时在会话排空之后异步关 store、项目关闭时关全部 store；agent 删除进行中与服务卸载后两种情形下所有入口拒绝——抛 `NotFoundError`、不新建 store）
- **导出面与架构边界**：`exports.test.ts` 钉住子路径导出与 AST 类型快照；`architecture-boundaries.test.ts` 钉住 `plugins/*` 隔离、`utils/` / `services/` / `bridge/` 依赖方向与插件值 import 白名单

## 验证

```bash
npm run lint --workspace=packages/core
npm run typecheck --workspace=packages/core
npm test --workspace=packages/core
npm run verify                        # lint + check:deps + check:docs + test:scripts + build/typecheck/test + check:i18n
```

修改会话 / 能力相关代码后，按影响面选跑 E2E（见根 AGENTS.md）。
