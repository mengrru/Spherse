import { afterEach, describe, expect, it, vi } from "vitest";
import type { MarketplaceManifestResponse } from "@spherse/contracts";
import { RpcAppError } from "../../../host/index.js";
import { skillsMarketplaceGroup } from "../../../methods/skills-marketplace-group.js";
import { appHarnessPool } from "./app-test-support.js";

const SKILL = {
  name: "pdf-tools",
  description: "PDF helpers",
  version: "1.0.0",
  zipUrl: "https://example.com/pdf-tools.zip",
  size: 2048,
  updatedAt: "2026-12-01T00:00:00.000Z",
};

const MANIFEST: MarketplaceManifestResponse = {
  schemaVersion: 1,
  generatedAt: "2026-12-04T00:00:00.000Z",
  skills: [SKILL],
};

describe("rpc-skills-marketplace group", () => {
  const pool = appHarnessPool();
  afterEach(() => pool.disposeAll());

  const mount = (listMarketplace: () => Promise<MarketplaceManifestResponse>) =>
    pool.create({ groups: [skillsMarketplaceGroup], config: { listMarketplace } });

  it("is a required group without inject, configured with listMarketplace", () => {
    expect(skillsMarketplaceGroup.name).toBe("rpc-skills-marketplace");
    expect(skillsMarketplaceGroup.inject).toBeUndefined();
    expect(skillsMarketplaceGroup.optional).toBe(false);
    expect([...skillsMarketplaceGroup.methodSchemas.keys()]).toEqual(["skills.listMarketplace"]);
  });

  it("skills.listMarketplace returns the manifest of the configured source as-is", async () => {
    const listMarketplace = vi.fn(async () => MANIFEST);
    const harness = await mount(listMarketplace);

    expect(await harness.call("skills.listMarketplace", { projectId: "p1" })).toEqual({
      type: "result",
      id: 1,
      ok: true,
      data: MANIFEST,
    });
    expect(listMarketplace.mock.calls).toEqual([[]]);
  });

  it("asks the source on every call instead of caching", async () => {
    let manifest = MANIFEST;
    const listMarketplace = vi.fn(async () => manifest);
    const harness = await mount(listMarketplace);

    await harness.call("skills.listMarketplace", { projectId: "p1" });
    manifest = { ...MANIFEST, skills: [SKILL, { ...SKILL, name: "csv-tools" }] };

    expect(await harness.call("skills.listMarketplace", { projectId: "p1" })).toMatchObject({ ok: true, data: manifest });
    expect(listMarketplace).toHaveBeenCalledTimes(2);
  });

  it("keeps the code and message of an error thrown by the source", async () => {
    const harness = await mount(async () => {
      throw new RpcAppError(502, "Marketplace manifest fetch failed: boom");
    });

    expect(await harness.call("skills.listMarketplace", { projectId: "p1" })).toEqual({
      type: "result",
      id: 1,
      ok: false,
      error: { code: 502, message: "Marketplace manifest fetch failed: boom" },
    });
  });

  it("maps a plain failure of the source to -32603", async () => {
    const harness = await mount(async () => {
      throw new Error("offline");
    });

    expect(await harness.call("skills.listMarketplace", { projectId: "p1" })).toEqual({
      type: "result",
      id: 1,
      ok: false,
      error: { code: -32603, message: "offline" },
    });
  });

  it("rejects a manifest that violates the contract", async () => {
    const harness = await mount(async () => ({ schemaVersion: 1 }) as unknown as MarketplaceManifestResponse);

    const frame = await harness.call("skills.listMarketplace", { projectId: "p1" });

    expect(frame).toMatchObject({ ok: false, error: { code: -32603 } });
    expect(frame.error?.message).toMatch(/Invalid payload/);
  });

  it.each([undefined, {}, { projectId: 7 }])("rejects invalid params %j before asking the source", async (params) => {
    const listMarketplace = vi.fn(async () => MANIFEST);
    const harness = await mount(listMarketplace);

    expect(await harness.call("skills.listMarketplace", params)).toEqual({
      type: "result",
      id: 1,
      ok: false,
      error: { code: -32602, message: "Invalid params for skills.listMarketplace" },
    });
    expect(listMarketplace).not.toHaveBeenCalled();
  });

  it("routes skills.listMarketplace at the app tier even though it carries a projectId", async () => {
    const harness = await mount(async () => MANIFEST);

    await harness.call("skills.listMarketplace", { projectId: "p1" });
    await harness.call("skills.listMarketplace", { projectId: "nope" });

    expect(harness.resolved).toEqual([]);
  });
});
