import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkRepoHygiene } from "./check-repo-hygiene.mjs";

function git(cwd, args, env) {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: env ? { ...process.env, ...env } : process.env,
  });
  assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
  return res.stdout;
}

function makeTempRepo() {
  const dir = mkdtempSync(join(tmpdir(), "spherse-hygiene-"));
  git(dir, ["init"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  return dir;
}

test("passes on clean repo and respects negated .gitignore entries", () => {
  const dir = makeTempRepo();
  try {
    writeFileSync(join(dir, ".gitignore"), ".vitest-attachments/\n.env\n.env.*\n!.env.example\n");
    writeFileSync(join(dir, ".env.example"), "FOO=bar\n");
    writeFileSync(join(dir, "index.ts"), "export const x = 1;\n");
    git(dir, ["add", "."]);
    git(dir, ["commit", "-m", "init"]);

    const res = checkRepoHygiene(dir);
    assert.equal(res.ok, true);
    assert.equal(res.skipped, false);
    assert.deepEqual(res.trackedIgnored, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fails when a .gitignore-matched file is force-tracked (root and nested .gitignore)", () => {
  const dir = makeTempRepo();
  try {
    writeFileSync(join(dir, ".gitignore"), ".vitest-attachments/\n");
    mkdirSync(join(dir, "packages/browser/.vitest-attachments"), { recursive: true });
    writeFileSync(join(dir, "packages/browser/.vitest-attachments/snap.png"), "png");
    mkdirSync(join(dir, "packages/sub"), { recursive: true });
    writeFileSync(join(dir, "packages/sub/.gitignore"), "generated.tmp\n");
    writeFileSync(join(dir, "packages/sub/generated.tmp"), "tmp");

    git(dir, ["add", ".gitignore", "packages/sub/.gitignore"]);
    git(dir, ["add", "-f", "packages/browser/.vitest-attachments/snap.png", "packages/sub/generated.tmp"]);

    const res = checkRepoHygiene(dir);
    assert.equal(res.ok, false);
    assert.deepEqual(res.trackedIgnored, [
      "packages/browser/.vitest-attachments/snap.png",
      "packages/sub/generated.tmp",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ignores .git/info/exclude and global core.excludesFile", () => {
  const dir = makeTempRepo();
  const globalIgnore = join(dir, "..", `global-ignore-${Date.now()}`);
  try {
    writeFileSync(join(dir, ".gitignore"), "dist/\n");
    writeFileSync(join(dir, "tracked.txt"), "hello\n");
    git(dir, ["add", ".gitignore", "tracked.txt"]);
    writeFileSync(join(dir, ".git", "info", "exclude"), "tracked.txt\n");
    writeFileSync(globalIgnore, "tracked.txt\n");
    git(dir, ["config", "core.excludesFile", globalIgnore]);

    const res = checkRepoHygiene(dir);
    assert.equal(res.ok, true);
    assert.deepEqual(res.trackedIgnored, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(globalIgnore, { force: true });
  }
});

test("works inside a git worktree where .git is a file", () => {
  const dir = makeTempRepo();
  const wtDir = `${dir}-wt`;
  try {
    writeFileSync(join(dir, ".gitignore"), ".vitest-attachments/\n");
    git(dir, ["add", ".gitignore"]);
    git(dir, ["commit", "-m", "init"]);
    git(dir, ["worktree", "add", "-b", "wt-branch", wtDir]);

    mkdirSync(join(wtDir, ".vitest-attachments"), { recursive: true });
    writeFileSync(join(wtDir, ".vitest-attachments/a.png"), "png");
    git(wtDir, ["add", "-f", ".vitest-attachments/a.png"]);

    const res = checkRepoHygiene(wtDir);
    assert.equal(res.ok, false);
    assert.equal(res.skipped, false);
    assert.deepEqual(res.trackedIgnored, [".vitest-attachments/a.png"]);
  } finally {
    rmSync(wtDir, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("skips cleanly when directory is not a git repository", () => {
  const dir = mkdtempSync(join(tmpdir(), "spherse-non-git-"));
  try {
    const res = checkRepoHygiene(dir);
    assert.equal(res.ok, true);
    assert.equal(res.skipped, true);
    assert.deepEqual(res.trackedIgnored, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fails loudly when git exits non-zero (e.g. broken .git file)", () => {
  const dir = mkdtempSync(join(tmpdir(), "spherse-broken-git-"));
  try {
    writeFileSync(join(dir, ".git"), "gitdir: /nonexistent/path\n");
    const res = checkRepoHygiene(dir);
    assert.equal(res.ok, false);
    assert.equal(res.skipped, false);
    assert.match(res.error ?? "", /git ls-files exited with status/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("handles spaces and non-ASCII characters in tracked ignored paths via -z", () => {
  const dir = makeTempRepo();
  try {
    writeFileSync(join(dir, ".gitignore"), "artifacts/\n");
    mkdirSync(join(dir, "artifacts"), { recursive: true });
    const weirdFile = "artifacts/截图 with spaces.png";
    writeFileSync(join(dir, weirdFile), "png");
    git(dir, ["add", ".gitignore"]);
    git(dir, ["add", "-f", weirdFile]);

    const res = checkRepoHygiene(dir);
    assert.equal(res.ok, false);
    assert.deepEqual(res.trackedIgnored, [weirdFile]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
