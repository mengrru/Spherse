# Turborepo 构建编排与增量缓存设计

- 日期：2026-12-14
- 状态：Implemented（2026-12-14）
- 关联：`docs/dev/infra/2026-12-13-workspace-deps-governance/design.md`（§5 Turborepo 分期评估）、`docs/dev/infra/2026-08-28-build-commands-package-boundaries/design.md`、`docs/dev/backlog.md`（「Turborepo / TS Project References 编排评估」）

---

## 1. 背景与目标

PR #229 已完成全部 12 个 npm workspace 的幽灵依赖清零、跨包版本对齐与 DAG 拓扑序自动守门（`scripts/check-deps.mjs`），为引入任务编排器奠定了干净依赖图基础。当前构建链路仍存在四类痛点：

1. **6 处手工拓扑长串重复维护**：
   - 根 `package.json`：`build:desktop`（8 个 `-w`）、`build:web`（7 个 `-w`）、`build:browser`（7 个 `--workspace=`）、`build:landing`（2 个 `-w`）；
   - `packages/desktop/package.json`：`test:e2e`（7 个 `-w` + `npm run build`）；
   - `packages/browser/package.json`：`pretest:e2e`（6 个 `--workspace=` + `npm run build`）。
2. **全量串行执行、无任务级缓存**：
   - `npm run build` / `typecheck` / `test` 按根 `workspaces` 顺序逐包串行执行，4 个耗时最高的 Vite / electron-vite 壳包（`browser`、`web`、`desktop`、`landing`）互相干等；
   - 本地与 PR CI 每次迭代都全量重编重测全部 12 个包，缺乏基于内容哈希的增量复用。
3. **多包 `dev` watch 体验割裂**：
   - 桌面/浏览器端联调时需要手动开启 5–6 个终端分别运行 `npm run dev -w @spherse/{core,contracts,presets,i18n,server}` 与壳包 `dev`，且 `packages/sdk/scripts/dev.mjs:47` 存在既有 `async` 缺失语法 bug、`packages/presets` 缺少 `predev` 生成 `src/generated/`。
4. **`packages/desktop` `predist` 仅编自身**：
   - 本地运行 `npm run dist:mac` 时 `predist` 只跑 `electron-vite build`，若忘记先重编上游 `core`/`server`/`i18n`，会打进过期 `dist/`。

### 目标

1. 在**保留 npm workspaces 与 `package-lock.json`** 的前提下，引入 Turborepo v2（`turbo`），彻底消灭全部 6 处手工拓扑长串。
2. 构建严谨、防缓存投毒的 `turbo.json`：基于全仓清查精确配置 `transit` 节点、`inputs` / `outputs` / `env` / `passThroughEnv` / `globalDependencies`，杜绝任何过期缓存命中与并发写盘竞态。
3. 升级 `verify` 为单次流水线并行编排（`turbo run build typecheck test`），并为 `pr-build.yml` 与 `e2e.yml` 接入防膨胀的 `.turbo/cache` 缓存（发版与部署流水线保持纯净冷构建）。
4. 妥善衔接现有 `scripts/ensure-workspace-deps.mjs`、`scripts/check-deps.mjs`、`packages/presets/scripts/sync-templates.mjs` 与 `packages/sdk/scripts/build.mjs`：消除 Turbo 并行下的 mtime 误判与写 `dist/`/`src/generated/` 竞态，同时 100% 保留单跑 `npm test -w @spherse/<pkg>` 的兜底体验。
5. 新增一键多包并行 `dev:desktop` / `dev:browser` 入口（两阶段引导，零写盘竞态、不污染构建缓存），并将 `desktop` `predist` 升级为 `turbo run build --filter=@spherse/desktop...`。

### 非目标（显式边界）

- 不切换包管理器（保持 npm workspaces）。
- 不启用远程缓存服务（Vercel Remote Cache 等），仅使用本地与 GitHub Actions `.turbo/cache`。
- 不改动发版流水线（`build-and-release.yml`）与部署流水线（`deploy-*.yml`）的脚本调用名与纯净冷构建语义。
- 不把根级全局命令（`lint`、`check:deps`、`test:scripts`、`check:i18n`、`check:bundle`）强行塞入 Turbo 任务图（总计 < 5s，且 `eslint .` 覆盖根 `scripts/*.mjs` 与 pre-commit 钩子）。

---

## 2. 全仓依赖图与缓存键清查

### 2.1 Workspace DAG（12 包）

```mermaid
flowchart LR
  i18n["@spherse/i18n"]
  presets["@spherse/presets"]
  sdk["@spherse/sdk"]
  core["@spherse/core"]
  contracts["@spherse/contracts"]
  rpc["@spherse/rpc"]
  server["@spherse/server"]
  app["@spherse/app (JiT, 无 build)"]
  desktop["@spherse/desktop"]
  browser["@spherse/browser"]
  web["@spherse/web"]
  landing["@spherse/landing"]

  presets --> core
  core --> contracts
  core --> rpc
  contracts --> rpc
  core --> server
  contracts --> server
  rpc --> server
  sdk --> server
  i18n --> app
  presets --> app
  sdk --> app
  core --> app
  contracts --> app
  rpc --> app
  i18n --> landing
  app --> web
  i18n --> web
  app --> browser
  i18n --> browser
  sdk --> browser
  core --> browser
  contracts --> browser
  rpc --> browser
  app --> desktop
  contracts --> desktop
  core --> desktop
  i18n --> desktop
  server --> desktop
```

关键观察：
- `@spherse/app` 是 Just-in-Time（JiT）源码包，无 `build` script，但被 `desktop`/`web`/`browser` 消费源码；必须通过 **Transit Node**（`transit: { dependsOn: ["^transit"] }`）确保 `@spherse/app` 变更能精确失效三个壳包的 `build` / `typecheck` / `test` 缓存。
- `@spherse/landing` 仅依赖 `@spherse/i18n`，无需等待 `core`/`rpc`/`server`；`browser`/`web`/`desktop` 三个 Vite 壳包可充分并行构建。
- **单测读取自身 `dist/` 全仓清查结论**：仅 `packages/sdk/src/__tests__/inject-head-script.test.ts:4` 导入了自身 `../../dist/source.js`，`packages/presets/__tests__/sync-templates.test.ts` 读取自身 `src/generated/`；其余 10 个包均无单测读取自身 `dist/`。

### 2.2 全仓环境变量清查（Turbo v2 Strict Mode）

Turbo v2 默认启用 **Strict Environment Mode**：未显式声明的环境变量在子任务运行时会被剥离，既能从机制上杜绝静默缓存投毒，也要求完整清查构建期与测试期所需的全部环境变量：

| 环境变量 | 使用位置 | 归属任务 | 声明方式 |
|---|---|---|---|
| `SPHERSE_BROWSER_BASE` | `packages/browser/vite.config.ts` | `@spherse/browser#build` | `env`（进哈希） |
| `BROWSER_ENV` | `packages/browser/vite.config.ts` | `@spherse/browser#build` | `env`（进哈希） |
| `VITE_CLOUD_API_BASE_URL` | `packages/browser/src/{auth/cloud-auth,worker/rpc-app}.ts` | `@spherse/browser#build` | `env`（进哈希） |
| `VITE_SANDBOX_ORIGIN` | `packages/browser/src/sandbox/config.ts` | `@spherse/browser#build` | `env`（进哈希） |
| `VITE_SANDBOX_ALLOWED_HOST_ORIGINS` | `packages/browser/vite.config.ts` | `@spherse/browser#build` | `env`（进哈希） |
| `WEB_ENV` | `packages/web/vite.config.ts` | `@spherse/web#build` | `env`（进哈希） |
| `VITE_OSS_MANIFEST_URL` | `packages/landing/src/lib/release.ts` | `@spherse/landing#build` | `env`（进哈希） |
| `VITE_OSS_PUBLIC_BASE_URL` | `packages/landing/src/lib/{changelog,sample}.ts` | `@spherse/landing#build` | `env`（进哈希） |
| `NODE_ENV` | Vite / electron-vite / Vitest / `desktop/electron/{bootstrap,settings}.ts` | 全局 | `globalEnv`（进哈希） |
| `TZ` | `packages/core/src/__tests__/plugins/trigger/cron.test.ts`（含本地时区断言） | `test` | `env`（进哈希，避免跨时区脏命中） |
| `CI`、`FORCE_COLOR`、`NO_COLOR`、`TERM` | Vitest / Playwright 终端与 CI 模式 | 全局 | `globalPassThroughEnv`（透传不进哈希） |
| `PLAYWRIGHT_*`、`DISPLAY`、`XDG_CACHE_HOME`、`XDG_RUNTIME_DIR`、`XAUTHORITY`、`DBUS_SESSION_BUS_ADDRESS` | `@spherse/core#test`、`@spherse/browser#test`（Vitest Playwright Chromium） | `test` | `passThroughEnv`（透传不进哈希） |
| `dev` 任务运行期变量（API key、代理、`VITE_*`、`SPHERSE_*`、`ELECTRON_*` 等） | `dev:desktop` / `dev:browser` | `dev` | 任务级 `passThroughEnv: ["*"]`（不设 `--env-mode=loose`，防止污染 `build` 缓存） |

> 发版与部署工作流中通过 `npm version` 修改 `packages/{desktop,web,browser}/package.json` 注入构建版本号；由于 `package.json` 位于 `$TURBO_DEFAULT$` 内，版本号变更自然触发缓存失效。

### 2.3 非 TS 静态资产、产物与包外文件输入清查

| Package | 非 TS 构建输入 | `outputs` | 关键陷阱与对策 |
|---|---|---|---|
| `@spherse/i18n` | `src/locales/*.ts`、`scripts/check-i18n.mjs` | `dist/**` | 继承根 `tsconfig.base.json`（走 `globalDependencies`） |
| `@spherse/presets` | `presets.json`、`templates/**` (`.md`/`.css`)、`skills/**`、`scripts/sync-templates.mjs` | `dist/**`、**`src/generated/**`** | `src/generated/` 在包 `.gitignore` 中，必须显式写入 `outputs`；`@spherse/presets#typecheck` 与 `@spherse/presets#test` 均显式 `dependsOn: ["build"]` |
| `@spherse/sdk` | `scripts/build.mjs`（esbuild 打包 `dist/browser.js` + `dist/source.{js,d.ts}`） | `dist/**` | `@spherse/sdk#test` 导入自身 `dist/source.js`，显式 `dependsOn: ["build"]` |
| `@spherse/core`/`contracts`/`rpc`/`server` | TS + `tsconfig.base.json` | `dist/**` | `core#test` 需 Playwright 透传 env |
| `@spherse/app` | `src/styles.css` 等，无 `build` | 无 | `transit` 节点传播源码变更；`tsconfig.json` 纳入了 `*.structure.test.ts(x)`，故 `typecheck` 保留测试文件输入 |
| `@spherse/browser` | `index.html`、`public/**`、`src/pwa.css`、`.env` / `.env.*` | `dist/**`（含 `sw.js`、`sandbox/{bridge.html,sandbox-sw.js}`） | `.env` / `.env.*`（排除 `!.env.example`）纳入包级 `build` 与 `test` 输入，覆盖被 `.gitignore` 忽略的本地文件且避免改 `.env.example` 注释失效缓存 |
| `@spherse/web` | `index.html`、`public/**`、`pages-assets/**`、`.env` / `.env.*` | `dist/**`（含 Workbox SW / manifest） | 同上 |
| `@spherse/desktop` | `src/index.html`、`electron/**`、`build/**`、`resources/**`、`electron-builder.yml`、`.env` / `.env.*` | `dist/**` | **`desktop#test` 跨包读取仓库根文件**：`release-pipeline.test.ts` 与 `electron-builder.config.test.ts` 读取 `.github/workflows/*.yml`，`changelog-generator.test.ts` 导入 `scripts/build-changelog.mjs`，显式写入 `@spherse/desktop#test` 的 `inputs` |
| `@spherse/landing` | `index.html`、`public/**`（含 `screenshots/`、`themes/`、`CNAME`）、`src/content/docs/*.md`、`src/styles.css`、`.env` / `.env.*` | `dist/**` | 严禁在 `inputs` 中排除 `**/*.md`（否则漏掉 `src/content/docs/*.md` 与 `presets` 模板/技能），只精确排除包根 `!README.md` |

---

## 3. 详细设计

### 3.1 `turbo.json` 配置

单文件集中声明全部任务与缓存键（刻意不配置 `cacheDir`，保留 Turborepo v2 在 `.worktrees/*` 间自动共享本地缓存的能力；统一全部 `#build` 与 `transit` 的输入排除规则防止漂移）：

```json
{
  "$schema": "https://turborepo.dev/schema.json",
  "globalDependencies": ["tsconfig.base.json"],
  "globalEnv": ["NODE_ENV"],
  "globalPassThroughEnv": ["CI", "FORCE_COLOR", "NO_COLOR", "TERM"],
  "tasks": {
    "transit": {
      "dependsOn": ["^transit"],
      "inputs": [
        "$TURBO_DEFAULT$",
        "!.env.example",
        "!README.md",
        "!e2e/**",
        "!**/__tests__/**",
        "!src/test/**",
        "!**/*.test.*",
        "!**/*.spec.*",
        "!vitest.config.*",
        "!vitest.setup.*",
        "!playwright.config.*"
      ]
    },
    "build": {
      "dependsOn": ["^build", "transit"],
      "inputs": [
        "$TURBO_DEFAULT$",
        ".env",
        ".env.*",
        "!.env.example",
        "!README.md",
        "!e2e/**",
        "!**/__tests__/**",
        "!src/test/**",
        "!**/*.test.*",
        "!**/*.spec.*",
        "!vitest.config.*",
        "!vitest.setup.*",
        "!playwright.config.*"
      ],
      "outputs": ["dist/**"]
    },
    "@spherse/presets#build": {
      "dependsOn": ["^build", "transit"],
      "inputs": [
        "$TURBO_DEFAULT$",
        "!.env.example",
        "!README.md",
        "!e2e/**",
        "!**/__tests__/**",
        "!src/test/**",
        "!**/*.test.*",
        "!**/*.spec.*",
        "!vitest.config.*",
        "!vitest.setup.*",
        "!playwright.config.*"
      ],
      "outputs": ["dist/**", "src/generated/**"]
    },
    "@spherse/browser#build": {
      "dependsOn": ["^build", "transit"],
      "inputs": [
        "$TURBO_DEFAULT$",
        ".env",
        ".env.*",
        "!.env.example",
        "!README.md",
        "!e2e/**",
        "!**/__tests__/**",
        "!src/test/**",
        "!**/*.test.*",
        "!**/*.spec.*",
        "!vitest.config.*",
        "!vitest.setup.*",
        "!playwright.config.*"
      ],
      "env": [
        "SPHERSE_BROWSER_BASE",
        "BROWSER_ENV",
        "VITE_CLOUD_API_BASE_URL",
        "VITE_SANDBOX_ORIGIN",
        "VITE_SANDBOX_ALLOWED_HOST_ORIGINS"
      ],
      "outputs": ["dist/**"]
    },
    "@spherse/web#build": {
      "dependsOn": ["^build", "transit"],
      "inputs": [
        "$TURBO_DEFAULT$",
        ".env",
        ".env.*",
        "!.env.example",
        "!README.md",
        "!e2e/**",
        "!**/__tests__/**",
        "!src/test/**",
        "!**/*.test.*",
        "!**/*.spec.*",
        "!vitest.config.*",
        "!vitest.setup.*",
        "!playwright.config.*"
      ],
      "env": ["WEB_ENV"],
      "outputs": ["dist/**"]
    },
    "@spherse/landing#build": {
      "dependsOn": ["^build", "transit"],
      "inputs": [
        "$TURBO_DEFAULT$",
        ".env",
        ".env.*",
        "!.env.example",
        "!README.md",
        "!e2e/**",
        "!**/__tests__/**",
        "!src/test/**",
        "!**/*.test.*",
        "!**/*.spec.*",
        "!vitest.config.*",
        "!vitest.setup.*",
        "!playwright.config.*"
      ],
      "env": ["VITE_OSS_MANIFEST_URL", "VITE_OSS_PUBLIC_BASE_URL"],
      "outputs": ["dist/**"]
    },
    "typecheck": {
      "dependsOn": ["^build", "transit"],
      "outputs": []
    },
    "@spherse/presets#typecheck": {
      "dependsOn": ["build"],
      "outputs": []
    },
    "test": {
      "dependsOn": ["^build", "transit"],
      "inputs": ["$TURBO_DEFAULT$", ".env", ".env.*", "!.env.example"],
      "env": ["TZ"],
      "passThroughEnv": [
        "PLAYWRIGHT_*",
        "DISPLAY",
        "XDG_CACHE_HOME",
        "XDG_RUNTIME_DIR",
        "XAUTHORITY",
        "DBUS_SESSION_BUS_ADDRESS"
      ],
      "outputs": []
    },
    "@spherse/presets#test": {
      "dependsOn": ["build"],
      "inputs": ["$TURBO_DEFAULT$"],
      "env": ["TZ"],
      "outputs": []
    },
    "@spherse/sdk#test": {
      "dependsOn": ["build"],
      "inputs": ["$TURBO_DEFAULT$"],
      "env": ["TZ"],
      "outputs": []
    },
    "@spherse/desktop#test": {
      "dependsOn": ["^build", "transit"],
      "inputs": [
        "$TURBO_DEFAULT$",
        ".env",
        ".env.*",
        "!.env.example",
        "$TURBO_ROOT$/.github/workflows/*.yml",
        "$TURBO_ROOT$/scripts/build-changelog.mjs"
      ],
      "env": ["TZ"],
      "passThroughEnv": [
        "DISPLAY",
        "XDG_CACHE_HOME",
        "XDG_RUNTIME_DIR",
        "XAUTHORITY",
        "DBUS_SESSION_BUS_ADDRESS"
      ],
      "outputs": []
    },
    "dev": {
      "cache": false,
      "persistent": true,
      "passThroughEnv": ["*"]
    }
  }
}
```

### 3.2 Root & Workspace `package.json` 改造

1. **根 `package.json`**：
   - 新增 `"packageManager": "npm@10.9.3"`（与 `.nvmrc` `22.19.0` 捆绑 npm 版本对齐；升级 `.nvmrc` 时同步联动更新。注：Turbo v2 仅读取包管理器类型与 lockfile 格式，兼容本机 `npm@10.9.8`；若本地启用了 Corepack 且对 `npm` 做了 shim，需知晓该版本号会触发 Corepack 校验）。
   - `devDependencies` 新增 `"turbo": "^2.11.14"`。
   - 更新 `scripts`：
     - `"build": "turbo run build"`
     - `"build:desktop": "turbo run build --filter=@spherse/desktop..."`
     - `"build:web": "turbo run build --filter=@spherse/web..."`
     - `"build:browser": "turbo run build --filter=@spherse/browser..."`
     - `"build:landing": "turbo run build --filter=@spherse/landing..."`
     - `"typecheck": "turbo run typecheck"`
     - `"test": "turbo run test"`
     - `"verify": "npm run lint && npm run check:deps && npm run test:scripts && turbo run build typecheck test && npm run check:i18n"`
     - `"dev"` 保持 `"npm run dev -w @spherse/desktop"`，`"dev:landing"` 保持不变；
     - 新增两阶段引导并行 watch（先按 DAG 构建完所有上游并享缓存，再以 `--concurrency=16` 拉起所有 watch 进程，彻底消除 `build` vs `dev` 同包/跨包写盘竞态，且不传 `--env-mode=loose` 以防污染构建缓存）：
       - `"dev:desktop": "turbo run build --filter=\"@spherse/desktop^...\" && turbo run dev --concurrency=16 --filter=@spherse/desktop..."`
       - `"dev:browser": "turbo run build --filter=\"@spherse/browser^...\" && turbo run dev --concurrency=16 --filter=@spherse/browser..."`
2. **`packages/desktop/package.json`**：
   - `"test:e2e"`: `"turbo run build --filter=@spherse/desktop... && playwright test -c playwright.config.ts"`
   - `"predist"`: `"turbo run build --filter=@spherse/desktop..."`
3. **`packages/browser/package.json`**：
   - `"pretest:e2e"`: `"turbo run build --filter=@spherse/browser..."`
4. **`packages/presets/package.json`**：
   - 新增 `"predev": "node scripts/sync-templates.mjs"`，修复单独 `npm run dev -w @spherse/presets` 冷启动缺 `src/generated/` 报错。
5. **`packages/sdk/scripts/dev.mjs`**：
   - 第 47 行 `function shutdown()` 修正为 `async function shutdown()`。

### 3.3 与既有基础设施的衔接（消除全部写盘竞态）

1. **`scripts/ensure-workspace-deps.mjs`**：
   - `SKIP_DIRS_ANY_DEPTH` 补充 `".turbo"`，防止 `packages/*/.turbo/turbo-*.log` 触发 mtime 误判；
   - 在 `ensureWorkspaceDeps()` 中检测 `Boolean(process.env.TURBO_HASH)`：当处于 Turbo 调度上下文时，执行**只读产物完整性校验**（遍历 `resolveTransitiveUpstreams` 并调用 `getOutputStats(ws.dir, ws.pkg).complete`，零 mtime 对比、零写盘）：
     - 若所有可构建上游 `dist/` 完整存在 → 静默返回 `{ upstreams, toBuild: [], skippedByTurbo: true }`；
     - 若任一上游缺失产物（例如用户误跑 `turbo run test --only` 跳过 `^build`）→ 抛出清晰错误提示（`Missing upstream build outputs under TURBO_HASH: ... (remove --only or run turbo build first)`）；
   - 单独运行 `npm test -w @spherse/<pkg>`（无 `TURBO_HASH`）时行为 100% 保持不变；
   - 同步更新 `scripts/ensure-workspace-deps.test.mjs`：测试前后隔离/恢复 `process.env.TURBO_HASH`，新增「`.turbo` 目录忽略」「`TURBO_HASH` + 产物齐全跳过」「`TURBO_HASH` + 产物缺失报错」3 条单测。
2. **`packages/presets/scripts/sync-templates.mjs` 与 `packages/sdk/scripts/build.mjs`**：
   - 增加 Turbo `pretest` 写盘竞态守卫：当 `process.env.npm_lifecycle_event === "pretest" && Boolean(process.env.TURBO_HASH)` **且**全部预期生成文件均已存在于磁盘时直接 `process.exit(0)`。
   - 原因：当 `@spherse/sdk#build` / `@spherse/presets#build` 命中缓存（尤其是 CI 缓存恢复后源码 mtime 新于产物 mtime）时，其 `#test` 会与下游 `typecheck`/`build`/`test` 并发启动；若 `pretest` 按 mtime 触发非原子 `writeFileSync`，会截断下游正在读取的 `dist/source.js` 或 `src/generated/*.ts`。仅守卫 `pretest`（不跳过 `prebuild`/`build`），既保安全又留 `npm test -w` 与 `--only` 冷目录兜底。
3. **`scripts/check-deps.mjs`**：
   - `SKIP_DIRS_ANY_DEPTH` 补充 `".turbo"`；
   - 保持 R1–R5 全部守门规则不变（包括 R5 根 `workspaces` 拓扑序守卫）。
4. **`.gitignore` & `eslint.config.js`**：
   - `.gitignore` 补充 `.turbo`；
   - `eslint.config.js` `ignores` 补充 `"**/.turbo/**"`。

### 3.4 GitHub Actions 接入方案（防滚雪球膨胀）

1. **`.github/workflows/pr-build.yml`**（`verify` job）与 **`.github/workflows/e2e.yml`**（`e2e` job）：
   - 按 job 隔离 cache key，避免跨 workflow 混用：
     - `pr-build.yml`：`turbo-verify-${{ runner.os }}-${{ github.head_ref || github.ref_name }}-${{ github.sha }}`（restore-keys 仅回退同分支前缀 `turbo-verify-${{ runner.os }}-${{ github.head_ref || github.ref_name }}-` 与同 job 同 OS 前缀 `turbo-verify-${{ runner.os }}-`）；
     - `e2e.yml`：`turbo-e2e-${{ runner.os }}-${{ github.head_ref || github.ref_name }}-${{ github.sha }}`（同理）。
   - **防滚雪球膨胀裁剪**：运行 `verify` / `test:e2e` 时开启 `TURBO_RUN_SUMMARY=true`（Turbo v2 官方环境变量，等价 `--summarize`，不改动 npm scripts 即可让 Turbo 自动将本次任务哈希清单落盘至 `.turbo/runs/*.json`），随后执行一步 `node scripts/prune-turbo-cache.mjs`（附单元测试），仅保留 `.turbo/runs/*.json` 中本次实际引用到的 `.turbo/cache/<hash>*` 产物与元文件，清理历史遗留条目后再由 `actions/cache@v4` 的 post-action 打包上传，确保单次缓存体积恒定有界。
   - **预期说明**：当前两 workflow 均仅在 `pull_request` 触发，受 GitHub Actions 缓存分支隔离规则限制，缓存主要加速**同一 PR 的多次迭代推送**；若未来需要让全新 PR 首次运行即命中缓存，可再另行评估在 `dev`/`main` push 时预热。
2. **发版与部署流水线（保持纯净冷构建）**：
   - `build-and-release.yml`、`deploy-pages.yml`、`deploy-browser-{dev,prod}.yml`、`deploy-web-dev.yml` 均保持原脚本名与纯净冷构建（不挂 `.turbo/cache`）；
   - `build-and-release.yml` 的 `npm ci --ignore-scripts` 与 `turbo@2.11.14` 兼容（无 `install`/`postinstall` 脚本，原生二进制随 `optionalDependencies` 安装）；
   - `packages/desktop/release-pipeline.test.ts` 全部现有断言保持通过。

---

## 4. 风险与验证计划

| 风险 | 缓解与验证 |
|---|---|
| `presets`/`sdk` 缓存命中后 `pretest` 并发截断写盘 | `turbo.json` 显式 `#test` `dependsOn: ["build"]` + 两脚本 `pretest && TURBO_HASH` 存在性短路守卫 |
| `dev:desktop`/`dev:browser` 并发写盘或 `--env-mode=loose` 污染缓存 | 两阶段引导（先 `build --filter=...^` 再 `dev --concurrency=16`）+ `dev` 任务级 `passThroughEnv: ["*"]` |
| `npm ci --ignore-scripts` 下 `turbo` 二进制缺失（三平台发版） | 核实 `package-lock.json` 包含全部 6 个 `@turbo/{linux,darwin,windows}-{64,arm64}` 条目 + 本地实测 `npm ci --ignore-scripts && npm run build:desktop` |
| 环境变量漏配导致 `deploy-*` 构建缺失注入值 | `turbo run build --dry=json` 核验所有 `environmentVariables`；实测切换 `SPHERSE_BROWSER_BASE` / `WEB_ENV` / `VITE_OSS_PUBLIC_BASE_URL` 验证缓存 miss 与产物变化 |
| 跨包修改 `@spherse/app` 或根 `.github/workflows/*.yml` 未失效缓存 | 实测微改后跑 `--dry=json` 验证精准 cache miss |
| CI 2-vCPU runner 并行跑 Playwright 10s 超时抖动 | 本地及 PR CI 实测观察；如出现争抢，在 CI workflow 通过 `TURBO_CONCURRENCY` 收敛并发度 |

### 验证清单

1. **基线 vs Turbo 冷/热耗时对比**：对比改造前基线（已实测冷构建 `19.84s`、冷 `verify` `98.42s`）与改造后冷构建/冷 `verify`、全热缓存 `verify`、仅改单测增量 `verify` 的耗时。
2. **缓存键与防投毒实测**：
   - `turbo run build --dry=json` 核验各包 env / inputs / outputs；
   - 分别变换 `SPHERSE_BROWSER_BASE`、`WEB_ENV`、`VITE_OSS_MANIFEST_URL` 验证 cache miss 且产物准确变化；
   - 修改 `packages/app` 源码验证 `desktop`/`web`/`browser` 缓存失效；
   - 修改 `packages/presets/templates/` 验证 `presets` 与下游缓存失效，清理后热恢复验证 `src/generated/` 完整恢复；
   - 修改 `.github/workflows/pr-build.yml` 验证 `@spherse/desktop#test` 缓存失效。
3. **跨平台 lockfile 与 `--ignore-scripts` 实测**：核查 `package-lock.json` 含全部 6 个 `@turbo/*` 平台包；验证 `npm ci --ignore-scripts && npm run build:desktop`。
4. **干净环境单包测试验证**：清空全部 `packages/*/dist`、`packages/presets/src/generated` 与 `.turbo/cache`，独立运行 `npm test -w @spherse/presets`、`npm test -w @spherse/sdk`、`npm test -w @spherse/app`、`npm test -w @spherse/desktop` 均一步通过。
5. **全量门禁**：`npm run verify`、`npm run check:bundle`、`npm run test:scripts` 全部通过。
6. **文档同步（`doc-sync`）**：同步 `docs/official/project-structure.md`、`AGENTS.md`、`docs/official/testing.md`，并清理 `docs/dev/backlog.md` 中「Turborepo / TS Project References 编排评估」条目。

---

## 5. Design Review 反馈处理（2026-12-14）

- **C1（Critical，已吸纳）**：正式将 `@spherse/presets#test` 与 `@spherse/sdk#test`（`dependsOn: ["build"]`）写入 `turbo.json`，并在 `sync-templates.mjs` / `sdk/scripts/build.mjs` 增加 `npm_lifecycle_event === "pretest" && TURBO_HASH` 存在性短路守卫，彻底消除缓存命中后 `pretest` 非原子覆写引发的跨任务并发读写竞态。
- **C2（Critical，已吸纳）**：`dev` 任务移除 `dependsOn: ["^build"]` 与 CLI `--env-mode=loose`，改为任务级 `passThroughEnv: ["*"]` + 两阶段脚本引导（`turbo run build --filter="<pkg>^..." && turbo run dev --concurrency=16 --filter=<pkg>...`），同时为 `@spherse/presets` 补齐 `predev`，消除冷启动失败、写盘竞态与构建缓存投毒风险。
- **I1（Important，已吸纳）**：`TZ` 移入 `test.env`；`globalDependencies` 精简为 `["tsconfig.base.json"]`；包级 `.env` / `.env.*`（排除 `!.env.example`）同时纳入 `build` 与 `test` 输入；`test.passThroughEnv` 扩展为 `PLAYWRIGHT_*` 及 Linux 桌面/DBus 变量。
- **I2（Important，已吸纳）**：按 job 隔离 CI cache key（`turbo-verify-*` / `turbo-e2e-*`），引入 `TURBO_RUN_SUMMARY=true` + `scripts/prune-turbo-cache.mjs` 在缓存保存前精准裁剪历史过期哈希，杜绝 GitHub Actions cache 滚雪球膨胀；在文档明确 PR 缓存命中边界。
- **I3 / I4（Important，已吸纳）**：记录 `packageManager` 与 `.nvmrc` 联动及 Corepack 行为；`ensure-workspace-deps.mjs` 在 `TURBO_HASH` 分支保留只读产物完整性检查（覆盖 `--only` 盲区）并在测试中隔离 `TURBO_HASH`。
- **M1 / M2 / M3 / m1 / m2（Medium / Minor，已全部吸纳）**：增补 6 平台 `@turbo/*` lockfile 与 `--ignore-scripts` 实测、CI 并发观察说明；统一所有 `#build` / `transit` 排除列表并补测试配置文件排除；补齐自身 `dist/` 扫描确定结论、`$schema` 域名、`**/.turbo/**` ESLint 忽略与 worktree 共享缓存说明。

---

## 6. 实测基准数据与 Code Review 反馈处理（2026-12-14）

### 6.1 本机冷/热耗时对比（Apple Silicon macOS，独立 `TURBO_CACHE_DIR=.turbo/cache`）

| 场景 | 改造前基线（npm 串行） | 引入 Turborepo 后 | 变化 |
|---|---|---|---|
| 冷全量构建 `npm run build` | `19.84s` | `11.04s` | **-44.4%** |
| 热缓存恢复 `npm run build`（清空全部 `dist/` 与 `presets/src/generated` 后） | `19.84s` | `0.22s`（5 个生成文件完整恢复） | **-98.9%** |
| 冷全量门禁 `npm run verify` | `98.42s` | `71.89s` | **-27.0%** |
| 热全量门禁 `npm run verify`（全缓存命中） | `98.42s` | `10.66s`（Turbo 34 任务 1.4s） | **-89.2%** |

### 6.2 Code Review 反馈处理（commit `f4df8dc4` → 追加修复 commit）

- **Critical #1（已修）**：`dev:desktop` / `dev:browser` 误用 `--filter=@spherse/<pkg>...^`，修正为带双引号兼容 Windows `cmd.exe` 的 `--filter="@spherse/<pkg>^..."`，并实测 `--dry=json` 精准命中 8 / 7 个上游包。
- **Important #2（已修）**：`packages/sdk/scripts/dev.mjs:44` 在 Windows 直接 `spawn("tsc", ...)` 会报 `ENOENT`，改为经 `createRequire(import.meta.url).resolve("typescript/bin/tsc")` + `process.execPath` 跨平台直启。
- **Important #3（已修）**：Turbo 缓存未命中或 `--force` 触发 `presets#prebuild` / `sdk#build` 时原脚本仍按 mtime 短路存在陈旧产物投毒风险；在 `resolveSyncAction` / `resolveSdkBuildAction` 中对 Turbo 构建生命周期强制重建（同时保留 `pretest && TURBO_HASH` 存在性短路防并发写盘，并将 `esbuild` 改为懒加载兼容 jsdom 单测）。
- **Medium #4（已修）**：为 `sync-templates.mjs`（`packages/presets/__tests__/sync-templates.test.ts`）与 `packages/sdk/scripts/build.mjs`（`packages/sdk/src/__tests__/build-script.test.ts`）补齐 Turbo 守卫全分支单测。
- **Medium #5（已修）**：`scripts/prune-turbo-cache.mjs` 补齐 `-manifest.json`（Turbo v2.11 实测产物）、支持 `TURBO_CACHE_DIR` 与大小写归一化；`pr-build.yml` / `e2e.yml` 将 `TURBO_CACHE_DIR: .turbo/cache` 提升至 job 级 `env`。
- **Minor #6（已修）**：统一 `turbo.json` 中 `transit` 与 `@spherse/presets#build` 的 `!.env.example` 排除规则并同步本文档。

### 6.3 瘦身收口（单一编排真相：A + B + C）

为避免同时维护 Turborepo 内容哈希 DAG 与自研 mtime 编排两套机制，经用户确认后落地三项简化：
- **A（移除双编排器与胶水守卫）**：删除 `scripts/ensure-workspace-deps.{mjs,test.mjs}`、全部 10 个 workspace 的 `pretest` 钩子、以及 `packages/presets/scripts/sync-templates.mjs` / `packages/sdk/scripts/build.mjs` 中的 mtime 短路与 `TURBO_HASH` 守卫（两脚本回归纯粹构建脚本）；单包测试统一走 `npm test -- --filter=@spherse/<pkg>`（由 Turbo 保证前置构建与缓存复用）。
- **B（移除过度防御的 CI 裁剪脚本）**：实测全仓 34 个任务的 `.turbo/cache` 仅约 21 MB（相对 GitHub Actions 10 GB 配额与 7 天自动淘汰充裕），删除 `scripts/prune-turbo-cache.{mjs,test.mjs}` 与 workflow 中的 `TURBO_RUN_SUMMARY` / prune 步骤，仅保留标准 `actions/cache@v4`。
- **C（拆分为根 + 包级 `turbo.json`）**：根 `turbo.json` 收敛为 5 个通用任务（`transit` / `build` / `typecheck` / `test` / `dev`），将差异化配置下沉至 `packages/{presets,sdk,browser,web,landing,desktop}/turbo.json`（`"extends": ["//"]` + `"$TURBO_EXTENDS$"`），消除 5 份重复 `inputs` 声明。

瘦身后净删约 1,050 行脚本与测试代码，`scripts/` 收敛至 4 个文件；经 `--dry=json` 核验所有包级配置展开与原方案 100% 等价，冷 `verify` `72.61s`、热 `verify` `10.58s`、`check:bundle` 全绿。
