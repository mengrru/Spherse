import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Context, FIBER_STATE, Service, fiberStateName, symbols, type Component, type Fiber } from "../../cordis.js";

const packageRoot = fileURLToPath(new URL("../..", import.meta.url));
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const isolate = (ctx: Context, names: readonly string[]) =>
  names.reduce((acc, name) => acc.isolate(name), ctx);
const use = (ctx: Context, component: Component, config?: unknown) =>
  (ctx.use as unknown as (c: never, cfg?: never) => Fiber)(component as never, config as never);
const runtimeNamed = (app: Context, name: string) =>
  [...[...app.registry.values()].find((runtime) => runtime.name === name)!.fibers][0];
const stateOf = (fiber: Fiber) => fiberStateName(fiber.state);

const log: string[] = [];
const note = (text: string) => {
  log.push(text);
};

interface ProjectConfig {
  root: string;
  fail?: boolean;
}

class Project extends Service {
  static inject = ["rc14Models"];
  cfg: ProjectConfig;
  constructor(ctx: Context, cfg: ProjectConfig) {
    super(ctx, "rc14Project");
    this.cfg = cfg;
  }
  async [Service.init]() {
    note(`project init(${this.cfg.root})`);
    await wait(5);
    if (this.cfg.fail) throw new Error(`open failed (${this.cfg.root})`);
    this.ctx.effect(() => () => note(`project cleanup(${this.cfg.root})`));
  }
}
class Sessions extends Service {
  constructor(ctx: Context) {
    super(ctx, "rc14Sessions");
    const root = ctx.rc14Project.cfg.root;
    ctx.effect(() => () => note(`sessions cleanup(${root})`));
    ctx.effect(() => () => {
      try {
        void ctx.rc14Project;
      } catch (err) {
        note(`disposer resolving a service throws: ${(err as Error).message}`);
      }
    });
  }
}
class Store extends Service {
  constructor(ctx: Context) {
    super(ctx, "rc14Store");
    ctx.effect(() => () => note("store closed"));
  }
}
const opened: { viaThis?: Fiber; viaHome?: Fiber } = {};
class Pool extends Service {
  home: Context;
  constructor(ctx: Context) {
    super(ctx, "rc14Pool");
    this.home = ctx;
  }
  openViaThis() {
    opened.viaThis = use(this.ctx, { name: "sess", apply() {} });
  }
  openViaHome() {
    opened.viaHome = use(this.home, { name: "sess", apply() {} });
  }
}
class Svc extends Service {
  #secret = 1;
  constructor(ctx: Context) {
    super(ctx, "rc14Svc");
    ctx.on("rc14/evt", function (this: unknown) {
      try {
        note(`read #field via this: ${(this as Svc).#secret}`);
      } catch (err) {
        note(`read #field via this throws: ${(err as Error).message}`);
      }
    });
  }
}

const session = (onTurn: (sessionId: string) => void) => ({
  name: "session",
  inject: ["rc14Sessions", "rc14Project"],
  apply(ctx: Context, cfg: { sessionId: string }) {
    ctx.provide("rc14Session", { id: cfg.sessionId });
    ctx.on("rc14/turn/before", () => onTurn(cfg.sessionId));
    return () => note(`session ${cfg.sessionId} disposed`);
  },
});
const memory = {
  name: "memory",
  apply(ctx: Context) {
    ctx.provide("rc14Memory", {});
    ctx.effect(() => () => note("memory cleanup"));
  },
};
const needsMemory = {
  name: "needs-memory",
  inject: ["rc14Project", "rc14Memory"],
  apply(ctx: Context) {
    const root = ctx.rc14Project.cfg.root;
    note(`needs-memory active in ${root}`);
    ctx.effect(() => () => note(`needs-memory unloaded in ${root}`));
  },
};
const listener = {
  name: "listener",
  inject: ["rc14Project"],
  apply(ctx: Context) {
    const root = ctx.rc14Project.cfg.root;
    ctx.on("rc14/assemble", (out: string[]) => {
      out.push(`tools@${root}`);
    });
    ctx.on("rc14/deleted", (id: string) => {
      note(`listener in ${root} saw ${id}`);
    });
  },
};

const PROJECT_SERVICES = ["rc14Project", "rc14Sessions", "rc14Memory"];

async function openProject(app: Context, root: string, extra: readonly Component[] = []) {
  const ctx = isolate(app, PROJECT_SERVICES);
  const fiber = ctx.use(Project, { root });
  for (const component of extra) use(fiber.ctx, component);
  await fiber;
  return { ctx, fiber };
}

async function openTwoProjects() {
  const app = new Context();
  const disposeModels = app.provide("rc14Models", { version: 1 });
  const pa = await openProject(app, "A", [Sessions, listener, memory, needsMemory]);
  const pb = await openProject(app, "B", [Sessions, listener, needsMemory]);
  const sctxA = pa.fiber.ctx.isolate("rc14Session");
  const sa = use(sctxA, session((id) => note(`turn ${id}`)), { sessionId: "s1" });
  const sb = use(pb.fiber.ctx.isolate("rc14Session"), session((id) => note(`turn ${id}`)), {
    sessionId: "s2",
  });
  await sa;
  await sb;
  return { app, disposeModels, pa, pb, sa, sb };
}

declare module "cordis" {
  interface Events {
    "rc14/obs"(this: unknown, ...args: unknown[]): unknown;
    "rc14/evt"(this: unknown, ...args: unknown[]): unknown;
    "rc14/evt-2"(this: unknown, ...args: unknown[]): unknown;
    "rc14/turn/before"(this: unknown, ...args: unknown[]): unknown;
    "rc14/assemble"(this: unknown, out: string[]): void;
    "rc14/deleted"(this: unknown, id: string): void;
    "rc14/lazy/changed"(this: unknown, payload: string): void;
  }
  interface Context {
    rc14Models: { version: number };
    rc14Project: Project;
    rc14Sessions: Sessions;
    rc14Session: { id: string };
    rc14Memory: Record<string, never>;
    rc14Store: Store;
    rc14Pool: Pool;
    rc14Svc: Svc;
  }
}

describe("cordis 4.0.0-rc.14 运行时语义（调研篇 18 项断言）", () => {
  beforeEach(() => {
    log.length = 0;
    opened.viaThis = undefined;
    opened.viaHome = undefined;
  });

  it("状态名表与 cordis FiberState 的数值一致", async () => {
    const app = new Context();
    const fiber = app.use({ name: "state-probe", apply() {} });
    expect(fiberStateName(fiber.state)).toBe("LOADING");
    await fiber;
    expect(fiberStateName(fiber.state)).toBe("ACTIVE");
    expect(FIBER_STATE).toHaveLength(6);
  });

  it("#1 同一 Service 类经 isolate 在多个作用域各注册一份", async () => {
    const { sa, sb } = await openTwoProjects();
    expect(sa.ctx.rc14Sessions).not.toBe(sb.ctx.rc14Sessions);
  });

  it("#2 兄弟 fiber 提供的服务必须声明 inject 才能读", async () => {
    const { pa } = await openTwoProjects();
    expect(() => void pa.fiber.ctx.rc14Memory).toThrow(/without inject/);
    expect(pa.fiber.ctx.rc14Project.cfg.root).toBe("A");
  });

  it("#3 inject 未满足的组件不启动", async () => {
    await openTwoProjects();
    expect(log).toContain("needs-memory active in A");
    expect(log).not.toContain("needs-memory active in B");
  });

  it("#4 异步 init 失败时 await 以原始错误 reject，依赖方不启动", async () => {
    const app = new Context();
    app.provide("rc14Models", { version: 1 });
    const failed = use(isolate(app, ["rc14Project"]), Project, { root: "X", fail: true });
    await expect(failed).rejects.toThrow("open failed (X)");
    expect(stateOf(failed)).toBe("FAILED");
  });

  it("#5 isolate 一次只隔离一个服务名，需链式调用", () => {
    const app = new Context();
    const scoped = app.isolate("rc14Project");
    new Project(scoped, { root: "A" });
    expect(scoped.rc14Project?.cfg.root).toBe("A");
    expect(app.rc14Project).toBeUndefined();
    expect(app.isolate("rc14Sessions").rc14Project).toBeUndefined();
    expect(isolate(app, ["a", "b"])).not.toBe(app);
  });

  it("#6 先 isolate 再 use：组件内 provide 的服务对 fiber.ctx 可见", async () => {
    const { sa } = await openTwoProjects();
    expect(sa.ctx.rc14Session?.id).toBe("s1");
    expect(sa.ctx.rc14Sessions).toBeDefined();
  });

  it("#7 以服务实例做 thisArg 的事件只派发给同 project 的监听者", async () => {
    const { pa, pb, sa } = await openTwoProjects();
    log.length = 0;
    sa.ctx.emit(sa.ctx.rc14Sessions, "rc14/turn/before");
    expect(log).toEqual(["turn s1"]);
    log.length = 0;
    pa.fiber.ctx.emit(pa.fiber.ctx.rc14Project, "rc14/deleted", "x1");
    pb.fiber.ctx.emit(pb.fiber.ctx.rc14Project, "rc14/deleted", "x2");
    expect(log).toEqual(["listener in A saw x1", "listener in B saw x2"]);
  });

  it("#8 监听随 fiber dispose 自动摘除；已 dispose 的 ctx 上依赖报 inactive", async () => {
    const { pa, sa } = await openTwoProjects();
    await sa.dispose();
    expect(stateOf(sa)).toBe("DISPOSED");
    pa.ctx.emit(pa.ctx.rc14Sessions, "rc14/turn/before");
    expect(log).not.toContain("turn s1");
    expect(() => void sa.ctx.rc14Sessions).toThrow(/inactive context/);
    expect(pa.fiber.ctx.rc14Project.cfg.root).toBe("A");
  });

  it("#9 project fiber dispose 级联销毁其子组件，其他 project 不受影响", async () => {
    const { pa, pb } = await openTwoProjects();
    await pa.fiber.dispose();
    for (const text of [
      "needs-memory unloaded in A",
      "project cleanup(A)",
      "memory cleanup",
      "sessions cleanup(A)",
    ]) {
      expect(log).toContain(text);
    }
    expect(log.indexOf("needs-memory unloaded in A")).toBeLessThan(log.indexOf("memory cleanup"));
    expect(log).not.toContain("project cleanup(B)");
    expect(pb.fiber.ctx.rc14Project.cfg.root).toBe("B");
  });

  it("#10 依赖被重新 provide 会卸载并重载整棵依赖树", async () => {
    const { app, disposeModels, pb } = await openTwoProjects();
    log.length = 0;
    await disposeModels();
    app.provide("rc14Models", { version: 2 });
    await vi.waitFor(() => expect(log).toContain("project init(B)"));
    expect(log.indexOf("project cleanup(B)")).toBeLessThan(log.indexOf("project init(B)"));
    expect(pb.fiber.ctx.rc14Project.cfg.root).toBe("B");
  });

  it("#11 可选服务：提供者卸载时依赖方先卸载，重新装载后依赖方恢复", async () => {
    const { app, pa } = await openTwoProjects();
    log.length = 0;
    await runtimeNamed(app, "memory").dispose();
    expect(log).toEqual(["needs-memory unloaded in A", "memory cleanup"]);
    log.length = 0;
    use(pa.fiber.ctx, memory);
    await wait(10);
    expect(log).toEqual(["needs-memory active in A"]);
  });

  it("#12 apply 的返回值是 effect，返回其他值则 await 失败", async () => {
    const app = new Context();
    const fiber = use(app, { name: "bad-effect", apply: () => ({}) });
    await expect(fiber).rejects.toThrow("Invalid effect");
  });

  it("#13 isolate 得到的裸 ctx 上 use 的组件不随 project fiber 销毁", async () => {
    const app = new Context();
    app.provide("rc14Models", { version: 1 });
    const pc = await openProject(app, "C", [Sessions]);
    const stray = use(pc.ctx, {
      name: "stray",
      apply(ctx: Context) {
        ctx.effect(() => () => note("stray cleanup"));
      },
    });
    await pc.fiber.dispose();
    expect(log).toContain("sessions cleanup(C)");
    expect(log).not.toContain("stray cleanup");
    await stray.dispose();
    expect(log).toContain("stray cleanup");
  });

  it("#14 父组件自身 effect 不等子 fiber 排空；关闭顺序由 inject 链保证", async () => {
    const app = new Context();
    class SessionsWithStore extends Service {
      static inject = ["rc14Store"];
      constructor(ctx: Context) {
        super(ctx, "rc14Sessions");
        ctx.effect(() => () => note("sessions cleanup"));
      }
    }
    const project = {
      name: "project",
      async apply(ctx: Context) {
        ctx.effect(() => () => note("project own effect cleanup"));
        await ctx.use(Store);
        await ctx.use(SessionsWithStore);
        await ctx.use({
          name: "slow-session",
          inject: ["rc14Sessions"],
          apply() {
            return async () => {
              note("session drain start");
              await wait(15);
              note("session drained");
            };
          },
        });
      },
    };
    const fiber = use(app, project);
    await fiber;
    log.length = 0;
    await fiber.dispose();
    await wait(40);
    expect(log).toEqual([
      "project own effect cleanup",
      "session drain start",
      "session drained",
      "sessions cleanup",
      "store closed",
    ]);
  });

  it("#15 Service 方法内的 this.ctx 是调用方 ctx", async () => {
    const app = new Context();
    await app.use(Pool);
    const caller = {
      name: "caller-plugin",
      inject: ["rc14Pool"],
      apply(ctx: Context) {
        ctx.rc14Pool.openViaThis();
        ctx.rc14Pool.openViaHome();
        ctx.effect(() => () => {});
      },
    };
    const callerFiber = use(app, caller);
    await callerFiber;
    const { viaThis, viaHome } = opened;
    expect(viaThis?.parent.fiber.name).toBe("caller-plugin");
    expect(viaHome?.parent.fiber.name).toBe("Pool");
    await callerFiber.dispose();
    expect(stateOf(viaThis!)).toBe("DISPOSED");
    expect(stateOf(viaHome!)).toBe("ACTIVE");
  });

  it("#16 await 一个 PENDING fiber 立即返回", async () => {
    const app = new Context();
    class NeedsMissing extends Service {
      static inject = ["nope"];
      constructor(ctx: Context) {
        super(ctx, "needs-missing");
      }
      async [Service.init]() {
        note("NeedsMissing init ran");
      }
    }
    const pending = app.use(NeedsMissing);
    await pending;
    expect(stateOf(pending)).toBe("PENDING");
    expect(log).not.toContain("NeedsMissing init ran");
  });

  it("#17 emit 不捕获异步监听器的拒绝；parallel 聚合为 AggregateError", () => {
    const script = [
      'import { Context } from "cordis";',
      "const rejections = [];",
      'process.on("unhandledRejection", (reason) => rejections.push(reason.message));',
      "const app = new Context();",
      'await app.use({ name: "obs-listener", apply(ctx) { ctx.on("obs", async () => { throw new Error("async listener failed"); }); } });',
      "let caught = false;",
      'try { app.emit("obs", {}); } catch { caught = true; }',
      "await new Promise((resolve) => setTimeout(resolve, 10));",
      'const settled = await app.parallel("obs", {}).then(() => "resolved", (e) => `${e.constructor.name} errors=${e.errors.length}`);',
      "process.stdout.write(JSON.stringify({ caught, rejections: rejections.length, settled }));",
    ].join("\n");
    const out = JSON.parse(
      execFileSync(process.execPath, ["--input-type=module", "-e", script], {
        cwd: packageRoot,
        encoding: "utf8",
      }),
    ) as { caught: boolean; rejections: number; settled: string };
    expect(out.caught).toBe(false);
    expect(out.rejections).toBe(1);
    expect(out.settled).toBe("AggregateError errors=1");
  });

  it("#18 监听器内的 this 是每次派发新建的 Proxy", async () => {
    const app = new Context();
    await app.use(Svc);
    const hits = new Map<unknown, number>();
    app.on("rc14/evt-2", function (this: unknown) {
      hits.set(this, (hits.get(this) ?? 0) + 1);
    });
    app.emit(app.rc14Svc, "rc14/evt");
    app.emit(app.rc14Svc, "rc14/evt-2");
    app.emit(app.rc14Svc, "rc14/evt-2");
    expect(log[0]).toMatch(/read #field via this throws: Cannot read private member/);
    expect(hits.size).toBe(2);
  });

  it("约束 1：disposer 内解析服务会抛错", async () => {
    const { pa } = await openTwoProjects();
    log.length = 0;
    await pa.fiber.dispose();
    expect(
      log.filter((text) => text.startsWith("disposer resolving a service throws")).length,
    ).toBeGreaterThan(0);
    expect(log).toContain("sessions cleanup(A)");
  });

  it("装配纪律：不 await 子组件时，子组件 init 失败对父组件静默", async () => {
    const app = new Context();
    class Child extends Service {
      constructor(ctx: Context) {
        super(ctx, "child");
      }
      async [Service.init]() {
        throw new Error("boom");
      }
    }
    const fiber = use(app, {
      name: "parent",
      apply(ctx: Context) {
        use(ctx, Child);
      },
    });
    await fiber;
    expect(stateOf(fiber)).toBe("ACTIVE");
    await vi.waitFor(() => expect(stateOf(runtimeNamed(app, "Child"))).toBe("FAILED"));
  });

  it("internal/listener 按 symbols.isolate 隔离项目并经 this.effect 驱动懒启停与同步失败", async () => {
    const app = new Context();
    class LazySource extends Service {
      readonly home: Context;
      readonly label: string;
      readonly fail: boolean;
      readonly listeners: Array<(payload: string) => void> = [];
      opens = 0;
      closes = 0;
      constructor(ctx: Context, cfg: { label: string; fail?: boolean }) {
        super(ctx, "rc14Project");
        this.home = ctx;
        this.label = cfg.label;
        this.fail = cfg.fail ?? false;
        const slot = ctx[symbols.isolate].rc14Project;
        const attach = (subscriber: Context, fn: (payload: string) => void) =>
          subscriber.effect(() => {
            if (this.listeners.length === 0) {
              if (this.fail) throw new Error(`unavailable:${this.label}`);
              this.opens += 1;
            }
            this.listeners.push(fn);
            return () => {
              const idx = this.listeners.indexOf(fn);
              if (idx >= 0) this.listeners.splice(idx, 1);
              if (this.listeners.length === 0) this.closes += 1;
            };
          });
        ctx.on("internal/listener", function (this: Context, name, listener) {
          if (name !== "rc14/lazy/changed") return;
          if (this[symbols.isolate].rc14Project !== slot) return;
          return attach(this, listener as (payload: string) => void);
        });
      }
      fire(payload: string) {
        for (const fn of [...this.listeners]) fn(payload);
      }
    }

    const fa = use(app.isolate("rc14Project"), LazySource, { label: "A" });
    const fb = use(app.isolate("rc14Project"), LazySource, { label: "B" });
    const ff = use(app.isolate("rc14Project"), LazySource, { label: "F", fail: true });
    await Promise.all([fa, fb, ff]);
    const a = fa.ctx.rc14Project as unknown as LazySource;
    const b = fb.ctx.rc14Project as unknown as LazySource;
    const f = ff.ctx.rc14Project as unknown as LazySource;

    expect([a.opens, b.opens]).toEqual([0, 0]);

    const off1 = fa.ctx.on("rc14/lazy/changed", (p) => note(`A1:${p}`));
    const off2 = fa.ctx.on("rc14/lazy/changed", (p) => note(`A2:${p}`));
    expect(a.opens).toBe(1);
    expect(b.opens).toBe(0);
    a.fire("x");
    b.fire("y");
    expect(log).toEqual(["A1:x", "A2:x"]);

    off1();
    off1();
    expect(a.closes).toBe(0);
    off2();
    expect(a.closes).toBe(1);

    fb.ctx.once("rc14/lazy/changed", (p) => note(`B-once:${p}`));
    expect(b.opens).toBe(1);
    b.fire("once");
    expect(log).toContain("B-once:once");
    expect(b.closes).toBe(1);

    const child = use(fb.ctx, {
      name: "child-sub",
      inject: ["rc14Project"],
      apply(ctx: Context) {
        ctx.on("rc14/lazy/changed", (p) => note(`B-child:${p}`));
      },
    });
    await child;
    expect(b.opens).toBe(2);
    await child.dispose();
    expect(b.closes).toBe(2);

    expect(() => ff.ctx.on("rc14/lazy/changed", () => {})).toThrow("unavailable:F");
    expect(f.listeners).toHaveLength(0);
    expect(f.closes).toBe(0);
  });
});
