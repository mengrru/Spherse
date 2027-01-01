# Desktop E2E 迁移至 Ubuntu 24.04 并按 3 Shard 并行拆分设计

- 日期：2027-01-02
- 状态：Implemented（2027-01-02）
- 关联：`.github/workflows/e2e.yml`、`packages/desktop/e2e/`、`eslint.config.js`、`packages/desktop/release-pipeline.test.ts`、`docs/official/testing.md`

---

## 1. 背景与目标

### 1.1 现状问题（基于近 25 次 GitHub Actions 实测数据）

1. **`macos-latest` 排队超时导致 15 分钟自动取消**：近期 PR #292（`53153733009`）、#287（`52797289623`）、#285（`52783324588`）、#284（`52778101139`）共 4 次 E2E 失败均在 901s（15m01s）零步骤被取消，GitHub 告警为 `The job was not acquired by Runner of type hosted even after multiple attempts` / `macOS arm64 runners capacity constraints`；即使成功运行也频繁排队 5–10 分钟，总耗时 15–22 分钟。公共仓 macOS 并发上限仅 5，而 Linux 并发上限为 20、近 25 次运行排队仅 1–3s。
2. **126 条 Electron E2E 串行执行耗时偏长**：单 runner（`workers: 1`）完整执行约 8.8–11.5 分钟，其中 `turbo run build --filter=@spherse/desktop...` 冷构仅 27.1s，Playwright 串行执行 31 个 spec（126 活跃用例 + 1 skipped）占 479.4s（8.0 分钟）。
3. **Browser E2E 无需拆分**：`browser-e2e`（`ubuntu-24.04`）仅 1 个 spec 文件（12 用例），总耗时 1.4–2.1 分钟（Playwright 仅 31.8s）。

### 1.2 目标

1. 将 `.github/workflows/e2e.yml` 的 Desktop Electron E2E 从单机 `macos-latest` 迁移至 `ubuntu-24.04`（`xvfb-run` 24-bit 1280×960 虚拟屏）并按 Playwright 原生 `--shard=i/3` 拆为 3 个并行 job，端到端耗时稳定收敛至 ~4–4.5 分钟且彻底消除 macOS runner 排队取消。
2. 统一 Desktop E2E 的 Electron 启动参数构造为共享 helper `electronLaunchArgs(mainEntry, userDataDir)`，在 Linux 上自动注入 `--no-sandbox`（对齐 `packaged-smoke.spec.ts`），并用结构/单测防止后续新增 spec 遗漏。
3. 增加轻量 `e2e` 聚合汇总 job，保持固定 check 名 `e2e` 兼容未来分支保护接入，同时遵循全仓 CI 供应链安全基线（40 位 SHA 锁定、无 `run:` 内 `${{ }}` 插值、正整数 `timeout-minutes`）。
4. 同步更新 `packages/desktop/release-pipeline.test.ts` 与 `docs/official/testing.md`。

### 1.3 非目标

- 不拆分 `browser-e2e`（仅将 `timeout-minutes` 从 20 收紧为 15）。
- 不将 `packages/desktop/playwright.config.ts` 的 `workers` 提高到 `> 1`（`text-selection-session.spec.ts` 直接读写 OS 全局剪贴板，单机多 Electron 并发有竞态风险）。
- 不引入独立 `build` job + `upload/download-artifact`（`turbo build` 冷构仅 27s，独立构建 job 的 runner 启停 + `npm ci` + artifact 传输反而增加 60–90s 关键路径）。
- 不改动发版流水线 `build-and-release.yml`（继续在 macOS arm64 / Windows x64 / Linux x64 上执行打包 smoke）。

---

## 2. 详细设计

### 2.1 `e2e.yml` 拓扑与分片设计

```text
changes (ubuntu-24.04, 5m)
 ├── desktop-e2e (ubuntu-24.04, 15m, matrix shard: [1, 2, 3], fail-fast: false)
 │     └── e2e (ubuntu-24.04, 5m, 聚合门禁：校验 desktop-e2e 全片 success)
 └── browser-e2e (ubuntu-24.04, 15m, 保持不拆)
```

1. **`desktop-e2e` matrix job**：
   - `needs: changes`
   - `if: needs.changes.outputs.docs-only == 'false' && needs.changes.outputs.run-desktop-e2e == 'true'`
   - `runs-on: ubuntu-24.04`
   - `timeout-minutes: 15`
   - `strategy`: `fail-fast: false`, `matrix: { shard: [1, 2, 3] }`
     - Playwright 1.60.0 实测分片均衡度：S1=166s (44t/13f)、S2=155s (41t/8f)、S3=158s (42t/10f)，最大偏斜仅 10s。
   - `env`: `TURBO_CACHE_DIR: .turbo/cache`、`TURBO_CONCURRENCY: "2"`
   - 缓存策略：各 shard 使用 `actions/cache/restore@0057852b...` 恢复 `.turbo/cache`，key 为 `turbo-e2e-${{ runner.os }}-${{ github.head_ref || github.ref_name }}-${{ github.sha }}`，`restore-keys` 依次回退到 PR 分支缓存、`turbo-verify-${{ runner.os }}-${{ github.head_ref || github.ref_name }}-` 与 `turbo-e2e-${{ runner.os }}-`；在 `Build desktop chain` 完成后仅由 `matrix.shard == 1` 且未精确命中缓存时执行 `actions/cache/save@0057852b...`，消除 3 shard 并发保存同一 key 的竞态告警并保证即便测试失败也能保存有效构建缓存。
   - 步骤顺序：
     1. `actions/checkout`（40 位 SHA）
     2. `actions/setup-node`（40 位 SHA，Node 22.19，`cache: npm`）
     3. `npm ci`
     4. `Restore Turborepo local cache`（`actions/cache/restore`，`id: turbo-cache`）
     5. `Install Xvfb`：`if ! command -v xvfb-run >/dev/null 2>&1; then sudo apt-get update && sudo apt-get install -y xvfb; fi`
     6. `Build desktop chain`：`npm run build:desktop`（与 Playwright 分步便于 CI 观测构建 vs 测试耗时）
     7. `Save Turborepo local cache`（`actions/cache/save`，`if: matrix.shard == 1 && steps.turbo-cache.outputs.cache-hit != 'true'`）
     8. `Run Electron E2E (shard)`：
        - `working-directory: packages/desktop`
        - `env`: `SHARD_INDEX: ${{ matrix.shard }}`、`SHARD_TOTAL: ${{ strategy.job-total }}`
        - `run`: `xvfb-run -a --server-args="-screen 0 1280x960x24" npx playwright test -c playwright.config.ts --shard="${SHARD_INDEX}/${SHARD_TOTAL}"`
        - 说明：显式指定 `1280x960x24` 避免 Ubuntu 默认 `640x480x8` 导致 `1200x800` 桌面视口测试异常；使用 `env:` 传参满足无 `${{ }}` 直接插值红线。

2. **`e2e` 聚合汇总 job**（仅汇总 Desktop E2E 分片；`browser-e2e` 仍为同 workflow 内并列 check）：
   - `needs: [changes, desktop-e2e]`
   - `if: always() && !cancelled() && (needs.changes.result != 'success' || (needs.changes.outputs.docs-only == 'false' && needs.changes.outputs.run-desktop-e2e == 'true'))`
     - `needs.changes.result != 'success'` 走 fail-closed：避免 `changes` 失败时 `e2e` 被标记为 `skipped` 而在 GitHub Branch Protection 中被误判为通过；
     - `always() && !cancelled()` 保证单个 shard 失败或超时时仍触发汇总并显式失败，同时在 workflow 被 `cancel-in-progress` 取消时不浪费 runner；
     - `changes` 成功且 docs-only 或非 desktop 变更时保持与 `desktop-e2e` 一致的 `skipped` 语义。
   - `runs-on: ubuntu-24.04`、`timeout-minutes: 5`（无 checkout/install，耗时 ~5s）。
   - 单步校验 `CHANGES_RESULT` 与 `DESKTOP_E2E_RESULT`（经 `env:` 注入）：任一非 `success` 则 `::error::` 并 `exit 1`。

3. **`browser-e2e` job**：
   - 保持 `ubuntu-24.04`、单 job 不拆分，`timeout-minutes` 从 `20` 收紧为 `15`。

### 2.2 Desktop E2E Linux 启动兼容（`--no-sandbox`）

Ubuntu 24.04 runner 启用了 AppArmor userns 限制，未传 `--no-sandbox` 时 Electron Chromium 沙箱初始化会直接退出（`packaged-smoke.spec.ts` 已对 `process.platform === "linux"` 注入 `--no-sandbox` 并在 `build-and-release.yml` 稳定通过）。

- 在 `packages/desktop/e2e/helpers/electron.ts` 新增导出：
  ```ts
  export function electronLaunchArgs(mainEntry: string, userDataDir: string): string[] {
    return [
      mainEntry,
      `--user-data-dir=${userDataDir}`,
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
    ];
  }
  ```
- 将 `packages/desktop/e2e/` 下全部 24 处未打包 Electron 启动点（19 个文件：含 `helpers/{electron,chat,file-tree,rpc-real}.ts`、15 个 spec 文件的 `electron.launch` 以及 `close-to-tray.spec.ts` 中的二次实例 `spawn(electronBinary, ...)`）统一改用 `electronLaunchArgs(mainEntry, userDataDir)`。
- `packaged-smoke.spec.ts` 启动打包产物无 `mainEntry`，保留其既有 `process.platform === "linux" ? ["--no-sandbox"] : []` 逻辑。

### 2.3 回归测试与守卫

1. 更新 `packages/desktop/release-pipeline.test.ts`：
   - 既有全仓供应链安全断言（顶层 `contents: read`、全 job 正整数 `timeout-minutes`、40 位 Action SHA、禁止 `run:` 内 `${{ }}`）自动覆盖新增的 `desktop-e2e` 与 `e2e` 聚合 job；
   - 更新 `e2e.yml` 专项测试，断言：
     - `desktop-e2e` 运行在 `ubuntu-24.04`、`needs: changes`、绑定 `docs-only == 'false'` 与 `run-desktop-e2e == 'true'`、配置 `strategy.fail-fast === false` 与 3 分片 matrix、使用 `actions/cache/restore` + `matrix.shard == 1` `actions/cache/save`、安装 `xvfb` 并通过 `xvfb-run` + `env:` 传 `--shard="${SHARD_INDEX}/${SHARD_TOTAL}"`；
     - `e2e` 聚合 job 声明 `needs: [changes, desktop-e2e]`、`if` 包含 `always()`、`!cancelled()`、`needs.changes.result != 'success'`（fail-closed）、`docs-only == 'false'` 与 `run-desktop-e2e == 'true'`，并通过 `env.CHANGES_RESULT` 与 `env.DESKTOP_E2E_RESULT` 校验 `success`。
2. 在根 `eslint.config.js` 增加面向 `packages/desktop/e2e/**/*.ts`（排除 `packaged-smoke.spec.ts` 与 `helpers/electron.ts`）的 `no-restricted-syntax` 规则（遵循 `docs/official/testing.md`「可用 ESLint 表达的约束优先 ESLint」），按 AST 调用点禁止 `_?electron.launch({ args: [...] })` 与 `spawn(electronBinary, [...])` 传入裸数组，强制统一走 `electronLaunchArgs(mainEntry, userDataDir)`。

---

## 3. 风险与验证计划

- **风险 1：`close-to-tray.spec.ts` 或剪贴板用例在 Ubuntu Xvfb 下的行为差异**
  - 缓解：已在设计阶段核对 `tray.ts` 存在 Linux `resources/tray/tray.png`、所有快捷键均为 `ControlOrMeta+`、Xvfb 显式配 `1280x960x24`；提 PR 后在 GitHub Actions 真实 `ubuntu-24.04` 3 shard 环境跑通全部 126 条用例，若出现 Linux 特定差异立即针对性修复后再汇报。
- **风险 2：本 PR 同步触发 `e2e.yml` 时的冷缓存首跑时间**
  - 缓解：冷构建仅 ~27s，单 shard 预计总耗时 ~4.5m，远低于 `timeout-minutes: 15`。
- **本地验证**：`npm run verify`（覆盖 lint、deps、docs、hygiene、scripts、build、typecheck、全仓单测含 `release-pipeline.test.ts`、i18n）。
- **CI 验证**：PR 创建后盯防 `E2E` workflow（`desktop-e2e (1/2/3)`、`e2e`、`browser-e2e`）与 `PR Build` 全部绿灯。
