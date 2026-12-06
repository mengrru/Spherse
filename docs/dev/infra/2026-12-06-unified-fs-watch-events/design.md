# Design: 统一文件变更事件（Core `fs/changed` + Browser `OpfsFsPort.watch` + 共享 `busFsWatchChannel`）

- 日期：2026-12-06
- 状态：reviewed（4C / 5I / 4M / 3m 已全部处理，见文末 Review 处理记录）
- 分支：`feat/browser-file-events-8b4e`（基于最新 `origin/dev`）
- 关联：
  - `docs/dev/infra/2026-11-22-storage-port-abstraction/design.md`（`FsPort.watch` 与 `FsWatchEvent` 端口契约）
  - `docs/dev/infra/2026-12-04-nc4-rpc-method-components/design.md`（ADR-0018、RPC 通道组件与 `@spherse/rpc/bus`）
  - `docs/dev/investigation/2026-12-03-cordis-rc14-runtime-semantics/README.md`（cordis 4.0.0-rc.14 语义实测）
  - `docs/dev/investigation/2026-11-22-browser-matrix/README.md`（浏览器兼容矩阵与 OPFS 单写者约束）

---

## 1. 背景与目标

### 1.1 现状问题

1. **Browser 版缺失文件变更事件**：
   - `OpfsFsPort` 声明 `capabilities.watch = false` 且未实现 `watch()`；
   - `fs-watcher.ts` 与 `fsWatchChannel` 作为历史遗留留在 `packages/server`；
   - `packages/browser/src/worker/rpc-app.ts` 未挂载 `fs-watch` 通道，前端订阅 `bus:{projectId}:fs-watch` 返回 `-32000` 并被 `bus-store.ts` 静默吞掉。
   - 结果导致 `packages/app` 中全部 **9 处** `fs-watch` 消费方在 Browser 版静默失效：UI SDK `spherse.events.on("file:update")` 瘫痪、Agent 写入或跨 Tab 写入后文件树与打开文件不刷新、项目主题保存后不热重载、Agent 主题 / 欢迎页 / 自定义侧栏配置与内容不热更新、编辑器冲突检测失效。
2. **能力归属割裂**：
   - 按 ADR-0016 / ADR-0018，core 服务在 cordis 生态内产出领域事件，`@spherse/rpc/bus` 只做「core 事件 → RPC 通道」映射；
   - 现状 `fs-watch` 是唯一由 server 层直接调 `fsPort.watch` 并用模块级全局 `Map<projectId, ...>` 维护引用计数的通道，导致 core 内部与外部插件无法通过 cordis 消费文件变更，也存在多实例/测试串台隐患。
3. **`NodeFsPort.watch` 与 `OpfsFsPort` 存在已知毛边**：
   - `NodeFsPort.watch` 未监听 `FSWatcher` 的 `error` 事件；子目录 `watch("sub", cb)` 时 `scan(absRoot, "")` 产生的 `seen` key 与 `path.relative(this.root, abs)` 不匹配导致修改误报 `add`、删除静默丢事件；`onChange` 同步抛错会被 `.catch()` 误判为 `unlink`；`close()` 后在途 `fs.stat` 回调仍会触发。
   - `OpfsFsPort.unlink` / `rm` 在父目录缺失时抛 `NotFoundError`（违反幂等契约）；`fileFor` / `unlink` 对空路径或 `.` 缺少守卫。

### 1.2 目标

1. **补齐 Browser 版 `OpfsFsPort.watch`**：基于 `OpfsFsPort` 写原语拦截派发 `FsWatchEvent`，100% 兼容目标浏览器矩阵（含 Firefox / Safari / iOS Safari），覆盖 Browser 版全部项目内写路径，并跑通既有 `FsPort` 契约测试套。
2. **文件变更事件回归 Core Cordis 生态**：在 `ProjectService` 内暴露标准 cordis 事件 `fs/changed`（`ctx.on("fs/changed", listener)`），经 `internal/listener` 按项目作用域隔离并实现 0→1 / 1→0 按需懒启停，彻底移除全局模块级 `watchers` Map。
3. **统一两端 RPC 通道实现**：将 `fs-watch` 通道下沉为 `@spherse/rpc/bus` 的共享组件 `busFsWatchChannel`，仅做「`ctx.on("fs/changed")` → 过滤（含过滤 `*.spdata.tmp`）→ wire 词汇映射 → `emit`」；`packages/server` 与 `packages/browser` 共用同一组件，删除 `packages/server/src/bus/` 与 `packages/server/src/rpc/fs-watch-channel.ts`。
4. **修复 `NodeFsPort.watch` 与 `OpfsFsPort` 边界缺陷**：补齐 `error` 监听、子目录 `scan` 前缀、`onChange` 异常隔离、`closed` 守卫与 `unlink`/`rm` 缺父目录幂等。
5. **Wire 协议与前端零改动**：`@spherse/contracts` 的 `fsWatchChangeEvent` 与 `packages/app` 全部 9 处消费方保持不变，在 Browser 版自动恢复工作。

### 1.3 非目标

- 不引入 `FileSystemObserver`（仅 Chromium 133+ 支持，Firefox / Safari 全线不支持；OPFS 无外部写者，无额外收益）。
- 不对 Node 端叠加「内部写拦截 + `fs.watch` 双源去重」（跨 OS 回调延迟不稳定，易引入双发闪烁或误吞外部编辑）。
- 不在服务端 / SharedWorker 侧增加事件防抖（保留前端各消费方 250~300ms 去抖；实时契约不变）。
- 不实现 Browser 端缺失的通用 HTTP `uploadFile` 路由（属独立资源面/RPC 能力，未来接入走 `project.writeBinaryFile` 将自动获益）。
- 本次不迁移 `trigger` 通道到 `ctx.on`（保留 `busTriggerChannel` 现状，后续可独立对齐）。

---

## 2. 决策汇总

| 编号 | 决策 | 依据 |
|---|---|---|
| D-FSW-1 | **Browser 端事件源采用 `OpfsFsPort` 写原语拦截**，不依赖 `FileSystemObserver` | Browser 版单 SharedWorker 属主约束下全部项目内写入均汇聚到唯一 `OpfsFsPort`（SW 只读）；纯 JS 实现 100% 覆盖 Chrome / Edge / Firefox / Safari / iOS Safari，零轮询 |
| D-FSW-2 | **文件变更事件归属 Core `ProjectService`，以标准 cordis 事件 `fs/changed` 暴露** | 统一 core 观察类事件模型（`agent/*`、`session/updated`、`fs/changed`，以及未来 `trigger/*`）；`fsPlugin` 只是可选 LLM 工具插件且禁派发，真实归属是持有 `fsPort` 的核心服务 `ProjectService` |
| D-FSW-3 | **`ProjectService` 通过 cordis `internal/listener` + `symbols.isolate` 实现按项目隔离的 0→1 / 1→0 懒启停** | 避免数百个无订阅者的 `openProject` 单测空开 OS `fs.watch` 与递归 `scan()`；同时保留 `fsPort.watch` 不可用/抛错时订阅侧同步感知错误的能力；补一条 `rc14-semantics.test.ts` 探针钉住该语义 |
| D-FSW-4 | **过滤策略（`WATCHED_CATEGORIES` + `.git`/`node_modules`/`*.spdata.tmp`）与 wire 词汇映射留在 `@spherse/rpc/bus` 的 `busFsWatchChannel`** | Core 的 `fs/changed` 派发原始 `FsWatchEvent`（面向全部核心/外部插件），bus 通道决定向前端暴露的子集并过滤 DataStore 原子写临时文件 `*.spdata.tmp` 减少无效帧 |
| D-FSW-5 | **复合目录操作（`rm` 递归删目录 / `rename` 目录 / `copyTree`）采用顶层收敛语义** | 避免大目录移动/删除引发事件风暴；`ContentQueryBridge` 已按前缀失效子树 query；所有实际新建祖先目录的写原语统一对新建的各级目录发 `add`（已存在及空/`.` 不发）以保证根目录 listing 正确刷新 |
| D-FSW-6 | **`OpfsFsPort` 路径统一将 `\` 转为 `/`，拒绝盘符路径与空文件路径，对外一律派发规范形 `segments.join("/")`** | 消除反斜杠路径在 `OpfsFsPort` 落盘或派发 `relPath` 时的平台不一致，修复 `""`/`.` 误建 `"undefined"` 文件缺陷 |
| D-FSW-7 | **后端 / SharedWorker 侧不加防抖；顺带修复 `NodeFsPort.watch` 的子目录前缀、`error` 监听、`onChange` 异常隔离与 `closed` 竞态** | 前端消费方已自带去抖；修复既有稳定性与正确性缺陷 |

---

## 3. 详细设计

### 3.1 `OpfsFsPort` 写拦截与 `watch()` 实现（`packages/core/src/store/opfs-fs-port.ts`）

#### 3.1.1 能力声明与路径规范化

- `readonly capabilities = { atomicRename: false, watch: true };`
- `assertRelInside(rel: string): string[]` 升级为：
  1. 先执行 `const normalized = rel.replace(/\\/g, "/");`
  2. 若 `normalized.startsWith("/")` 或 `/^[a-zA-Z]:/.test(normalized)`（对齐 `paths.ts` 的 `win32.isAbsolute`，同时拒绝 `C:/...` 与盘符相对路径 `C:foo`），抛 `FsPort rejects absolute path: ${rel}`
  3. 逐段处理 `""` / `"."` / `".."`，根外逃逸抛 `FsPort rejects escaping path: ${rel}`
  4. 规范形相对路径统一由 `segments.join("/")` 产出（项目根为 `""`），所有方法在入口即规范化，杜绝原始路径字符串拼接与非规范路径派发。
- `fileFor(segments: string[], create: boolean)` 在 `segments.length === 0` 时抛 `Error("FsPort rejects empty file path")`，防止 `writeFile("", ...)` 在 OPFS 误建名为 `"undefined"` 的文件。

#### 3.1.2 `watch(relPath, onChange)` 订阅管理

```ts
interface OpfsWatcher {
  readonly prefix: string;
  readonly onChange: (event: FsWatchEvent) => void;
}
```

- `watch(relPath: string, onChange: (event: FsWatchEvent) => void): () => void`
  - 对 `relPath` 调用 `assertRelInside(relPath)` 得到 `prefix = segments.join("/")`（非法路径同步抛错）。
  - 向 `private readonly watchers = new Set<OpfsWatcher>()` 登记。
  - 返回幂等取消函数 `() => { this.watchers.delete(entry); }`。
- `private emitWatch(relPath: string, kind: FsWatchEventKind): void`
  - 若 `relPath === ""` 或 `this.watchers.size === 0`，直接返回。
  - 快照遍历 `[...this.watchers]`，仅当 `w.prefix === "" || relPath === w.prefix || relPath.startsWith(`${w.prefix}/`)` 时调用 `w.onChange({ relPath, kind })`。
  - 每次回调以 `try { w.onChange(event); } catch { /* isolate watcher failure */ }` 隔离，确保订阅者异常永不导致已落盘的写原语 reject。
- `destroy()` 中清空 `this.watchers.clear()`。

#### 3.1.3 统一祖先目录创建（`ensureDir`）与各写原语事件语义

抽取共享辅助 `private async ensureDir(segments: string[]): Promise<string[]>`：
- 当 `this.watchers.size === 0` 时直接快路径逐级 `getDirectoryHandle(part, { create: true })` 返回 `[]`（零额外探测 IO）。
- 当 `this.watchers.size > 0` 时逐级先 `getDirectoryHandle(part, { create: false })`，遇 `NotFoundError` 才 `{ create: true }` 并记录该级规范路径 `acc.join("/")`，返回本次实际新建的目录列表（从浅到深）。

抽取私有内部写原语（`writeTextInternal`、`writeBinaryInternal`、`rmInternal`、`copyTreeInternal`，均不触发 `emitWatch`），仅由公开方法在落盘**完全成功后**按序先派发本次新建的祖先目录 `add`、再派发目标事件：

| 原语 | 守卫 & 存在性探测（仅 `watchers.size > 0`） | 成功后的事件语义（均为规范形 `relPath`） | 失败 / 幂等 no-op |
|---|---|---|---|
| `writeFile(rel, content)` | 拒空路径；写前 `pathExists(canonical)` | 新建祖先目录 `add`（如有）→ `canonical` (`existed ? "change" : "add"`)，均在 `writable.close()` 后 | 写失败不发 |
| `writeBinaryFile(rel, data)` | 同上 | 同上 | 写失败不发 |
| `writeFileIfMissing(rel, content)` | 拒空路径；先探存在性，走 `writeTextInternal`（不经 `this.writeFile` 防重复） | 仅返回 `true` 时：新建祖先目录 `add`（如有）→ `canonical` (`add`) | 已存在返回 `false` 不发 |
| `appendFile(rel, content)` | 拒空路径；**在 `fileFor(..., true)` 之前**探 `pathExists(canonical)` | 新建祖先目录 `add`（如有）→ `canonical` (`existed ? "change" : "add"`) | 写失败不发 |
| `mkdirp(rel)` | `segments.length === 0` 直接 return | 对 `ensureDir(segments)` 返回的每个新建目录按从浅到深发 `add` | 已存在目录与空/`.` 不发 |
| `unlink(rel)` | `segments.length === 0` 直接 return；`dirFor(dirname, false)` 放进 `try/catch` 吞 `NotFoundError` | 仅当 `removeEntry` 实际删除成功时发 `canonical` (`unlink`) | 目标或父目录不存在时幂等返回不发 |
| `rm(rel, options)` | 同上（`dirFor(dirname, false)` 放进 `try/catch` 吞 `NotFoundError`） | **顶层收敛**：仅当 `removeEntry` 实际删除成功时发 `canonical` (`unlink`) | 目标或父目录不存在时幂等返回不发 |
| `copyFile(from, to)` | 拒空路径；写前 `pathExists(relTo)`，走 `writeBinaryInternal` | 新建祖先目录 `add`（如有）→ `relTo` (`existed ? "change" : "add"`) | 失败不发 |
| `copyTree(from, to)` | 规范化 `relFrom` / `relTo`；若 `relFrom === relTo` 或 `relFrom !== "" && relTo.startsWith(`${relFrom}/`)` 抛错防自拷贝无限递归；写前 `pathExists(relTo)`；内部递归全部基于规范前缀 | **顶层收敛**：新建 `relTo` 祖先目录 `add`（如有）→ `relTo` (`existed ? "change" : "add"`)（注：目标为已存在目录时维持现有合并语义） | 失败不发 |
| `rename(from, to)` | 规范化 `relFrom` / `relTo`；`relFrom === ""` 或 `relTo === ""` 抛错；`relTo.startsWith(`${relFrom}/`)` 抛错防删自身；`relFrom === relTo` 时先验源存在性后 no-op；写前 `pathExists(relTo)` | **顶层收敛**：`copyTreeInternal` + `rmInternal` 成功后依次发新建 `relTo` 祖先目录 `add`（如有）→ `relFrom` (`unlink`) → `relTo` (`toExisted ? "change" : "add"`) | 源缺失或中途失败不发 |

> **为什么所有隐式创建父目录的写原语都要通过 `ensureDir` 对新建祖先目录发 `add`？**
> `packages/app/src/queries/content.ts` 的 `directoryKeyMatchesChangedPath` 按 `dirPath === parentDirOf(changedPath)` 失效目录缓存。无论是先 `mkdirp("a/b")` 再 `writeFile("a/b/note.md")`（此时 `writeFile` 的 `ensureDir` 新建 0 目录、不重复发事件），还是直接 `fsPort.writeFile("a/b/note.md", ...)` / `rename("x.md", "a/b/x.md")`，对新建的 `"a"` 发 `add` 才能使展开中的根目录 `""` 缓存失效并立刻显示 `a/`。

---

### 3.2 `NodeFsPort.watch` 缺陷与稳定性修复（`packages/core/src/node/node-fs-port.ts`）

针对现有实现（`node-fs-port.ts:109-153`）修复五处缺陷：

1. **修复子目录 `watch(rel, cb)` 的 `scan` 前缀错位（C1）**：
   - 计算 `const rawPrefix = toPosix(path.relative(this.root, absRoot)); const rootPrefix = rawPrefix === "." ? "" : rawPrefix;`
   - 启动 `scan(absRoot, rootPrefix)`，使 `seen` 中的 key 与回调内 `toPosix(path.relative(this.root, abs))` 保持一致（此前 `scan(absRoot, "")` 导致子目录监听时改文件误报 `add`、删文件静默丢 `unlink`）。
2. **拆分 `fs.stat` 错误处理与 `onChange` 回调（C4）**：
   - 不再把 `onChange` 放在 `.then(...).catch(...)` 链中（此前 `onChange` 同步抛错会被 `.catch` 误判为文件不存在并错发 `unlink`，甚至触发 unhandledRejection）。
   - 改为独立 `async` 处理器：`try { stat = await fs.stat(abs); } catch (err) { if (closed || !isMissingFileError(err)) return; ...; return; }`，随后在独立 `try { onChange(...); } catch { /* isolate */ }` 中派发。
3. **监听 `watcher.on("error", ...)` 并共用幂等 `stop()`**：
   - 抽取 `const stop = () => { if (closed) return; closed = true; try { watcher.close(); } catch { /* already closed */ } };`
   - 绑定 `watcher.on("error", stop)` 与返回 disposer `stop`，防止监控目录被外部删除时 Node EventEmitter 未捕获 `error` 崩溃进程。
4. **`closed` 守卫覆盖 `scan()` 与异步 `stat` 回调**：
   - `scan()` 循环与递归入口均检查 `if (closed) return;`；异步 `stat` 完成后先检查 `if (closed) return;` 再更新 `seen` 或调用 `onChange`。
5. **逃逸路径与目录删除 `seen` 清理**：
   - 若 `relPath === ""`、`relPath === ".."`、`relPath.startsWith("../")` 或 `path.isAbsolute(relPath)`（含 Windows 跨盘符），丢弃不上报。
   - 当 `previous === "dir"` 被 `unlink` 时，顺带清理 `seen` 中所有以 `` `${relPath}/` `` 为前缀的旧子条目，避免目录重建后子文件误报 `change`。

---

### 3.3 Core Cordis 事件 `fs/changed`（`packages/core/src/services/project/`）

#### 3.3.1 事件契约声明

新增 `packages/core/src/services/project/events.ts`：

```ts
import type { FsWatchEvent } from "../../store/fs-port.js";
import type { ProjectService } from "./project-service.js";

declare module "cordis" {
  interface Events {
    "fs/changed"(this: ProjectService, event: FsWatchEvent): void;
  }
}
```

在 `packages/core/src/services/project/project-service.ts` 顶部 `import "./events.js";`（通过 `OpenProjectHandle.project: ProjectService` 进入 `@spherse/core` 根入口的 `.d.ts` 类型图谱，由 `npm run build && npm run typecheck` 验证消费方包 `@spherse/rpc` 无需任何内部路径即可获得 `ctx.on("fs/changed", ...)` 类型推导）。

#### 3.3.2 `ProjectService` 内按需懒启停机制

`project-service.ts` 经 `../../cordis.js` 导入 `symbols`（遵循 `eslint.config.js` 禁直接 import `"cordis"` 规则）。

`ProjectService` 持有：
- `private readonly fsChangeHooks: Array<{ readonly callback: (event: FsWatchEvent) => unknown; removed: boolean }> = [];`
- `private fsWatchCloser: (() => void) | null = null;`
- `private closed = false;`

在 `ProjectService[Service.init]()` 完成 `await this.open()` 之后、`this.home.effect(() => () => this.close())` 之前登记 `internal/listener` 钩子：

```ts
const self = this;
const projectIsolate = this.home[symbols.isolate].project;
this.home.on("internal/listener", function (this: Context, name, listener, options) {
  if (name !== "fs/changed") return;
  if (this[symbols.isolate].project !== projectIsolate) return;
  return this.effect(() => {
    if (self.closed) {
      throw new Error("Project is not open");
    }
    if (self.fsChangeHooks.length === 0) {
      self.startFsWatch();
    }
    const hook = { callback: listener as (event: FsWatchEvent) => unknown, removed: false };
    if (options.prepend) self.fsChangeHooks.unshift(hook);
    else self.fsChangeHooks.push(hook);
    return () => {
      if (hook.removed) return;
      hook.removed = true;
      const idx = self.fsChangeHooks.indexOf(hook);
      if (idx >= 0) self.fsChangeHooks.splice(idx, 1);
      if (self.fsChangeHooks.length === 0) {
        self.stopFsWatch();
      }
    };
  }, 'ctx.on("fs/changed")');
});
```

`startFsWatch` / `stopFsWatch` / `dispatchFsChange` / `close`：

```ts
private startFsWatch(): void {
  if (this.fsWatchCloser) return;
  if (!this.fsPort.capabilities.watch || typeof this.fsPort.watch !== "function") {
    throw new Error("fs watch is not supported by the storage backend");
  }
  this.fsWatchCloser = this.fsPort.watch("", (event) => {
    this.dispatchFsChange(event);
  });
}

private stopFsWatch(): void {
  const closer = this.fsWatchCloser;
  this.fsWatchCloser = null;
  if (!closer) return;
  try {
    closer();
  } catch (err) {
    this.home.logger.error(err);
  }
}

private dispatchFsChange(event: FsWatchEvent): void {
  if (this.closed) return;
  const hooks = [...this.fsChangeHooks];
  for (const hook of hooks) {
    if (hook.removed) continue;
    try {
      const result = hook.callback.call(this, event);
      if (
        result !== null &&
        (typeof result === "object" || typeof result === "function") &&
        typeof (result as PromiseLike<unknown>).then === "function"
      ) {
        Promise.resolve(result).catch((err: unknown) => {
          this.home.logger.error(err);
        });
      }
    } catch (err) {
      this.home.logger.error(err);
    }
  }
}

private close(): void {
  this.closed = true;
  this.stopFsWatch();
  for (const hook of this.fsChangeHooks) hook.removed = true;
  this.fsChangeHooks.length = 0;
  this.configStore = null;
  this.skillStore = null;
}
```

关键不变量与边界（同步写入 `docs/official/architecture/capabilities.md`）：
1. **多项目严格隔离**：`internal/listener` 是全局 `bail`，按 `this[symbols.isolate].project === projectIsolate` 放行其他项目。
2. **懒启停与同步抛错**：0→1 时启动 `fsPort.watch`（不支持或抛错直接同步抛出，不留脏状态）；1→0（退订 / 子 fiber 卸载 / 项目关闭）立即 `stopFsWatch()`（先清引用再 `try/catch` 调 `closer()`）。
3. **观察类异常隔离**：同步抛错与 `PromiseLike` 拒绝均捕获记 `home.logger.error`，不阻断兄弟监听器，不产生 `unhandledRejection`。
4. **作用域约束**：`fs/changed` 仅支持在项目作用域内的 `ctx` 上订阅，不支持在根 `app.ctx` 或经 `{ global: true }` 跨项目懒订阅（无匹配 `ProjectService` 时 cordis 会静默落入不会触发的普通 `_hooks`）；测试中使用 `mountGroup` 桩服务时无真实 `ProjectService`，需在真实 `openProject`/`createProject` 上验证 watcher 生命周期与失败路径。

---

### 3.4 共享 `busFsWatchChannel`（`packages/rpc/src/bus/fs-watch-channel.ts`）

```ts
import { RpcErrorCode } from "@spherse/contracts";
import { categorizePath, type FsWatchEvent, type PathCategory } from "@spherse/core";
import { RpcAppError } from "../host/index.js";
import { defineChannel } from "../registry/index.js";

const WATCHED_CATEGORIES: ReadonlySet<PathCategory> = new Set([
  "userFiles",
  "rootIndex",
  "changelog",
  "projectConfig",
  "projectTheme",
  "agentTheme",
  "skills",
]);

function shouldReport(relPath: string): boolean {
  const segments = relPath.split("/");
  if (segments.includes("node_modules") || segments.includes(".git")) return false;
  if (segments[segments.length - 1].endsWith(".spdata.tmp")) return false;
  return WATCHED_CATEGORIES.has(categorizePath(relPath));
}

function toBusEventType(kind: FsWatchEvent["kind"]): "rename" | "change" {
  return kind === "change" ? "change" : "rename";
}

export const busFsWatchChannel = defineChannel({
  name: "bus-fs-watch-channel",
  inject: ["project"],
  channel: "fs-watch",
  attach: (ctx, _config, emit) => {
    try {
      const dispose = ctx.on("fs/changed", (event) => {
        const relPath = event.relPath.replace(/\\/g, "/");
        if (!shouldReport(relPath)) return;
        emit({
          type: "change",
          payload: { eventType: toBusEventType(event.kind), path: relPath },
        });
      });
      return () => {
        void dispose();
      };
    } catch (err) {
      throw new RpcAppError(
        RpcErrorCode.AppNotFound,
        err instanceof Error ? err.message : String(err),
      );
    }
  },
});
```

- 在 `packages/rpc/src/bus/index.ts` 新增导出 `busFsWatchChannel`，同步更新 `packages/rpc/src/__tests__/exports.test.ts` 快照。
- 先做一次 `relPath = event.relPath.replace(/\\/g, "/")` 再同时用于 `shouldReport` 与 `emit`，确保 wire 层 `path` 恒为 POSIX 形态。
- 全文件 browser-safe，零 `node:*`、零直接 `cordis` import，无模块级可变状态。

---

### 3.5 两端组合根接入与受影响代码/测试面

| 包 | 变更 |
|---|---|
| `packages/server` | · `src/rpc/groups.ts`：从 `@spherse/rpc/bus` 导入 `busFsWatchChannel` 替换 `fsWatchChannel`；`ProjectRpcConfig` 与 `projectRpcConfig` 移除 `fsWatch` 配置项<br>· **删除** `src/bus/fs-watcher.ts`（`src/bus/` 目录清空删除）与 `src/rpc/fs-watch-channel.ts`<br>· **删除** `src/__tests__/fs-watcher.test.ts`（等价覆盖迁入 `packages/core` 与 `packages/rpc`）<br>· 更新 `src/__tests__/rpc-channels.test.ts`（移除对旧 `fsWatchChannel` 名称 `"rpc-fs-watch"`、`acquireFsWatch` 与 `config.fsWatch` wiring 的旧断言，改为精简验证 server 侧挂载的 `busFsWatchChannel` 正常工作，保留全部 `debugChannel` 用例）<br>· 更新 `src/__tests__/rpc-method-map.test.ts`（移除 `../rpc/fs-watch-channel.js` import，改断言 `projectRpcChannels` 含 `busFsWatchChannel` 且 `projectRpcConfig` 不再含 `fsWatch`） |
| `packages/browser` | · `src/worker/rpc-app.ts`：`PROJECT_CHANNELS` 变为 `[busAgentSessionChannels, busTriggerChannel, busFsWatchChannel]`<br>· 更新 `src/__tests__/worker-rpc.browser.test.ts`：更新 L189 通道键清单为 `["agent", "fs-watch", "session", "trigger"]`；移除 L401-402 对 `fs-watch` 返回 `-32000` 的旧断言（保留 `debug` 与 `nope`）；新增真实 OPFS + SharedWorker `fs-watch` 端到端与多 Port（多 Tab）广播/清理测试 |
| `packages/rpc` | · 新增 `src/bus/fs-watch-channel.ts` 并在 `src/bus/index.ts` 导出<br>· 更新 `src/__tests__/exports.test.ts`（`/bus` 快照新增 `busFsWatchChannel`）<br>· 更新 `src/__tests__/bus-channels.test.ts`：`ALL_CHANNELS` 加入 `busFsWatchChannel`，同步 L160 (`["agent", "session", "trigger", "fs-watch"]`) 与 L312 (`["agent", "session", "fs-watch"]`)，新增 `busFsWatchChannel` 专项契约测试 |
| `packages/contracts` | 无改动 |
| `packages/app` | 无改动（9 处消费方自动恢复） |

### 3.6 多 Tab 广播与生命周期（Browser SharedWorker）

1. **多 Tab 广播**：Tab A 与 Tab B 各自经 `MessagePort` 连入同一个 `SharedWorker`（单例 `BrowserRpcApp`），各持一个 `RpcConnectionHandler`。两 Tab 订阅 `bus:{projectId}:fs-watch` 后，`ProjectService.fsChangeHooks` 中有 2 个 listener，底层共享 1 个 `OpfsFsPort.watch("", ...)`。任一 Tab 或 Agent 写 OPFS → `OpfsFsPort` 派发 → `ProjectService` 通知两 listener → 经各自 `MessagePort` 广播到两 Tab。
2. **清理路径**：
   - 组件卸载 / 显式 `unsub` → `RpcConnectionHandler.handleUnsub` → `detach()` → 清理 `ctx.effect` → `fsChangeHooks` 归零关闭 watcher；
   - Tab 关闭 → `runtime-transport.ts` 在 `pagehide`（非 bfcache）发送 `{ type: "close" }` → `RpcConnectionHandler.onClose()` 逐一 `detach()`；
   - 项目删除 / 关闭 → `closeProject` → `handle.fiber.dispose()` → 级联销毁 `busFsWatchChannel` fiber 与 `ProjectService.close()`，兜底释放全部监听。

---

## 4. 测试与验证计划

### 4.1 单元测试与契约测试

| 层级 | 文件 | 覆盖要点 |
|---|---|---|
| Core cordis 探针 | `packages/core/src/__tests__/cordis/rc14-semantics.test.ts` | 新增断言：`internal/listener` + `symbols.isolate` 拦截 `ctx.on` 返回 `this.effect` disposer 时，支持多项目隔离、`ctx.once`、显式 `off()` 幂等、子 fiber 销毁、同步抛错不留脏状态 |
| Core `FsPort` 共享契约 | `packages/core/src/__tests__/store/fs-port-contracts.ts` | **仅放跨平台可移植断言**（同时跑在 `NodeFsPort` 和 `OpfsFsPort`）：`add`/`change`/`unlink`、已存在子目录的 `watch("sub", cb)` 前缀过滤与事件归类（覆盖 C1）、`writeFileIfMissing` 已存在不发、`unlink`/`rm`（含父目录缺失）幂等不发、`rename`/`copyFile`/`copyTree` 用包含匹配断言目标事件、`close()` 幂等且关闭后不再收事件、watcher 回调抛错不阻断写入且不误报 `unlink`（覆盖 C4） |
| Core `OpfsFsPort` 专项 | `packages/core/src/__tests__/store/fs-port.contract.browser.test.ts` | 断言精确确定性 OPFS 事件序列：反斜杠路径归一化 & 拒绝盘符/空文件路径、`mkdirp` 精确逐级新建 `add`（已存在及空/`.` 0 事件）、隐式建父目录写原语（`writeFile`/`copyFile`/`rename`）发新建祖先 `add`、`rm`/`rename`/`copyTree` 严格顶层收敛（无子文件事件）、`rename(x, x)` no-op、禁止移动/拷贝目录到自身子孙、`destroy()` 清空 watchers |
| Core `NodeFsPort` 专项 | `packages/core/src/__tests__/node/fs-port.contract.test.ts` | 补充 `NodeFsPort.watch`：`close()` 后不触发在途 `stat` 回调、`FSWatcher` 触发 `error` 事件时不抛未捕获异常、目录删除后重建文件正确归类 `add` |
| Core `ProjectService` | `packages/core/src/__tests__/host/project-service.test.ts` & `project-service.browser.test.ts` | 验证 `ctx.on("fs/changed", ...)`: 0→1 懒启动 / 多订阅共享 1 个 watcher / 1→0 关闭、多项目隔离、`ctx.once`、组件卸载 & 项目关闭释放、`capabilities.watch === false` 或 `watch` 抛错时 `ctx.on` 同步抛错且不污染后续订阅、closer 抛错不阻断关闭、同步与 `PromiseLike` 异步监听器抛错被捕获记 logger 不产生 `unhandledRejection`、browser OPFS 端真实写门面触发 `fs/changed` |
| RPC 共享通道 | `packages/rpc/src/__tests__/bus-channels.test.ts` & `exports.test.ts` | 对真实 core 项目测试 `busFsWatchChannel`（不用桩替代 watcher 生命周期）：共享 1 个 watcher、分类过滤（`WATCHED_CATEGORIES`、`.git`、`node_modules`、`*.spdata.tmp` 过滤）、词汇映射（`add`/`unlink`→`rename`、`change`→`change`）、反斜杠路径规范化、不可 watch 时抛 `RpcAppError(100)`、多项目隔离、detach 不在 fiber 累积 effect、项目关闭释放且 stale detach 幂等；同步 `exports.test.ts` 快照 |
| Server 集成 | `packages/server/src/__tests__/rpc-channels.test.ts`、`rpc-method-map.test.ts`、`registry-contract.test.ts` | 验证 server 挂载 `busFsWatchChannel` 后经真实 `NodeFsPort` 收到文件变更、`projectRpcConfig` 不再含 `fsWatch` 字段 |
| Browser 集成 | `packages/browser/src/__tests__/worker-rpc.browser.test.ts` | 更新通道键断言与不支持通道断言；验证真实 OPFS + SharedWorker 形态：`content.save/mkdir/rename/delete`、`settings.updateTheme`、`data.mutate`（含验证 `.spdata.tmp` 被过滤）触发 `fs-watch`；多 Port 并发订阅广播、一端 `close` 后另一端继续接收、退订与项目删除清理 |

### 4.2 验证链

- 全量 `npm run verify`（lint + build + typecheck + 全部 node/browser 单测 + i18n check）。
- 受影响 E2E：按变更影响面选跑 Desktop E2E 中涉及 `fs-watch` / UI SDK `file:update` / file-tree 的 spec（如 `file-tree.spec.ts`、`ui-sdk-bridge.spec.ts`）。

---

## 5. 文档同步清单（实现后按 `doc-sync` skill 逐项更新）

- `docs/official/architecture/core.md`：`ProjectService` 职责补充 `fs/changed` 懒启停监听
- `docs/official/architecture/capabilities.md`：项目级事件清单新增 `fs/changed`（发起方 `project`，注明懒启停、仅项目作用域不支持 `{ global: true }` / 根 `app.ctx`、不可 watch 时同步抛错）
- `docs/official/architecture/server.md`：更新 `fs-watch` 通道归属至 `@spherse/rpc/bus`（宿主专属通道仅剩 `debug`），同步 `*.spdata.tmp` 过滤规则
- `docs/official/architecture/desktop.md`（L118 与 L125）：更新 browser 本地版项目通道清单与「宿主差异」（`fs-watch` 已支持，仅不提供 `debug` 通道）
- `docs/official/architecture/frontend.md`（L73）：更新 browser 本地版 bus 通道说明（不再缺少 `fs-watch`）
- `docs/official/project-structure.md`（含 L124、L185、L191-194）：删除 `packages/server/src/bus/` 与 `packages/server/src/rpc/fs-watch-channel.ts`，新增 `packages/core/src/services/project/events.ts` 与 `packages/rpc/src/bus/fs-watch-channel.ts`
- `packages/core/README.md`（L20 补 `services/project/events.ts`）、`packages/rpc/README.md`（补 `busFsWatchChannel`）、`packages/server/README.md`（移除 `bus/` 与 `fs-watch-channel.ts` 说明）

---

## 6. 风险与缓解

| 风险 | 缓解 |
|---|---|
| `cordis` 升级导致 `internal/listener` 或 `symbols.isolate` 行为变化 | 在 `rc14-semantics.test.ts` 新增专项探针用例钉住全部语义；仅用公开类型与导出符号，不触碰私有 `events.register` |
| `OpfsFsPort` 并发写时存在性探测（TOCTOU）导致极罕见 `add`/`change` 分类偏差 | 上层写门面/工具/DataStore 已对同路径加 `FileWriteMutex` 串行；且所有前端消费方对 `"change"` 与 `"rename"` 一视同仁，无正确性影响 |
| `OpfsFsPort` 同步 emit 导致 Browser 端 `useContentEditor` 保存时 `fs-watch` 帧先于 `content.save` RPC `result` 帧到达 | `useContentEditor.save()` 收到 `result` 后立即执行 `setIsEditing(false); setConflict(false)`，不会卡死在冲突态；若后续在 UI 上观测到保存瞬间 1 帧冲突条闪烁，可在 `useContentEditor` 中加 `savingRef` 守卫忽略保存中事件（本次保持零前端改动） |
| Browser 异常崩溃 Tab 未发 `close` 帧导致该项目的 `OpfsFsPort` watcher 保持活跃 | `OpfsFsPort` watcher 为纯内存回调（无 OS 句柄），且项目关闭时随 fiber 兜底清空；与 `agent`/`session`/`trigger` 通道一致 |

---

## Review 处理记录（2026-12-06）

- **C1**：补齐 `NodeFsPort.watch(rel, cb)` 子目录 `scan` 前缀错位修复（`rootPrefix` 改为相对 `this.root`），写入 §3.2 #1 与契约测试。✅
- **C2**：拆分 §4.1 测试归属——共享 `fs-port-contracts.ts` 仅保留双端可移植契约断言，精确 OPFS 事件序列 / 反斜杠 / `mkdirp` / 顶层收敛迁至 `OpfsFsPort` 专项 browser 测试。✅
- **C3**：`OpfsFsPort.unlink`/`rm` 把 `dirFor(dirname, false)` 纳入 `NotFoundError` 幂等 `try/catch`；`fileFor`/`unlink`/`rename` 补空路径守卫，防止 OPFS 误建 `"undefined"` 文件（§3.1.1、§3.1.3）。✅
- **C4**：`NodeFsPort.watch` 拆分 `fs.stat` 异常处理（仅 `isMissingFileError` 判 `unlink`）与 `onChange` 独立 `try/catch` 隔离（§3.2 #2）。✅
- **I1**：`OpfsFsPort` 抽取共享 `ensureDir(segments)`，所有隐式建父目录的写原语统一先发新建祖先目录 `add` 再发目标事件（§3.1.3）。✅
- **I2**：`OpfsFsPort` 入口统一规范化路径并仅派发规范形；`rename`/`copyTree` 补自移/自拷贝到子孙守卫与源存在性检查；注明已存在目标目录合并语义（§3.1.1、§3.1.3）。✅
- **I3**：`ProjectService.stopFsWatch` 先置空再 `try/catch` 调 `closer()`；`dispatchFsChange` 补 `if (this.closed) return` 与 `PromiseLike` `.then` 检测 + `Promise.resolve().catch()`（§3.3.2）。✅
- **I4**：显式说明 `fs/changed` 不支持根 `app.ctx` 与 `{ global: true }`，以及 `busFsWatchChannel` 生命周期测试须用真实 `openProject`/`createProject`（§3.3.2、§4.1）。✅
- **I5**：补全 §3.5 与 §4.1 中既有测试改造清单（`worker-rpc.browser.test.ts:189`、`bus-channels.test.ts:160,312`、`rpc-channels.test.ts`、`rpc-method-map.test.ts`）。✅
- **M1–M4 / m1–m3**：§5 补 `frontend.md:73`、`desktop.md:118`、`core/README.md:20`、`project-structure.md` 行号；§3.2 补 Windows `path.isAbsolute` 逃逸守卫、目录 `unlink` 清理 `seen` 子条目与幂等 `stop()`；§6 补 `useContentEditor` 帧序风险说明；`assertRelInside` 收紧盘符正则 `/^[a-zA-Z]:/`；§3.3.2 明确经 `../../cordis.js` 导入 `symbols`；§3.4 统一先归一化 `relPath` 再过滤与 `emit`；§3.1.3 明确 `writeFileIfMissing` 走 `writeTextInternal`。✅
