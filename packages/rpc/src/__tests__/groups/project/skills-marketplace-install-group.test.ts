import fs from "node:fs";
import path from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RpcErrorCode, type MarketplaceManifestResponse, type MarketplaceSkillEntry } from "@spherse/contracts";
import type { MarketplaceClient } from "../../../marketplace/index.js";
import { skillsGroup } from "../../../methods/skills-group.js";
import { skillsMarketplaceInstallGroup } from "../../../methods/skills-marketplace-install-group.js";
import { dataOf, projectPool } from "./support.js";

const SKILL_ENTRY: MarketplaceSkillEntry = {
  name: "market-demo",
  description: "Demo market skill",
  version: "1.2.0",
  zipUrl: "https://cdn.example.com/spherse/skills/market-demo-1.2.0.zip",
  size: 256,
  updatedAt: "2026-12-06T00:00:00.000Z",
};

const MANIFEST: MarketplaceManifestResponse = {
  schemaVersion: 1,
  generatedAt: "2026-12-06T00:00:00.000Z",
  skills: [SKILL_ENTRY],
};

function skillZipBytes(version: string, extraBody = "Do the thing."): Uint8Array {
  return zipSync({
    "market-demo/": new Uint8Array(0),
    "market-demo/SKILL.md": strToU8(
      `---\nname: market-demo\ndescription: Demo market skill\nversion: ${version}\n---\n\n${extraBody}\n`,
    ),
    "market-demo/references/guide.md": strToU8(`guide ${version}`),
  });
}

describe("rpc-skills-marketplace-install on a real core project", () => {
  const pool = projectPool();
  afterEach(() => pool.closeAll());

  it("installs and overwrites a skill zip into a real core project via project.skill.installSkillBytes", async () => {
    let zipPayload = skillZipBytes("1.2.0", "V1 body");
    const skillsMarketplace: MarketplaceClient<MarketplaceManifestResponse, MarketplaceSkillEntry> = {
      getManifest: vi.fn(async () => MANIFEST),
      downloadZipBytes: vi.fn(async () => zipPayload),
    };

    const project = await pool.open({
      groups: [skillsGroup, skillsMarketplaceInstallGroup],
      config: { skillsMarketplace },
    });

    const installed = dataOf<{ name: string; version?: string; files: string[] }>(
      await project.call("skills.installMarketplace", { name: "market-demo", version: "1.2.0" }),
    );
    expect(installed).toMatchObject({
      name: "market-demo",
      version: "1.2.0",
      files: ["references/guide.md"],
    });
    expect(fs.readFileSync(path.join(project.root, ".spherse/skills/market-demo/SKILL.md"), "utf-8")).toContain(
      "V1 body",
    );

    zipPayload = skillZipBytes("1.2.0", "V2 body");
    const overwritten = dataOf<{ instructions: string }>(
      await project.call("skills.installMarketplace", { name: "market-demo", version: "1.2.0" }),
    );
    expect(overwritten.instructions).toBe("V2 body");
  });

  it("rejects unknown skill (100) and stale version (102) before downloading", async () => {
    const downloadZipBytes = vi.fn(async () => skillZipBytes("1.2.0"));
    const project = await pool.open({
      groups: [skillsMarketplaceInstallGroup],
      config: {
        skillsMarketplace: { getManifest: async () => MANIFEST, downloadZipBytes },
      },
    });

    expect(
      await project.call("skills.installMarketplace", { name: "nope", version: "1.2.0" }),
    ).toMatchObject({ ok: false, error: { code: RpcErrorCode.AppNotFound } });
    expect(
      await project.call("skills.installMarketplace", { name: "market-demo", version: "0.0.1" }),
    ).toMatchObject({ ok: false, error: { code: RpcErrorCode.AppInvalidState } });
    expect(downloadZipBytes).not.toHaveBeenCalled();
  });
});
