# 阶段 2：迁移 Landing 官网（`about.spherse.app`）至 Cloudflare Pages

- **日期**：2027-01-02
- **分支**：`chore/migrate-landing-about-cloudflare-pages-7b9c`
- **定位**：Spherse 域名迁移总计划（`spherse.mengru.work` → `spherse.app`）阶段 2 / 3

## 1. 背景与问题

阶段 1（PR #294）已将 Browser Dev 与 Web Dev 迁至 Cloudflare Pages（`dev.spherse.app`、`web-dev.spherse.app`）。当前官网 Landing（`packages/landing`）仍托管在 GitHub Pages（`https://spherse.mengru.work/`），与 Web Prod（`/web/`）共用 `.github/workflows/deploy-pages.yml`：

1. **域名不统一**：官网、文档与下载页仍指向 `spherse.mengru.work`，未归拢到 `spherse.app` 品牌域体系。
2. **SPA 路由与缓存受限**：`packages/landing` 使用 `BrowserRouter`（`/explore`、`/download`、`/docs`、`/docs/:docId`），在 GitHub Pages 上依赖 `404.html` + `sessionStorage` 二次重定向；且 GitHub Pages 固定 10 分钟缓存、无法对 `/assets/*` 与 HTML 分别设 `Cache-Control`。
3. **部署耦合**：`deploy-pages.yml` 将「`main` push 自动部署 Landing」与「发版 `workflow_dispatch(include_web=true)` 部署 Web Prod 到 `gh-pages`」混在同一 workflow，并要求 `contents: write`。

## 2. 目标与非目标

### 目标

1. 新增独立只读 workflow `.github/workflows/deploy-landing.yml`，将 `packages/landing` 部署到 Cloudflare Pages 项目 `spherse-about`（自定义域 `https://about.spherse.app`，Production branch `main`），启用 Cloudflare Pages 原生 SPA 路由模式、`/assets/404.html` 缺失 chunk 隔离与精细 `_headers` 缓存策略。
2. 将现有 `.github/workflows/deploy-pages.yml` 收敛为 `workflow_dispatch` 专用（移除 `main` push 触发，简化 `keep_files` 与过时注释），仅服务阶段 3 之前由 `build-and-release.yml` 触发的 Web Prod（`spherse.mengru.work/web/`）发布。
3. 更新 `packages/app/src/lib/urls.ts`：`DOCS_URL` 切换至 `https://about.spherse.app/docs`，`DOWNLOAD_PAGE_URL` 切换至 `https://about.spherse.app/download`（更贴合桌面端「前往下载页」按钮与 README 入口）。
4. 更新根 `README.md`、`README.en.md`、`packages/landing/README.md`、`AGENTS.md` 及 `docs/official/` 中关于官网域名与托管平台的描述。
5. 同步更新 `packages/desktop/release-pipeline.test.ts` 与 `packages/app/src/lib/urls.test.ts` 回归断言。

### 非目标

- 不迁移 Web Prod（`https://spherse.mengru.work/web/` 保留至阶段 3），不改动 `packages/app/src/lib/urls.ts` 中 Prod `WEB_APP_URL`。
- 不改动 `.github/workflows/build-and-release.yml`。
- 不删除 `packages/landing/public/CNAME` 与 `packages/landing/src/main.tsx` 中的 `spherse-landing-redirect` 逻辑（阶段 3 退役 `gh-pages` 时一并清理，防止阶段 2–3 期间发版破坏 `spherse.mengru.work/web/` 自定义域名绑定）。

## 3. 详细设计

### 3.1 新增 `.github/workflows/deploy-landing.yml`

- **触发条件**：
  - `push` 到 `main` 分支，精确 `paths` 白名单：`packages/landing/**`、`packages/i18n/**`、`package.json`、`package-lock.json`、`tsconfig.base.json`、`turbo.json`、`.github/workflows/deploy-landing.yml`。
  - `workflow_dispatch`（用于首次合入 `dev` 后人工验收或 `main` 分支手工重刷）。
- **权限、超时与并发**：
  - 顶层 `permissions: { contents: read }`，无任何写权限。
  - `concurrency: { group: cf-pages-landing, cancel-in-progress: false }`，job 声明 `timeout-minutes: 15`。
- **构建与发布**：
  - `actions/checkout`（`fetch-depth: 1`）+ `actions/setup-node`（`22.19`）+ `npm ci`（均锁 40 位 SHA）。
  - 注入 `VITE_OSS_MANIFEST_URL: ${{ vars.OSS_PUBLIC_BASE_URL }}/spherse/latest.json` 与 `VITE_OSS_PUBLIC_BASE_URL: ${{ vars.OSS_PUBLIC_BASE_URL }}`，执行 `npm run build:landing`。
  - Stage 至 `./landing-publish/`：
    - 复制 `packages/landing/dist/.` 至 `./landing-publish/`；
    - 执行 `rm -f ./landing-publish/CNAME ./landing-publish/404.html`：剥离 `gh-pages` 遗留的 `CNAME`，并**显式确保根目录不存在 `404.html`** 以激活 Cloudflare Pages 原生 SPA 模式（`/explore`、`/download`、`/docs`、`/docs/:docId` 均以 HTTP 200 直接返回 `index.html`，无需客户端重定向，且不写会引发循环告警的 `/* /index.html 200` `_redirects`）。
    - **缺失懒加载 chunk 隔离**：写入 `./landing-publish/assets/404.html`（静态 404 页），确保跨发布期间请求不存在的旧哈希 `/assets/*.js` 返回真实 HTTP 404，避免 SPA 模式将其回退为 HTTP 200 `index.html` 并被 `/assets/*` `immutable` 头长期污染缓存。
    - 写入 `./landing-publish/_headers`（显式分路径声明，避免 `/*` 与 `/assets/*` 叠加产出重复 `Cache-Control` 响应头）：
      - `/`、`/index.html`、`/explore`、`/explore/`、`/download`、`/download/`、`/docs`、`/docs/*`：`Cache-Control: no-cache, must-revalidate`
      - `/assets/*`：`Cache-Control: public, max-age=31536000, immutable`
      - `public/` 下无内容哈希的静态资源（`/screenshots/*`、`/themes/*`）**故意不设 `immutable`**，沿用 Cloudflare Pages 默认再验证策略以便更新即时生效。
  - 使用锁 SHA 的 `cloudflare/wrangler-action@9acf94ace14e7dc412b076f2c5c20b8ce93c79cd # v3.15.0` 执行 `pages deploy ./landing-publish --project-name=spherse-about --branch=main`。

### 3.2 收敛 `.github/workflows/deploy-pages.yml`

- 删除 `on.push`（`branches: [main]`）触发器，仅保留 `on.workflow_dispatch`（含 `include_web` 布尔入参，默认 `false`）。
- 同步清理过时的 `main push` 注释，将 `keep_files` 简化为 `${{ !inputs.include_web }}`。
- 保留现有 `permissions`、`concurrency: pages-deploy` 与 `landing + /web/` 构建发布逻辑，保证阶段 3 之前发版仍可无缝刷新 `spherse.mengru.work/web/`。

### 3.3 `packages/app/src/lib/urls.ts` 与测试

- 将 `SITE_ORIGIN` 拆分为 `LEGACY_SITE_ORIGIN = "https://spherse.mengru.work"`（仅服务阶段 3 待迁的 Prod `WEB_APP_URL`）与 `ABOUT_SITE_ORIGIN = "https://about.spherse.app"`：
  - `DOCS_URL = "https://about.spherse.app/docs"`
  - `DOWNLOAD_PAGE_URL = "https://about.spherse.app/download"`
  - `WEB_APP_URL` 保持 dev `https://web-dev.spherse.app/`、prod `https://spherse.mengru.work/web/`。
- 更新 `packages/app/src/lib/urls.test.ts`，在默认与 `MODE=development` 下均断言 `DOCS_URL` 与 `DOWNLOAD_PAGE_URL` 恒指向 `about.spherse.app`。

### 3.4 文档与 README 同步

- `README.md`、`README.en.md`：桌面客户端下载页链接由 `https://spherse.mengru.work/download` 更新为 `https://about.spherse.app/download`。
- `AGENTS.md`、`packages/landing/README.md`、`docs/official/architecture/index.md`、`docs/official/project-structure.md`：更新 `packages/landing` 托管说明为 Cloudflare Pages（`about.spherse.app`）。
- `docs/official/architecture/desktop.md`：补充独立 `deploy-landing.yml` 说明（单开子项，控制 bullet 长度符合 `check:docs` 预算）。

### 3.5 `packages/desktop/release-pipeline.test.ts`

- 更新 `deploy-pages.yml` 测试：断言不再声明 `push` 触发器，仅保留 `workflow_dispatch`（`include_web` 默认 `false`）与 `keep_files: ${{ !inputs.include_web }}` 供发版触发。
- 新增 `deploy-landing.yml` 测试：断言 `main` push 精确 `paths` 白名单与 `workflow_dispatch`、独立并发组 `cf-pages-landing`、只读权限（不入写权限白名单）、`rm -f` 清除根目录 `CNAME` 与 `404.html`、写入 `./landing-publish/assets/404.html`、`_headers` 关键路由与 `/assets/*` 缓存头、以及 `wrangler-action` 的 `spherse-about --branch=main` 与 secret 绑定。

## 4. 风险与外部依赖

- **前置人工控制台依赖**：
  - 在 Cloudflare Pages 创建 Direct Upload 项目 `spherse-about`（**Production branch 必须设为 `main`**）并绑定自定义域 `about.spherse.app`。
  - 确认阿里云 OSS `mengru-open-source` CORS 允许来源包含 `https://about.spherse.app`（`packages/landing` 的 `release.ts` 与 `changelog.ts` 在浏览器内直接 `fetch` OSS 的 `latest.json` 与 `changelog.json`）。
- **分支发布与运维红线**：
  - `deploy-landing.yml` 的 `push` 监听 `main` 分支，PR 合入 `dev` 后不会自动触发；首次验收可在 `dev` 上手动 `workflow_dispatch`，但 **`about.spherse.app` 正式对外服务后，手动 `workflow_dispatch` 仅限在 `main` 分支触发**（因命令固定 `--branch=main`，在非 `main` 分支触发会覆盖生产站）。
- **阶段 2→3 过渡期 `spherse.mengru.work/` 冻结窗口**：
  - 移除 `deploy-pages.yml` 的 `main` push 后，日常修改 Landing 只更新 `about.spherse.app`，旧域 `spherse.mengru.work/` 在两次 tag 发版之间保持冻结（发版时仍随 `include_web=true` 顺带刷新）；老版桌面端访问旧域仍可用，且下载页动态拉取 OSS `latest.json`/`changelog.json` 不受静态页冻结影响，待阶段 3 退役 `gh-pages` 时一并配置旧域 301。

## 5. 验证计划

1. 自动验证：全量 `npm run verify`（lint、`check:deps`、`check:docs`、`check:hygiene`、`test:scripts`、Turbo 全量 build/typecheck/test 与 `check:i18n`）。
2. 线上验收（手动 dispatch `deploy-landing.yml` 后）：
   - 直访 `https://about.spherse.app/`、`/explore`、`/download`、`/docs`、`/docs/tailscale` 均返回 HTTP 200 且无闪烁重定向；
   - 请求不存在的 chunk（如 `https://about.spherse.app/assets/nonexistent.js`）返回真实 HTTP 404（不被 SPA 回退为 `200 index.html`）；
   - 响应头检查：HTML 路由 `Cache-Control: no-cache, must-revalidate`、`/assets/*` `immutable`；
   - `/download` 页正常拉取 OSS `latest.json` 与 `changelog.json`（无 CORS 报错）。
