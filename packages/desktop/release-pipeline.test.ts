import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { describe, expect, it } from "vitest";

/**
 * Release pipeline 结构测试。
 *
 * 发版流水线（build-and-release.yml）必须在发布完成后联动触发 web 版部署
 * （deploy-pages.yml，GitHub Pages：landing + web）。
 * 这条链路最容易出现的回归是「静默失败」：
 * - 少了 `actions: write` 权限 → gh workflow run 直接 403，发版照常"成功"；
 * - dispatch 目标 deploy-pages.yml 丢了 workflow_dispatch 触发器 → 无法被触发；
 * - 条件写错 → 重发布（workflow_dispatch）意外重刷 Pages，或 tag 发版漏触发。
 * 以上全部用 YAML 结构断言锁死。
 */

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

function loadWorkflow(name: string): Record<string, any> {
  return yaml.load(readFileSync(`${repoRoot}/.github/workflows/${name}`, "utf8")) as Record<
    string,
    any
  >;
}

const release = loadWorkflow("build-and-release.yml");
const pages = loadWorkflow("deploy-pages.yml");
const browserProd = loadWorkflow("deploy-browser-prod.yml");
const browserDev = loadWorkflow("deploy-browser-dev.yml");
const webDev = loadWorkflow("deploy-web-dev.yml");
const prBuild = loadWorkflow("pr-build.yml");
const e2eWorkflow = loadWorkflow("e2e.yml");
const deployWeb = release.jobs["deploy-web"];

describe("build-and-release.yml: verify job 与全局超时", () => {
  const verify = release.jobs["verify"];

  it("verify job 固定 ubuntu-24.04，依次执行 npm ci、Playwright chromium-headless-shell 安装与 npm run verify", () => {
    expect(verify).toBeDefined();
    expect(verify["runs-on"]).toBe("ubuntu-24.04");
    const steps = verify.steps as Array<{ run?: string }>;
    const ciIdx = steps.findIndex((s) => /\bnpm ci\b/.test(String(s.run ?? "")));
    const installIdx = steps.findIndex((s) =>
      String(s.run ?? "").includes("npx playwright install chromium --only-shell"),
    );
    const verifyIdx = steps.findIndex((s) => String(s.run ?? "").includes("npm run verify"));
    expect(ciIdx).toBeGreaterThanOrEqual(0);
    expect(String(steps[ciIdx].run ?? "")).not.toContain("--ignore-scripts");
    expect(installIdx).toBeGreaterThan(ciIdx);
    expect(verifyIdx).toBeGreaterThan(installIdx);
  });

  it("所有 job 均声明正整数 timeout-minutes，防止发版无限挂起", () => {
    const entries = Object.entries(release.jobs as Record<string, { "timeout-minutes"?: unknown }>);
    expect(entries.length).toBeGreaterThan(0);
    for (const [jobName, job] of entries) {
      expect(Number.isInteger(job["timeout-minutes"]), `${jobName} timeout-minutes must be an integer`).toBe(true);
      expect(job["timeout-minutes"] as number, `${jobName} timeout-minutes must be > 0`).toBeGreaterThan(0);
    }
  });
});

describe("build-and-release.yml: deploy-web job", () => {
  it("存在 deploy-web job，且排在 publish-oss 与 publish-changelog 之后", () => {
    expect(deployWeb).toBeDefined();
    expect(deployWeb.needs).toEqual(["publish-oss", "publish-changelog"]);
    // 链路锚点：两个前置 job 必须仍然存在，否则 needs 悬空
    expect(release.jobs["publish-oss"]).toBeDefined();
    expect(release.jobs["publish-changelog"]).toBeDefined();
  });

  it("仅在 tag push 且 publish-oss / publish-changelog 均成功时触发（workflow_dispatch 重发布不重刷 Pages）", () => {
    const condition: string = deployWeb.if;
    expect(condition).toContain("github.event_name == 'push'");
    expect(condition).toContain("needs.publish-oss.result == 'success'");
    expect(condition).toContain("needs.publish-changelog.result == 'success'");
  });

  it("持有 actions: write 权限（GITHUB_TOKEN 级联 workflow_dispatch 的前提）", () => {
    const permissions = deployWeb.permissions;
    expect(permissions?.actions).toBe("write");
    // 只读 job 不需要 contents: write
    expect(permissions?.contents).toBe("read");
  });

  it("用 gh CLI 触发 deploy-pages.yml，ref 指向发版 tag 且 include_web=true", () => {
    const step = deployWeb.steps.find(
      (s: any) =>
        String(s.run ?? "").includes("gh workflow run") &&
        String(s.run ?? "").includes("deploy-pages.yml"),
    );
    expect(step).toBeDefined();

    const run: string = step.run.replace(/\\\n/g, " ").replace(/\n/g, " ");
    expect(run).toContain("deploy-pages.yml");
    expect(run).toContain('--ref "${GITHUB_REF_NAME}"');
    expect(run).toContain("-f include_web=true");

    expect(step.env?.GH_TOKEN).toBe("${{ secrets.GITHUB_TOKEN }}");
  });

  it("用 gh CLI 触发 deploy-browser-prod.yml，ref 指向发版 tag", () => {
    const step = deployWeb.steps.find(
      (s: any) =>
        String(s.run ?? "").includes("gh workflow run") &&
        String(s.run ?? "").includes("deploy-browser-prod.yml"),
    );
    expect(step).toBeDefined();
    const run: string = step.run.replace(/\\\n/g, " ").replace(/\n/g, " ");
    expect(run).toContain('--ref "${GITHUB_REF_NAME}"');
    expect(step.env?.GH_TOKEN).toBe("${{ secrets.GITHUB_TOKEN }}");
  });
});

describe("build-and-release.yml: publish-changelog job", () => {
  const publishChangelog = release.jobs["publish-changelog"];

  it("串行在 publish-oss 之后执行，避免 changelog 先于 latest.json 更新（版本不一致窗口）", () => {
    expect(publishChangelog.needs).toBe("publish-oss");
    const condition: string = publishChangelog.if;
    expect(condition).toContain("always()");
    expect(condition).toContain("needs.publish-oss.result == 'success'");
  });

  it("用 scripts/build-changelog.mjs 生成 changelog 并上传到 spherse/changelog.json", () => {
    const generate = publishChangelog.steps.find(
      (s: any) => String(s.run ?? "").includes("scripts/build-changelog.mjs"),
    );
    expect(generate).toBeDefined();
    expect(generate.env?.GH_TOKEN).toBe("${{ secrets.GITHUB_TOKEN }}");

    const upload = publishChangelog.steps.find(
      (s: any) =>
        String(s.uses ?? "").startsWith("peaceiris") === false &&
        String(s.run ?? "").includes("ossutil cp") &&
        String(s.run ?? "").includes("spherse/changelog.json"),
    );
    expect(upload).toBeDefined();
    expect(upload.env?.OSS_BUCKET).toBe("${{ secrets.OSS_BUCKET }}");
  });
});

describe("build-and-release.yml: publish-oss job 的 linux 资产（可选键语义）", () => {
  const publishOss = release.jobs["publish-oss"];
  const discover = publishOss.steps.find((s: any) => s.name === "Discover asset filenames");
  const generate = publishOss.steps.find((s: any) => s.name === "Generate and upload latest.json");

  it("AppImage 发现容错缺失（2>/dev/null || true），不得设为硬性必需", () => {
    // workflow_dispatch 重发 pre-Linux 时代的旧 tag 时 release 里没有 AppImage，
    // 硬失败会让重发布流程挂掉（与 win_arm64_exe 同语义，缺失时省略 linux 键）
    expect(discover).toBeDefined();
    expect(String(discover.run)).toMatch(/linux_appimage=.*2>\/dev\/null \|\| true/s);
    expect(String(discover.run)).not.toContain("Required Linux AppImage");
  });

  it("latest.json 的 linux.x64 按存在与否增量合并（可选键）", () => {
    expect(generate).toBeDefined();
    const run: string = generate.run;
    expect(run).toContain("LINUX_APPIMAGE_NAME");
    expect(run).toContain("'.linux = {x64:$url}'");
  });
});

describe("build-and-release.yml: publish-oss 的 Windows 更新 feed 上传顺序", () => {
  const publishOss = release.jobs["publish-oss"];
  const steps = publishOss.steps as Array<{ name?: string; run?: string }>;
  const download = steps.find((s) => s.name === "Download release assets");
  const uploadInstallers = steps.find((s) => s.name === "Upload installers to OSS (versioned path)");
  const uploadFeeds = steps.find((s) => s.name === "Upload update feed files to OSS (versioned path)");
  const generate = steps.find((s) => s.name === "Generate and upload latest.json");

  it("下载步骤包含 yml 与 blockmap pattern（可选资产，旧 tag 容错）", () => {
    expect(download).toBeDefined();
    const run: string = download.run;
    expect(run).toContain("'latest.yml'");
    expect(run).toContain("'latest-arm64.yml'");
    expect(run).toContain("'*.exe.blockmap'");
  });

  it("三段上传顺序：安装包+blockmap → latest.yml/latest-arm64.yml → latest.json", () => {
    // yml 与 json 都必须在所有安装包之后上传：latest.json 是版本发现闸门（最后翻转），
    // yml 是 Windows in-app 更新 feed（其指向的 exe 必须已就位）
    expect(uploadInstallers).toBeDefined();
    expect(uploadFeeds).toBeDefined();
    expect(generate).toBeDefined();
    const order = [uploadInstallers, uploadFeeds, generate].map((s) =>
      steps.indexOf(s),
    );
    expect(order[0]).toBeLessThan(order[1]);
    expect(order[1]).toBeLessThan(order[2]);
  });

  it("安装包上传不含 yml（yml 必须走独立后置步骤）", () => {
    const run: string = uploadInstallers.run;
    expect(run).not.toContain("latest.yml");
    expect(run).not.toContain("latest-arm64.yml");
  });

  it("yml 上传到 versioned 路径且 nullglob 容错缺失", () => {
    const run: string = uploadFeeds.run;
    expect(run).toContain("./oss-out/latest.yml");
    expect(run).toContain("./oss-out/latest-arm64.yml");
    expect(run).toContain("nullglob");
    expect(run).toContain("releases/${VER}");
  });
});

describe("deploy-pages.yml: dispatch 目标可达", () => {
  it("声明了 workflow_dispatch 触发器，可被发版流水线触发", () => {
    // js-yaml v4 遵循 YAML 1.2 core schema，`on` 保持字符串 key
    const triggers = pages.on ?? pages["on"] ?? pages.true;
    expect(triggers).toBeDefined();
    expect(triggers.workflow_dispatch).toBeDefined();
  });
});

describe("deploy-pages.yml: web 仅随发版部署", () => {
  const triggers = pages.on ?? pages["on"] ?? pages.true;

  it("main push 路径触发不含 packages/web（web 变更不触发 Pages 部署）", () => {
    const paths: string[] = triggers.push.branches && Array.isArray(triggers.push.paths)
      ? triggers.push.paths
      : [];
    expect(paths).not.toContain("packages/web/**");
  });

  it("include_web input 默认 false（手动 dispatch 默认只部署 landing）", () => {
    const input = triggers.workflow_dispatch?.inputs?.include_web;
    expect(input?.type).toBe("boolean");
    expect(String(input?.default)).toBe("false");
  });

  it("web 构建/版本同步步骤以 include_web 为条件", () => {
    const conditionalSteps = pages.jobs.deploy.steps.filter((s: any) =>
      s.if?.includes("inputs.include_web"),
    );
    expect(conditionalSteps.length).toBeGreaterThanOrEqual(2);
  });

  it("landing-only 部署保留已部署文件（keep_files: true），发版部署全量替换", () => {
    const deploy = pages.jobs.deploy.steps.find((s: any) => s.uses?.startsWith("peaceiris/actions-gh-pages"));
    const keep = String(deploy.with?.keep_files).trim();
    // push（无 input 上下文）→ true；dispatch include_web=true → false
    expect(keep).toBe("${{ github.event_name != 'workflow_dispatch' || !inputs.include_web }}");
  });

  it("include_web 全量部署前同时恢复 gh-pages 的 dev/web 与 dev/browser，显式拉取 refspec 且不吞错误", () => {
    expect(Number.isInteger(pages.jobs.deploy["timeout-minutes"])).toBe(true);
    expect(pages.jobs.deploy["timeout-minutes"]).toBeGreaterThan(0);
    const stage = pages.jobs.deploy.steps.find((s: any) => s.name === "Stage Pages content");
    expect(stage).toBeDefined();
    const run = String(stage.run ?? "");
    expect(run).toContain("for dir in dev/web dev/browser");
    expect(run).toContain('git archive origin/gh-pages "${dir}" | tar -x -C ./pages-out');
    expect(run).toContain("git ls-remote --exit-code --heads origin gh-pages");
    expect(run).toContain('elif [ "$ls_rc" -eq 2 ]');
    expect(run).toContain('exit "$ls_rc"');
    expect(run).toContain("git fetch --depth=1 origin +refs/heads/gh-pages:refs/remotes/origin/gh-pages");
    expect(run).not.toMatch(/git fetch[^\n]*\|\|/);
  });
});

describe("deploy-browser-prod.yml 与部署并发组隔离", () => {
  it("deploy-browser-prod.yml 声明 workflow_dispatch 触发器与正整数 timeout-minutes", () => {
    const triggers = browserProd.on ?? browserProd["on"] ?? browserProd.true;
    expect(triggers?.workflow_dispatch).toBeDefined();
    expect(Number.isInteger(browserProd.jobs.deploy["timeout-minutes"])).toBe(true);
    expect(browserProd.jobs.deploy["timeout-minutes"]).toBeGreaterThan(0);
  });

  it("主仓 gh-pages 与 spherse-html-sandbox 使用独立并发组，防止发版联动互相驱逐", () => {
    expect(pages.concurrency?.group).toBe("pages-deploy");
    expect(webDev.concurrency?.group).toBe("pages-deploy");
    expect(browserProd.concurrency?.group).toBe("html-sandbox-deploy");
    expect(browserProd.concurrency?.group).not.toBe(pages.concurrency?.group);

    expect(browserDev.concurrency).toBeUndefined();
    expect(browserDev.jobs["deploy-pages"]?.concurrency?.group).toBe("pages-deploy");
    expect(browserDev.jobs["deploy-sandbox"]?.concurrency?.group).toBe("html-sandbox-deploy");
    expect(Number.isInteger(webDev.jobs.deploy["timeout-minutes"])).toBe(true);
    expect(Number.isInteger(browserDev.jobs["deploy-pages"]["timeout-minutes"])).toBe(true);
    expect(Number.isInteger(browserDev.jobs["deploy-sandbox"]["timeout-minutes"])).toBe(true);
  });
});

describe("pr-build.yml 与 e2e.yml: docs-only 过滤范围与 pipefail 安全", () => {
  function extractDocsOnlyRegex(workflow: Record<string, any>): { run: string; re: RegExp } {
    const step = workflow.jobs.changes.steps.find((s: any) => s.id === "filter");
    expect(step).toBeDefined();
    const run = String(step.run ?? "");
    const match = /grep -vE '([^']+)'/.exec(run);
    expect(match).not.toBeNull();
    const pattern = match![1].replace(/^\^\$\|/, "");
    return { run, re: new RegExp(pattern) };
  }

  it.each([
    ["pr-build.yml", prBuild],
    ["e2e.yml", e2eWorkflow],
  ])("%s 的 docs-only 规则捕获 git diff 避免 SIGPIPE/fail-open，且不放过构建相关 .md 文件", (_name, workflow) => {
    expect(Number.isInteger(workflow.jobs.changes["timeout-minutes"])).toBe(true);
    expect(workflow.jobs.changes["timeout-minutes"]).toBeGreaterThan(0);
    const { run, re } = extractDocsOnlyRegex(workflow);
    expect(run).toContain('changed=$(git diff --name-only "$BASE_SHA"...HEAD)');
    expect(run).not.toContain("grep -qvE");

    const buildRelevantMarkdown = [
      "packages/presets/skills/spherse-guide/SKILL.md",
      "packages/presets/templates/agent-template.md",
      "packages/presets/templates/preset-agents/assistant.md",
      "packages/landing/src/content/docs/tailscale.en.md",
    ];
    for (const file of buildRelevantMarkdown) {
      expect(re.test(file), `${file} should trigger CI`).toBe(false);
    }

    const pureDocFiles = [
      "docs/dev/backlog.md",
      "docs/official/testing.md",
      "AGENTS.md",
      "README.md",
      "README.en.md",
      "packages/core/README.md",
      "services/cloud/README.md",
      ".agents/skills/doc-sync/SKILL.md",
    ];
    for (const file of pureDocFiles) {
      expect(re.test(file), `${file} should be treated as docs-only`).toBe(true);
    }
  });
});
