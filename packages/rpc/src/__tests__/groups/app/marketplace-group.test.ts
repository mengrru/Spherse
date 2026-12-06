import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RpcErrorCode,
  type MarketplaceProjectEntry,
  type MarketplaceProjectManifestResponse,
  type MarketplacePromptManifestResponse,
} from "@spherse/contracts";
import { RpcAppError } from "../../../host/index.js";
import type { MarketplaceClient, PromptMarketplaceClient } from "../../../marketplace/index.js";
import { marketplaceGroup } from "../../../methods/marketplace-group.js";
import { appHarnessPool } from "./app-test-support.js";

const PROJECT_ENTRY: MarketplaceProjectEntry = {
  name: "personal-space",
  description: "Life workspace",
  version: "1.0.0",
  category: "Life",
  zipUrl: "https://cdn.example.com/spherse/projects/personal-space.zip",
  size: 1024,
  updatedAt: "2026-12-06T00:00:00.000Z",
};

const PROJECT_MANIFEST: MarketplaceProjectManifestResponse = {
  schemaVersion: 1,
  generatedAt: "2026-12-06T00:00:00.000Z",
  projects: [PROJECT_ENTRY],
};

const PROMPT_MANIFEST: MarketplacePromptManifestResponse = {
  schemaVersion: 1,
  generatedAt: "2026-12-06T00:00:00.000Z",
  language: "en-us",
  prompts: [
    { id: "a", title: "A", description: "Desc", category: "Cat", content: "Prompt body" },
  ],
};

describe("rpc-marketplace group", () => {
  const pool = appHarnessPool();
  afterEach(() => pool.disposeAll());

  it("handles marketplace.projects, marketplace.prompts, and marketplace.installProject with optional destDir", async () => {
    const projectMarketplace: MarketplaceClient<MarketplaceProjectManifestResponse, MarketplaceProjectEntry> = {
      getManifest: vi.fn(async () => PROJECT_MANIFEST),
      downloadZipBytes: vi.fn(async () => new Uint8Array([1, 2, 3])),
    };
    const promptMarketplace: PromptMarketplaceClient = {
      getPrompts: vi.fn(async () => PROMPT_MANIFEST),
    };
    const validateInstallProjectParams = vi.fn();
    const installProject = vi.fn(async () => ({
      projectRoot: "/projects/personal-space",
      projectId: "proj-1",
    }));

    const harness = await pool.create({
      groups: [marketplaceGroup],
      config: { projectMarketplace, promptMarketplace, validateInstallProjectParams, installProject },
    });

    expect(await harness.call("marketplace.projects", {})).toMatchObject({ ok: true, data: PROJECT_MANIFEST });
    expect(await harness.call("marketplace.prompts", {})).toMatchObject({ ok: true, data: PROMPT_MANIFEST });
    expect(promptMarketplace.getPrompts).toHaveBeenCalledWith("en-us");

    expect(
      await harness.call("marketplace.installProject", { name: "personal-space", version: "1.0.0" }),
    ).toMatchObject({
      ok: true,
      data: { projectRoot: "/projects/personal-space", projectId: "proj-1" },
    });
    expect(validateInstallProjectParams).toHaveBeenCalledWith({ destDir: undefined });
    expect(installProject).toHaveBeenCalledWith({
      entry: PROJECT_ENTRY,
      zipBytes: new Uint8Array([1, 2, 3]),
      destDir: undefined,
    });
  });

  it("runs validateInstallProjectParams before downloading zip bytes", async () => {
    const downloadZipBytes = vi.fn(async () => new Uint8Array([1]));
    const installProject = vi.fn();
    const harness = await pool.create({
      groups: [marketplaceGroup],
      config: {
        projectMarketplace: {
          getManifest: async () => PROJECT_MANIFEST,
          downloadZipBytes,
        },
        promptMarketplace: { getPrompts: async () => PROMPT_MANIFEST },
        validateInstallProjectParams: () => {
          throw new RpcAppError(RpcErrorCode.InvalidParams, "destDir must be an absolute path");
        },
        installProject,
      },
    });

    const frame = await harness.call("marketplace.installProject", {
      name: "personal-space",
      version: "1.0.0",
    });

    expect(frame).toMatchObject({
      ok: false,
      error: { code: RpcErrorCode.InvalidParams, message: "destDir must be an absolute path" },
    });
    expect(downloadZipBytes).not.toHaveBeenCalled();
    expect(installProject).not.toHaveBeenCalled();
  });

  it("maps unknown project to 100 and version mismatch to 102", async () => {
    const downloadZipBytes = vi.fn(async () => new Uint8Array([1]));
    const harness = await pool.create({
      groups: [marketplaceGroup],
      config: {
        projectMarketplace: { getManifest: async () => PROJECT_MANIFEST, downloadZipBytes },
        promptMarketplace: { getPrompts: async () => PROMPT_MANIFEST },
        installProject: vi.fn(),
      },
    });

    expect(
      await harness.call("marketplace.installProject", { name: "missing", version: "1.0.0" }),
    ).toMatchObject({ ok: false, error: { code: RpcErrorCode.AppNotFound } });
    expect(
      await harness.call("marketplace.installProject", { name: "personal-space", version: "9.9.9" }),
    ).toMatchObject({ ok: false, error: { code: RpcErrorCode.AppInvalidState } });
    expect(downloadZipBytes).not.toHaveBeenCalled();
  });
});
