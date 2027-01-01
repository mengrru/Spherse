import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { describe, expect, it } from "vitest";

/**
 * Release pipeline 结构测试。
 *
 * 发版流水线（build-and-release.yml）必须在发布完成后联动触发 Web Prod 与 Browser Prod 部署
 * （deploy-web-prod.yml、deploy-browser-prod.yml，Cloudflare Pages）。
 * 这条链路最容易出现的回归是「静默失败」：
 * - 少了 `actions: write` 权限 → gh workflow run 直接 403，发版照常"成功"；
 * - dispatch 目标 deploy-web-prod.yml 丢了 workflow_dispatch 触发器 → 无法被触发；
 * - 条件写错 → 重发布（workflow_dispatch）意外重刷线上部署，或 tag 发版漏触发。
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
const webProd = loadWorkflow("deploy-web-prod.yml");
const landing = loadWorkflow("deploy-landing.yml");
const browserProd = loadWorkflow("deploy-browser-prod.yml");
const browserDev = loadWorkflow("deploy-browser-dev.yml");
const webDev = loadWorkflow("deploy-web-dev.yml");
const prBuild = loadWorkflow("pr-build.yml");
const e2eWorkflow = loadWorkflow("e2e.yml");
const cloudCi = loadWorkflow("cloud-ci.yml");
const allWorkflowFiles = readdirSync(`${repoRoot}/.github/workflows`)
  .filter((name) => /\.ya?ml$/.test(name))
  .sort();
const allWorkflows = allWorkflowFiles.map((name) => ({
  name,
  workflow: loadWorkflow(name),
}));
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

  it("仅在 tag push 且 publish-oss / publish-changelog 均成功时触发（workflow_dispatch 重发布不重刷线上 Web/Browser 部署）", () => {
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

  it("用 gh CLI 触发 deploy-web-prod.yml，ref 指向发版 tag", () => {
    const step = deployWeb.steps.find(
      (s: any) =>
        String(s.run ?? "").includes("gh workflow run") &&
        String(s.run ?? "").includes("deploy-web-prod.yml"),
    );
    expect(step).toBeDefined();

    const run: string = step.run.replace(/\\\n/g, " ").replace(/\n/g, " ");
    expect(run).toContain("deploy-web-prod.yml");
    expect(run).toContain('--ref "${GITHUB_REF_NAME}"');
    expect(run).not.toContain("include_web");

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

  const requireStepRun = (step: { run?: string } | undefined): string => {
    expect(step?.run).toEqual(expect.any(String));
    return step!.run!;
  };

  it("下载步骤包含 yml 与 blockmap pattern（可选资产，旧 tag 容错）", () => {
    const run = requireStepRun(download);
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
    const order = [uploadInstallers!, uploadFeeds!, generate!].map((s) =>
      steps.indexOf(s),
    );
    expect(order[0]).toBeLessThan(order[1]);
    expect(order[1]).toBeLessThan(order[2]);
  });

  it("安装包上传不含 yml（yml 必须走独立后置步骤）", () => {
    const run = requireStepRun(uploadInstallers);
    expect(run).not.toContain("latest.yml");
    expect(run).not.toContain("latest-arm64.yml");
  });

  it("yml 上传到 versioned 路径且 nullglob 容错缺失", () => {
    const run = requireStepRun(uploadFeeds);
    expect(run).toContain("./oss-out/latest.yml");
    expect(run).toContain("./oss-out/latest-arm64.yml");
    expect(run).toContain("nullglob");
    expect(run).toContain("releases/${VER}");
  });
});

describe("deploy-web-prod.yml: Cloudflare Pages Web Prod 部署与版本同步", () => {
  const triggers = webProd.on ?? webProd["on"] ?? webProd.true;

  it("声明 workflow_dispatch 触发器与可选 version 入参，且不监听 push", () => {
    expect(triggers?.push).toBeUndefined();
    expect(triggers?.workflow_dispatch).toBeDefined();
    const versionInput = triggers?.workflow_dispatch?.inputs?.version;
    expect(versionInput?.type).toBe("string");
    expect(versionInput?.required).toBe(false);
    expect(versionInput?.default).toBe("");
    expect(webProd.concurrency).toEqual({
      group: "cf-pages-web-prod",
      "cancel-in-progress": false,
    });
    expect(Number.isInteger(webProd.jobs.deploy["timeout-minutes"])).toBe(true);
    expect(webProd.jobs.deploy["timeout-minutes"]).toBeGreaterThan(0);
  });

  it("支持三级版本解析（inputs.version → tag ref → 最新可达 v* tag）与严格 SemVer 校验，并发布至 spherse-web", () => {
    const steps = webProd.jobs.deploy.steps as Array<any>;
    const checkout = steps.find((s) => String(s.uses ?? "").startsWith("actions/checkout@"));
    expect(checkout?.with?.["fetch-depth"]).toBe(0);
    expect(checkout?.with?.["fetch-tags"]).toBe(true);

    const syncStep = steps.find((s) => s.name === "Sync web version");
    expect(syncStep).toBeDefined();
    expect(syncStep.shell).toBe("bash");
    expect(syncStep.env?.INPUT_VERSION).toBe("${{ inputs.version }}");
    const syncRun = String(syncStep.run ?? "");
    const inputIdx = syncRun.indexOf('if [ -n "$trimmed" ]');
    const tagIdx = syncRun.indexOf('elif [ "$GITHUB_REF_TYPE" = "tag" ]');
    const describeIdx = syncRun.indexOf("git describe --tags --abbrev=0 --match 'v[0-9]*.[0-9]*.[0-9]*'");
    expect(inputIdx).toBeGreaterThanOrEqual(0);
    expect(tagIdx).toBeGreaterThan(inputIdx);
    expect(describeIdx).toBeGreaterThan(tagIdx);
    expect(syncRun).toContain("exit 1");
    expect(syncRun).toContain("--no-git-tag-version");
    expect(syncRun).toContain("--allow-same-version");
    expect(syncRun).toContain("--workspace=packages/web");

    const semverMatch = /SEMVER_RE='([^']+)'/.exec(syncRun);
    expect(semverMatch).not.toBeNull();
    const semverPattern = semverMatch![1];
    expect(semverPattern).not.toContain("\\d");
    expect(semverPattern).not.toContain("(?:");
    const semverRe = new RegExp(semverPattern);
    for (const valid of ["0.7.0", "1.2.3", "0.7.0-rc.1", "0.7.0-0a"]) {
      expect(semverRe.test(valid), `${valid} should match SEMVER_RE`).toBe(true);
    }
    for (const invalid of ["0.07.0", "0.7.0-01", "v0.7.0", "0.7", "0.7.0-", "0.7.0-alpha..1"]) {
      expect(semverRe.test(invalid), `${invalid} should be rejected by SEMVER_RE`).toBe(false);
    }

    const buildStep = steps.find((s) => String(s.run ?? "").includes("npm run build:web"));
    expect(buildStep).toBeDefined();
    expect(buildStep.env?.WEB_ENV).toBe("prod");

    const stageStep = steps.find((s) => String(s.run ?? "").includes("./web-publish/_headers"));
    expect(stageStep).toBeDefined();
    const run = String(stageStep.run);
    expect(run).toContain("/\n  Cache-Control: no-cache, must-revalidate");
    expect(run).toContain("/index.html\n  Cache-Control: no-cache, must-revalidate");
    expect(run).toContain("/manifest.webmanifest\n  Cache-Control: no-cache, must-revalidate");
    expect(run).toContain("/sw.js\n  Cache-Control: no-cache, no-store, must-revalidate");
    expect(run).toContain("/sw-update-handler.js\n  Cache-Control: no-cache, no-store, must-revalidate");
    expect(run).toContain("/assets/*\n  Cache-Control: public, max-age=31536000, immutable");
    expect(run).toContain("/workbox-*.js\n  Cache-Control: public, max-age=31536000, immutable");
    expect(run).toContain("./web-publish/404.html");
    expect(run).not.toContain("pages-assets/404.html");

    const deployStep = steps.find((s) =>
      String(s.uses ?? "").startsWith("cloudflare/wrangler-action@"),
    );
    expect(deployStep).toBeDefined();
    expect(deployStep.with?.apiToken).toBe("${{ secrets.CLOUDFLARE_API_TOKEN }}");
    expect(deployStep.with?.accountId).toBe("${{ secrets.CLOUDFLARE_ACCOUNT_ID }}");
    expect(deployStep.with?.command).toBe(
      "pages deploy ./web-publish --project-name=spherse-web --branch=main",
    );

    const order = [syncStep, buildStep, stageStep, deployStep].map((s) => steps.indexOf(s));
    expect(order[0]).toBeLessThan(order[1]);
    expect(order[1]).toBeLessThan(order[2]);
    expect(order[2]).toBeLessThan(order[3]);
  });
});

describe("deploy-landing.yml: Cloudflare Pages 官网部署", () => {
  it("监听 main push 精确 paths 白名单与 workflow_dispatch，使用独立并发组", () => {
    const triggers = landing.on ?? landing["on"] ?? landing.true;
    expect(triggers?.push?.branches).toEqual(["main"]);
    const paths = triggers?.push?.paths as string[] | undefined;
    expect(paths).toEqual([
      "packages/landing/**",
      "packages/i18n/**",
      "package.json",
      "package-lock.json",
      "tsconfig.base.json",
      "turbo.json",
      ".github/workflows/deploy-landing.yml",
    ]);
    expect(triggers?.workflow_dispatch).toBeDefined();
    expect(landing.concurrency).toEqual({
      group: "cf-pages-landing",
      "cancel-in-progress": false,
    });
    expect(Number.isInteger(landing.jobs.deploy["timeout-minutes"])).toBe(true);
    expect(landing.jobs.deploy["timeout-minutes"]).toBeGreaterThan(0);
  });

  it("剥离根目录 404.html 启用 SPA 模式、写入 assets/404.html 与 _headers 并发布至 spherse-about", () => {
    const steps = landing.jobs.deploy.steps as Array<any>;
    const buildStep = steps.find((s) => String(s.run ?? "").includes("npm run build:landing"));
    expect(buildStep).toBeDefined();
    expect(buildStep.env?.VITE_OSS_MANIFEST_URL).toBe("${{ vars.OSS_PUBLIC_BASE_URL }}/spherse/latest.json");
    expect(buildStep.env?.VITE_OSS_PUBLIC_BASE_URL).toBe("${{ vars.OSS_PUBLIC_BASE_URL }}");

    const stageStep = steps.find((s) => String(s.run ?? "").includes("./landing-publish/_headers"));
    expect(stageStep).toBeDefined();
    const run = String(stageStep.run);
    const cpIdx = run.indexOf("cp -r packages/landing/dist/. ./landing-publish/");
    const rmIdx = run.indexOf("rm -f ./landing-publish/404.html");
    expect(cpIdx).toBeGreaterThanOrEqual(0);
    expect(rmIdx).toBeGreaterThan(cpIdx);
    expect(run).not.toContain("CNAME");
    expect(run).not.toMatch(/>\s*\.\/landing-publish\/404\.html/);
    expect(run).not.toMatch(/(^|\n)\/\*\n/);
    expect(run).toContain("./landing-publish/assets/404.html");
    expect(run).toContain("/\n  Cache-Control: no-cache, must-revalidate");
    expect(run).toContain("/index.html\n  Cache-Control: no-cache, must-revalidate");
    expect(run).toContain("/explore\n  Cache-Control: no-cache, must-revalidate");
    expect(run).toContain("/explore/\n  Cache-Control: no-cache, must-revalidate");
    expect(run).toContain("/download\n  Cache-Control: no-cache, must-revalidate");
    expect(run).toContain("/download/\n  Cache-Control: no-cache, must-revalidate");
    expect(run).toContain("/docs\n  Cache-Control: no-cache, must-revalidate");
    expect(run).toContain("/docs/*\n  Cache-Control: no-cache, must-revalidate");
    expect(run).toContain("/assets/*\n  Cache-Control: public, max-age=31536000, immutable");
    expect(run).not.toContain("/screenshots/*");
    expect(run).not.toContain("/themes/*");

    const deployStep = steps.find((s) =>
      String(s.uses ?? "").startsWith("cloudflare/wrangler-action@"),
    );
    expect(deployStep).toBeDefined();
    expect(deployStep.with?.apiToken).toBe("${{ secrets.CLOUDFLARE_API_TOKEN }}");
    expect(deployStep.with?.accountId).toBe("${{ secrets.CLOUDFLARE_ACCOUNT_ID }}");
    expect(deployStep.with?.command).toBe(
      "pages deploy ./landing-publish --project-name=spherse-about --branch=main",
    );
  });
});

describe("deploy-browser-prod.yml、dev Cloudflare Pages 部署与并发组隔离", () => {
  it("deploy-browser-prod.yml 声明 workflow_dispatch 触发器与正整数 timeout-minutes", () => {
    const triggers = browserProd.on ?? browserProd["on"] ?? browserProd.true;
    expect(triggers?.workflow_dispatch).toBeDefined();
    expect(Number.isInteger(browserProd.jobs.deploy["timeout-minutes"])).toBe(true);
    expect(browserProd.jobs.deploy["timeout-minutes"]).toBeGreaterThan(0);
  });

  it("spherse-html-sandbox 与各 Cloudflare Pages 部署使用独立并发组", () => {
    expect(webProd.concurrency?.group).toBe("cf-pages-web-prod");
    expect(webProd.concurrency?.["cancel-in-progress"]).toBe(false);
    expect(landing.concurrency?.group).toBe("cf-pages-landing");
    expect(webDev.concurrency?.group).toBe("cf-pages-web-dev");
    expect(webDev.concurrency?.["cancel-in-progress"]).toBe(false);
    expect(browserProd.concurrency?.group).toBe("html-sandbox-deploy");
    expect(
      new Set([
        webProd.concurrency?.group,
        landing.concurrency?.group,
        webDev.concurrency?.group,
        browserProd.concurrency?.group,
        browserDev.jobs["build"]?.concurrency?.group,
        browserDev.jobs["deploy-browser"]?.concurrency?.group,
      ]).size,
    ).toBe(6);

    expect(browserDev.concurrency).toBeUndefined();
    expect(browserDev.jobs["build"]?.concurrency).toEqual({
      group: "browser-dev-build",
      "cancel-in-progress": true,
    });
    expect(browserDev.jobs["deploy-sandbox"]?.needs).toBe("build");
    expect(browserDev.jobs["deploy-sandbox"]?.concurrency).toEqual({
      group: "html-sandbox-deploy",
      "cancel-in-progress": false,
    });
    expect(browserDev.jobs["deploy-browser"]?.needs).toBe("deploy-sandbox");
    expect(browserDev.jobs["deploy-browser"]?.concurrency).toEqual({
      group: "cf-pages-browser-dev",
      "cancel-in-progress": false,
    });
    expect(Number.isInteger(webDev.jobs.deploy["timeout-minutes"])).toBe(true);
    expect(Number.isInteger(browserDev.jobs["build"]["timeout-minutes"])).toBe(true);
    expect(Number.isInteger(browserDev.jobs["deploy-sandbox"]["timeout-minutes"])).toBe(true);
    expect(Number.isInteger(browserDev.jobs["deploy-browser"]["timeout-minutes"])).toBe(true);
  });

  it("deploy-browser-dev.yml 以根路径构建、先发 HTML Sandbox 再经 Cloudflare Pages Direct Upload 发布至 spherse-dev", () => {
    const buildSteps = browserDev.jobs["build"].steps as Array<any>;
    const sandboxSteps = browserDev.jobs["deploy-sandbox"].steps as Array<any>;
    const browserSteps = browserDev.jobs["deploy-browser"].steps as Array<any>;

    const buildStep = buildSteps.find((s) =>
      String(s.run ?? "").includes("npm run build:browser"),
    );
    expect(buildStep).toBeDefined();
    expect(buildStep.env?.SPHERSE_BROWSER_BASE).toBeUndefined();
    expect(buildStep.env?.BROWSER_ENV).toBe("dev");
    expect(buildStep.env?.VITE_SANDBOX_ORIGIN).toBe("https://htmlsandbox.spherse.app/dev/");
    expect(buildStep.env?.VITE_SANDBOX_ALLOWED_HOST_ORIGINS).toBe("https://dev.spherse.app");

    const stageStep = buildSteps.find((s) =>
      String(s.run ?? "").includes("packages/browser/dist/sandbox/bridge.html"),
    );
    expect(stageStep).toBeDefined();
    expect(String(stageStep.run)).toContain("test -f packages/browser/dist/sandbox/bridge.html");
    expect(String(stageStep.run)).toContain("test -f packages/browser/dist/sandbox/sandbox-sw.js");
    expect(String(stageStep.run)).toContain("rm -rf ./browser-publish/sandbox");

    const uploadedNames = buildSteps
      .filter((s) => String(s.uses ?? "").startsWith("actions/upload-artifact@"))
      .map((s) => s.with?.name);
    const sandboxDownload = sandboxSteps.find((s) =>
      String(s.uses ?? "").startsWith("actions/download-artifact@"),
    );
    const browserDownload = browserSteps.find((s) =>
      String(s.uses ?? "").startsWith("actions/download-artifact@"),
    );
    expect(uploadedNames).toContain("browser-dev-sandbox");
    expect(uploadedNames).toContain("browser-dev-publish");
    expect(sandboxDownload?.with?.name).toBe("browser-dev-sandbox");
    expect(browserDownload?.with?.name).toBe("browser-dev-publish");

    expect(
      browserSteps.some((s) => String(s.uses ?? "").startsWith("actions/checkout@")),
    ).toBe(true);
    expect(
      browserSteps.some(
        (s) =>
          String(s.uses ?? "").startsWith("actions/setup-node@") &&
          String(s.with?.["node-version"]) === "22.19",
      ),
    ).toBe(true);

    const headersStep = browserSteps.find((s) =>
      String(s.run ?? "").includes("./browser-publish/_headers"),
    );
    expect(headersStep).toBeDefined();
    const headersRun = String(headersStep.run);
    expect(headersRun).toContain("/\n  Cache-Control: no-cache, must-revalidate");
    expect(headersRun).toContain("/index.html\n  Cache-Control: no-cache, must-revalidate");
    expect(headersRun).toContain("/sw.js\n  Cache-Control: no-cache, no-store, must-revalidate");
    expect(headersRun).toContain("/assets/*\n  Cache-Control: public, max-age=31536000, immutable");
    expect(headersRun).toContain("./browser-publish/404.html");

    const deployStep = browserSteps.find((s) =>
      String(s.uses ?? "").startsWith("cloudflare/wrangler-action@"),
    );
    expect(deployStep).toBeDefined();
    expect(deployStep.with?.apiToken).toBe("${{ secrets.CLOUDFLARE_API_TOKEN }}");
    expect(deployStep.with?.accountId).toBe("${{ secrets.CLOUDFLARE_ACCOUNT_ID }}");
    expect(deployStep.with?.command).toBe("pages deploy ./browser-publish --project-name=spherse-dev --branch=main");
  });

  it("deploy-web-dev.yml 经 Cloudflare Pages Direct Upload 发布至 spherse-web-dev 且自带独立 _headers 与 404.html", () => {
    const buildStep = webDev.jobs.deploy.steps.find((s: any) =>
      String(s.run ?? "").includes("npm run build:web"),
    );
    expect(buildStep).toBeDefined();
    expect(buildStep.env?.WEB_ENV).toBe("dev");

    const stageStep = webDev.jobs.deploy.steps.find((s: any) =>
      String(s.run ?? "").includes("./web-publish/_headers"),
    );
    expect(stageStep).toBeDefined();
    const run = String(stageStep.run);
    expect(run).toContain("/\n  Cache-Control: no-cache, must-revalidate");
    expect(run).toContain("/index.html\n  Cache-Control: no-cache, must-revalidate");
    expect(run).toContain("/manifest.webmanifest\n  Cache-Control: no-cache, must-revalidate");
    expect(run).toContain("/sw.js\n  Cache-Control: no-cache, no-store, must-revalidate");
    expect(run).toContain("/sw-update-handler.js\n  Cache-Control: no-cache, no-store, must-revalidate");
    expect(run).toContain("/assets/*\n  Cache-Control: public, max-age=31536000, immutable");
    expect(run).toContain("/workbox-*.js\n  Cache-Control: public, max-age=31536000, immutable");
    expect(run).toContain("./web-publish/404.html");
    expect(run).not.toContain("pages-assets/404.html");

    const deployStep = webDev.jobs.deploy.steps.find((s: any) =>
      String(s.uses ?? "").startsWith("cloudflare/wrangler-action@"),
    );
    expect(deployStep).toBeDefined();
    expect(deployStep.with?.apiToken).toBe("${{ secrets.CLOUDFLARE_API_TOKEN }}");
    expect(deployStep.with?.accountId).toBe("${{ secrets.CLOUDFLARE_ACCOUNT_ID }}");
    expect(deployStep.with?.command).toBe("pages deploy ./web-publish --project-name=spherse-web-dev --branch=main");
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
    expect(run).not.toMatch(/\bgrep\s+-[a-zA-Z]*q/);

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
      "services/cloud/cloudflare/README.md",
      ".agents/skills/doc-sync/SKILL.md",
    ];
    for (const file of pureDocFiles) {
      expect(re.test(file), `${file} should be treated as docs-only`).toBe(true);
    }
  });

  it("pr-build.yml 的 docs-check job 不受 docs-only 跳过且零依赖运行 check-docs", () => {
    const docsCheck = prBuild.jobs["docs-check"];
    expect(docsCheck).toBeDefined();
    expect(docsCheck.if).toBeUndefined();
    expect(Number.isInteger(docsCheck["timeout-minutes"])).toBe(true);
    expect(docsCheck["timeout-minutes"]).toBeGreaterThan(0);
    const setupNode = docsCheck.steps.find((s: any) => s.uses?.startsWith("actions/setup-node@"));
    expect(setupNode?.with?.cache).toBeUndefined();
    const runStep = docsCheck.steps.find((s: any) => typeof s.run === "string" && s.run.includes("scripts/check-docs.mjs"));
    expect(runStep).toBeDefined();
    expect(runStep.run).toContain("node --test scripts/check-docs.test.mjs");
  });
});

describe("全仓 workflow 供应链安全基线（权限、超时、Action SHA、禁止 shell 表达式插值）", () => {
  it("扫描到全部预期 workflow 文件", () => {
    expect(allWorkflowFiles.length).toBeGreaterThanOrEqual(11);
  });

  it.each(allWorkflows.map((w) => [w.name, w.workflow] as const))(
    "%s 顶层仅持有只读 contents: read，且仅白名单内的 job 持有写权限",
    (name, workflow) => {
      expect(workflow.permissions).toEqual({ contents: "read" });

      const allowedWriteJobPermissions: Record<string, Record<string, Record<string, string>>> = {
        "build-and-release.yml": {
          "create-release": { contents: "write" },
          build: { contents: "write" },
          "deploy-web": { contents: "read", actions: "write" },
        },
      };

      const expectedByJob = allowedWriteJobPermissions[name] ?? {};
      for (const [jobName, job] of Object.entries(
        workflow.jobs as Record<string, { permissions?: Record<string, string> | string }>,
      )) {
        if (jobName in expectedByJob) {
          expect(
            job.permissions,
            `${name} :: ${jobName} permissions must match whitelist`,
          ).toEqual(expectedByJob[jobName]);
        } else if (job.permissions !== undefined) {
          expect(typeof job.permissions, `${name} :: ${jobName} must not use string write-all`).toBe(
            "object",
          );
          for (const [scope, level] of Object.entries(job.permissions as Record<string, string>)) {
            expect(
              level,
              `${name} :: ${jobName} permission ${scope} must be read or none`,
            ).toMatch(/^(read|none)$/);
          }
        }
      }
    },
  );

  it.each(allWorkflows.map((w) => [w.name, w.workflow] as const))(
    "%s 所有 job 均声明正整数 timeout-minutes",
    (name, workflow) => {
      const entries = Object.entries(workflow.jobs as Record<string, { "timeout-minutes"?: unknown }>);
      expect(entries.length).toBeGreaterThan(0);
      for (const [jobName, job] of entries) {
        expect(
          Number.isInteger(job["timeout-minutes"]),
          `${name} :: ${jobName} timeout-minutes must be an integer`,
        ).toBe(true);
        expect(
          job["timeout-minutes"] as number,
          `${name} :: ${jobName} timeout-minutes must be > 0`,
        ).toBeGreaterThan(0);
      }
    },
  );

  it.each(allWorkflows.map((w) => [w.name, w.workflow] as const))(
    "%s 所有 Action 与 reusable workflow uses 引用均锁定完整 40 位 commit SHA",
    (name, workflow) => {
      for (const [jobName, job] of Object.entries(
        workflow.jobs as Record<string, { uses?: string; steps?: Array<{ uses?: string }> }>,
      )) {
        if (job.uses && !job.uses.startsWith("./")) {
          expect(
            job.uses,
            `${name} :: ${jobName} :: ${job.uses} must pin a 40-char commit SHA`,
          ).toMatch(/^[^@]+@[0-9a-f]{40}$/);
        }
        for (const step of job.steps ?? []) {
          if (!step.uses || step.uses.startsWith("./")) continue;
          expect(
            step.uses,
            `${name} :: ${jobName} :: ${step.uses} must pin a 40-char commit SHA`,
          ).toMatch(/^[^@]+@[0-9a-f]{40}$/);
        }
      }
    },
  );

  it.each(allWorkflows.map((w) => [w.name, w.workflow] as const))(
    "%s 所有 step run 脚本禁止直接插值 ${{ }}（统一经 env: 传参）",
    (name, workflow) => {
      for (const [jobName, job] of Object.entries(
        workflow.jobs as Record<string, { name?: string; steps?: Array<{ name?: string; run?: string }> }>,
      )) {
        for (const step of job.steps ?? []) {
          if (typeof step.run !== "string") continue;
          expect(
            step.run.includes("${{"),
            `${name} :: ${jobName} :: ${step.name ?? "(unnamed)"} must not interpolate \${{ }} directly in run:`,
          ).toBe(false);
        }
      }
    },
  );
});

describe("build-and-release.yml: 权限最小化与 ossutil SHA256 校验", () => {
  it("仅 create-release 与 build 持有 contents: write，且非 draft 发布与 publish-oss 只读前提一致", () => {
    expect(release.permissions).toEqual({ contents: "read" });
    expect(release.jobs["create-release"]?.permissions?.contents).toBe("write");
    expect(release.jobs["build"]?.permissions?.contents).toBe("write");
    expect(release.jobs["verify"]?.permissions?.contents).not.toBe("write");
    expect(release.jobs["publish-oss"]?.permissions?.contents).not.toBe("write");
    expect(release.jobs["publish-changelog"]?.permissions?.contents).not.toBe("write");

    const createStep = release.jobs["create-release"].steps.find((s: { run?: string }) =>
      String(s.run ?? "").includes("gh release create"),
    );
    expect(createStep).toBeDefined();
    expect(String(createStep.run)).not.toContain("--draft");
    expect(String(createStep.name ?? "")).not.toMatch(/\bdraft\b/i);
  });

  it("publish-oss 与 publish-changelog 的 Install ossutil 使用一致的版本与 64 位 SHA256 并在 chmod +x 前校验", () => {
    const ossSteps = (["publish-oss", "publish-changelog"] as const).map((jobName) => {
      const step = release.jobs[jobName].steps.find(
        (s: { name?: string }) => s.name === "Install ossutil",
      );
      expect(step, `${jobName} missing Install ossutil step`).toBeDefined();
      expect(step.env?.OSSUTIL_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
      expect(step.env?.OSSUTIL_SHA256).toMatch(/^[0-9a-f]{64}$/);
      const run = String(step.run ?? "");
      expect(run).toContain("OSSUTIL_VERSION");
      expect(run).toContain("OSSUTIL_SHA256");
      const verifyIdx = run.indexOf("sha256sum -c");
      const chmodIdx = run.indexOf("chmod +x");
      expect(verifyIdx).toBeGreaterThanOrEqual(0);
      expect(chmodIdx).toBeGreaterThan(verifyIdx);
      return step;
    });

    expect(ossSteps[0].env.OSSUTIL_VERSION).toBe(ossSteps[1].env.OSSUTIL_VERSION);
    expect(ossSteps[0].env.OSSUTIL_SHA256).toBe(ossSteps[1].env.OSSUTIL_SHA256);
  });
});

describe("pr-build.yml: 生产依赖安全审计", () => {
  it("verify job 执行非阻断 npm audit (--omit=dev --audit-level=high) 并写入 step summary", () => {
    const steps = prBuild.jobs.verify.steps as Array<{
      name?: string;
      run?: string;
      "continue-on-error"?: boolean;
    }>;
    const auditStep = steps.find((s) =>
      String(s.run ?? "").includes("npm audit --omit=dev --audit-level=high"),
    );
    expect(auditStep).toBeDefined();
    expect(auditStep?.["continue-on-error"]).toBe(true);
    expect(String(auditStep?.run ?? "")).toContain("GITHUB_STEP_SUMMARY");
    expect(String(auditStep?.run ?? "")).toContain("::warning::");
  });
});

describe("e2e.yml: Browser E2E 接入与双路路径分流", () => {
  it("changes job 声明 run-desktop-e2e 与 run-browser-e2e 输出并正确分流典型路径", () => {
    expect(e2eWorkflow.jobs.changes.outputs?.["run-desktop-e2e"]).toBe(
      "${{ steps.filter.outputs.run-desktop-e2e }}",
    );
    expect(e2eWorkflow.jobs.changes.outputs?.["run-browser-e2e"]).toBe(
      "${{ steps.filter.outputs.run-browser-e2e }}",
    );

    const filterStep = e2eWorkflow.jobs.changes.steps.find(
      (s: { id?: string }) => s.id === "filter",
    );
    const run = String(filterStep?.run ?? "");
    const desktopMatch =
      /grep -E '([^']+)' >\/dev\/null;\s*then\s*\n\s*echo "run-desktop-e2e=true"/.exec(run);
    const browserMatch =
      /grep -E '([^']+)' >\/dev\/null;\s*then\s*\n\s*echo "run-browser-e2e=true"/.exec(run);
    expect(desktopMatch).not.toBeNull();
    expect(browserMatch).not.toBeNull();
    const desktopRe = new RegExp(desktopMatch![1]);
    const browserRe = new RegExp(browserMatch![1]);

    expect(desktopRe.test("packages/desktop/electron/window.ts")).toBe(true);
    expect(browserRe.test("packages/desktop/electron/window.ts")).toBe(false);

    expect(desktopRe.test("packages/server/src/index.ts")).toBe(true);
    expect(browserRe.test("packages/server/src/index.ts")).toBe(false);

    expect(desktopRe.test("packages/browser/src/worker/runtime.ts")).toBe(false);
    expect(browserRe.test("packages/browser/src/worker/runtime.ts")).toBe(true);

    expect(desktopRe.test("packages/app/src/main.tsx")).toBe(true);
    expect(browserRe.test("packages/app/src/main.tsx")).toBe(true);

    expect(desktopRe.test("packages/web/src/main.tsx")).toBe(false);
    expect(browserRe.test("packages/web/src/main.tsx")).toBe(false);

    expect(desktopRe.test("services/cloud/internal/db/migrate.go")).toBe(false);
    expect(browserRe.test("services/cloud/internal/db/migrate.go")).toBe(false);

    expect(desktopRe.test("packages/landing/src/App.tsx")).toBe(false);
    expect(browserRe.test("packages/landing/src/App.tsx")).toBe(false);

    for (const sharedPath of [
      "package.json",
      "package-lock.json",
      "tsconfig.base.json",
      "turbo.json",
      ".nvmrc",
      "scripts/check-deps.mjs",
      ".github/workflows/e2e.yml",
    ]) {
      expect(desktopRe.test(sharedPath), `${sharedPath} should trigger desktop E2E`).toBe(true);
      expect(browserRe.test(sharedPath), `${sharedPath} should trigger browser E2E`).toBe(true);
    }
  });

  it("desktop-e2e 在 ubuntu-24.04 上按 3 shard 并行执行，e2e 聚合门禁 fail-closed，browser-e2e 保持单 job 并配置缓存与冒烟", () => {
    const desktopE2e = e2eWorkflow.jobs["desktop-e2e"];
    expect(desktopE2e).toBeDefined();
    expect(desktopE2e.needs).toBe("changes");
    expect(desktopE2e["runs-on"]).toBe("ubuntu-24.04");
    expect(desktopE2e.if).toContain("needs.changes.outputs.docs-only == 'false'");
    expect(desktopE2e.if).toContain("needs.changes.outputs.run-desktop-e2e == 'true'");
    expect(desktopE2e.strategy?.["fail-fast"]).toBe(false);
    expect(desktopE2e.strategy?.matrix?.shard).toEqual([1, 2, 3]);

    const desktopSteps = desktopE2e.steps as Array<{
      id?: string;
      if?: string;
      uses?: string;
      with?: Record<string, string>;
      env?: Record<string, string>;
      "working-directory"?: string;
      run?: string;
    }>;
    const restoreIdx = desktopSteps.findIndex((s) => s.uses?.startsWith("actions/cache/restore@"));
    const restoreStep = desktopSteps[restoreIdx];
    expect(restoreStep).toBeDefined();
    expect(restoreStep?.id).toBe("turbo-cache");
    expect(restoreStep?.with?.path).toBe(".turbo/cache");
    expect(String(restoreStep?.with?.["restore-keys"] ?? "")).toContain("turbo-e2e-");

    const saveIdx = desktopSteps.findIndex((s) => s.uses?.startsWith("actions/cache/save@"));
    const saveStep = desktopSteps[saveIdx];
    expect(saveStep).toBeDefined();
    expect(saveStep?.if).toContain("matrix.shard == 1");
    expect(saveStep?.if).toContain("steps.turbo-cache.outputs.cache-hit != 'true'");
    expect(saveStep?.with?.path).toBe(".turbo/cache");
    expect(saveStep?.with?.key).toBe(restoreStep?.with?.key);

    const xvfbIdx = desktopSteps.findIndex((s) => String(s.run ?? "").includes("xvfb"));
    const buildIdx = desktopSteps.findIndex((s) =>
      String(s.run ?? "").includes("npm run build:desktop"),
    );
    const shardRunIdx = desktopSteps.findIndex((s) =>
      String(s.run ?? "").includes("npx playwright test -c playwright.config.ts"),
    );
    expect(xvfbIdx).toBeGreaterThanOrEqual(0);
    expect(buildIdx).toBeGreaterThan(restoreIdx);
    expect(saveIdx).toBeGreaterThan(buildIdx);
    expect(shardRunIdx).toBeGreaterThan(saveIdx);
    expect(shardRunIdx).toBeGreaterThan(xvfbIdx);

    const shardRunStep = desktopSteps[shardRunIdx];
    expect(shardRunStep?.["working-directory"]).toBe("packages/desktop");
    expect(shardRunStep?.env?.SHARD_INDEX).toBe("${{ matrix.shard }}");
    expect(shardRunStep?.env?.SHARD_TOTAL).toBe("${{ strategy.job-total }}");
    expect(String(shardRunStep?.run ?? "")).toContain("xvfb-run -a");
    expect(String(shardRunStep?.run ?? "")).toContain('--server-args="-screen 0 1280x960x24"');
    expect(String(shardRunStep?.run ?? "")).toContain("--shard=\"${SHARD_INDEX}/${SHARD_TOTAL}\"");

    const aggregator = e2eWorkflow.jobs.e2e;
    expect(aggregator).toBeDefined();
    expect(aggregator.needs).toEqual(["changes", "desktop-e2e"]);
    expect(aggregator["runs-on"]).toBe("ubuntu-24.04");
    expect(aggregator.if).toContain("always()");
    expect(aggregator.if).toContain("!cancelled()");
    expect(aggregator.if).toContain("needs.changes.result != 'success'");
    expect(aggregator.if).toContain("needs.changes.outputs.docs-only == 'false'");
    expect(aggregator.if).toContain("needs.changes.outputs.run-desktop-e2e == 'true'");
    const verifyStep = (aggregator.steps as Array<{ env?: Record<string, string>; run?: string }>).find(
      (s) => s.env?.DESKTOP_E2E_RESULT === "${{ needs.desktop-e2e.result }}",
    );
    expect(verifyStep).toBeDefined();
    expect(verifyStep?.env?.CHANGES_RESULT).toBe("${{ needs.changes.result }}");
    expect(String(verifyStep?.run ?? "")).toContain("CHANGES_RESULT");
    expect(String(verifyStep?.run ?? "")).toContain("DESKTOP_E2E_RESULT");
    expect(String(verifyStep?.run ?? "")).toContain("exit 1");

    const browserE2e = e2eWorkflow.jobs["browser-e2e"];
    expect(browserE2e).toBeDefined();
    expect(browserE2e.needs).toBe("changes");
    expect(browserE2e["runs-on"]).toBe("ubuntu-24.04");
    expect(browserE2e.if).toContain("needs.changes.outputs.docs-only == 'false'");
    expect(browserE2e.if).toContain("needs.changes.outputs.run-browser-e2e == 'true'");

    const steps = browserE2e.steps as Array<{
      uses?: string;
      with?: Record<string, string>;
      run?: string;
    }>;
    const cacheStep = steps.find((s) => s.uses?.startsWith("actions/cache@"));
    expect(cacheStep).toBeDefined();
    expect(cacheStep?.with?.path).toBe(".turbo/cache");
    expect(String(cacheStep?.with?.["restore-keys"] ?? "")).toContain("turbo-browser-e2e-");

    const installIdx = steps.findIndex((s) =>
      String(s.run ?? "").includes("npx playwright install chromium --only-shell"),
    );
    const runIdx = steps.findIndex((s) =>
      String(s.run ?? "").includes("npm run test:e2e --workspace=packages/browser"),
    );
    expect(installIdx).toBeGreaterThanOrEqual(0);
    expect(runIdx).toBeGreaterThan(installIdx);
  });
});

describe("cloud-ci.yml: Postgres 集成测试与 Go 安全/Lint 门禁", () => {
  it("test job 挂载带 127.0.0.1 pg_isready 健康检查的 Postgres 服务并运行 integration 测试", () => {
    const testJob = cloudCi.jobs.test;
    expect(testJob).toBeDefined();
    const pg = testJob.services?.postgres;
    expect(pg).toBeDefined();
    expect(String(pg.image)).toMatch(/^postgres:16/);
    expect(String(pg.options)).toContain("pg_isready -h 127.0.0.1");

    const setupGo = testJob.steps.find((s: { uses?: string }) =>
      s.uses?.startsWith("actions/setup-go@"),
    );
    expect(setupGo?.with?.["check-latest"]).toBe(true);

    const integrationStep = testJob.steps.find((s: { run?: string }) =>
      String(s.run ?? "").includes("-tags=integration") && String(s.run ?? "").includes("go test"),
    );
    expect(integrationStep).toBeDefined();
    expect(String(integrationStep?.env?.TEST_DATABASE_URL ?? "")).toContain("127.0.0.1:5432");
  });

  it("security-and-lint job 运行 golangci-lint 与 govulncheck（含 integration tag）", () => {
    const job = cloudCi.jobs["security-and-lint"];
    expect(job).toBeDefined();
    expect(job.defaults?.run?.["working-directory"]).toBe("services/cloud");

    const setupGo = job.steps.find((s: { uses?: string }) =>
      s.uses?.startsWith("actions/setup-go@"),
    );
    expect(setupGo?.with?.["check-latest"]).toBe(true);

    const lintStep = job.steps.find((s: { uses?: string }) =>
      s.uses?.startsWith("golangci/golangci-lint-action@"),
    );
    expect(lintStep).toBeDefined();
    expect(lintStep.with?.["working-directory"]).toBe("services/cloud");
    expect(String(lintStep.with?.args ?? "")).toContain("--build-tags=integration");

    const vulnStep = job.steps.find((s: { run?: string }) =>
      String(s.run ?? "").includes("golang.org/x/vuln/cmd/govulncheck@"),
    );
    expect(vulnStep).toBeDefined();
    expect(String(vulnStep.run ?? "")).toContain("-tags=integration");
  });

  it("所有使用 actions/setup-go 的 workflow 均统一跟踪 1.26.x 最新补丁（check-latest: true）", () => {
    let setupGoCount = 0;
    for (const { name, workflow } of allWorkflows) {
      for (const [jobName, job] of Object.entries(
        workflow.jobs as Record<
          string,
          { steps?: Array<{ uses?: string; with?: Record<string, unknown> }> }
        >,
      )) {
        for (const step of job.steps ?? []) {
          if (!step.uses?.startsWith("actions/setup-go@")) continue;
          setupGoCount += 1;
          expect(step.with?.["go-version"], `${name} :: ${jobName} go-version`).toBe("1.26.x");
          expect(step.with?.["check-latest"], `${name} :: ${jobName} check-latest`).toBe(true);
        }
      }
    }
    expect(setupGoCount).toBeGreaterThanOrEqual(4);
  });
});

describe("deploy-browser-dev.yml 与 deploy-web-dev.yml: push paths 过滤", () => {
  const sharedUpstreamPaths = [
    "packages/app/**",
    "packages/rpc/**",
    "packages/contracts/**",
    "packages/core/**",
    "packages/storage/**",
    "packages/sdk/**",
    "packages/presets/**",
    "packages/i18n/**",
    "package.json",
    "package-lock.json",
    "tsconfig.base.json",
    "turbo.json",
  ];

  it.each([
    [
      "deploy-browser-dev.yml",
      browserDev,
      [...sharedUpstreamPaths, "packages/browser/**", ".github/workflows/deploy-browser-dev.yml"],
      ["packages/web/**", "packages/desktop/**", "packages/server/**", "packages/landing/**", "services/cloud/**", "docs/**"],
    ],
    [
      "deploy-web-dev.yml",
      webDev,
      [...sharedUpstreamPaths, "packages/web/**", ".github/workflows/deploy-web-dev.yml"],
      ["packages/browser/**", "packages/desktop/**", "packages/server/**", "packages/landing/**", "services/cloud/**", "docs/**"],
    ],
  ] as const)("%s 在 dev push 上声明精确展开的完整 paths 白名单", (_name, workflow, requiredPaths, excludedPaths) => {
    const triggers = workflow.on ?? workflow["on"] ?? workflow.true;
    const paths = triggers?.push?.paths as string[] | undefined;
    expect(Array.isArray(paths)).toBe(true);
    expect(paths!.length).toBe(requiredPaths.length);
    for (const entry of paths!) {
      expect(entry.includes("{") || entry.includes("}"), `brace expansion not supported: ${entry}`).toBe(false);
    }
    for (const required of requiredPaths) {
      expect(paths).toContain(required);
    }
    for (const excluded of excludedPaths) {
      expect(paths).not.toContain(excluded);
    }
    expect(triggers?.workflow_dispatch).toBeDefined();
  });
});

describe(".github/dependabot.yml: GitHub Actions 定期更新配置", () => {
  it("托管 github-actions 生态以便自动刷新 SHA 锁定的 Action 版本", () => {
    const dependabot = yaml.load(
      readFileSync(`${repoRoot}/.github/dependabot.yml`, "utf8"),
    ) as { version?: number; updates?: Array<{ "package-ecosystem"?: string; directory?: string }> };
    expect(dependabot.version).toBe(2);
    const actionsEntry = dependabot.updates?.find(
      (u) => u["package-ecosystem"] === "github-actions",
    );
    expect(actionsEntry).toBeDefined();
    expect(actionsEntry?.directory).toBe("/");
  });
});
