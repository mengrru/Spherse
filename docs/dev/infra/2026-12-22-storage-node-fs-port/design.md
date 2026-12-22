# 将 `NodeFsPort` 迁入 `@spherse/storage/node`

> 日期：2026-12-22
> 关联 ADR：`docs/dev/decisions/0024-storage-package-opfs-gateway.md`

## 1. 背景与目标

Step 1（PR #263，ADR-0024）已拆分零运行时依赖的 `@spherse/storage` 包，并将 `FsPort` 契约、`ConflictError`、`isMissingFileError` 与浏览器 OPFS 后端（`@spherse/storage/opfs`）迁出 `@spherse/core`。当时为隔离 Browser 改动风险，`NodeFsPort` 暂留在 `packages/core/src/node/node-fs-port.ts`，导致仓库中并存两份完全相同的 `fs-port-contracts.ts` 测试套件（`packages/storage` 与 `packages/core` 各一份），且底层存储后端横跨两个包。

本次重构完成存储后端的最终收敛：

1. 将 `NodeFsPort` 迁入 `@spherse/storage/node`（新增 `./node` 子路径导出），保持 `@spherse/storage` 零运行时外部依赖，且根入口 `.` 与 `./opfs` 继续 100% browser-safe。
2. 从 `@spherse/core/node` 移除 `NodeFsPort` 导出，更新 `core` / `server` / `browser` 的引用指向 `@spherse/storage/node`。
3. 将 `NodeFsPort` 契约测试与专项单测迁入 `packages/storage`，与 `OpfsFsPort` 共享唯一的 `fs-port-contracts.ts`，删除 `packages/core/src/__tests__/store/fs-port-contracts.ts`。
4. 顺手修复 `NodeFsPort.writeFileIfMissing` 在 `handle.writeFile()` 抛错时未关闭文件描述符（fd 泄漏）、`close()` 掩盖原异常及磁盘残留 0 字节孤儿文件的既有 Bug，并补充单测。
5. 同步补齐 `eslint.config.js` 边界守卫，防止 browser-safe 图谱（`@spherse/storage` 根与 `./opfs`、`@spherse/core` 共享层与 `cordis.ts`、`@spherse/rpc`、`@spherse/app`、`@spherse/web`、`@spherse/browser`、`@spherse/desktop` renderer `src/`）静态或动态导入 `@spherse/storage/node` 或其源码路径，同时保持 `packages/storage/src/node/` 与 `src/opfs/` 相互隔离。

### 明确不做的事

- 不改动 `NodeFsPort` 对外 API 签名、路径规范化语义或 `FsPort` 接口定义。
- 不在本 PR 中处理跨包的 `realpath` 符号链接安全边界校验（涉及 `NodeFsPort`、`server` preview/download、`desktop` open-file，继续保留在 `docs/dev/backlog.md` 作为独立安全项）。
- 不迁出 `@spherse/core/node` 中与业务/项目运行时耦合的其余模块（`createProject`、`sqlite-migrator`、`run-command`、`plugin-loader`、`os-path`、`marketplace-project`、`node-skill-install`）。

## 2. 模块与包边界设计

### 2.1 `@spherse/storage` 导出面

| 子路径 | 导出符号 | 环境约束 |
|---|---|---|
| `.` | `ConflictError`、`isMissingFileError`、`type FsPort`、`type FsEntry`、`type FsStat`、`type FsWatchEvent`、`type FsWatchEventKind`、`type FsPortCapabilities`、`type FsAppendOptions` | browser-safe，零依赖 |
| `./opfs` | `OpfsFsPort`、`type OpfsFsPortOptions`、`type OpfsFileSliceResult`、`type OpfsSliceSelector` | browser-safe，零依赖 |
| `./node`（新增） | `NodeFsPort` | Node.js（仅使用 `node:fs`、`node:fs/promises`、`node:path`），零外部依赖 |

目录结构：

```
packages/storage/src/
  index.ts
  errors.ts
  fs-port.ts
  opfs/
    index.ts
    opfs-driver.ts
    opfs-fs-port.ts
  node/
    index.ts            # export { NodeFsPort } from "./node-fs-port.js";
    node-fs-port.ts     # 迁自 packages/core/src/node/node-fs-port.ts
  __tests__/
    exports.test.ts     # 新增 /node 子路径值/类型快照
    fs-port-contracts.ts
    node-fs-port.test.ts  # 迁自 packages/core/src/__tests__/node/fs-port.contract.test.ts
    opfs-driver.test.ts
    opfs-fs-port.browser.test.ts
    opfs-fs-port.worker.browser.test.ts
```

`packages/storage/package.json`：
- `exports` 新增 `"./node": { "types": "./dist/node/index.d.ts", "import": "./dist/node/index.js" }`。
- `dependencies` 保持为空（不新增任何字段）；`devDependencies` 已有 `@types/node`，满足 `scripts/check-deps.mjs` 对 TypeScript 中 `node:*` 导入的类型依赖检查。

### 2.2 `writeFileIfMissing` fd 泄漏与错误清理修复

原实现：

```ts
async writeFileIfMissing(rel: string, content: string): Promise<boolean> {
  try {
    const handle = await fs.open(this.abs(rel), "wx");
    await handle.writeFile(content, "utf-8");
    await handle.close();
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
}
```

修复为确定性关闭、不掩盖主错误，并在关闭句柄后尽力清理残留孤儿文件（与 `OpfsFsPort.writeFileIfMissing` 保持语义一致）：

```ts
async writeFileIfMissing(rel: string, content: string): Promise<boolean> {
  const absPath = this.abs(rel);
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(absPath, "wx");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
  let writeErr: unknown;
  let hasWriteErr = false;
  try {
    await handle.writeFile(content, "utf-8");
  } catch (err) {
    writeErr = err;
    hasWriteErr = true;
  }
  let closeErr: unknown;
  let hasCloseErr = false;
  try {
    await handle.close();
  } catch (err) {
    closeErr = err;
    hasCloseErr = true;
  }
  if (hasWriteErr || hasCloseErr) {
    await fs.rm(absPath, { force: true }).catch(() => undefined);
    throw hasWriteErr ? writeErr : closeErr;
  }
  return true;
}
```

关键点：
- `EEXIST` 仅在 `fs.open(..., "wx")` 阶段映射为返回 `false`，避免 `writeFile` / `close` 异常被误吞。
- `handle.writeFile` 抛出任何错误（如 `ENOSPC` / `EIO`）时，必定先调用 `handle.close()` 释放 fd，再执行 `fs.rm(absPath, { force: true })` 清理已创建的空/半截文件（先关后删避免 Windows `EBUSY`/`EPERM`），防止后续重试因 `EEXIST` 误判文件已存在。
- 若 `writeFile` 与 `close` 同时抛错，保留主错误 `writeErr` 不被 `closeErr` 掩盖；若仅 `close` 抛错，则清理残留文件并向上抛出 `closeErr`。
- 新增 3 条专项单测：
  1. `writeFile` 失败 + `close` 成功 → `close()` 精确调用 1 次、残留文件被清理、透出原 `writeFile` 错误；
  2. `writeFile` 失败 + `close` 同时失败 → 保留原 `writeFile` 错误不被掩盖、残留文件被清理；
  3. `writeFile` 成功 + `close` 失败 → 透出 `close` 错误并清理残留文件。

### 2.3 上游消费方迁移

1. **`@spherse/core`**（已声明 `dependencies["@spherse/storage"] = "*"`）：
   - 删除 `packages/core/src/node/node-fs-port.ts`。
   - `packages/core/src/node/index.ts` 移除 `NodeFsPort` 导出。
   - `packages/core/src/node/{platform-storage,marketplace-project,node-skill-install}.ts` 改为 `import { NodeFsPort } from "@spherse/storage/node";`。
   - `packages/core/src/__tests__/` 下所有测试文件（含 `helpers.ts`、`plugins/tools/helpers.ts`、`utils/zip.test.ts` 与各 store/plugin/node/service 单测）改为 `import { NodeFsPort } from "@spherse/storage/node";`。
   - 删除重复的 `packages/core/src/__tests__/store/fs-port-contracts.ts` 与已迁出的 `packages/core/src/__tests__/node/fs-port.contract.test.ts`。
   - 更新 `packages/core/src/__tests__/exports.test.ts` 中 `/node` 快照（移除 `NodeFsPort`）。
2. **`@spherse/server`**：
   - 生产代码无直接引用；仅 `packages/server/src/__tests__/rpc-content.test.ts` 与 `rpc-settings.test.ts` 改为 `import { NodeFsPort } from "@spherse/storage/node";`。
   - `packages/server/package.json` 的 `devDependencies` 增加 `"@spherse/storage": "*"`（`packages/storage` 在根 `workspaces` 中位于 `packages/server` 之前，DAG 合法）。
3. **`@spherse/browser`**（已声明 `dependencies["@spherse/storage"] = "*"`）：
   - 仅测试辅助文件 `packages/browser/src/__tests__/project-registry-test-support.ts` 改为 `import { NodeFsPort } from "@spherse/storage/node";`（不进入生产浏览器打包图谱）。

## 3. ESLint 与构建边界守卫

调整根目录 `eslint.config.js`（严格遵循 ESLint 9 flat config 后覆前顺序，并用 `npx eslint --print-config` 实测确认）：

1. **`globals.node` 区块**：加入 `packages/storage/src/node/**/*.ts`。
2. **`packages/storage` 规则拆分为两段**（置于 `packages/*/src/**` 通配区块之后，防止被覆盖）：
   - 共享与 OPFS 段：`files: ["packages/storage/src/**/*.ts"]`，`ignores: ["packages/storage/src/node/**", "packages/storage/src/**/__tests__/**", "packages/storage/src/**/*.test.ts"]`
     - `no-restricted-imports` 禁止：`node:*`、`cordis`、`cordis/*`、`@spherse/*`、`./node`、`./node/**`、`../node`、`../node/**`、`../../node`、`../../node/**`。
     - `no-restricted-syntax` 禁止对应 `ImportExpression` 动态导入（`/^(?:node:|cordis(?:\/|$)|@spherse\/|(?:\.\.?\/)+node(?:\/|$))/`）。
   - Node 段：`files: ["packages/storage/src/node/**/*.ts"]`，`ignores: ["packages/storage/src/node/**/__tests__/**", "packages/storage/src/node/**/*.test.ts"]`
     - `no-restricted-imports` 禁止：`cordis`、`cordis/*`、`@spherse/*`、`../opfs`、`../opfs/**`、`../../opfs`、`../../opfs/**`（允许 `node:*`，且与 `src/opfs/` 单向/双向隔离）。
     - `no-restricted-syntax` 禁止对应动态导入（`/^(?:cordis(?:\/|$)|@spherse\/|(?:\.\.?\/)+opfs(?:\/|$))/`）。
3. **跨包 browser-safe 禁令同步**：
   - `ncNodeImpl`（作用于 `packages/core/src/**` 共享层及 `src/cordis.ts`）补充 `"@spherse/storage/node"`、`"@spherse/storage/node/*"`；`ncNoNodeDynamic` 补充禁止动态导入 `/^@spherse\/(?:core|storage)\/node(\/|$)/`。
   - 浏览器图谱（`packages/{browser,rpc,app,web,desktop}/src/**`，不含 `packages/desktop/electron/**`）的 `no-restricted-imports` 补充 `"@spherse/storage/node"`、`"@spherse/storage/node/*"`，同时为 `packages/{browser,app,web,desktop}/src/**` 补充动态 `ImportExpression` 禁令（禁止 `@spherse/core/node` 与 `@spherse/storage/node`），并**显式合并**至 `packages/app/src/{features,layouts,pages,components/markdown-content}/**/*.tsx` 的 `no-restricted-syntax` 数组中，确保不覆盖既有 `dark:` / 硬编码颜色规则；`packages/desktop/src/**` 与 `packages/web/src/**` 同步保留 `@/*` 深度导入禁令，不被通用规则覆盖。
   - `packages/rpc/src/**` 专属的 `no-restricted-imports` 与 `rpcNoNodeDynamic` 同步补充 `"@spherse/storage/node"` / `"@spherse/storage/node/*"`（`/^(?:@spherse\/(?:core|storage)\/node)(?:\/|$)/`）。

## 4. 验证计划

1. `npx eslint --print-config` 验证 6 个代表文件的最终生效规则：`packages/storage/src/fs-port.ts`、`packages/storage/src/node/node-fs-port.ts`、`packages/browser/src/worker/index.ts`、`packages/rpc/src/index.ts`、`packages/desktop/src/main.tsx`、`packages/app/src/pages/ChatPage.tsx`。
2. `npm run verify`（覆盖 `lint`、`check:deps`、`check:docs`、`check:hygiene`、`test:scripts`、全包 `build`/`typecheck`/`test`（含 `@spherse/storage` Node + Chromium 浏览器双项目测试）、`check:i18n`）。
3. `npm run check:bundle -- --strict`（验证 Browser/Worker 打包产物包体预算与 Worker 零反向依赖硬不变量；`node:*` 隔离由 ESLint 与 Vite 构建保障）。
4. `packages/storage` 内新增测试覆盖：
   - `/node` 导出面值与类型快照（`exports.test.ts`）。
   - `NodeFsPort` 全套 `runFsPortContract` + FSWatcher 错误隔离 + in-flight stat 过滤 + 目录重建 `add` 事件 + win32 `EPERM`/`EBUSY` 重试 + `writeFileIfMissing` 写失败关闭 fd、不掩盖主错误与残留文件清理。
