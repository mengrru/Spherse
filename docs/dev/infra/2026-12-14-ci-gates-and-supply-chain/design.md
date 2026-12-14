# PR CI 门禁补齐与 CI 供应链安全加固设计

- 日期：2026-12-14
- 状态：Approved（已通过 subagent review 并吸收全部反馈）
- 关联：`docs/dev/backlog.md`（「补齐 PR CI 门禁盲区」「加固 CI 供应链安全门禁」）、`docs/dev/infra/2026-12-14-turborepo-build-orchestration/design.md`

---

## 1. 背景与目标

当前仓库 10 个 GitHub Actions workflow（`.github/workflows/*.yml`）在 PR 质量门禁与 CI 供应链安全两方面存在以下缺口：

### 1.1 PR CI 门禁盲区

1. **Browser E2E 游离于 CI 之外**：`packages/browser/e2e/browser-runtime.spec.ts` 包含 6 条 Playwright 端到端用例（Worker 启动、无 SW/SharedWorker 降级 DedicatedWorker、ZIP 导出与重导入、Web Locks 单标签抢占、SW 预览资源与 Range 校验、文件树/UI SDK 上传至 OPFS），但从未接入任何 PR CI；而 `e2e.yml` 当前仅跑 `macos-latest` 上的 Electron E2E，且对仅修改 `services/cloud/**` 或 `packages/landing/**` 的 PR 也会触发昂贵的 macOS runner。
2. **`services/cloud` Postgres 集成测试未在 CI 运行**：`services/cloud` 已有 2 个 `//go:build integration` 测试文件（`internal/db/integration_test.go` 覆盖迁移幂等与 `sessions` 租约/CAS；`internal/credits/store_integration_test.go` 覆盖微积分账本发放/预扣/结算/过期回收/守恒），但 `cloud-ci.yml` 既无 Postgres service 容器也未传 `-tags=integration`，且缺失 `timeout-minutes`。
3. **Dev 部署 workflow 缺 `paths:` 过滤**：`deploy-browser-dev.yml` 与 `deploy-web-dev.yml` 在 `dev` 分支任意 push（包括纯文档、`services/cloud`、`packages/desktop`、`packages/landing` 变更）均会触发完整构建与 `gh-pages`（及 HTML sandbox 跨仓）部署，浪费 runner 分钟并制造部署噪音。
4. **`docs-only` 过滤小缺口**：PR #223 已将 `pr-build.yml` 与 `e2e.yml` 的 `docs-only` 正则收紧并避免放过 `packages/presets/**/*.md` 与 `packages/landing/src/content/**/*.md`，但嵌套子目录 README（如 `services/cloud/cloudflare/README.md`）仍未放行。

### 1.2 CI 供应链安全缺口

1. **过度宽泛的顶层写权限**：`build-and-release.yml`、`deploy-pages.yml` 与 `deploy-web-dev.yml` 在 workflow 顶层声明 `permissions: contents: write`。在 `build-and-release.yml` 中，实际仅 `create-release` 与 `build` 需要写 GitHub Release，`verify`、`publish-oss`、`publish-changelog` 均只需只读权限。
2. **外部二进制裸下载无校验**：`build-and-release.yml` 的 `publish-oss` 与 `publish-changelog` 两处直接 `curl` 下载 `ossutil/1.7.18/ossutil64` 并 `chmod +x` 执行，无 SHA256 校验。
3. **Shell 表达式直接插值风险**：全仓共 7 个 step（15 处）在 `run:` shell 脚本中直接拼接 `${{ ... }}`（`build-and-release.yml` 6 个 step 14 处，`deploy-pages.yml` 1 个 step 1 处），违反 GitHub Actions 安全最佳实践，存在命令注入面。
4. **Action 全部使用可变 tag 引用**：10 个 workflow 全部通过移动 tag（`@v7`/`@v5`/`@v4`/`@v3`）引用 8 个官方/第三方 Action，缺乏 commit SHA 不可变锁定与自动版本更新机制。
5. **缺少依赖漏洞与 Go 静态分析门禁**：Node 侧无 `npm audit` 检查；Go 侧（`services/cloud`）缺少 `govulncheck` 与 `golangci-lint`。同时实测发现：
   - 根 `package-lock.json` 生产依赖（`npm audit --omit=dev`）当前存在 10 条存量漏洞（1 critical + 7 high + 2 moderate，全量含 dev 依赖为 49 条）；
   - `services/cloud/go.mod` 声明 `go 1.26.2`，若 CI 用 `go-version-file` 锁死旧补丁版 `1.26.2`，`govulncheck` 会报出 25 条已在 `go1.26.12` 修复的标准库漏洞，而生产镜像 `services/cloud/Dockerfile` 实际使用的是 `golang:1.26-alpine`（跟踪 `1.26.x` 最新补丁版）。

### 目标

1. 补齐全部 4 项 PR CI 门禁盲区（Browser E2E 接入与路径分流、`cloud-ci` Postgres 集成测试与超时、`deploy-{browser,web}-dev.yml` 精确 `paths:`、`docs-only` 嵌套 README 补齐）。
2. 完成全仓 10 个 workflow 的供应链安全加固（最小权限收敛、`ossutil` SHA256 校验、全仓零 `run:` 内 `${{ }}` 插值、全部 Action 锁 40 位 commit SHA + `# vX.Y.Z` 注释 + `.github/dependabot.yml`）。
3. 接入 Node `npm audit`（按既定策略：不动 `package-lock.json`，以 `--omit=dev --audit-level=high` 非阻断告警 + Step Summary 上线，存量漏洞收口单列 backlog）与 Go `govulncheck` + `golangci-lint`（`cloud-ci.yml` 阻断门禁）。
4. 扩展 `packages/desktop/release-pipeline.test.ts` 与更新 `packages/desktop/electron-builder.config.test.ts`，用结构断言锁死上述全部门禁与安全不变量，防止后续回归。

### 非目标

- 不在本 PR 中修改 `package-lock.json` 或升级业务运行时 npm 依赖（存量 prod 漏洞收口与切换硬阻断拆为独立 backlog 条目）。
- 不调整 `packages/desktop` Electron E2E 的用例内容或 runner 平台（继续保持 `macos-latest`）。
- 不修改 `services/cloud/go.mod` 的最低 Go 版本声明（保持 `go 1.26.2`，兼容本地已装 Go 1.26.2 的开发机）。

---

## 2. 详细设计

### 2.1 `docs-only` 与 `e2e.yml` 双路 E2E 分流

#### `docs-only` 正则统一

`pr-build.yml` 与 `e2e.yml` 的 `changes` job 统一使用：

```bash
changed=$(git diff --name-only "$BASE_SHA"...HEAD)
non_docs=$(printf '%s\n' "$changed" | grep -vE '^$|^docs/|^AGENTS\.md$|^README(\.[^/]+)?\.md$|^(packages|services)/[^/]+(/[^/]+)*/README\.md$|^\.agents/|^\.opencode/' || true)
```

与现行规则相比，唯一扩展是将 `^(packages|services)/[^/]+/README\.md$` 放宽为 `^(packages|services)/[^/]+(/[^/]+)*/README\.md$`，以放行 `services/cloud/cloudflare/README.md` 等嵌套子目录 README；已核实 `packages/presets/` 与 `packages/landing/` 下所有参与编译的 `.md` 文件均为 `SKILL.md`、`*template*.md`、`assistant.md`、`tailscale.*.md`，无一命名为 `README.md`。

> 注意：在 `pr-build.yml` 中保持 `if printf '%s\n' "$changed" | grep -vE '...' >/dev/null;` 写法（或同样提取 `non_docs`），保证 `release-pipeline.test.ts` 的 `extractDocsOnlyRegex` 与 pipefail 安全断言持续成立。

#### `e2e.yml` 路径分流与 `browser-e2e` job

`e2e.yml` 的 `changes` job 统一使用 `runs-on: ubuntu-24.04`，在 `outputs` 中声明三个布尔值（`docs-only`、`run-desktop-e2e`、`run-browser-e2e`），且所有管道匹配均禁止 `grep -q`（统一使用 `grep -E '...' >/dev/null` 规避 `set -o pipefail` 下的 SIGPIPE 141 静默误判）：

- `docs-only`：非空 `non_docs` 时为 `false`，否则 `true`；
- `run-desktop-e2e`：`non_docs` 命中 Desktop 依赖链时为 `true`；
- `run-browser-e2e`：`non_docs` 命中 Browser 依赖链时为 `true`。

同步将既有 `e2e`（Electron）job 的条件从 `needs.changes.outputs.docs-only == 'false'` 收紧为 `needs.changes.outputs.docs-only == 'false' && needs.changes.outputs.run-desktop-e2e == 'true'`。

依据 `turbo.json` 与全部 12 个 workspace 的实测依赖图（DAG）：

| 目标 job | 依赖链正则（作用于 `$non_docs`） | 被跳过的无关变更示例 |
|---|---|---|
| `e2e`（Electron, `macos-latest`） | `^(packages/(desktop\|app\|server\|rpc\|contracts\|core\|sdk\|presets\|i18n)/\|scripts/\|package\.json$\|package-lock\.json$\|tsconfig\.base\.json$\|turbo\.json$\|\.nvmrc$\|\.github/workflows/e2e\.yml$)` | `services/cloud/**`、`packages/landing/**`、`packages/web/**`、`packages/browser/**`、其他 workflow |
| `browser-e2e`（Playwright, `ubuntu-24.04`） | `^(packages/(browser\|app\|rpc\|contracts\|core\|sdk\|presets\|i18n)/\|scripts/\|package\.json$\|package-lock\.json$\|tsconfig\.base\.json$\|turbo\.json$\|\.nvmrc$\|\.github/workflows/e2e\.yml$)` | `services/cloud/**`、`packages/landing/**`、`packages/web/**`、`packages/desktop/**`、`packages/server/**`、其他 workflow |

`browser-e2e` job 规格：

- `needs: changes`
- `if: needs.changes.outputs.docs-only == 'false' && needs.changes.outputs.run-browser-e2e == 'true'`
- `runs-on: ubuntu-24.04`
- `timeout-minutes: 20`
- `env`: `TURBO_CACHE_DIR: .turbo/cache`、`TURBO_CONCURRENCY: "2"`
- 步骤：
  1. `actions/checkout`（SHA 锁定）
  2. `actions/setup-node`（SHA 锁定，`node-version: 22.19`，`cache: npm`）
  3. `npm ci`
  4. `actions/cache`（SHA 锁定，路径 `.turbo/cache`，key `turbo-browser-e2e-${{ runner.os }}-${{ github.head_ref || github.ref_name }}-${{ github.sha }}`，并配 `restore-keys` 逐级回退 `turbo-browser-e2e-${{ runner.os }}-${{ github.head_ref || github.ref_name }}-` → `turbo-browser-e2e-${{ runner.os }}-`）
  5. `npx playwright install chromium --only-shell`（与 `pr-build.yml` 保持一致；Playwright 1.60 无头模式默认使用 `chromium-headless-shell`）
  6. `npm run test:e2e --workspace=packages/browser`（`pretest:e2e` 经 `turbo run build --filter=@spherse/browser...` 构建，直接复用 Turbo 缓存，随后执行 `playwright test -c playwright.config.ts`）

### 2.2 `cloud-ci.yml`：Postgres 集成测试 + `govulncheck` + `golangci-lint`

#### Go 工具链版本策略

- `services/cloud/Dockerfile` 使用 `golang:1.26-alpine`（最新 1.26.x 补丁版，当前为 `1.26.12`）。
- 将 `cloud-ci.yml`（以及 `deploy-cloud-dev.yml` / `deploy-cloud-prod.yml`）中 `actions/setup-go` 的 `go-version-file: services/cloud/go.mod` 改为 `go-version: "1.26.x"` + **`check-latest: true`**（保留 `cache-dependency-path: services/cloud/go.sum`）。显式开启 `check-latest: true` 至关重要：`setup-go` 默认 `check-latest: false`，会优先命中 runner 本地缓存的旧 `1.26.y` 导致 `govulncheck` 误报历史已修 stdlib CVE。此举既不改动 `go.mod` 最低版本（`go 1.26.2`）以免打断本地开发机，又让 CI 与生产容器镜像保持最新 `1.26.x` 补丁同步。

#### 双并行 job 结构

1. **`test` job**（`runs-on: ubuntu-24.04`，`timeout-minutes: 20`）
   - 挂载 `services.postgres`：
     - `image: postgres:16-alpine`
     - `env`: `POSTGRES_USER: spherse`、`POSTGRES_PASSWORD: spherse_ci_password`、`POSTGRES_DB: spherse_test`
     - `ports: ["5432:5432"]`
     - `options: --health-cmd "pg_isready -h 127.0.0.1 -U spherse -d spherse_test" --health-interval 10s --health-timeout 5s --health-retries 5 --health-start-period 5s`（显式指定 `-h 127.0.0.1 -U -d`，规避 `postgres:16-alpine` 首次 `initdb` 阶段仅监听 Unix socket 时裸 `pg_isready` 提前返回健康的竞态）
   - 步骤（`defaults.run.working-directory: services/cloud`）：
     - `Go vet`: `go vet -tags=integration ./...`（覆盖集成测试源码）
     - `Go test (unit + Postgres integration, race)`:
       - `env`: `TEST_DATABASE_URL: postgres://spherse:spherse_ci_password@127.0.0.1:5432/spherse_test?sslmode=disable`
       - 命令：`go test -race -tags=integration -count=1 ./...`（单步覆盖全部单元测试与现有/未来所有子包的 `//go:build integration` 测试；`db.Migrate` 已使用 `pg_advisory_xact_lock`，多包并发迁移安全）
     - `Build binary`: `go build ./...`
     - `Verify Docker build`: `docker build -t spherse-cloud:ci .`

2. **`security-and-lint` job**（`runs-on: ubuntu-24.04`，`timeout-minutes: 15`，`defaults.run.working-directory: services/cloud`）
   - 不拉起 Postgres 容器，与 `test` 并行运行：
     - `actions/checkout`（SHA 锁定）
     - `actions/setup-go`（SHA 锁定，`go-version: "1.26.x"`，`check-latest: true`，`cache-dependency-path: services/cloud/go.sum`）
     - `golangci/golangci-lint-action`（SHA 锁定 `@v9.3.0`，`version: v2.16.0`，`working-directory: services/cloud`，`args: --build-tags=integration`）
     - `Vulnerability check (govulncheck)`: `go run golang.org/x/vuln/cmd/govulncheck@v1.11.0 -tags=integration ./...`（阻断门禁，已本地实测在 `go1.26.12` 下 0 漏洞通过）

#### `services/cloud/.golangci.yml` 与存量 4 处 staticcheck 修复

新建 `services/cloud/.golangci.yml`（v2 格式，声明 `run.build-tags: [integration]` 保证本地与 CI 一致），启用稳定核心 linter：`govet`、`errcheck`、`staticcheck`、`ineffassign`、`unused`。
本地实测 `golangci-lint v2.16.0` 在 `--build-tags=integration` 下仅报 4 处 `staticcheck` 问题，一并清理使其零告警通过：

1. `services/cloud/internal/supabase/client_test.go:27-39`（`SA1019`）：Go 1.26 废弃 `ecdsa.PublicKey.X/Y`，改用 `priv.PublicKey.Bytes()`（返回 `([]byte, error)`，标准 SEC1 未压缩格式 `0x04 || X(32B) || Y(32B)`）校验 `error` 与长度后切片提取 `x`/`y`，同时移除不再使用的 `pad32` 辅助函数（避免触发 `unused` / `errcheck`）。
2. `services/cloud/internal/session/manager.go:558`（`QF1001`）：`!(allowHTTP && scheme == "http")` 简化为 `(!allowHTTP || scheme != "http")`。
3. `services/cloud/internal/credits/service_test.go:147`（`QF1003`）：`if/else if` 链改为 `switch res.status`。

### 2.3 `deploy-browser-dev.yml` 与 `deploy-web-dev.yml` 精确 `paths:` 过滤

基于实测 workspace DAG（GitHub Actions `paths:` 不支持 `{a,b}` 花括号展开，YAML 中必须逐条展开列出）：

- `deploy-browser-dev.yml` 的 `on.push.paths`（共 13 条）：
  - `packages/browser/**`、`packages/app/**`、`packages/rpc/**`、`packages/contracts/**`、`packages/core/**`、`packages/sdk/**`、`packages/presets/**`、`packages/i18n/**`
  - `package.json`、`package-lock.json`、`tsconfig.base.json`、`turbo.json`
  - `.github/workflows/deploy-browser-dev.yml`
- `deploy-web-dev.yml` 的 `on.push.paths`（共 13 条）：
  - `packages/web/**`、`packages/app/**`、`packages/rpc/**`、`packages/contracts/**`、`packages/core/**`、`packages/sdk/**`、`packages/presets/**`、`packages/i18n/**`
  - `package.json`、`package-lock.json`、`tsconfig.base.json`、`turbo.json`
  - `.github/workflows/deploy-web-dev.yml`

两者均保留 `workflow_dispatch:`，且 `paths:` 中不列入 `docs/**`、`packages/desktop/**`、`packages/server/**`、`packages/landing/**`、`services/cloud/**`，避免无关提交触发部署。

### 2.4 供应链安全加固明细

#### (1) 最小权限收敛

全仓 10 个 workflow 顶层一律声明 `permissions: contents: read`，写权限仅下沉至确需写入的单个 job：

| Workflow | 顶层 `permissions` | 持有写权限的 job |
|---|---|---|
| `build-and-release.yml` | `contents: read`（从 `write` 收敛） | `create-release`（`contents: write`）、`build`（`contents: write`）、`deploy-web`（`contents: read`, `actions: write`） |
| `deploy-pages.yml` | `contents: read`（从 `write` 收敛） | `deploy`（`contents: write`） |
| `deploy-web-dev.yml` | `contents: read`（从 `write` 收敛） | `deploy`（`contents: write`） |
| `deploy-browser-dev.yml` | `contents: read`（已有） | `deploy-pages`（`contents: write`）；`deploy-sandbox` 仅读（用 `deploy_key` 推外部仓） |
| 其余 6 个 workflow | `contents: read`（已有） | 无 |

> 注：`build-and-release.yml` 的 `create-release` 创建的是正式发布而非 `--draft`（因此 `publish-oss` 的 `gh release download` 在 `contents: read` 下即可读取资产）；若未来改为 `--draft`，需同步为 `publish-oss` 补回 `contents: write`。

#### (2) `ossutil` 下载 SHA256 校验

`build-and-release.yml` 中 `publish-oss` 与 `publish-changelog` 两处下载 `ossutil/1.7.18/ossutil64` 统一增加校验：

```yaml
- name: Install ossutil
  env:
    OSSUTIL_VERSION: "1.7.18"
    OSSUTIL_SHA256: "c0d1c40cb406ae2295a4d1e6a8a0aef8b4319d609c6b8acd742348c88734b697"
  run: |
    curl -fsSL -o /tmp/ossutil "https://gosspublic.alicdn.com/ossutil/${OSSUTIL_VERSION}/ossutil64"
    echo "${OSSUTIL_SHA256}  /tmp/ossutil" | sha256sum -c -
    chmod +x /tmp/ossutil
```

（SHA256 为当前官方分发二进制 `https://gosspublic.alicdn.com/ossutil/1.7.18/ossutil64` 实测值；先校验通过再 `chmod +x`。）

#### (3) 全仓消除 `run:` 内 `${{ }}` 直接插值

全仓 7 个 step（15 处）全部迁移至 step `env:`：

- `build-and-release.yml`：
  1. `build` / `Build installer (electron-builder)`：`ELECTRON_BUILDER_ARGS: ${{ matrix.build-args }}` → `read -r -a BUILD_ARGS <<< "$ELECTRON_BUILDER_ARGS"` + `"${BUILD_ARGS[@]}"`
  2. `build` / `Upload macOS dmg`：`ARCH_LABEL: ${{ matrix.arch-label }}`
  3. `build` / `Upload Windows installer`：`TARGET_ARCH: ${{ matrix.target-arch }}`，三处全部替换且 `release/*-` 通配符必须保持不加引号（`exes=(release/*-"${TARGET_ARCH}".exe)`、`blockmaps=(release/*-"${TARGET_ARCH}".exe.blockmap)`、`if [[ "${TARGET_ARCH}" == "arm64" ]]`）；同步更新 `packages/desktop/electron-builder.config.test.ts`（为 `WorkflowStep` 补充 `env?: Record<string, string>` 类型定义，校验 `env.TARGET_ARCH` 与 `release/*-` 非引号通配引用）
  4. `publish-oss` / `Upload installers to OSS (versioned path)`：`VER: ${{ steps.ver.outputs.version }}`
  5. `publish-oss` / `Upload update feed files to OSS (versioned path)`：`VER: ${{ steps.ver.outputs.version }}`
  6. `publish-oss` / `Generate and upload latest.json`：`VER`、`ARM64_DMG`、`INTEL_DMG`、`WIN_EXE`、`WIN_ARM64_NAME`、`LINUX_APPIMAGE_NAME`
- `deploy-pages.yml`：
  7. `deploy` / `Stage Pages content`：`INCLUDE_WEB: ${{ github.event_name == 'workflow_dispatch' && inputs.include_web }}`

#### (4) 全仓 Action 锁定 40 位 Commit SHA + Dependabot

全部 10 个 workflow 的所有 `uses:` 均锁定为精确 40 位 commit SHA + 行尾 `# vX.Y.Z` 注释（全部已通过 `gh api` 解析 tag 指向的最终 commit SHA）：

| Action | 锁定引用 |
|---|---|
| `actions/checkout` | `actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1` |
| `actions/setup-node` | `actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0` |
| `actions/setup-go` | `actions/setup-go@40f1582b2485089dde7abd97c1529aa768e1baff # v5.6.0` |
| `actions/cache` | `actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830 # v4.3.0` |
| `actions/upload-artifact` | `actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4.6.2` |
| `actions/download-artifact` | `actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4.3.0` |
| `peaceiris/actions-gh-pages` | `peaceiris/actions-gh-pages@84c30a85c19949d7eee79c4ff27748b70285e453 # v4.1.0` |
| `cloudflare/wrangler-action` | `cloudflare/wrangler-action@9acf94ace14e7dc412b076f2c5c20b8ce93c79cd # v3.15.0` |
| `golangci/golangci-lint-action` | `golangci/golangci-lint-action@ba0d7d2ec06a0ea1cb5fa41b2e4a3ab91d21278a # v9.3.0` |

同时新增 `.github/dependabot.yml` 托管 `github-actions` 生态，按月（`interval: "monthly"`）自动发起版本更新 PR，避免锁 SHA 后版本长期陈旧。

#### (5) Node `npm audit` 接入（非阻断告警模式）

在 `pr-build.yml` 的 `verify` job 末尾新增 `Audit production dependencies (warn-only)` 步骤：

- 执行 `npm audit --omit=dev --audit-level=high`，设置 `continue-on-error: true`；
- 使用 `bash -eo pipefail` 安全捕获退出码（`rc=0; output=$(npm audit --omit=dev --audit-level=high 2>&1) || rc=$?`），避免未写入摘要即提前退出；
- 非零退出时打印输出、将完整报告写入 `$GITHUB_STEP_SUMMARY` 并输出 `::warning::` 注解，同时保留原始 `exit "$rc"` 让 GitHub UI 展示告警态；
- 不修改 `package-lock.json`；在 `docs/dev/backlog.md` 记录独立跟进条目（「收口生产依赖存量 high/critical 漏洞并将 `pr-build.yml` 的 `npm audit` 翻转为阻断门禁」）。

---

## 3. 回归测试策略

### 3.1 更新 `packages/desktop/electron-builder.config.test.ts` 与 `packages/desktop/turbo.json`

- `electron-builder.config.test.ts`：为 `WorkflowStep` 补充 `env?: Record<string, string>`，并将 Windows 上传断言升级为校验 `env.TARGET_ARCH === "${{ matrix.target-arch }}"` 以及 `run` 中保持 `release/*-` 不加引号的 `TARGET_ARCH` 变量引用（`/release\/\*-"?\$\{TARGET_ARCH\}"?\.exe/` 与对应 `.exe.blockmap`）。
- `packages/desktop/turbo.json`：在 `tasks.test.inputs` 补充 `"$TURBO_ROOT$/.github/dependabot.yml"` 与 `"$TURBO_ROOT$/.github/workflows/*.yaml"`，确保修改这些文件不会命中过期的 Turbo 测试缓存。

### 3.2 扩展 `packages/desktop/release-pipeline.test.ts`

新增覆盖全部 `.github/workflows/*.{yml,yaml}` 的结构回归测试组：

1. **全仓 workflow 供应链不变量**（自动遍历 `.github/workflows/` 下全部 `/\.ya?ml$/` 文件）：
   - 每个 workflow 顶层 `permissions` 精确等于 `{ contents: "read" }`（不得在顶层放开 `contents: write` 或其他写权限）；
   - 每个 workflow 的每个 job 均声明正整数 `timeout-minutes`；
   - 所有 step 的 `uses:` 必须锁定完整 40 位十六进制 commit SHA（`@[0-9a-f]{40}$`）；
   - 所有 step 的 `run:` 均不得包含 `${{`（强制走 `env:`）。
2. **`build-and-release.yml` 专项安全断言**：
   - `create-release` / `build` 显式声明 `permissions.contents === "write"`；`verify` / `publish-oss` / `publish-changelog` 不持有 `contents: write`；
   - `publish-oss` 与 `publish-changelog` 的 `Install ossutil` 步骤均带 `OSSUTIL_SHA256`（64 位 hex）且 `sha256sum -c` 在 `chmod +x` 之前执行。
3. **`pr-build.yml` 断言**：
   - 存在 `npm audit --omit=dev --audit-level=high` 步骤且当前为 `continue-on-error: true` 并写 `$GITHUB_STEP_SUMMARY`；
   - `docs-only` 正则额外断言 `services/cloud/cloudflare/README.md` 被放行，同时继续断言 `packages/presets/**/*.md` 与 `packages/landing/src/content/**/*.md` 触发 CI，且全脚本禁止任何 `grep -*q*` 用法。
4. **`e2e.yml` 断言**：
   - `changes` job 声明 `docs-only` / `run-desktop-e2e` / `run-browser-e2e` 输出，全脚本禁止 `grep -*q*`；
   - 既有 `e2e` job 的 `if` 同时检查 `docs-only == 'false'` 与 `run-desktop-e2e == 'true'`；
   - 存在 `browser-e2e` job（`ubuntu-24.04`、`needs: changes`、`if` 检查 `docs-only == 'false'` 与 `run-browser-e2e == 'true'`、安装 `chromium --only-shell`、执行 `npm run test:e2e --workspace=packages/browser`、启用 `.turbo/cache` 且带 `restore-keys`）；
   - 验证 `run-desktop-e2e` 与 `run-browser-e2e` 对典型变更路径（`packages/browser/...`、`packages/desktop/...`、`packages/app/...`、`services/cloud/...`、`packages/landing/...`）的预期分流结果。
5. **`cloud-ci.yml` 断言**：
   - `test` job 挂载 `postgres` service（`pg_isready -h 127.0.0.1` healthcheck），`setup-go` 配置 `check-latest: true`，注入 `TEST_DATABASE_URL`，执行 `go test -race -tags=integration`；
   - `security-and-lint` job 设 `working-directory: services/cloud`、`setup-go` 配置 `check-latest: true`，集成 `golangci/golangci-lint-action`（锁 SHA + `--build-tags=integration`）与 `govulncheck`（锁版本 + `-tags=integration`）。
6. **`deploy-browser-dev.yml` & `deploy-web-dev.yml` 断言**：
   - 均在 `on.push.paths` 声明非空路径白名单，逐条展开不含 `{` / `}`，覆盖各自 workspace 依赖链与根配置文件，且不含 `docs/**`、`services/cloud/**`、`packages/desktop/**`、`packages/landing/**`（及互不包含对方壳包）。
7. **`.github/dependabot.yml` 断言**：
   - 存在且配置 `package-ecosystem: "github-actions"`。

---

## 4. 风险与回滚

- **风险 1：`e2e.yml` 路径过滤漏列某上游文件导致 E2E 漏跑**
  - 缓解：正则严格对照根 `package.json` workspaces DAG 生成，并涵盖所有共享根配置（`package.json`、`package-lock.json`、`tsconfig.base.json`、`turbo.json`、`.nvmrc`、`scripts/`、`.github/workflows/e2e.yml`）；`pr-build.yml` 的 `verify` 仍覆盖全仓所有非文档改动作为底座防线。
- **风险 2：`browser-e2e` 在 Ubuntu runner 上首次运行可能遇到 Playwright 浏览器依赖缺失**
  - 缓解：`pr-build.yml` 与 `build-and-release.yml` 已在相同 `ubuntu-24.04` 镜像上长期使用 `npx playwright install chromium --only-shell` 运行 `@vitest/browser-playwright`（含 OPFS 与 Worker）；本 PR 推送后将直接触发 `e2e.yml` 的 `browser-e2e` job 进行真实 CI 冒烟验证。
- **风险 3：`build-and-release.yml` `ELECTRON_BUILDER_ARGS` 拆分在 Windows bash 下的兼容性**
  - 缓解：`Build installer` 已显式指定 `shell: bash`，`read -r -a BUILD_ARGS <<< "$ELECTRON_BUILDER_ARGS"` 在 Git Bash / macOS bash 3.2 / Linux bash 5 均原生支持（仅针对空格分隔的 flag 如 `--win --x64`、`--mac --x64`）。
- **风险 4：`services/cloud` `govulncheck` 在 Go 1.26 新补丁发布空窗期可能因新披露 stdlib CVE 短暂变红**
  - 缓解：这正是安全门禁的预期价值；因 `setup-go` 使用 `1.26.x`，Go 官方发布补丁后 CI 自动切到最新补丁恢复绿灯，无需改 workflow。
