import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { FEATURE_RULES, type FeatureName } from "./feature-registry";

const appSrc = join(dirname(fileURLToPath(import.meta.url)), "..");

const SURFACE_ACCESS_ALLOWLIST = new Set([
  "lib/host-bridge.ts",
  "lib/feature-registry.ts",
  "lib/use-feature.ts",
  "ui-sdk/use-spherse-message-listener.ts",
  "ui-sdk/use-dispatch-action.ts",
  "ui-sdk/host-snapshot.ts",
  "features/browser/open-external-url.ts",
]);

const REGISTRY_INTERNALS = new Set([
  "lib/feature-registry.ts",
  "lib/use-feature.ts",
]);

function collectProductionFiles(dir: string): Array<{ rel: string; source: string }> {
  const result: Array<{ rel: string; source: string }> = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const rel = relative(appSrc, full).replace(/\\/g, "/");
    if (statSync(full).isDirectory()) {
      if (rel === "test" || rel.startsWith("test/")) continue;
      result.push(...collectProductionFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry) && !entry.includes(".test.")) {
      result.push({ rel, source: readFileSync(full, "utf-8") });
    }
  }
  return result;
}

describe("feature gate architecture invariants", () => {
  const productionFiles = collectProductionFiles(appSrc);

  it("consumes every declared FeatureName at least once in production code", () => {
    const consumerSource = productionFiles
      .filter((file) => !REGISTRY_INTERNALS.has(file.rel))
      .map((file) => file.source)
      .join("\n");

    const allFeatures = Object.keys(FEATURE_RULES) as FeatureName[];
    for (const feature of allFeatures) {
      const pattern = new RegExp(
        `(?:useFeature|isFeatureEnabled)\\(\\s*["']${feature}["']|feature=["']${feature}["']`,
      );
      expect(consumerSource, `unused feature flag "${feature}"`).toMatch(pattern);
    }
  });

  it("forbids direct bridge.surface access or destructuring outside gate infrastructure", () => {
    const dotSurface = /(?:\b\w+|\))\??\.surface\b|\[["']surface["']\]/;
    const destructureSurface = /\{\s*[^}]*\bsurface\b[^}]*\}\s*=/;

    const violations: string[] = [];
    for (const file of productionFiles) {
      if (SURFACE_ACCESS_ALLOWLIST.has(file.rel)) continue;
      if (dotSurface.test(file.source) || destructureSurface.test(file.source)) {
        violations.push(file.rel);
      }
    }

    expect(violations).toEqual([]);
  });
});
