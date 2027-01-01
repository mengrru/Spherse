# 阶段 3：迁移 Web Prod（`web.spherse.app`）+ 旧域 301 兜底 + 退役主仓 `gh-pages`

- **日期**：2027-01-02
- **分支**：`chore/migrate-web-prod-and-retire-gh-pages-9d4f`
- **定位**：Spherse 域名迁移总计划（`spherse.mengru.work` → `spherse.app`）阶段 3 / 3（收尾）

## 1. 背景与问题

阶段 1（PR #294）与阶段 2（PR #297）已将 Dev 环境（`dev.spherse.app`、`web-dev.spherse.app`）及官网 Landing（`about.spherse.app`）迁至 Cloudflare Pages。目前仅剩 Web Prod（移动端 PWA）仍托管在主仓 GitHub Pages（`https://spherse.mengru.work/web/`）：

1. **最后一条主仓 `gh-pages` 耦合**：`.github/workflows/deploy-pages.yml` 是全仓唯一仍需 `contents: write` 推送主仓 `gh-pages` 的部署 workflow，由 `build-and-release.yml` 的 `deploy-web` job 触发。
2. **首次上线版本号守卫风险**：现网已发布最新 Desktop 版本为 `v0.7.0`，而 `packages/web/package.json` 占位版本为 `0.1.0`；`packages/web/src/version-guard.tsx` 在 `major.minor` 不一致时会全屏拦截连接。首次上线 `https://web.spherse.app/` 若通过 `main` 手动 `workflow_dispatch` 且未同步版本号，将误阻断现网 `0.7.0` 桌面端用户。
3. **历史遗留清理**：随着四端（`spherse.app`、`dev.spherse.app`、`about.spherse.app`、`web.spherse.app`、`web-dev.spherse.app`）全部独立子域根路径化，主仓内的 `deploy-pages.yml`、`packages/landing/public/CNAME`、`packages/web/pages-assets/404.html`、`packages/landing/src/main.tsx` 重定向脚本、`packages/web` 的 `/dev/web` 子路径兼容逻辑与 `services/cloud/openapi.yaml` 旧域均可彻底收口。

## 2. 目标与非目标

### 目标

1. 新增独立只读 workflow `.github/workflows/deploy-web-prod.yml`，经 Cloudflare Pages Direct Upload 将 Web Prod 部署至 `spherse-web`（自定义域 `https://web.spherse.app/`，Production branch `main`），支持三级版本号解析（显式 `inputs.version` 覆盖 → tag ref → 自动取最新可达 `v*` tag）与统一严格 SemVer 2.0 校验，具备根目录 `404.html` 与 Workbox PWA `_headers`。
2. 删除 `.github/workflows/deploy-pages.yml`，改造 `.github/workflows/build-and-release.yml` 的 `deploy-web` job 联动触发 `deploy-web-prod.yml`（全仓部署 workflow 至此全部零 `contents: write`）。
3. 更新 `packages/app/src/lib/urls.ts`：彻底移除 `LEGACY_SITE_ORIGIN`，Prod `WEB_APP_URL` 切换至 `"https://web.spherse.app/"`（同步更新 `urls.test.ts` 与 `connect-payload.test.ts`）。
4. 清理所有主仓 GitHub Pages 与旧域遗留：
   - 删除 `packages/landing/public/CNAME` 与 `packages/web/pages-assets/404.html`（移除空目录 `packages/web/pages-assets/`）；
   - 清理 `packages/landing/src/main.tsx` 中 `spherse-landing-redirect` 逻辑，精简 `.github/workflows/deploy-landing.yml` 的 `rm -f`（移除不再存在的 `CNAME`，保留 `rm -f ./landing-publish/404.html`）；
   - 精简 `packages/web/src/host-bridge-web.tsx` 与 `packages/web/index.html` 中已废弃的 `/dev/web` 路径判断（删除 `isDevDeployPath`、`resolveScopedStorageKey` 与 `resolveWebChannel` 冗余的 `pathname` 入参），完全由 `__SPHERSE_WEB_ENV__` 区分通道、独立 Origin 隔离 `localStorage`；
   - 更新 `services/cloud/openapi.yaml` 的 server URL 为 `https://api-dev.spherse.app` / `https://api.spherse.app`；
   - 更新 `docs/dev/backlog.md` 移出已解决的「Web 与 landing/browser 同源 `spherse.mengru.work`」子项。
5. 同步更新 `packages/desktop/release-pipeline.test.ts`、各包单测与受影响的 `docs/official/` 权威文档。
6. 给出 100% 兼容 Cloudflare Free 套餐的 `spherse.mengru.work` 301 重定向方案、存量旧 PWA Workbox SW 边界说明与零中断切流步骤。

### 非目标

- 不改动 Browser Prod（`https://spherse.app`）及外部 HTML Sandbox 仓库（`mengrru/spherse-html-sandbox`）的 `gh-pages` 部署机制。
- 不批量改写历史单测中与生产配置无关的 mock URL 夹具（如 `packages/browser/src/__tests__/*`、`services/cloud/internal/*_test.go`）。

## 3. 详细设计

### 3.1 新增 `.github/workflows/deploy-web-prod.yml`

- **触发条件**：`workflow_dispatch`（声明可选 string 入参 `version`，`required: false`、`default: ""`，用于手动显式覆盖版本号，留空则自动解析）。
- **权限、超时与并发**：
  - 顶层 `permissions: { contents: read }`，无任何写权限。
  - `concurrency: { group: cf-pages-web-prod, cancel-in-progress: false }`，job `timeout-minutes: 15`。
- **签出与三级版本号同步**：
  - `actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1`（`fetch-depth: 0`、`fetch-tags: true`），`actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce`（`22.19`），`npm ci`。
  - 版本同步步骤（经 `env:` 传参 `INPUT_VERSION: ${{ inputs.version }}`，严禁 `run:` 内 `${{ }}` 插值）：
    1. 先对 `INPUT_VERSION` trim 空白；若非空则作为显式覆盖（剥离可选前导 `v`）；
    2. 否则若 `GITHUB_REF_TYPE == "tag"`，取 `${GITHUB_REF_NAME#v}`（`build-and-release.yml` 派发时不传 `version`，恒命中此分支）；
    3. 否则执行 `git describe --tags --abbrev=0 --match 'v[0-9]*.[0-9]*.[0-9]*' 2>/dev/null || true` 取最新可达发版 tag 并剥离前缀 `v`；
    4. 三分支汇合后统一做非空判断与严格 SemVer 2.0 正则校验（与 `compare-versions` `validateStrict()` 对齐：`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-((0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)(\.(0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*))?$`），失败则输出 `::error::` 并 `exit 1`（fail-fast，杜绝把 `0.1.0` 或非法版本推至生产）；
    5. 执行 `npm version "${TARGET_VERSION}" --no-git-tag-version --allow-same-version --workspace=packages/web`。
- **构建、Staging 与发布**：
  - `WEB_ENV: prod` 下执行 `npm run build:web`。
  - Stage 至 `./web-publish/`：写入与 `deploy-web-dev.yml` 完全一致的 `_headers`（`/`、`/index.html`、`/manifest.webmanifest` → `no-cache, must-revalidate`；`/sw.js`、`/sw-update-handler.js` → `no-cache, no-store, must-revalidate`；`/assets/*`、`/workbox-*.js` → `public, max-age=31536000, immutable`）与静态根目录 `./web-publish/404.html`（Web 采用 `HashRouter`，根目录 `404.html` 自动阻断所有无效路径与缺失 chunk）。
  - 通过锁 SHA 的 `cloudflare/wrangler-action@9acf94ace14e7dc412b076f2c5c20b8ce93c79cd # v3.15.0` 执行 `pages deploy ./web-publish --project-name=spherse-web --branch=main`。

### 3.2 删除 `deploy-pages.yml` 并更新 `build-and-release.yml` 与 `deploy-landing.yml`

- 删除 `.github/workflows/deploy-pages.yml`。
- `.github/workflows/build-and-release.yml` 的 `deploy-web` job：
  - 将 `Trigger Pages deploy (landing + web)` 改为 `Trigger Web Prod deploy (Cloudflare Pages)`，执行 `gh workflow run deploy-web-prod.yml --repo "${GITHUB_REPOSITORY}" --ref "${GITHUB_REF_NAME}"`；同步更新上方注释。
- `.github/workflows/deploy-landing.yml`：删除 `packages/landing/public/CNAME` 后，staging 行收敛为 `rm -f ./landing-publish/404.html`。

### 3.3 `packages/app`、`packages/web` 与 `packages/landing` 清理

- `packages/app/src/lib/urls.ts`：
  - `WEB_APP_URL = IS_DEV_CLIENT ? "https://web-dev.spherse.app/" : "https://web.spherse.app/"`
  - `DOCS_URL = "https://about.spherse.app/docs"`
  - `DOWNLOAD_PAGE_URL = "https://about.spherse.app/download"`
  - 同步更新 `packages/app/src/lib/urls.test.ts` 与 `packages/app/src/lib/connect-payload.test.ts`（`parseConnectPayload` 保留旧 `spherse.mengru.work` 解析回归用例）。
- `packages/web`：
  - 删除 `packages/web/pages-assets/404.html` 及空目录 `packages/web/pages-assets/`。
  - `packages/web/src/host-bridge-web.tsx`：移除 `isDevDeployPath` 与 `resolveScopedStorageKey`；收敛 `resolveWebChannel(env: { hostname: string; mode: string; buildEnv?: string })` 去掉未使用的 `pathname` 入参；`localStorage` 键名固定为 `spherse:prefs`、`spherse:settings`、`spherse:connection`、`spherse:last-active-project`（由 `web-dev.spherse.app` 与 `web.spherse.app` 独立 Origin 隔离）。
  - `packages/web/index.html`：主题防闪烁脚本直接读取 `localStorage.getItem("spherse:prefs")`。
  - 同步更新 `packages/web/src/__tests__/host-bridge-web.test.tsx`。
- `packages/landing`：
  - 删除 `packages/landing/public/CNAME`。
  - 清理 `packages/landing/src/main.tsx` 中 `spherse-landing-redirect` 的 `sessionStorage` 重定向恢复代码。

### 3.4 `services/cloud/openapi.yaml`、`docs/dev/backlog.md` 与官方文档同步

- `services/cloud/openapi.yaml`：`servers` 更新为 `https://api-dev.spherse.app` 与 `https://api.spherse.app`。
- `docs/dev/backlog.md`：更新「加固凭据存储、RPC 脱敏与 Web 端令牌隔离」条目，移除已完成的子项 ③（收口为 Desktop `safeStorage` 与 RPC 脱敏）。
- `docs/official/`：
  - `docs/official/project-structure.md`：移除 `packages/web/pages-assets/` 目录项。
  - `docs/official/architecture/desktop.md`：更新 MobileAccessPanel prod deeplink（`https://web.spherse.app/#/?...`）与发版 `deploy-web`（触发 `deploy-web-prod.yml` 与 `deploy-browser-prod.yml`）。
  - `docs/official/architecture/frontend.md`、`docs/official/architecture/i18n.md`、`docs/official/data-conventions.md`：仅移除 `web` 已废弃的 `/dev/web` `:dev` 兜底描述，保留 `browser` 壳的 `storageKeyScope()` 子路径隔离描述（与 `packages/browser/src/storage-scope.ts` 保持一致）。

### 3.5 `packages/desktop/release-pipeline.test.ts`

- 更新文件头注释与并发组测试标题（不再提及主仓 `gh-pages` / `deploy-pages.yml`）。
- 移除 `deploy-pages.yml` 加载与测试，新增 `deploy-web-prod.yml` 完整结构测试（`workflow_dispatch` + `version` 入参、`fetch-depth: 0` + `fetch-tags: true`、三级版本解析与严格 SemVer 校验、`_headers`、`404.html`、`wrangler-action` `spherse-web --branch=main` 与 secret 绑定）。
- 同步更新 `deploy-landing.yml` 测试（断言 `rm -f ./landing-publish/404.html` 且不含 `CNAME`）。
- 更新 `build-and-release.yml` `deploy-web` 测试断言为触发 `deploy-web-prod.yml`（不含 `-f include_web=true`）。
- 更新 `allowedWriteJobPermissions`：移出 `deploy-pages.yml`（全仓部署 workflow 全部零 `contents: write`）。
- 更新并发组隔离测试：以 `cf-pages-web-prod`（`cancel-in-progress: false`）替换 `pages-deploy`，断言全仓 6 个独立并发组互异。

## 4. 旧域 `spherse.mengru.work` 301 兜底与零中断切流方案

按 **Step A → Step B → Step C** 严格串行操作：

1. **Step A（先上线 `web.spherse.app`）**：
   - Cloudflare Pages 创建 Direct Upload 项目 `spherse-web`（Production branch = `main`）并绑定 `web.spherse.app`（阿里云 OSS CORS 加 `https://web.spherse.app` 为可选防御项，Web 实际经 Desktop server 代理）。
   - 合入本 PR 至 `dev` 并同步 `main` 后，手动运行 `Deploy Web Prod`（自动解析最新 tag `0.7.0`），验证 `https://web.spherse.app/` 打开、SW 注册于 `/` 且可正常配对现网 `0.7.0` 桌面端。
2. **Step B（切换 `spherse.mengru.work` 301 重定向，100% 兼容 Cloudflare Free 套餐）**：
   - **前置核查**：确认 `mengru.work` Zone 当前 Single Redirect Rules 数量 ≤ 6（Cloudflare Free 套餐上限 10 条），且边缘 Universal SSL 证书为 Active。
   - 在 Cloudflare `mengru.work` Zone → **Rules → Redirect Rules** 按序创建 4 条 301 规则（均勾选 **Preserve query string**；HTTP 301 `Location` 不带 `#` 时浏览器按 RFC 9110 自动保留原 `#/?base=...&token=...`；使用 `lower()` 兼顾大小写容错）：
     1. `http.host eq "spherse.mengru.work" and (lower(http.request.uri.path) eq "/web" or starts_with(lower(http.request.uri.path), "/web/"))` → Static `https://web.spherse.app/`
     2. `http.host eq "spherse.mengru.work" and (lower(http.request.uri.path) eq "/dev/web" or starts_with(lower(http.request.uri.path), "/dev/web/"))` → Static `https://web-dev.spherse.app/`
     3. `http.host eq "spherse.mengru.work" and (lower(http.request.uri.path) eq "/dev/browser" or starts_with(lower(http.request.uri.path), "/dev/browser/"))` → Static `https://dev.spherse.app/`
     4. `http.host eq "spherse.mengru.work"` → Dynamic `concat("https://about.spherse.app", http.request.uri.path)`
   - **DNS 切换**：先**删除** `spherse.mengru.work` 下所有既有 `A` / `AAAA` / `CNAME` 记录（避免旧 GitHub Pages `A` 记录与新 `AAAA` 共存导致 IPv4 流量绕过规则），再新建 **`AAAA spherse.mengru.work → 100::`（Proxied 橙色云朵）**。
   - **已知边界（存量已缓存旧 PWA 的 Workbox SW）**：已访问或已添加到主屏幕的旧手机因 Workbox Cache-First SW 接管导航（且 W3C SW 规范将 `sw.js` 301 视为网络错误而非自动注销），不会自动触发 301；**验收 301 须使用无痕/清缓存浏览器**，存量旧 PWA 手机待下次升级桌面端后扫新码或从 `web.spherse.app` 重新安装即可（如需旧 SW 自动退场，可额外用 Cloudflare Free Worker 仅对 `/web/sw.js` 返回 `410 Gone`）。
3. **Step C（退役主仓 GitHub Pages）**：
   - GitHub 仓库 **Settings → Pages** 解绑 `spherse.mengru.work` 并关闭 GitHub Pages；随后执行 `git push origin --delete gh-pages` 清理远程分支。

## 5. 验证计划

1. 自动验证：全量 `npm run verify`（lint、`check:deps`、`check:docs`、`check:hygiene`、`test:scripts`、Turbo 38/38 build/typecheck/test、`check:i18n`）+ `cd services/cloud && go test -count=1 ./...`。
2. 线上验收：按 §4 Step A/B/C 逐项验收 `web.spherse.app`、老版 Desktop 扫码 301 跳转（无痕浏览器验证 hash/query 保留）与 `about.spherse.app` 回退。
