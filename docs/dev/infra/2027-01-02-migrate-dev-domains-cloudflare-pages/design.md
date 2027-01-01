# 阶段 1：迁移 Dev 环境（`dev.spherse.app` + `web-dev.spherse.app`）至 Cloudflare Pages

- **日期**：2027-01-02
- **分支**：`chore/migrate-dev-domains-cloudflare-pages-4e2a`
- **定位**：Spherse 域名迁移总计划（`spherse.mengru.work` → `spherse.app`）阶段 1 / 3

## 1. 背景与问题

当前 Browser Dev 与 Web Dev 以子路径形式混布在主仓 GitHub Pages（`spherse.mengru.work`）：

- Browser Dev：`https://spherse.mengru.work/dev/browser/`（注入 `SPHERSE_BROWSER_BASE=/dev/browser/`）
- Web Dev：`https://spherse.mengru.work/dev/web/`

该形态存在以下工程问题：

1. **Dev 与 Prod 不同构**：Browser Prod 已迁至 Cloudflare Pages 根路径 `https://spherse.app/`，而 Browser Dev 仍挂在 `/dev/browser/`，导致 `BASE_URL`、Service Worker 作用域、OPFS/localStorage 前缀与缓存策略（GitHub Pages 固定 `max-age=600`，无法自定义 `_headers`）均与 Prod 存在差异。
2. **Cookie 跨站限制**：`services/cloud` Dev 控制面在 `https://api-dev.spherse.app`，Session Cookie 为 `SameSite=Lax; Secure; HttpOnly`；`spherse.mengru.work` 与其跨站，迁至 `dev.spherse.app` 后同属 `spherse.app` 同站。
3. **部署权限与并发耦合**：`deploy-browser-dev.yml` 与 `deploy-web-dev.yml` 均需 `contents: write` 推送主仓 `gh-pages`，与 `deploy-pages.yml` 共用 `pages-deploy` 并发组，且 `deploy-pages.yml` 全量部署时不得不专门从 `gh-pages` 恢复 `dev/web` 与 `dev/browser`。
4. **Web Dev 通道识别依赖子路径**：`packages/web/src/host-bridge-web.tsx` 的 `resolveWebChannel()` 仅检查 `pathname` 是否以 `/dev/web` 开头，迁至独立子域根路径后会被误判为 `"prod"`。

## 2. 目标与非目标

### 目标

1. 将 Browser Dev 迁至 Cloudflare Pages 项目 `spherse-dev`（自定义域 `https://dev.spherse.app/`），与 Browser Prod（`spherse.app`）保持 100% 根路径同构与一致的 `_headers` / `404.html` 缓存策略。
2. 将 Web Dev 迁至 Cloudflare Pages 项目 `spherse-web-dev`（自定义域 `https://web-dev.spherse.app/`），配置适配 Workbox PWA 的 `_headers` 与静态 `404.html`。
3. 清理 Dev 环境对主仓 `gh-pages` 的全部依赖：移除两 dev workflow 的 `contents: write` 与 `pages-deploy` 并发组绑定，同时移除 `deploy-pages.yml` 中 `include_web=true` 时恢复 `gh-pages` `dev/web` / `dev/browser` 的遗留逻辑及 `packages/web/pages-assets/404.html` 的 `/dev/web` 重定向分支。
4. 修复 `packages/web` 在根路径部署下的 `ReleaseChannel` 解析：对齐 `packages/browser`，由构建期注入 `__SPHERSE_WEB_ENV__`。
5. 更新 `packages/app/src/lib/urls.ts`（dev 模式下 `WEB_APP_URL` 指向 `https://web-dev.spherse.app/`）、`services/cloud/cloudflare/wrangler.jsonc`（`env.dev.vars` 的 `ALLOWED_ORIGINS` 与 `ALLOWED_RETURN_PREFIXES` 清理旧域、切换为 `https://dev.spherse.app` 与 `http://localhost:5173`）与 `services/cloud/.env.example`。
6. 同步更新回归测试（`release-pipeline.test.ts`、`host-bridge-web.test.tsx`、`sw-update-handler.test.ts`、`urls.test.ts`、`connect-payload.test.ts`）与 4 份受影响的官方文档（`docs/official/architecture/{desktop,frontend,i18n}.md`、`docs/official/data-conventions.md`）。

### 非目标

- 不改动 Browser Prod（`https://spherse.app`）及 `deploy-browser-prod.yml`。
- 不迁移 HTML Sandbox Dev（继续托管在 `https://htmlsandbox.spherse.app/dev/`，仅更新其 `VITE_SANDBOX_ALLOWED_HOST_ORIGINS` 为 `https://dev.spherse.app`）。
- 不迁移 Landing（`about.spherse.app`，阶段 2）或 Web Prod（`web.spherse.app`，阶段 3），保留 `deploy-pages.yml` 对 `/` 与 `/web/` 的部署。
- 不改动 `services/cloud/cloudflare/wrangler.jsonc` 的 `env.prod` 配置。

## 3. 详细设计

### 3.1 `.github/workflows/deploy-browser-dev.yml`

- **触发条件**：保留现有 `dev` 分支精确 `paths` 白名单与 `workflow_dispatch`。
- **权限**：顶层 `permissions: { contents: read }`，**删除**全部 job 级 `contents: write`。
- **三阶段串行 Job（先发 HTML Sandbox 再发 Browser Dev，同时最小化 `html-sandbox-deploy` 持锁时长）**：
  1. `build`（`timeout-minutes: 15`，`concurrency: { group: browser-dev-build, cancel-in-progress: true }`）：
     - 移除 `SPHERSE_BROWSER_BASE`（默认 `/`）；保持 `BROWSER_ENV: dev`、`VITE_CLOUD_API_BASE_URL: ${{ vars.CLOUD_API_BASE_URL_DEV }}`、`VITE_SANDBOX_ORIGIN: https://htmlsandbox.spherse.app/dev/`。
     - `VITE_SANDBOX_ALLOWED_HOST_ORIGINS` 切换为 `https://dev.spherse.app`（清理已退役的 `spherse.mengru.work`、`i.spherse.app` 与误混入的 `spherse.app`）。
     - Stage 步骤以 `test -f` fail-fast 强校验 `packages/browser/dist/sandbox/bridge.html` 与 `sandbox-sw.js` 存在（去除旧 `has_sandbox` 跳过分支），剥离 `sandbox/` 后分别上传 `browser-dev-sandbox` 与 `browser-dev-publish` 两个 artifact（`retention-days: 1`）。
  2. `deploy-sandbox`（`needs: build`，`timeout-minutes: 10`，`concurrency: { group: html-sandbox-deploy, cancel-in-progress: false }`）：
     - 下载 `browser-dev-sandbox` 至 `./sandbox-publish/dev`，写入 `CNAME`（`htmlsandbox.spherse.app`）与 `.nojekyll`，经 `HTML_SANDBOX_DEPLOY_KEY` 推至 `mengrru/spherse-html-sandbox` 的 `gh-pages`（持锁仅十余秒，不阻塞 `deploy-browser-prod.yml`）。
  3. `deploy-browser`（`needs: deploy-sandbox`，`timeout-minutes: 10`，`concurrency: { group: cf-pages-browser-dev, cancel-in-progress: false }`）：
     - 仅在 `deploy-sandbox` 成功后执行，消除「Browser Dev 已上线而新 Sandbox 尚未就位」的错配窗口与半发布风险。
     - 下载 `browser-dev-publish` 至 `./browser-publish`，现场写入与 Prod 完全一致的 `_headers`（`/`、`/index.html` → `no-cache, must-revalidate`；`/sw.js` → `no-cache, no-store, must-revalidate`；`/assets/*` → `public, max-age=31536000, immutable`）与静态 `404.html`（禁止 Cloudflare Pages SPA 自动回落污染 `/api/projects/*` 虚拟路径）。
     - 使用锁 SHA 的 `cloudflare/wrangler-action@9acf94ace14e7dc412b076f2c5c20b8ce93c79cd # v3.15.0` 执行 `pages deploy ./browser-publish --project-name=spherse-dev --branch=main`。

### 3.2 `.github/workflows/deploy-web-dev.yml`

- **触发条件**：保留现有 `dev` 分支精确 `paths` 白名单与 `workflow_dispatch`。
- **权限与并发**：顶层 `permissions: { contents: read }`（无写权限）；并发组改为 `cf-pages-web-dev`（`cancel-in-progress: false`）。
- **构建与发布**：
  - 保持 `WEB_ENV: dev` 与 `npm run build:web`。
  - Stage 至 `./web-publish/`，**不再复制**供 `spherse.mengru.work` Landing 共用的 `packages/web/pages-assets/404.html`；写入静态 `404.html` 与 `_headers`：
    - `/`、`/index.html`、`/manifest.webmanifest`：`Cache-Control: no-cache, must-revalidate`
    - `/sw.js`、`/sw-update-handler.js`：`Cache-Control: no-cache, no-store, must-revalidate`
    - `/assets/*`、`/workbox-*.js`：`Cache-Control: public, max-age=31536000, immutable`
  - 使用 `cloudflare/wrangler-action@9acf94ace14e7dc412b076f2c5c20b8ce93c79cd # v3.15.0` 执行 `pages deploy ./web-publish --project-name=spherse-web-dev --branch=main`。

### 3.3 `.github/workflows/deploy-pages.yml` 与 `packages/web/pages-assets/404.html`

- `deploy-pages.yml`：`include_web=true` 全量部署不再从 `origin/gh-pages` 拉取恢复 `dev/web` 与 `dev/browser`，删除对应 `git ls-remote` / `git fetch` / `git archive` 代码段。下次发版全量部署（`keep_files: false`）将自然清除 `gh-pages` 遗留的 `dev/` 目录。
- `packages/web/pages-assets/404.html`：路径匹配正则由 `/^\/(dev\/)?web\/?$/` 收敛为 `/^\/web\/?$/`（仅服务尚未迁移的 Web Prod）。

### 3.4 `packages/web` 根路径 Dev 通道识别

- `packages/web/vite.config.ts`：`define` 新增 `__SPHERSE_WEB_ENV__: JSON.stringify(process.env.WEB_ENV ?? "")`（与 `packages/browser/vite.config.ts` 对齐；`packages/web/turbo.json` 已声明 `WEB_ENV` 缓存输入）。
- `packages/web/vitest.config.ts`：`define` 补齐 `__SPHERSE_WEB_ENV__: JSON.stringify("")`。
- `packages/web/src/host-bridge-web.tsx`：
  - 新增类型声明 `declare const __SPHERSE_WEB_ENV__: string | undefined;`。
  - `resolveWebChannel` 在单一对象入参 `env` 上新增可选属性 `buildEnv?: string`，默认经 `typeof __SPHERSE_WEB_ENV__ !== "undefined" ? __SPHERSE_WEB_ENV__ : ""` 防御性读取，判定 `buildEnv === "dev" || isDevDeployPath(env.pathname)` 返回 `"dev"`（与 `packages/browser/src/channel.ts` 完全同构）。
- `localStorage` 键名与 `packages/web/index.html`：在 `https://web-dev.spherse.app/`（`pathname === "/"`）下，独立 Origin 已提供完整隔离，前后端一致使用无后缀 `spherse:prefs` / `spherse:connection` / `spherse:last-active-project`；保留 `isDevDeployPath` 作为子路径部署的兜底兼容，待阶段 3 统一评估清理。

### 3.5 `packages/app/src/lib/urls.ts`

- 将 `IS_DEV_CLIENT` 下的 `WEB_APP_URL` 切换为 `"https://web-dev.spherse.app/"`。
- `PROD` 模式 `WEB_APP_URL`、`DOCS_URL`、`DOWNLOAD_PAGE_URL` 维持 `https://spherse.mengru.work/...`，留待阶段 2/3。

### 3.6 `services/cloud/cloudflare/wrangler.jsonc` 与 `services/cloud/.env.example`

- `wrangler.jsonc` `env.dev.vars`：
  - `ALLOWED_ORIGINS`：`"https://dev.spherse.app,http://localhost:5173"`
  - `ALLOWED_RETURN_PREFIXES`：`"https://dev.spherse.app/,http://localhost:5173/"`
- `services/cloud/.env.example`：同步更新示例为 `http://localhost:5173,https://dev.spherse.app` 与 `http://localhost:5173/,https://dev.spherse.app/`。
- `services/cloud/internal/config/config.go` 取 `ALLOWED_RETURN_PREFIXES` 首项作为 `DefaultReturnTo`，`https://dev.spherse.app/` 置首保证空 `return_to` 回跳至 Browser Dev。
- 本 PR 合入 `dev` 分支后，`.github/workflows/deploy-cloud-dev.yml`（监听 `services/cloud/**`）将自动部署更新至 `api-dev.spherse.app`。

### 3.7 官方文档同步范围

- `docs/official/architecture/desktop.md`：更新 MobileAccessPanel dev deeplink（`https://web-dev.spherse.app/#/?...`）、browser 单实例锁与 `_headers` 说明。
- `docs/official/architecture/frontend.md`：更新 web 壳 dev 独立子域根路径与 `WEB_ENV` 通道说明。
- `docs/official/architecture/i18n.md`：更新 web / browser `localStorage` 隔离说明。
- `docs/official/data-conventions.md`：更新 web / browser 应用级数据隔离说明。

## 4. 风险与外部依赖

- **前置人工控制台依赖**：
  - 合入 `dev` 前须在 Cloudflare Pages 建好 `spherse-dev`（绑定 `dev.spherse.app`）与 `spherse-web-dev`（绑定 `web-dev.spherse.app`），**两项目的 Production branch 必须均设为 `main`**（例如 `wrangler pages project create spherse-dev --production-branch=main`），否则 workflow 的 `--branch=main` 会落入 Preview 部署导致自定义域不更新。
  - 确认仓库 `CLOUDFLARE_API_TOKEN` 持有账户级 `Cloudflare Pages: Edit` 权限，可部署上述新建项目。
  - 向阿里云 OSS `mengru-open-source` CORS 添加 `https://dev.spherse.app`（Browser 市场必需）与 `https://web-dev.spherse.app`（防线，可选顺手添加 `about.spherse.app`、`web.spherse.app`）。
- **合入切换窗口**：
  - 合入 `dev` 后 `deploy-browser-dev.yml`、`deploy-web-dev.yml`、`deploy-cloud-dev.yml` 三路并行执行；`deploy-cloud-dev.yml` 构建推送容器通常慢于 Cloudflare Pages，**线上验收 `dev.spherse.app` OAuth 前须等待 `deploy-cloud-dev.yml` 成功**。
  - 在下次 `main` 发版全量覆盖 `gh-pages`（或手动清理 `gh-pages` 的 `dev/` 目录）之前，旧地址 `spherse.mengru.work/dev/*` 处于冻结停用态（不再获白名单放行）。
- **现有 dev 本地数据**：Browser Dev 与 Web Dev 切换 Origin 后，原 `spherse.mengru.work/dev/*` 下的 OPFS 与 `localStorage` 不会跨 Origin 迁移（dev 仅内部自用，可接受；如需保留可通过 Browser ZIP 导出导入）。

## 5. 验证计划

1. 自动验证：全量 `npm run verify`（覆盖 lint、deps、docs、hygiene、scripts、全 workspace build/typecheck/test 与 i18n，涵盖 `release-pipeline.test.ts`、`packages/web`、`packages/app` 与 `packages/browser` 单测）+ `services/cloud` Go 单测。
2. 合入 `dev` 且三条 dev workflow 均绿后线上验收：
   - `https://dev.spherse.app/` 响应头 `Cache-Control: no-cache, must-revalidate`，SW 注册于 `/`；市场加载、HTML 沙箱卡片与 GitHub OAuth 登录回跳正常。
   - `https://web-dev.spherse.app/` 正常加载，PWA 标题/manifest 为 `Spherse Dev`，扫码/深链可连接本地桌面端。
