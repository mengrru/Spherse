import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { collectReferencedHashes, extractCacheHash, pruneTurboCache } from "./prune-turbo-cache.mjs";

function writeFiles(baseDir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(baseDir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  }
}

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "spherse-prune-turbo-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("prune-turbo-cache", () => {
  it("extracts hashes from turbo cache artifact filenames", () => {
    assert.equal(extractCacheHash("deadbeef1234.tar.zst"), "deadbeef1234");
    assert.equal(extractCacheHash("deadbeef1234-meta.json"), "deadbeef1234");
    assert.equal(extractCacheHash("deadbeef1234-manifest.json"), "deadbeef1234");
    assert.equal(extractCacheHash("abcd0123.tar.gz"), "abcd0123");
    assert.equal(extractCacheHash("readme.txt"), null);
  });

  it("collects referenced task hashes from run summaries and ignores invalid json", () => {
    withTempDir((dir) => {
      writeFiles(dir, {
        ".turbo/runs/run1.json": { tasks: [{ hash: "aaa111" }, { hash: "bbb222" }] },
        ".turbo/runs/broken.json": "{not json",
      });
      const hashes = collectReferencedHashes(join(dir, ".turbo/runs"));
      assert.deepEqual([...hashes].sort(), ["aaa111", "bbb222"]);
    });
  });

  it("prunes only unreferenced cache files while keeping referenced and unknown files", () => {
    withTempDir((dir) => {
      writeFiles(dir, {
        ".turbo/runs/run1.json": { tasks: [{ hash: "aaaa1111" }] },
        ".turbo/cache/aaaa1111.tar.zst": "keep-archive",
        ".turbo/cache/aaaa1111-meta.json": "{}",
        ".turbo/cache/aaaa1111-manifest.json": "{}",
        ".turbo/cache/bbbb2222.tar.zst": "stale-archive",
        ".turbo/cache/bbbb2222-meta.json": "{}",
        ".turbo/cache/bbbb2222-manifest.json": "{}",
        ".turbo/cache/other.txt": "keep-other",
      });

      const result = pruneTurboCache(dir, { env: {} });
      assert.deepEqual(result, { kept: 4, removed: 3, skipped: false });
      assert.equal(existsSync(join(dir, ".turbo/cache/aaaa1111.tar.zst")), true);
      assert.equal(existsSync(join(dir, ".turbo/cache/aaaa1111-meta.json")), true);
      assert.equal(existsSync(join(dir, ".turbo/cache/aaaa1111-manifest.json")), true);
      assert.equal(existsSync(join(dir, ".turbo/cache/other.txt")), true);
      assert.equal(existsSync(join(dir, ".turbo/cache/bbbb2222.tar.zst")), false);
      assert.equal(existsSync(join(dir, ".turbo/cache/bbbb2222-meta.json")), false);
      assert.equal(existsSync(join(dir, ".turbo/cache/bbbb2222-manifest.json")), false);
    });
  });

  it("skips pruning safely when no run summaries exist", () => {
    withTempDir((dir) => {
      writeFiles(dir, {
        ".turbo/cache/bbbb2222.tar.zst": "archive",
      });
      const result = pruneTurboCache(dir, { env: {} });
      assert.deepEqual(result, { kept: 0, removed: 0, skipped: true });
      assert.equal(existsSync(join(dir, ".turbo/cache/bbbb2222.tar.zst")), true);
    });
  });

  it("honors TURBO_CACHE_DIR and normalizes hash casing", () => {
    withTempDir((dir) => {
      writeFiles(dir, {
        ".turbo/runs/run1.json": { tasks: [{ hash: "AAAA1111" }] },
        "custom-cache/aaaa1111.tar.zst": "keep",
        "custom-cache/BBBB2222-manifest.json": "{}",
      });
      const result = pruneTurboCache(dir, { env: { TURBO_CACHE_DIR: "custom-cache" } });
      assert.deepEqual(result, { kept: 1, removed: 1, skipped: false });
      assert.equal(existsSync(join(dir, "custom-cache/aaaa1111.tar.zst")), true);
      assert.equal(existsSync(join(dir, "custom-cache/BBBB2222-manifest.json")), false);
    });
  });
});
