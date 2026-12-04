# 调研：cordis rc.14 的「事后挂载、可选依赖组、隔离子作用域」语义实测（NC4 设计依据）

- 日期：2026-12-04
- 版本：cordis `4.0.0-rc.14`（与仓库锁定版本同一份 `node_modules/cordis`）
- 关联：
  - `docs/dev/infra/2026-12-04-nc4-rpc-method-components/design.md`（NC4 设计，本文的「实测 #n」即下表编号）
  - `docs/dev/investigation/2026-12-03-cordis-rc14-runtime-semantics/README.md`（前篇，18 项断言；下文以「前篇 #n」引用，不重复验证）

## 结论

NC4 把 RPC 方法组做成挂在项目 ctx 上的 cordis 组件，依赖四类语义：项目打开之后再挂组件、由可选服务驱动的启停、组件销毁时撤销自己的登记、项目内隔离子作用域的可见性。四类全部实测成立，并且行为比预期更干净——依赖方被卸载后回到 PENDING 而不是 DISPOSED，所以服务回来时能自动恢复。

## 实测断言

| # | 断言 | 结果 | NC4 中的用途 |
|---|---|---|---|
| N1 | 项目 fiber 已经 ACTIVE 之后，在 `handle.ctx` 经 `isolate("rpc")` 得到的子作用域上 `use` 的组件正常启动（ACTIVE） | 通过 | 方法组在 `openProject()` 返回之后由宿主挂载，不进 `openProject` 的 `plugins` 清单 |
| N2 | `handle.ctx.isolate("rpc")` 不产生新的 fiber：子作用域的 `fiber` 就是项目 fiber 本体，挂在它上面的组件是项目 fiber 的子组件，随 `handle.fiber.dispose()` 级联销毁。脚本里 `scope.fiber === handle.fiber` 为 false，是因为 `ctx.use()` 返回的句柄是 fiber 本体的包装对象（原型指向本体），不是另有一个 fiber | 通过 | 与前篇 #13 的区别：#13 是在 `app` ctx 上 `isolate`，fiber 仍是 app fiber；在项目 fiber 的 ctx 上 `isolate` 则随项目销毁 |
| N3 | `inject` 含尚未提供的服务的组件停在 PENDING、`apply` 不执行；该服务随后在项目 ctx 的另一个分支上 provide，组件自动转 ACTIVE 并执行 `apply` | 通过 | 可选方法组：服务不在就不注册，不需要手写存在性判断 |
| N4 | 提供者 dispose：依赖它的组件先卸载（disposer 执行、登记项被摘除），状态回到 PENDING 而不是 DISPOSED；提供者重新挂载后组件再次 ACTIVE、`apply` 重新执行 | 通过 | NC4 的出口判据「可选方法组随插件装卸自动启停」 |
| N5 | 依赖已满足的组件带异步 `apply` 时，`await fiber` 等到 `apply` 完成才返回，状态 ACTIVE | 通过 | 宿主用 `await` 作为「项目可以接收 RPC」的屏障 |
| N6 | 组件 `apply` 抛错：fiber 为 FAILED，`await fiber` 以原始错误 reject | 通过 | 方法重名在挂载时就暴露，项目打开失败 |
| N7 | 在项目 ctx 的隔离子作用域里 `provide` 的服务只对该作用域内的组件可见；挂在作用域之外的同项目组件 `inject` 不到它，停在 PENDING；两个项目各有一份、互不相干 | 通过 | 项目级 RPC 注册服务（名为 `rpc`）不需要进 core 的 `PROJECT_SERVICES` |
| N8 | 隔离子作用域里的监听器能收到以本项目服务为 thisArg 派发的事件，收不到其他项目的 | 通过 | bus 的 `agent` / `session` 通道直接订阅 core 事件 |
| N9 | 项目 fiber dispose 后，事后挂载的组件全部 DISPOSED、登记项清空；另一个项目不受影响 | 通过 | 项目关闭不需要宿主手工摘除 RPC 组 |
| N10 | 同一项目内的卸载顺序：依赖方（方法组）先于提供者（`triggers`、`rpc`、`project`）；提供者彼此之间的顺序不保证 | 通过（含「不保证」） | 与前篇 #14 一致：顺序只来自 inject 链 |

## 使用约束（写入 NC4 设计）

1. **在同名的服务上，作用域决定可见性**。在项目的隔离子作用域里 provide 的服务，挂在作用域之外的兄弟组件 `inject` 不到（N7）；反过来，在 app 的某个子作用域里 provide 的服务，项目作用域（它的兄弟子树）同样 `inject` 不到。NC4 因此不把 RPC 层自己的对象做成服务。
2. **宿主要区分必需组与可选组**。`await` 一个 PENDING fiber 立即返回（前篇 #16）：必需组在 `await` 之后不是 ACTIVE 就视为项目打开失败；可选组的 PENDING 是正常状态。
3. **disposer 用 `apply` 里捕获的引用**。N4 / N9 里 disposer 能改注册表，是因为注册服务排在后面卸载；前篇约束 1 仍然成立——清理函数里不要重新解析服务。
4. **注册服务不放需要有序关闭的资源**。提供者之间没有卸载顺序（N10），它只持有 `Map`。

## 复现

脚本里的 import 指向任意一份 `cordis@4.0.0-rc.14`（在已安装依赖的仓库里直接指向 `node_modules/cordis/lib/index.js` 即可），`node nc4-probe.mjs`。

```js
import { Context, FiberState, Service } from "cordis";

const log = [];
const note = (label, value = "") => log.push([label, value]);
const state = (fiber) => FiberState[fiber.state];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isolate = (ctx, names) => names.reduce((c, n) => c.isolate(n), ctx);

class Project extends Service {
  constructor(ctx, cfg) {
    super(ctx, "project");
    this.home = ctx;
    this.cfg = cfg;
  }
  async [Service.init]() {
    await delay(5);
    this.ctx.effect(() => () => note(`project cleanup(${this.cfg.root})`));
  }
  emitAgent(id) {
    this.home.parallel(this, "agent/created", id);
  }
}
class Sessions extends Service {
  constructor(ctx) {
    super(ctx, "sessions");
    this.home = ctx;
    this.home.effect(() => () => note(`sessions cleanup(${ctx.project.cfg.root})`));
  }
}

const PROJECT_SERVICES = ["project", "sessions", "triggers", "rpc"];
const openProject = async (app, root) => {
  const ctx = isolate(app, PROJECT_SERVICES);
  const fiber = ctx.use(Project, { root });
  await fiber;
  const sessionsFiber = ctx.use(Sessions);
  await sessionsFiber;
  return { ctx: fiber.ctx, fiber, project: fiber.ctx.project };
};

const makeRegistry = () => ({ methods: new Map(), channels: new Map() });
const registryComponent = {
  name: "rpc-registry",
  async apply(ctx, { registry }) {
    await delay(2);
    ctx.provide("rpc", registry);
    ctx.effect(() => () => note(`registry disposed (methods left: ${registry.methods.size})`));
  },
};
const group = (name, method, inject) => ({
  name,
  inject,
  apply(ctx) {
    ctx.rpc.methods.set(method, name);
    ctx.on("agent/created", (id) => note(`${name}@${ctx.project.cfg.root} saw ${id}`));
    ctx.effect(() => () => {
      ctx.rpc.methods.delete(method);
      note(`${name} unloaded (key present after delete: ${ctx.rpc.methods.has(method)})`);
    });
  },
});
const triggersProvider = {
  name: "triggers-plugin",
  apply(ctx) {
    ctx.provide("triggers", { name: "triggers" });
    ctx.effect(() => () => note(`triggers provider disposed(${ctx.project.cfg.root})`));
  },
};
const asyncGroup = {
  name: "async-group",
  inject: ["project", "rpc"],
  async apply(ctx) {
    await delay(15);
    ctx.rpc.methods.set("async.ready", true);
    ctx.effect(() => () => ctx.rpc.methods.delete("async.ready"));
  },
};
const throwingGroup = {
  name: "throwing-group",
  inject: ["project"],
  apply() {
    throw new Error("Duplicate rpc method: demo.dup");
  },
};

const app = new Context();
app.provide("models", { version: 1 });

// ---- [N1] mount after the project is open; cascade on project dispose ----
const a = await openProject(app, "A");
const lateScope = a.ctx.isolate("rpc");
const regA = makeRegistry();
const lateFiber = lateScope.use(registryComponent, { registry: regA });
await lateFiber;
note("[N1] late-mounted component on project ctx", `state=${state(lateFiber)} scope.fiber===project fiber: ${lateScope.fiber === a.fiber}`);
const baseGroup = lateScope.use(group("rpc-sessions", "sessions.list", ["project", "sessions", "rpc"]));
await baseGroup;
note("[N2] base group registered", `state=${state(baseGroup)} methods=${JSON.stringify([...regA.methods.keys()])}`);

// ---- [N3] optional group follows its provider ----
const scopeA = lateScope;
const optional = scopeA.use(group("rpc-triggers", "triggers.list", ["project", "triggers", "rpc"]));
await optional;
note("[N3a] optional group before provider", `state=${state(optional)} methods=${JSON.stringify([...regA.methods.keys()])}`);
const triggersFiber = a.ctx.use(triggersProvider);
await triggersFiber;
await delay(1);
note("[N3b] provider mounted on project ctx (outside rpc isolate)", `triggers=${state(triggersFiber)} optional=${state(optional)} methods=${JSON.stringify([...regA.methods.keys()])}`);
await triggersFiber.dispose();
await delay(1);
note("[N3c] provider disposed", `triggers=${state(triggersFiber)} optional=${state(optional)} methods=${JSON.stringify([...regA.methods.keys()])}`);
const triggersAgain = a.ctx.use(triggersProvider);
await triggersAgain;
await delay(1);
note("[N3d] provider re-mounted", `triggers=${state(triggersAgain)} optional=${state(optional)} methods=${JSON.stringify([...regA.methods.keys()])}`);

// ---- [N4] await of async apply; PENDING returns immediately ----
const asyncFiber = scopeA.use(asyncGroup);
await asyncFiber;
note("[N4] await async apply", `state=${state(asyncFiber)} ready=${regA.methods.get("async.ready")}`);

// ---- [N5] events reach listeners inside the isolated rpc scope, per project ----
const b = await openProject(app, "B");
const scopeB = b.ctx.isolate("rpc");
const regB = makeRegistry();
await scopeB.use(registryComponent, { registry: regB });
const bGroup = await scopeB.use(group("rpc-sessions", "sessions.list", ["project", "sessions", "rpc"]));
note("[N6] rpc registries are per project", `distinct=${regA !== regB}`);
a.project.emitAgent("a1");
b.project.emitAgent("b1");
await delay(1);

// ---- [N6] throwing apply ----
const bad = scopeA.use(throwingGroup);
let badErr = "";
try {
  await bad;
} catch (e) {
  badErr = e.message;
}
note("[N6] throwing apply", `state=${state(bad)} await rejected with: ${badErr}`);

// ---- [N7] sibling outside the rpc isolate cannot inject rpc ----
const outsider = a.ctx.use({ name: "outsider", inject: ["rpc"], apply() { note("outsider active"); } });
await outsider;
note("[N7] component mounted outside the rpc isolate", `state=${state(outsider)}`);

// ---- [N9] project dispose cascades to late-mounted groups; other project intact ----
await a.fiber.dispose();
await delay(1);
note("[N9] after project A dispose", `A methods=${JSON.stringify([...regA.methods.keys()])} baseGroup=${state(baseGroup)} B methods=${JSON.stringify([...regB.methods.keys()])} B group=${state(bGroup)}`);

// ---- [N10] order of teardown within one project ----
await b.fiber.dispose();
await delay(1);

for (const [label, value] of log) console.log(label, value ? `— ${value}` : "");
```

实跑输出：

```
[N1] late-mounted component on project ctx — state=ACTIVE scope.fiber===project fiber: false
[N2] base group registered — state=ACTIVE methods=["sessions.list"]
[N3a] optional group before provider — state=PENDING methods=["sessions.list"]
[N3b] provider mounted on project ctx (outside rpc isolate) — triggers=ACTIVE optional=ACTIVE methods=["sessions.list","triggers.list"]
rpc-triggers unloaded (key present after delete: false)
triggers provider disposed(A)
[N3c] provider disposed — triggers=DISPOSED optional=PENDING methods=["sessions.list"]
[N3d] provider re-mounted — triggers=ACTIVE optional=ACTIVE methods=["sessions.list","triggers.list"]
[N4] await async apply — state=ACTIVE ready=true
[N6] rpc registries are per project — distinct=true
rpc-sessions@A saw a1
rpc-triggers@A saw a1
rpc-sessions@B saw b1
[N6] throwing apply — state=FAILED await rejected with: Duplicate rpc method: demo.dup
[N7] component mounted outside the rpc isolate — state=PENDING
rpc-sessions unloaded (key present after delete: false)
rpc-triggers unloaded (key present after delete: false)
project cleanup(A)
triggers provider disposed(A)
registry disposed (methods left: 0)
[N9] after project A dispose — A methods=[] baseGroup=DISPOSED B methods=["sessions.list"] B group=ACTIVE
rpc-sessions unloaded (key present after delete: false)
project cleanup(B)
registry disposed (methods left: 0)
```

## 未覆盖项

- 用的是裸 cordis 与最小化的替身服务，没有用真实的 core 服务；`triggers` 服务的 `on()` 所登记的 effect 在调用方 fiber 上的行为只读了源码（`this.ctx` 是调用方 ctx，前篇 #15），没有实测「调用返回的 disposer 后监听器即失效」。
- N2 的「包装对象」结论来自一次补充探针：`Object.getPrototypeOf(handle) === scope.fiber` 为 true，`handle.dispose()` 之后项目清理与事后挂载的组件销毁都被执行。
- 没有测组件卸载与进行中的调用之间的竞态（方法被摘除时恰有 handler 在执行）。
- `ctx.on` 登记的监听器只在 fiber dispose 路径上验证了自动摘除，没有验证连接退订时的显式摘除。
