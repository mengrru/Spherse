import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIBER_STATE_CODE, fiberStateName, type Component, type Context, type Fiber } from "../../cordis.js";
import { createAgentHost, type AgentHost } from "../../host/create-agent-host.js";
import { openProject, type OpenProjectHandle } from "../../host/open-project.js";
import { memoryPlugin } from "../../plugins/memory/index.js";
import { cleanupDir, createTempProject, makeStorage, writeFile } from "../helpers.js";
import { rawService } from "../host/sessions-helpers.js";
import { memoryService } from "../plugins/memory/memory-helpers.js";

interface Registry {
  readonly methods: Map<string, string>;
}

interface RegistryConfig {
  registry: Registry;
}

const PROFILE = "---\nname: Late Agent\n---\n\nBody.";

const stateOf = (fiber: Fiber): string => fiberStateName(fiber.state);
const registry = (): Registry => ({ methods: new Map() });
const entriesOf = (reg: Registry): Array<[string, string]> => [...reg.methods];

function methodGroup(name: string, method: string, inject: readonly string[]): Component.Object<RegistryConfig> {
  return {
    name,
    inject: [...inject],
    apply(ctx: Context, config: RegistryConfig) {
      config.registry.methods.set(method, name);
      ctx.effect(() => () => {
        config.registry.methods.delete(method);
      });
    },
  };
}

function optionalMemoryGroup(reg: Registry, seen: unknown[], order: string[]): Component.Object<RegistryConfig> {
  return {
    name: "rpc-memory",
    inject: ["memory"],
    apply(ctx: Context, config: RegistryConfig) {
      seen.push(ctx.memory);
      config.registry.methods.set("agents.getMemoryConfig", "rpc-memory");
      ctx.effect(() => () => {
        order.push("rpc-memory unloaded");
        config.registry.methods.delete("agents.getMemoryConfig");
      });
    },
  };
}

describe("cordis 事后挂载与可选组（调研篇 N1–N10，按 NC4 最终形态：直接挂在 handle.ctx 上）", () => {
  let host: AgentHost;
  let projectSeq: number;
  const roots: string[] = [];
  const handles: OpenProjectHandle[] = [];

  beforeEach(async () => {
    host = await createAgentHost();
    projectSeq = 0;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const handle of handles.splice(0)) {
      if (handle.fiber.state !== FIBER_STATE_CODE.DISPOSED) await handle.fiber.dispose();
    }
    await host.dispose();
    for (const root of roots.splice(0)) await cleanupDir(root);
  });

  async function openBare(): Promise<{ id: string; handle: OpenProjectHandle }> {
    const root = await createTempProject();
    const id = `late-${projectSeq++}`;
    await writeFile(root, ".spherse/project.yaml", `id: ${id}\nname: ${id}\ncreated: 1\n`);
    const handle = await openProject(host.ctx, { projectRoot: root, storage: makeStorage(root), plugins: [] });
    roots.push(root);
    handles.push(handle);
    return { id, handle };
  }

  it("N1：项目打开之后直接在 handle.ctx 上挂载的组件进入 ACTIVE，并经配置完成登记", async () => {
    const { handle } = await openBare();
    const reg = registry();

    const fiber = handle.ctx.use(methodGroup("rpc-sessions", "sessions.list", ["project", "sessions"]), { registry: reg });
    await fiber;

    expect(stateOf(fiber)).toBe("ACTIVE");
    expect(fiber.parent.fiber).toBe(handle.ctx.fiber);
    expect(entriesOf(reg)).toEqual([["sessions.list", "rpc-sessions"]]);
  });

  it("N3 / N4 / N10：可选组随能力服务的出现、卸载与再出现而激活、卸载、恢复，登记项随之增删，卸载先于服务清理", async () => {
    const { handle } = await openBare();
    const reg = registry();
    const order: string[] = [];
    const seen: unknown[] = [];
    const ctx = handle.ctx;

    const group = ctx.use(optionalMemoryGroup(reg, seen, order), { registry: reg });
    await group;

    expect(stateOf(group)).toBe("PENDING");
    expect(seen).toEqual([]);
    expect(reg.methods.size).toBe(0);

    const plugin = ctx.use(memoryPlugin);
    await plugin;
    await group;

    expect(stateOf(group)).toBe("ACTIVE");
    expect(seen).toHaveLength(1);
    expect(entriesOf(reg)).toEqual([["agents.getMemoryConfig", "rpc-memory"]]);

    const created = await handle.agents.create("mem-agent", PROFILE);
    const store = await memoryService(handle).store(created.id);
    const realClose = store.close.bind(store);
    vi.spyOn(store, "close").mockImplementation(async () => {
      order.push("memory store closed");
      await realClose();
    });

    await plugin.dispose();

    expect(order).toEqual(["rpc-memory unloaded", "memory store closed"]);
    expect(stateOf(group)).toBe("PENDING");
    expect(reg.methods.size).toBe(0);

    const again = ctx.use(memoryPlugin);
    await again;
    await group;

    expect(stateOf(group)).toBe("ACTIVE");
    expect(seen).toHaveLength(2);
    expect(rawService(seen[1] as object)).not.toBe(rawService(seen[0] as object));
    expect(rawService(seen[1] as object)).toBe(rawService(ctx.get("memory") as object));
    expect(entriesOf(reg)).toEqual([["agents.getMemoryConfig", "rpc-memory"]]);
  });

  it("N5：依赖已满足的异步 apply 会被 await 等到完成", async () => {
    const { handle } = await openBare();
    const reg = registry();
    let finished = false;
    const slow: Component.Object<RegistryConfig> = {
      name: "rpc-slow",
      inject: ["project"],
      async apply(_ctx: Context, config: RegistryConfig) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        config.registry.methods.set("slow.ready", "rpc-slow");
        finished = true;
      },
    };

    const fiber = handle.ctx.use(slow, { registry: reg });
    const awaiting = fiber.then(() => "awaited");
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(finished).toBe(false);
    expect(await awaiting).toBe("awaited");

    expect(finished).toBe(true);
    expect(stateOf(fiber)).toBe("ACTIVE");
    expect(entriesOf(reg)).toEqual([["slow.ready", "rpc-slow"]]);
  });

  it("N6：apply 抛错时 await 以原始错误 reject，fiber 为 FAILED，项目 fiber 不受影响", async () => {
    const { handle } = await openBare();
    const failure = new Error("Duplicate rpc method: demo.dup");

    const fiber = handle.ctx.use({
      name: "rpc-dup",
      inject: ["project"],
      apply() {
        throw failure;
      },
    });

    await expect(fiber).rejects.toBe(failure);
    expect(stateOf(fiber)).toBe("FAILED");
    expect(handle.fiber.state).toBe(FIBER_STATE_CODE.ACTIVE);
  });

  it("N8：挂在项目 ctx 上的监听器只收到本项目的事件，收不到其他项目的", async () => {
    const first = await openBare();
    const second = await openBare();
    const seen: string[] = [];
    const listeners: Component = {
      name: "bus-agent",
      inject: ["project"],
      apply(ctx: Context) {
        ctx.on("agent/created", (profile) => seen.push(`${ctx.project.projectId}:${profile.name}`));
      },
    };
    await first.handle.ctx.use(listeners);
    await second.handle.ctx.use(listeners);

    await second.handle.agents.create("b-agent", PROFILE.replace("Late Agent", "B Agent"));
    await first.handle.agents.create("a-agent", PROFILE.replace("Late Agent", "A Agent"));

    expect(seen).toEqual([`${second.id}:B Agent`, `${first.id}:A Agent`]);
  });

  it("N9：项目 fiber dispose 后，事后挂载的组件全部销毁、登记项清空，另一个项目不受影响", async () => {
    const first = await openBare();
    const second = await openBare();
    const regA = registry();
    const regB = registry();
    const order: string[] = [];
    const seen: unknown[] = [];
    const base = first.handle.ctx.use(methodGroup("rpc-sessions", "sessions.list", ["project", "sessions"]), {
      registry: regA,
    });
    const late = first.handle.ctx.use(methodGroup("rpc-triggers", "triggers.list", ["project"]), { registry: regA });
    const other = second.handle.ctx.use(methodGroup("rpc-sessions", "sessions.list", ["project", "sessions"]), {
      registry: regB,
    });
    const plugin = first.handle.ctx.use(memoryPlugin);
    await Promise.all([base, late, other, plugin]);
    const optional = first.handle.ctx.use(optionalMemoryGroup(regA, seen, order), { registry: regA });
    await optional;
    expect([base, late, other, plugin, optional].map(stateOf)).toEqual([
      "ACTIVE",
      "ACTIVE",
      "ACTIVE",
      "ACTIVE",
      "ACTIVE",
    ]);
    expect(regA.methods.size).toBe(3);

    await first.handle.fiber.dispose();

    expect([base, late, plugin, optional].map(stateOf)).toEqual(["DISPOSED", "DISPOSED", "DISPOSED", "DISPOSED"]);
    expect(regA.methods.size).toBe(0);
    expect(order).toEqual(["rpc-memory unloaded"]);
    expect(stateOf(other)).toBe("ACTIVE");
    expect(entriesOf(regB)).toEqual([["sessions.list", "rpc-sessions"]]);
    expect(second.handle.fiber.state).toBe(FIBER_STATE_CODE.ACTIVE);
    expect(await second.handle.agents.create("still-alive", PROFILE)).toMatchObject({ name: "Late Agent" });
  });
});
