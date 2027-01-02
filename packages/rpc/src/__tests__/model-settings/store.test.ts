import { describe, expect, it, vi } from "vitest";
import type { ModelSettings } from "@spherse/core";
import { createModelSettingsStore } from "../../model-settings/index.js";
import { deferred, EMPTY_SETTINGS, flushMicrotasks, writeRequest } from "./fixtures.js";

const EMPTY_SANITIZED = {
  models: {
    text: { defaultModel: "", providers: {} },
    image: { defaultModel: "", providers: {} },
  },
  customProviders: [],
};

const persisted = JSON.parse(
  JSON.stringify({
    text: {
      defaultModel: "anthropic/claude-sonnet-4",
      providers: { anthropic: { apiKey: "sk-real" } },
      sampling: { temperature: 0.5 },
    },
    image: { defaultModel: "", providers: {} },
    customProviders: [],
  }),
);

describe("ModelSettingsStore", () => {
  it("defaults to empty settings when nothing is persisted", () => {
    const store = createModelSettingsStore();
    expect(store.get()).toEqual(EMPTY_SETTINGS);
    expect(store.sanitize()).toEqual(EMPTY_SANITIZED);
    expect(JSON.parse(JSON.stringify(store.sanitize()))).toStrictEqual(EMPTY_SANITIZED);
  });

  it("loads persisted settings from the initial content", () => {
    const store = createModelSettingsStore({ initial: persisted });
    expect(store.get().text.providers.anthropic?.apiKey).toBe("sk-real");
    expect(store.sanitize().models.text.providers).toEqual({ anthropic: { configured: true } });
  });

  it("falls back to defaults on unreadable persisted content", () => {
    expect(createModelSettingsStore({ initial: "{not json" }).get().text.defaultModel).toBe("");
    expect(createModelSettingsStore({ initial: null }).get()).toEqual(EMPTY_SETTINGS);
  });

  it("merges api keys with tri-state semantics", async () => {
    const save = vi.fn((_next: ModelSettings) => {});
    const store = createModelSettingsStore({ save });

    await store.applyUpdate(
      writeRequest({
        text: { defaultModel: "m", providers: { anthropic: { apiKey: "sk-one" }, openai: { apiKey: "sk-two" } } },
      }),
    );
    expect(store.get().text.providers).toEqual({
      anthropic: { apiKey: "sk-one" },
      openai: { apiKey: "sk-two" },
    });

    await store.applyUpdate(
      writeRequest({
        text: {
          defaultModel: "m",
          providers: { anthropic: { apiKey: "sk-new" }, openai: { apiKey: "" }, deepseek: {} },
        },
      }),
    );
    expect(store.get().text.providers).toEqual({
      anthropic: { apiKey: "sk-new" },
    });
    expect(store.sanitize().models.text.providers).toEqual({
      anthropic: { configured: true },
    });
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0].text.providers).toEqual({ anthropic: { apiKey: "sk-new" } });
  });

  it("merges image api keys with the same tri-state semantics", async () => {
    const store = createModelSettingsStore();
    await store.applyUpdate(
      writeRequest({ image: { defaultModel: "openai/gpt-image-2", providers: { openai: { apiKey: "img-key" } } } }),
    );
    await store.applyUpdate(
      writeRequest({ image: { defaultModel: "openai/gpt-image-2", providers: { openai: {}, zhipu: { apiKey: "   " } } } }),
    );
    expect(store.get().image).toEqual({
      defaultModel: "openai/gpt-image-2",
      providers: { openai: { apiKey: "img-key" } },
    });
    expect(store.sanitize().models.image.providers).toEqual({ openai: { configured: true } });
    await store.applyUpdate(writeRequest({ image: { defaultModel: "" } }));
    expect(store.get().image).toEqual({ defaultModel: "", providers: { openai: { apiKey: "img-key" } } });
  });

  it("replaces non-secret fields with incoming values", async () => {
    const store = createModelSettingsStore();

    await store.applyUpdate(writeRequest({ text: { defaultModel: "a", sampling: { temperature: 1 }, thinkingLevel: "high" } }));
    await store.applyUpdate(writeRequest({ text: { defaultModel: "" } }));
    const group = store.get().text;
    expect(group.defaultModel).toBe("");
    expect(group.sampling).toBeUndefined();
    expect(group.thinkingLevel).toBeUndefined();
  });

  it("replaces customProviders when present and keeps them when absent", async () => {
    const store = createModelSettingsStore();
    const def = {
      id: "custom-x",
      name: "X",
      baseUrl: "https://x.example",
      models: ["x/x-mini"],
      keyless: true,
    };
    await store.applyUpdate(writeRequest(undefined, [def]));
    expect(store.get().customProviders).toEqual([def]);
    await store.applyUpdate(writeRequest());
    expect(store.get().customProviders).toEqual([def]);
    await store.applyUpdate(writeRequest(undefined, []));
    expect(store.get().customProviders).toEqual([]);
  });

  it("persists and sanitizes custom provider supportsImageInput and drops non-boolean values on direct writes", async () => {
    const store = createModelSettingsStore({
      initial: {
        customProviders: [
          {
            id: "custom-legacy",
            name: "Legacy",
            baseUrl: "https://legacy.example/v1",
            models: ["m1"],
            keyless: true,
          },
        ],
      },
    });
    expect(store.sanitize().customProviders[0].supportsImageInput).toBeUndefined();

    await store.applyUpdate(
      writeRequest(undefined, [
        {
          id: "custom-legacy",
          name: "Legacy",
          baseUrl: "https://legacy.example/v1",
          models: ["m1"],
          keyless: true,
          supportsImageInput: true,
        },
      ]),
    );
    expect(store.get().customProviders[0].supportsImageInput).toBe(true);
    expect(store.sanitize().customProviders[0].supportsImageInput).toBe(true);

    const dirtyDef = {
      id: "custom-legacy",
      name: "Legacy",
      baseUrl: "https://legacy.example/v1",
      models: ["m1"],
      keyless: true,
      supportsImageInput: "yes" as unknown as boolean,
    };
    await store.applyUpdate(writeRequest(undefined, [dirtyDef]));
    expect(Object.hasOwn(store.get().customProviders[0], "supportsImageInput")).toBe(false);
  });

  it("works as a pure in-memory store when save is omitted", async () => {
    const store = createModelSettingsStore();
    const next = await store.applyUpdate(writeRequest({ text: { defaultModel: "m" } }));
    expect(store.get().text.defaultModel).toBe("m");
    expect(next).toBe(store.get());
  });

  it("updates memory only after the write succeeds", async () => {
    const gate = deferred();
    const save = vi.fn(() => gate.promise);
    const store = createModelSettingsStore({ save });

    let settled = false;
    const pending = store.applyUpdate(writeRequest({ text: { defaultModel: "m" } })).then((next) => {
      settled = true;
      return next;
    });
    await flushMicrotasks();
    expect(save).toHaveBeenCalledTimes(1);
    expect(store.get()).toEqual(EMPTY_SETTINGS);
    expect(settled).toBe(false);

    gate.resolve();
    const next = await pending;
    expect(store.get().text.defaultModel).toBe("m");
    expect(next).toBe(store.get());
  });

  it("keeps previous settings in memory when the write throws", async () => {
    let failing = false;
    const save = vi.fn((_next: ModelSettings) => {
      if (failing) throw new Error("disk full");
    });
    const store = createModelSettingsStore({ save });
    await store.applyUpdate(writeRequest({ text: { defaultModel: "first" } }));

    failing = true;
    await expect(store.applyUpdate(writeRequest({ text: { defaultModel: "second" } }))).rejects.toThrow("disk full");
    expect(store.get().text.defaultModel).toBe("first");
  });

  it("keeps previous settings in memory when the write rejects", async () => {
    const save = vi.fn(async () => {
      throw new Error("disk full");
    });
    const store = createModelSettingsStore({ initial: persisted, save });

    await expect(store.applyUpdate(writeRequest({ text: { defaultModel: "second" } }))).rejects.toThrow("disk full");
    expect(store.get().text.defaultModel).toBe("anthropic/claude-sonnet-4");
    expect(store.get().text.providers.anthropic?.apiKey).toBe("sk-real");
  });

  it("runs concurrent updates one after another without losing updates", async () => {
    const gates: Array<() => void> = [];
    const events: string[] = [];
    const save = vi.fn((next: ModelSettings) => {
      const label = next.text.defaultModel;
      events.push(`save ${label}:start`);
      return new Promise<void>((resolve) => {
        gates.push(() => {
          events.push(`save ${label}:end`);
          resolve();
        });
      });
    });
    const store = createModelSettingsStore({
      initial: { text: { defaultModel: "base", providers: { anthropic: { apiKey: "sk-base" } } } },
      save,
    });

    const first = store.applyUpdate(
      writeRequest({ text: { defaultModel: "first", providers: { openai: { apiKey: "sk-first" } } } }),
    );
    const second = store.applyUpdate(
      writeRequest({ text: { defaultModel: "second", providers: { deepseek: { apiKey: "sk-second" } } } }),
    );
    await flushMicrotasks();
    expect(save).toHaveBeenCalledTimes(1);
    expect(store.get().text.defaultModel).toBe("base");

    gates[0]();
    await first;
    await flushMicrotasks();
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0].text).toEqual({
      defaultModel: "second",
      providers: {
        anthropic: { apiKey: "sk-base" },
        openai: { apiKey: "sk-first" },
        deepseek: { apiKey: "sk-second" },
      },
    });
    expect(store.get().text.defaultModel).toBe("first");

    gates[1]();
    const result = await second;
    expect(result).toBe(store.get());
    expect(store.get().text).toMatchObject({
      defaultModel: "second",
      providers: {
        anthropic: { apiKey: "sk-base" },
        openai: { apiKey: "sk-first" },
        deepseek: { apiKey: "sk-second" },
      },
    });
    expect(events).toEqual([
      "save first:start",
      "save first:end",
      "save second:start",
      "save second:end",
    ]);
  });

  it("keeps serving updates after a failed write", async () => {
    let failing = true;
    const save = vi.fn((_next: ModelSettings) => {
      if (failing) throw new Error("disk full");
    });
    const store = createModelSettingsStore({ save });

    await expect(
      store.applyUpdate(writeRequest({ text: { defaultModel: "first", providers: { anthropic: { apiKey: "sk-first" } } } })),
    ).rejects.toThrow("disk full");

    failing = false;
    const next = await store.applyUpdate(
      writeRequest({ text: { defaultModel: "second", providers: { openai: { apiKey: "sk-second" } } } }),
    );
    expect(next.text.defaultModel).toBe("second");
    expect(store.get().text).toMatchObject({
      defaultModel: "second",
      providers: { openai: { apiKey: "sk-second" } },
    });
  });

  it("does not let a failed write queued between two updates poison the queue", async () => {
    const save = vi.fn(async (next: ModelSettings) => {
      if (next.text.defaultModel === "bad") throw new Error("disk full");
    });
    const store = createModelSettingsStore({ save });

    const a = store.applyUpdate(writeRequest({ text: { defaultModel: "a", providers: { anthropic: { apiKey: "sk-a" } } } }));
    const b = store.applyUpdate(writeRequest({ text: { defaultModel: "bad", providers: { openai: { apiKey: "sk-b" } } } }));
    const c = store.applyUpdate(writeRequest({ text: { defaultModel: "c", providers: { deepseek: { apiKey: "sk-c" } } } }));
    const settled = Promise.allSettled([a, b, c]);

    await expect(a).resolves.toMatchObject({ text: { defaultModel: "a" } });
    await expect(b).rejects.toThrow("disk full");
    await expect(c).resolves.toMatchObject({ text: { defaultModel: "c" } });
    await settled;

    expect(save).toHaveBeenCalledTimes(3);
    expect(store.get().text).toMatchObject({
      defaultModel: "c",
      providers: { anthropic: { apiKey: "sk-a" }, deepseek: { apiKey: "sk-c" } },
    });
  });
});
