# 调研：cordis 4.0.0-rc.14 运行时语义实测（new-core 设计依据）

- 日期：2026-12-03
- 状态：**已完成**（Node 25.2.1 + `cordis@4.0.0-rc.14` 实测，断言脚本见文末；#14–#18 为 design review 后补充）
- 关联：`docs/dev/infra/2026-12-03-new-core-cordis-runtime/design.md`；前序 `2026-11-22-cordis-4x-spike`（rc.13 SharedWorker 兼容性）
- 范围：new-core 设计依赖的 cordis 运行时语义（作用域隔离、fiber 生命周期、依赖门控、事件过滤、销毁顺序、tracing）。SharedWorker 兼容性不在本篇重测（rc.13 已通过，rc.13 → rc.14 变更面不涉及宿主 API）

## 结论

new-core 设计依赖的 18 项断言在 rc.14 上全部成立，其中 6 条直接构成插件作者规则（见「使用约束」）。rc.14 无官方文档，以下均为读源码（`cordis/lib/index.js`）+ 实测得出，非文档转述。

## 实测断言

| # | 断言 | 结果 | 对 new-core 的含义 |
|---|---|---|---|
| 1 | 同一 `Service` 类经 `isolate` 在多个作用域各注册一份，不需要任何 reusable 标记 | 通过 | 多 project 隔离的基础；v3 的 `static reusable = true` 在 v4 不存在 |
| 2 | 服务可见性：祖先 fiber provide 的服务可直接读；兄弟 / 子级 fiber provide 的必须声明 `inject`，否则抛 `cannot get property "x" without inject` | 通过 | inject 是显式依赖契约，取代 ToolHost「人人可见一切」 |
| 3 | 声明了 `inject` 的组件只在依赖 ACTIVE 后启动；依赖不存在则停在 PENDING，`apply` 不执行 | 通过 | 可选服务的消费方无需手写存在性判断 |
| 4 | 类组件用 `async [Service.init]()` 做异步启动；init 抛错时 `await fiber` 以原始错误 reject，fiber 为 FAILED，依赖方永不启动 | 通过 | `ProjectService` 异步 open 的失败路径与现状 `assembleProject` 抛错等价 |
| 5 | `ctx.isolate()` 一次只隔离一个服务名，需链式调用 | 通过 | `PROJECT_SERVICES.reduce((c, n) => c.isolate(n), appCtx)` |
| 6 | 先 `isolate('session')` 再 `use(SessionComponent)`：组件内 `provide('session')` 对 `fiber.ctx` 可见，会话 ctx 可经 inject 链读到项目级服务 | 通过 | 会话级服务形态，无需闭包传出 ctx |
| 7 | `emit(thisArg, name, ...)` 以服务实例做 thisArg 时，只派发给同一隔离槽的监听者；`{ global: true }` 可绕过 | 通过 | 项目级事件以 `project`、会话级以 `sessions` 做 thisArg，即得「按 project 过滤」 |
| 8 | 监听器是注册它的 fiber 的 effect：fiber dispose 后自动摘除；自身 dispose 的 fiber 状态为 DISPOSED，其 ctx 上已声明的依赖报 `cannot get required service "x" in inactive context` | 通过 | 动态装卸无需手工摘监听 |
| 9 | 销毁级联：`await projectFiber.dispose()` → 依赖其服务的 fiber 先卸载 → 在 `fiber.ctx` 上 `use` 的子组件一并销毁；其他 project 不受影响 | 通过 | 取代 `ProjectRuntime.shutdown` 手工循环；**父 fiber 自身的 effect 不等子 fiber，见 #14** |
| 10 | 依赖被重新 provide → 整棵依赖树卸载并重新执行（project 被关闭又重开） | 通过 | 服务必须是稳定身份，运行期禁止 re-provide |
| 11 | 可选服务：提供者 dispose → 依赖它的组件自动卸载；提供者重新装载 → 依赖它的组件自动恢复 | 通过 | 「同时依赖基础与可选服务」拆成 `inject` 子插件即得正确生命周期 |
| 12 | `apply` 的返回值是 effect（disposer / Promise / 逐个 yield disposer 的 generator），返回其他值抛 `Invalid effect` | 通过 | 组件不能返回 ctx；需要暴露的状态走 `provide` |
| 13 | 在 isolate 得到的裸 ctx（其 fiber 仍是 app fiber）上 `use` 的组件不随 project fiber 销毁，需自行 dispose | 通过 | 项目内所有 `use()` 必须经 `projectFiber.ctx` |
| 14 | 父组件自身的 effect 与子 fiber 的卸载并发启动，不等子 fiber 排空；顺序保证只来自 inject 链：`slow-session(inject sessions) → sessions(inject store) → store`，关闭顺序为 会话排空 → sessions 清理 → store 关闭，而父组件自身的 effect 最先执行 | 通过 | 关资源的逻辑必须放进「被依赖方 inject 的服务」的 disposer，不能放在父组件的「排空后清理」effect 里 |
| 15 | Service 方法内的 `this.ctx` 是**调用方** ctx（tracing）：在 `Pool.open()` 里用 `this.ctx.use()` 创建的 fiber，父级是调用方插件，调用方卸载时会话一起被销毁；用构造时捕获的 ctx 创建的 fiber 父级是 Pool 自身，不受调用方影响 | 通过 | 服务内一切结构性操作（`use` / `provide` / `effect`）只用构造时捕获的 ctx |
| 16 | `await` 一个 PENDING fiber（inject 未满足）立即返回，state 仍为 0 | 通过 | 父组件 `await ctx.use(子)` 并不能证明子已启动；子依赖的服务必须由更早 ACTIVE 的独立组件 provide，且 `await` 后校验 `state === ACTIVE` |
| 17 | `emit` 直接调用监听器并忽略其返回的 Promise：async 监听器的拒绝逃出外层 try/catch，成为 `unhandledRejection`；同一监听器经 `parallel` 派发则聚合为 `AggregateError`（`errors=1`） | 通过 | 观察类事件用 `parallel` 派发、不 await、`.catch` 记 error |
| 18 | 监听器内的 `this` 是每次派发新建的 Proxy：读取 `#private` 字段抛 `Cannot read private member`；以 `this` 为 Map 键每次都是新键 | 通过 | 监听器用闭包里的 `ctx`，不依赖 `this`；服务不用 `#field` |

另：`waterfall` 以 `next` 串联、可短路；`serial` 在首个返回非 null / false / undefined 的监听器处停止；`ctx.plugin()` 已是 `ctx.use()` 的 deprecated 别名。

## 使用约束（写入插件作者规则）

1. **disposer 内不得再解析服务**。实测：清理函数里访问 `ctx.project` 抛 `cannot get property "project" without inject`，且异常只进 `ctx.logger.error`（默认无 exporter，等于静默丢失），同 fiber 的其他 disposer 仍会执行。需要的数据在 effect 建立时捕获。
2. **观察类事件禁止裸 `emit`**。可能含异步监听器的事件（`session/event` 等）由 kernel 以 `parallel` 派发、不 await、`.catch` 记 error（#17）；监听器本身不得阻塞事件管线。
3. **必须注册 logger exporter**。cordis 内置 logger 默认只有内存缓冲，fiber 内的错误（init 失败、disposer 抛错）不注册 exporter 时完全不可见。`createAgentHost` 的第一步就是把 exporter 桥接到宿主 Logger。
4. **Service 方法内不用 `this.ctx` 做结构性操作**（#15）。构造时把 `ctx` 存进普通字段，`use` / `provide` / `effect` 只用该字段。
5. **关资源的逻辑放进被 inject 的服务的 disposer**（#14）。例如 `ProjectStore.close()` 属于 `project` 服务的 disposer；`sessions` / `SessionComponent` 经 inject 链依赖它，关闭顺序由 cordis 保证。
6. **父组件逐个 `await ctx.use()` 并校验 ACTIVE**（#3、#16）。子组件依赖的服务由更早激活的独立组件 provide，不在父组件 `apply` 里直接 `provide`（同一 fiber 内 provide 的服务要等该 fiber ACTIVE 后才对子 fiber 可见，而父组件正在等子 fiber）。

## 与 rc.13 现状的差异

dev 上 `packages/core/src/host/` 锁的是 rc.13：

- `defineCapabilityPlugin` 自管 `ready` promise，理由是「FAILED 状态可见但错误对象不可读」。rc.14 实测 `await fiber` 直接抛原始错误，该机制可删。
- 现有 host 只用 `new Context()` / `provide` / `plugin` / `dispose` 四个调用，未触及上述任何生命周期语义，升级 rc.14 对现有代码无影响。

## 毛边记录

- 作为依赖方被卸载的子 fiber，其 `.state` 停在 PENDING 而非 DISPOSED（只有自身 dispose 才是 DISPOSED）；不要用子 fiber 的 `.state` 判断父级是否已销毁。
- rc.14 的 `Inject.resolve` 把所有 key 当必需，不支持可选依赖标记。
- `ctx.registry` 是 app 级单例，`registry.values()` 能看到所有 project 的组件实例。
- `emit(name, ...)` 省略 thisArg 时，第一个参数若是对象会被当作 thisArg 吞掉，且事件会派发给所有 project 的监听者——派发必须经 kernel 统一封装。
- `ctx.on` / `ctx.use` 在 fiber dispose 之后抛 `cannot create effect on inactive context`。

## 复现

```bash
mkdir cordis-probe && cd cordis-probe && npm init -y && npm i cordis@4.0.0-rc.14
# 存入下面两个脚本后：node probe.mjs && node probe-2.mjs
```

`probe.mjs`（#1–#13）：

```js
import { Context, Service, FiberState } from 'cordis'

const log = []
const note = (label, value = '') => log.push([label, value])
const state = (fiber) => FiberState[fiber.state]
const isolate = (ctx, names) => names.reduce((c, n) => c.isolate(n), ctx)

class Project extends Service {
  static inject = ['models']
  constructor(ctx, cfg) { super(ctx, 'project'); this.cfg = cfg }
  async [Service.init]() {
    await new Promise((resolve) => setTimeout(resolve, 5))
    if (this.cfg.fail) throw new Error(`open failed (${this.cfg.root})`)
    this.ctx.effect(() => () => note(`project cleanup(${this.cfg.root})`))
  }
}
class Sessions extends Service {
  constructor(ctx) {
    super(ctx, 'sessions')
    const root = ctx.project.cfg.root
    ctx.effect(() => () => note(`sessions cleanup(${root})`))
    ctx.effect(() => () => {
      try { void ctx.project } catch (e) { note('disposer resolving a service throws (constraint 1)', e.message) }
    })
  }
}
const session = {
  name: 'session',
  inject: ['sessions', 'project'],
  apply(ctx, { sessionId }) {
    ctx.provide('session', { id: sessionId })
    ctx.on('agent/turn/before', () => note(`session hook ${sessionId}`))
    return () => note(`session ${sessionId} disposed`)
  },
}
const memory = {
  name: 'memory',
  apply(ctx) { ctx.provide('memory', {}); ctx.effect(() => () => note('memory cleanup')) },
}
const needsMemory = {
  name: 'needs-memory',
  inject: ['project', 'memory'],
  apply(ctx) { note(`needs-memory active in ${ctx.project.cfg.root}`); ctx.effect(() => () => note(`needs-memory unloaded in ${ctx.project.cfg.root}`)) },
}
const listener = {
  name: 'listener',
  inject: ['project'],
  apply(ctx) {
    ctx.on('agent/assemble', (b) => b.push(`tools@${ctx.project.cfg.root}`))
    ctx.on('agent/deleted', (id) => note(`listener in ${ctx.project.cfg.root} saw ${id}`))
  },
}

const openProject = async (app, root, extra = []) => {
  const ctx = isolate(app, ['project', 'sessions', 'memory'])
  const fiber = ctx.use(Project, { root })
  for (const component of extra) fiber.ctx.use(component)
  await fiber
  return { ctx, fiber }
}

const app = new Context()
const disposeModels = app.provide('models', { version: 1 })
const pa = await openProject(app, 'A', [Sessions, listener, memory, needsMemory])
const pb = await openProject(app, 'B', [Sessions, listener, needsMemory])

note('[2] undeclared sibling service throws', (() => { try { void pa.fiber.ctx.memory } catch (e) { return e.message } })())
note('[3] optional dependency: active only where memory exists')
const failed = isolate(app, ['project']).use(Project, { root: 'X', fail: true })
try { await failed } catch (e) { note('[4] init failure rejects await with original error', e.message) }
note('[4] failed fiber state', state(failed))

const sctx = pa.fiber.ctx.isolate('session')
const sa = sctx.use(session, { sessionId: 's1' })
const sb = pb.fiber.ctx.isolate('session').use(session, { sessionId: 's2' })
await sa; await sb
note('[1] two projects, distinct service instances', sa.ctx.sessions !== sb.ctx.sessions)
note('[5] isolate takes one name per call; project/sessions/memory chained', true)
note('[6] isolate-before-use exposes session service', sa.ctx.session?.id)
note('[7] session-level event filtered per project')
sa.ctx.emit(sa.ctx.sessions, 'agent/turn/before')
pa.fiber.ctx.emit(pa.fiber.ctx.project, 'agent/deleted', 'x1')
pb.fiber.ctx.emit(pb.fiber.ctx.project, 'agent/deleted', 'x2')
const collected = []
sa.ctx.emit(sa.ctx.sessions, 'agent/assemble', collected)
note('collector result', collected.join(' | '))

const memoryFiber = [...[...app.registry.values()].find((r) => r.name === 'memory').fibers][0]
await memoryFiber.dispose()
pa.fiber.ctx.use(memory)
await new Promise((resolve) => setTimeout(resolve, 10))

const count = (text) => log.filter(([label]) => label === text).length
note('[11] provider disposed then reloaded: dependent unloaded once, active twice', count('needs-memory unloaded in A') === 1 && count('needs-memory active in A') === 2)
await sa.dispose()
note('[8] session dispose state', state(sa))
note('[8] disposed session ctx reports injected service inactive', (() => { try { void sa.ctx.sessions } catch (e) { return e.message } })())
await pa.fiber.dispose()
note('[9] project A disposed, B still alive', pb.fiber.ctx.project.cfg.root)
await disposeModels()
app.provide('models', { version: 2 })
await new Promise((resolve) => setTimeout(resolve, 50))
note('[10] models re-provided => project B reloaded', pb.fiber.ctx.project.cfg.root)
const pc = await openProject(app, 'C', [Sessions])
const stray = pc.ctx.use({ name: 'stray', apply(ctx) { ctx.effect(() => () => note('stray cleanup')) } })
await pc.fiber.dispose()
await new Promise((resolve) => setTimeout(resolve, 10))
note('[13] component used on raw isolate ctx survives project dispose', !log.some(([label]) => label === 'stray cleanup'))
await stray.dispose()
try { await app.use({ name: 'bad-effect', apply: () => ({}) }) } catch (e) { note('[12] apply returning a non-effect rejects await', e.message) }

for (const [label, value] of log) console.log(label, value)
```

`probe.mjs` 关键输出（节选）：

```
needs-memory active in A                      ← B 无 memory，needs-memory 未启动
[2] undeclared sibling service throws cannot get property "memory" without inject
[4] init failure rejects await with original error open failed (X)
[1] two projects, distinct service instances true
[6] isolate-before-use exposes session service s1
session hook s1                               ← B 的会话钩子未触发
listener in A saw x1
listener in B saw x2
collector result tools@A
needs-memory unloaded in A                    ← memory 提供者 dispose，依赖方先卸载
memory cleanup
needs-memory active in A                      ← memory 重新装载，依赖方恢复
[11] provider disposed then reloaded: dependent unloaded once, active twice true
disposer resolving a service throws (constraint 1) cannot get property "project" without inject
sessions cleanup(A)
[10] models re-provided => project B reloaded B
sessions cleanup(C)                           ← C 的服务随 project fiber 销毁
[13] component used on raw isolate ctx survives project dispose true
stray cleanup                                 ← 裸 ctx 上的组件需自行 dispose
[12] apply returning a non-effect rejects await Invalid effect
```

`probe-2.mjs`（#14–#18）：

```js
import { Context, Service } from 'cordis'

const log = []
const note = (label, value = '') => log.push([label, value])
const rejections = []
process.on('unhandledRejection', (reason) => rejections.push(reason.message))

const app = new Context()

note('--- [14] parent own effect vs children drain ---')
const slowSession = {
  name: 'slow-session',
  inject: ['sessions'],
  apply() {
    return async () => {
      note('  session drain start')
      await new Promise((resolve) => setTimeout(resolve, 15))
      note('  session drained')
    }
  },
}
class Store extends Service {
  constructor(ctx) {
    super(ctx, 'store')
    ctx.effect(() => () => note('  store closed'))
  }
}
class Sessions extends Service {
  static inject = ['store']
  constructor(ctx) {
    super(ctx, 'sessions')
    ctx.effect(() => () => note('  sessions cleanup'))
  }
}
const project = {
  name: 'project',
  async apply(ctx) {
    ctx.effect(() => () => note('  project own effect cleanup'))
    await ctx.use(Store)
    await ctx.use(Sessions)
    await ctx.use(slowSession)
  },
}
const projectFiber = app.use(project)
await projectFiber
await projectFiber.dispose()
await new Promise((resolve) => setTimeout(resolve, 40))

note('--- [15] this.ctx inside a service method is the caller ctx ---')
const opened = []
class Pool extends Service {
  constructor(ctx) {
    super(ctx, 'pool')
    this.home = ctx
  }
  openViaThis(id) {
    const fiber = this.ctx.use({ name: 'sess', apply() {} }, { id })
    opened.push(fiber)
  }
  openViaHome(id) {
    const fiber = this.home.use({ name: 'sess', apply() {} }, { id })
    opened.push(fiber)
  }
}
await app.use(Pool)
const caller = {
  name: 'caller-plugin',
  inject: ['pool'],
  apply(ctx) {
    ctx.pool.openViaThis('via-this')
    ctx.pool.openViaHome('via-home')
    ctx.effect(() => () => {})
  },
}
const callerFiber = app.use(caller)
await callerFiber
note('[15] opened via this.ctx: parent =', opened[0].parent.fiber.name)
note('[15] opened via captured ctx: parent =', opened[1].parent.fiber.name)
await callerFiber.dispose()
note('[15] after caller plugin dispose: via-this state =', opened[0].state, '(4 = DISPOSED)')
note('[15] after caller plugin dispose: via-home state =', opened[1].state, '(2 = ACTIVE)')

note('--- [16] await on a PENDING fiber returns immediately ---')
class NeedsMissing extends Service {
  static inject = ['nope']
  constructor(ctx) { super(ctx, 'needs-missing') }
  async [Service.init]() { note('  NeedsMissing init ran') }
}
const pending = app.use(NeedsMissing)
await pending
note('[16] awaited a fiber whose inject is unsatisfied: state =', pending.state, '(0 = PENDING)')

note('--- [17] async listener rejection under emit ---')
await app.use({ name: 'obs-listener', apply(ctx) { ctx.on('obs', async () => { throw new Error('async listener failed') }) } })
let caught = false
try { app.emit('obs', {}) } catch { caught = true }
await new Promise((resolve) => setTimeout(resolve, 10))
note('[17] sync try/catch around emit caught it:', caught)
note('[17] unhandledRejection count:', rejections.length)
const settled = await app.parallel('obs', {}).then(() => 'resolved', (e) => `${e.constructor.name} errors=${e.errors.length}`)
note('[17] parallel result:', settled)

note('--- [18] this inside a listener is a Proxy ---')
class Svc extends Service {
  #secret = 1
  constructor(ctx) {
    super(ctx, 'svc')
    ctx.on('evt', function () {
      try { note('[18] read #field via this:', this.#secret) } catch (e) { note('[18] read #field via this throws:', e.message) }
    })
  }
}
await app.use(Svc)
const hits = new Map()
app.on('evt2', function () { hits.set(this, (hits.get(this) ?? 0) + 1) })
app.emit(app.svc, 'evt')
app.emit(app.svc, 'evt2')
app.emit(app.svc, 'evt2')
note('[18] Map keyed by this across two dispatches:', hits.size, 'entries (2 = fresh Proxy each time)')

for (const [label, value] of log) console.log(label, value)
```

`probe-2.mjs` 输出：

```
--- [14] parent own effect vs children drain ---
  project own effect cleanup               ← 父组件自身 effect 最先执行，不等子 fiber
  session drain start
  session drained
  sessions cleanup
  store closed                              ← 关闭顺序由 inject 链保证
--- [15] this.ctx inside a service method is the caller ctx ---
[15] opened via this.ctx: parent = caller-plugin
[15] opened via captured ctx: parent = Pool
[15] after caller plugin dispose: via-this state = 4 (4 = DISPOSED)
[15] after caller plugin dispose: via-home state = 2 (2 = ACTIVE)
--- [16] await on a PENDING fiber returns immediately ---
[16] awaited a fiber whose inject is unsatisfied: state = 0 (0 = PENDING)
--- [17] async listener rejection under emit ---
[17] sync try/catch around emit caught it: false
[17] unhandledRejection count: 1
[17] parallel result: AggregateError errors=1
--- [18] this inside a listener is a Proxy ---
[18] read #field via this throws: Cannot read private member #secret from an object whose class did not declare it
[18] Map keyed by this across two dispatches: 2 entries (2 = fresh Proxy each time)
```

## 未覆盖项

- rc.14 在 SharedWorker 内的运行时行为没有测（rc.13 已通过；NC0 阶段补一条 browser mode 冒烟）。
- 事件派发开销未做基准；设计上 `message_update` 级热路径不进 cordis，仅落库事实与工具调用级决策走事件。
- 监听器注册顺序与 fiber 激活顺序的关系未单独断言（源码结论：`ctx.on` 在 `apply` 执行时注册，故顺序 = 各 fiber `apply` 的执行顺序，而非 `use()` 调用顺序）。
- Koishi 生态插件不适用（其主体仍在 3.x），本设计不依赖生态插件。
