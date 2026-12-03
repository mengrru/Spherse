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
- **`services/`**：聚合服务 `models` / `project` / `access` / `agents` / `sessions` / `session`；事件契约跟着发起方走（`services/session/events.ts`、`services/sessions/cordis-events.ts`、`services/agents/events.ts`）
- **`plugins/`**：15 个能力组件，只依赖 cordis 的 ctx、服务与事件；`group-tools.ts` / `group-services.ts` 给出内置清单
- **`bridge/`**：唯一接触 pi agent loop 的层（构造 `Agent`、delta 直连管线、pi 钩子 → 事件、摘要请求）
- **`store/`**：端口接口与 browser 实现（OPFS / IDB）；**`node/`**：Node 实现（`NodeFsPort` / sqlite / 外部插件 loader / `run_command` / `createProject`）
- **`compat/`**：过渡期兼容门面（`ProjectRuntime` / `ProjectManager` 同形对象），只转发到服务，NC4 删除
- **`utils/`**：`paths`（POSIX）、`path-safety`、`file-write-mutex`、`token-estimate`、`settle-within` 等纯函数

依赖方向：`plugins → services ← bridge`，`host` 在顶层装配，`node` 只被 `/node` 子路径的消费者引用。`plugins/*` 之间不互相 import；服务之间只经 `inject` 声明依赖。

## 包形态

| 子路径 | 内容 | 使用方 |
|---|---|---|
| `.` | browser-safe 值导出（错误类、`openProject`、路径安全函数、browser store 实现、compat 门面）与全部公开类型 | 全部消费方 |
| `/node` | `NodeFsPort`、sqlite store、`createNodeStorage`、`createProject`、`installSkillZip`、`installMarketplaceProjectZip`、`loadExternalPlugins`、`runCommandPlugin` | 仅 server / desktop 组合根 |
| `/errors` | 根错误类 + project-config 与 data 错误 | rpc 方法组 |
| `/paths` | POSIX 路径函数 | browser 壳 |
| `/host` | `HostContext`、`HostServiceKey`、`createAgentHost`、`ModelsHandle`（保留到 NC4） | server / browser worker / rpc `host-bridge` |
| `/trigger/validation` | cron 与事件名校验 | rpc 方法组 |

- 根入口必须保持 browser-safe：共享层禁 `node:*`，lint 守门（见「Lint」）
- 导出面由 `src/__tests__/exports.test.ts` 钉住：增删导出必须同步该测试，新增导出先查消费面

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
   | turn 级行为（命名空间工具、上下文区、压缩） | `agent/turn/before`（`TurnStart`）/ `agent/turn/after`（`TurnEnd`） |
   | 工具调用否决 | `agent/tool/before`（`waterfall`，必须 `return next()`） |
   | agent 删除 / 配置变更的级联清理 | `agent/deleted` / `agent/config-changed` |

4. **inject 只声明白名单内的服务**：`models` 与 `PROJECT_SERVICES`（fs / sessionStore / memoryStore / project / access / agents / sessions / mcp / triggers / data）；项目级依赖经 `ctx.<service>` 读，不用 `ctx.get`
5. **priority**：block / decorator / projector / previewTransform 需要确定先后就声明不同的 `priority`（内置分段见 capabilities.md），未声明取 100
6. **冲突规则**：同名工具（`agent/tools` 之间、feature 工具之间）在会话装配时抛 `ConflictError`；`mcp__` 前缀是保留命名空间
7. **需要暴露服务**：定义 `Service` 子类（`static inject` + `super(ctx, "<name>")`），由插件的 `apply` 内 `ctx.use(...)` 启动；服务名必须加进 `host/open-project.ts` 的 `PROJECT_SERVICES`，否则同一 host 开第二个 project 会报服务重复注册
8. **注册**：加进 `plugins/group-tools.ts` 或 `group-services.ts`（进入 `BUILTIN_PROJECT_PLUGINS`）；Node 专属插件放 `node/`，由 `createProject` 加入，browser 形态不加载
9. **测试随能力走**：`__tests__/plugins/<name>/`；装配级断言（合并规则、顺序无关）放 `__tests__/host/session-assembly.test.ts`，插件组接线放 `__tests__/plugins/group-*.test.ts`
10. **产品化是独立 feature**：app tool-registry、i18n 三语、presets 默认模板不塞进插件目录

## 插件作者规则

1. disposer 内不再解析服务，因为 dispose 后的 ctx 上读依赖会抛错且异常只进 logger；需要的数据在 effect 建立时捕获
2. turn 钩子自行兜底、监听器不阻塞事件管线，因为 turn 钩子与决策类异常会向上抛并让 turn 失败
3. 监听器用闭包里的 `ctx`、不依赖 `this`，因为 `this` 是每次派发新建的 Proxy（读 `#field` 会抛错）；服务不用 `#private` 字段
4. Service 内为自身做的结构性操作（`use` 子组件、`provide`、给自身登记 effect）只用构造时捕获的 ctx（字段名约定 `home`），因为方法内的 `this.ctx` 是调用方 ctx，用它建出的 fiber 会挂到调用方插件下；替调用方登记、应随调用方 fiber 摘除的资源（`access.register(rule)`、`triggers.on()`）才用方法内的 `this.ctx`
5. 日志统一用 `ctx.logger`（printf 风格），因为 cordis logger 经 `createAgentHost` 的 exporter 桥接到宿主；宿主 `Logger`（pino 风格）只在 exporter 桥接与 compat 类型出现
6. 事件只由发起它的 service 派发，业务代码不直接 `ctx.emit` / `ctx.parallel`；可选依赖按 capabilities.md「可选依赖」处理，业务代码不用 `ctx.get`
7. 贡献事件的监听器先构造完再一次性 push，因为失败监听器已 push 的条目会保留；工具名全局唯一；需要确定先后就声明不同的 priority
8. `agent/tool/before` 的监听器必须 `return next()`，因为 cordis `waterfall` 下不调用 `next` 等于静默放行并跳过后面的监听器；要否决就返回 `{ block: true, reason }`
9. 不持有 `TurnStart` 及其 `tools` 的引用，因为 `TurnStart.tools` 是会话级的长生命周期对象，插件只能在 turn 钩子内通过它替换自己的命名空间

## 关键约定

- **不变量不做插件**：路径穿越校验、写互斥、in-flight guard、event log、persist-before-callback、附件 sanitizer 钉在 `project` / `sessions` / `session` 内，依赖一律 required
- **路径规则**：项目内相对路径走 `utils/paths`（POSIX），OS 路径只在 `/node` 用 `node:path`；共享层不构造任何绝对路径
  - 互斥锁 key 与 `filePath` 字段（`AgentProfile`、`SkillDefinition`）统一用项目内相对 POSIX 路径，因为互斥锁每 project 一把、browser 形态没有绝对路径概念
  - 边界校验必须用 `utils/path-safety.ts` 的 `resolveProjectPath` / `assertInsideProject` / `isPathInside`，禁止 `startsWith` 前缀判断
- **写入一律走门面**：任何组件写项目文件必须经 `project` 写门面（内部 = `resolveProjectPath` + `serverAccessPolicy` + per-path `FileWriteMutex` + `fsPort`）
- **`FileWriteMutex` 全链路一把**：由 `project` 服务创建唯一实例注入；任何构造器都不得默认 `new FileWriteMutex()`
- **models 是稳定服务**：运行期禁止 re-provide；key 与自定义 provider 经 `models.configure()` 原地更新；core 不得新增模块级可变导出
- **会话持久化语义**：业务代码只通过 `SessionEventLog.append` / `appendBatch` 追加事实，不直接改写 events；fold、repair、retry、compaction 的控制事件语义统一维护在 `services/sessions` 与 compaction 插件，不得在 server / app 重复实现
- **Runner 并发语义**：同一 session 并发 `sendMessage` / `retryLastTurn` 抛 `ValidationError`（in-flight guard）；新调用路径必须经 `SessionRunner` / `TurnRunner`，不得绕过
- **access 裁决优先级**：deniedPaths > 插件注册的 PathRule > 内置类别白名单；PathRule 仅作用于 LLM 端
- **导出面**：`index.ts` 显式清单，只导出外部实际消费的符号；类型源是各服务的 `events.ts`，不从别的再导出壳 import
- **测试不伸私有**：直接构造被测对象（如 `SessionRunner.open(deps)`），不从服务里挖私有字段；修改已有模块后必须补对应测试

## Lint（根 `eslint.config.js`）

| 范围 | 规则 | 守的是什么 |
|---|---|---|
| `src/**`（除 `node/`、`__tests__/`、`cordis.ts`） | 禁 `node:*`、禁直接 import `cordis` | 根入口 browser-safe；cordis 只经 `src/cordis.ts` 接入 |
| `src/cordis.ts` | 禁 `node:*` | 唯一 import 点自身保持 browser-safe |
| `src/node/**`、`src/__tests__/**` | 禁直接 import `cordis` | 同上 |
| 全包 | 禁 `ctx.plugin(` | `plugin` 已 deprecated，统一 `ctx.use` |
| `plugins/`、`node/`、`compat/` | 禁直接派发（`emit` / `parallel` / `serial` / `bail` / `waterfall`） | 事件只由发起它的 service 派发 |
| `plugins/`、`services/`、`bridge/`、`host/` | 禁 `ctx.get` / `ctx.reflect.get`（按变量名 `ctx` / `home` 匹配） | 依赖经 `inject` 声明；改名捕获字段时同步该选择器 |
| browser / rpc（除 `host-bridge`）/ app / web 的非测试源码 | 禁 `@spherse/core/node` | 浏览器图谱不得引入 Node 专属导出 |

## 测试

```bash
npm test --workspace=packages/core                      # node + browser 两个 project
npm test --workspace=packages/core -- --project node    # 只跑 node project
npm run test:watch --workspace=packages/core
npm run test:cov --workspace=packages/core
```

- **cordis rc.14 语义探针**（`src/__tests__/cordis/rc14-semantics.test.ts`）：调研篇 18 项断言各一条用例，另含「disposer 内解析服务会抛错」与「不 await 子组件时 init 失败静默」；本设计依赖的 cordis 语义由它钉住，rc 升级时最先变红
- **browser-mode 测试**：vitest project `browser`（playwright chromium）只收 `*.browser.test.ts`——`openProject` 冒烟、工具插件组接线、data 服务插件、store 端口契约（fs / session / memory 与 node 侧共用同一套契约套件）
- **装配契约**：`src/__tests__/host/session-assembly.test.ts`（合并规则、顺序无关、SessionScope）、`session-turn-hooks.test.ts`（turn 钩子与工具否决）、`open-project.test.ts`（init 失败 reject、关闭顺序、子组件未激活报错）、`session-drain-timeout.test.ts`，同目录 `open-project.browser.test.ts` 为 browser 形态冒烟
- **导出面**：`exports.test.ts` 钉住各子路径的运行时导出清单

## 验证

```bash
npm run lint --workspace=packages/core
npm run typecheck --workspace=packages/core
npm test --workspace=packages/core
npm run verify                        # lint + build + 全部单测 + i18n
```

修改会话 / 能力相关代码后，按影响面选跑 E2E（见根 AGENTS.md）。
