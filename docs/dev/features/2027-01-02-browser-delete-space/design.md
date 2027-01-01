# Browser 端彻底删除空间（强制先下载完整备份）

## 1. 背景与目标

当前 Browser 本地版（基于 DedicatedWorker + OPFS）已支持新建空间、快速开始、从市场安装、备份当前空间（完整备份 / 分享模板）和从备份导入，但缺少「删除空间」能力：
- 用户无法在应用内永久移除不再需要的空间并释放浏览器 OPFS 存储配额；
- Worker 侧已有的 `browser.removeProject`（`BrowserProjectRegistry.remove`）设计语义是「从注册表移出但保留 OPFS 目录以便重开」，既不删除 OPFS 文件，也未接入前端 UI；
- 由于 Browser 端数据仅存于当前浏览器 OPFS，一旦删除不可恢复，必须在删除前强制完成一次完整 ZIP 备份下载，防止用户误删造成不可逆数据丢失。

本需求目标：
1. 新增 Browser 端彻底删除空间能力：按安全顺序关闭运行态（中止活跃流式对话、排空事件写入、卸载 watcher）→ 递归移除 OPFS 空间目录 → 清理注册表；中途失败时通过 `pendingDeletes` 持久化兜底与确定性返回值 `{ ok: true, cleanupDeferred?: boolean }`，杜绝幽灵空间与静默配额泄漏；
2. UI 侧在执行删除前强制完成一次完整 ZIP 备份并触发本地下载，未触发下载成功或未勾选确认前禁止删除；
3. 将「删除空间」入口收纳在 `ProjectSwitcher` 当前空间操作区末尾的「更多」子菜单中（兼顾桌面悬停与移动端点击展开），严格 Browser-only 门控，不泄露到 Desktop / Web；
4. 删除后彻底清理前端 per-project 状态（12 个 per-project Zustand stores、React Query 缓存、per-project `localStorage`、活跃会话草稿与 `lastActiveProject`），并平滑跳转（有剩余空间切到最近打开空间，无剩余空间回 Onboarding 页，且 replace 路由历史）。

---

## 2. 跨包协议与 Worker 删除链路设计

### 2.1 `@spherse/contracts` & `@spherse/rpc`
- **`packages/contracts/src/rpc-methods.ts`**：新增宿主级 RPC 方法契约 `"browser.deleteProject"`：
  ```ts
  "browser.deleteProject": {
    params: Type.Object(
      { projectId: Type.String({ minLength: 1 }) },
      { additionalProperties: false },
    ),
    result: Type.Object({
      ok: Type.Boolean(),
      cleanupDeferred: Type.Optional(Type.Boolean()),
    }),
  },
  ```
- **显式结果语义**：
  - `{ ok: true }`：运行态已关闭、OPFS 目录已彻底删除、注册表已移除；
  - `{ ok: true, cleanupDeferred: true }`：运行态已关闭、OPFS 递归删除失败（如句柄被占），但已成功从 `projects` 移除并将 `dirName` 持久化至 `pendingDeletes`（下次启动自动清理）；
  - 抛出 RPC 错误：空间未被移除（如 `closing`、传输中断、或双失败即目录删失败且注册表持久化也失败），前端停留在可重试态。
- **保留 `browser.removeProject` 语义不变**：`browser.removeProject` 继续维持既有 detach（保留 OPFS 目录）语义，不破坏现有契约测试。
- **方法表守卫同步**：
  - `packages/rpc/src/__tests__/method-schema-map.test.ts`：`BROWSER_ONLY` 新增 `"browser.deleteProject"`（总数 94 → 95，browser-only 5 → 6）；
  - `packages/rpc/src/__tests__/method-result-samples.ts`：补充 `"browser.deleteProject": [OK, { ok: true, cleanupDeferred: true }]`；
  - `packages/server/src/__tests__/rpc-method-map.test.ts`：`BROWSER_ONLY` 同步补充 `"browser.deleteProject"`，更新描述与断言。

### 2.2 `@spherse/browser` Worker 彻底删除与防幽灵机制
- **`packages/browser/src/worker/methods/browser-projects-group.ts`**：
  - `BrowserProjectsGroupConfig` 新增 `deleteProject(projectId: string): Promise<{ cleanupDeferred?: boolean }>`；
  - 挂载宿主级方法 `"browser.deleteProject"`（不经项目派发解析，允许清理 `failedWarmupByDir` 中未成功打开的空间，对未知 `projectId` 幂等返回 `{ ok: true }`）。
- **`packages/browser/src/worker/rpc-app.ts`**：
  - 装配 `deleteProject: (projectId) => registry.delete(projectId)`。
- **`packages/browser/src/worker/registry.ts`**：
  - **持久化结构与统一序列化**：
    ```ts
    interface RegistryFile {
      projects: RegistryEntry[];
      pendingDeletes?: string[];
    }
    ```
    将 `persistUpdate` 重构为基于 `{ projects, pendingDeletes }` 的原子持久化辅助 `persistState`：每次写盘统一序列化 `{ projects: nextProjects, ...(nextPendingDeletes.length > 0 ? { pendingDeletes: nextPendingDeletes } : {}) }`，且**仅在 `await writeOpfsJson(...)` 成功后**才更新内存 `this.entries` 与 `this.pendingDeletes`，避免无关写入覆盖 `pendingDeletes` 或在 `QuotaExceededError` 时导致内存与磁盘漂移。
  - **目录占位与启动清理**：
    - `isDirNameTaken(dirName)` 同步检查 `this.pendingDeletes.has(dirName)`，防止新空间复用到待清理目录；
    - `load()` 读取 `spherse-registry.json` 后对 `pendingDeletes` 做防御性校验（仅保留合法单段目录名、排除 `/`、`\`、`.`、`..` 及仍在 `this.entries` 中的 `dirName`），在 `warmup()` 前调用 `drainPendingDeletes()` 逐一通过 `(await getWorkerOpfsRootPort()).rm(...)` 清理；成功项持久化移除，失败项记 warn 留待下次启动重试。
  - **结构化并发互斥 `removing`**：
    - 将 `this.removing` 升级为：
      ```ts
      interface RemovingOperation {
        readonly kind: "remove" | "delete";
        readonly done: Promise<void>;
        readonly outcome: Promise<unknown>;
      }
      ```
    - `ensureOpen()` 与 `closeAll()` 等待 `removing.done`（永不 reject 的收口信号）；
    - `create(name)` 查到 `existingByName` 且其 `dirName` 在 `this.removing` 中时，先 `await existingRemoval.done` 再重新检查 `this.entries`，避免在删除中途复活同目录空间；
    - `ensureOpen(entry)` 在等待 `removal.done` 之后，二次确认 `entry.dirName` 未在 `this.pendingDeletes` 且仍存在于 `this.entries`（仅对持久化条目）才执行 `doOpen`，防止已删空间被滞后打开。
  - **`delete(projectId: string): Promise<{ cleanupDeferred?: boolean }>` 安全执行顺序**：
    1. **前置校验**：`if (!projectId) return {};`；若 `this.closing` 为真，拒绝（`"Browser project registry is closing"`）。
    2. **解析目标**：依次查 `this.records.get(projectId)` → `this.entries.find(e => e.id === projectId)` → `this.failedWarmupByDir`（值等于 `projectId`）；若均未命中，幂等返回 `{}`。
    3. **并发互斥（先登 barrier 再等 `pendingOpens`）**：
       - 若 `this.removing.get(dirName)` 已存在：
         - `kind === "delete"` → 直接返回 `existing.outcome as Promise<{ cleanupDeferred?: boolean }>`（传播真实结果或错误）；
         - `kind === "remove"` → `await existing.done`，再继续物理删目录（不会把 detach 误当物理删除）。
       - 立即登记 `{ kind: "delete", done, outcome }` 至 `this.removing.set(dirName, op)`（在 `finally` 释放）；
       - 若 `this.pendingOpens.get(dirName)` 在途，等待其 settle（捕获其错误），随后按 `projectId` 或 `dirName` 重新解析 `record`（防 `doOpen` 重新生成 `projectId`）。
    4. **步骤 A — 立即阻断新请求**：
       - 若存在 `record`，从 `this.records` 摘除 `record.projectId`（同时删 `projectId`），并清除 `failedWarmupByDir.delete(dirName)`。此后一切项目级 RPC、chat/bus 订阅、preview 与导出立拒。
    5. **步骤 B — 关闭运行态并排空写入**：
       - 若存在 `record`，调用 `await closeProject(record.handle, this.chatHub, this.rpcLogger)`：关闭所有 `ChatChannel`（`"runtime-closed"`），dispose 项目 fiber，触发 `SessionRunner.dispose()`（中止活跃流式对话、排空并 flush `eventLog`）与 watcher 卸载；若抛错仅记 error 并继续清理目录（防止已摘除的空间退化为幽灵）。
    6. **步骤 C — 递归删除 OPFS 目录（先释放配额）**：
       - 若有 `record`，调用 `await record.fsPort.destroy()`；否则调用 `(await getWorkerOpfsRootPort()).rm(`${storageScope()}projects/${dirName}`, { recursive: true })`。
    7. **步骤 D — 持久化收敛**：
       - **Step C 成功**：调 `persistState` 从 `projects` 移除匹配 `id === projectId || dirName === dirName` 的条目并确保 `pendingDeletes` 不含 `dirName`，返回 `{}`；
       - **Step C 失败**：调 `persistState` 从 `projects` 移除该条目并将 `dirName` 加入 `pendingDeletes`；
         - 若 `persistState` 成功：返回 `{ cleanupDeferred: true }`（空间已移出，刷新后自动完成清理）；
         - 若 `persistState` 也失败（双失败）：记录 error 日志并抛出原始错误（磁盘 `projects` 未变，前端保持可重试态）。

---

## 3. 强制先下载完整备份链路设计

### 3.1 Worker & Bridge 校验增强
- **`packages/browser/src/client/worker-binary-channel.ts`**：
  - `exportProjectZip` 显式校验 `typeof res.zip.filename === "string" && res.zip.filename.trim().length > 0 && res.zip.body instanceof ArrayBuffer && res.zip.body.byteLength >= 22`（22 字节为最小合法 ZIP EOCD 长度），否则抛出明确 `Error`。
- **`packages/browser/src/host-bridge-browser.tsx`**：
  - `browserProject.exportProjectZip(projectId, mode)` 等待 Worker 导出并调用 `await saveBlobToDisk(filename, blob)` 返回 `{ filename }`；任何环节异常均原样 reject。
  - `browserProject.deleteProject(projectId)` 调用 `typed.call("browser.deleteProject", { projectId })` 并返回 `{ ...(result.cleanupDeferred ? { cleanupDeferred: true } : {}) }`。

### 3.2 共享导出互斥与弹窗两步状态机
- **`packages/app/src/features/project-panel/use-project-zip-actions.ts`**：
  - 保留 `handleExportProject` 供现有「备份当前空间」菜单使用；
  - 新增 `exportProjectForBackup(projectId: string, mode?: ProjectExportMode): Promise<{ filename: string }>`：复用同一 `exportingRef` 互斥锁与 `exporting` 状态；若 `bridge.browserProject?.exportProjectZip` 不可用或 `exportingRef.current` 为真则显式 reject，不吞错、不自动弹 toast。
- **`packages/app/src/features/project-panel/DeleteSpaceDialog.tsx`**：
  - 基于 `AlertDialog`（Portal 渲染，符合 `packages/app/README.md` 约束），`AlertDialogContent` 使用 `className="sm:max-w-md"` 提供舒适布局空间。
  - 状态机严格绑定当次打开与目标 `projectId`，配单调递增 `attemptGenRef` 守卫全部异步回调，防止关闭弹窗或切换空间后旧请求误置状态；同时在 `backing-up` 与 `deleting` 阶段均拦截关闭请求：
    - `phase`: `"idle" | "backing-up" | "backup-failed" | "backed-up" | "deleting"`
    - `backupFilename: string | null`
    - `backupError: string | null`
    - `backupConfirmed: boolean`
    - `deleteError: string | null`
  - **活跃流式对话警告**：调用 `useProjectHasStreamingSession(projectId)`，为真时在弹窗顶部以语义 token（`border-destructive/30 bg-destructive/10 text-destructive`）展示警告提示，仍允许继续操作。
  - **步骤 1（强制下载完整备份）**：
    - 点击「下载完整备份」→ 进入 `backing-up`（若外部 `exporting` 为真同样禁用）→ 调用 `exportProjectForBackup(projectId, "full")`；
    - 失败 → `backup-failed`，内联展示错误（`role="alert"`）与「重试下载备份」按钮，步骤 2 保持锁定；
    - 成功 → `backed-up`，展示已触发下载的文件名（`break-all` 防长文件名溢出）与「重新下载」按钮，解锁步骤 2。
  - **步骤 2（确认永久删除）**：
    - 使用原生可访问 `<input type="checkbox">` 配合 `<label>` 与 Tailwind 语义 token（供 `getByRole("checkbox")` 查询），仅 `backed-up` 可勾选；
    - 红色 `variant="destructive"`「永久删除空间」按钮仅在 `phase === "backed-up" && backupConfirmed` 时可点；
    - 删除期间禁用取消并阻断关闭；若失败（后端未移除）回到 `backed-up` 展示内联 `deleteError` 允许直接重试。

---

## 4. UI 入口、能力门控、前端清理与路由设计

### 4.1 三端能力门控与 HostBridge 边界
- **`packages/app/src/lib/feature-registry.ts`**：
  ```ts
  "project-delete": {
    surfaces: BROWSER_ONLY,
    requiresRuntime: ["browser.deleteProject"],
  },
  ```
- **`packages/app/src/lib/host-bridge.ts`**：
  - `ProjectSessionHostApi` 新增可选 `clearLastActiveProject?(): Promise<void>`；
  - `BrowserProjectHostApi` 新增 `deleteProject(projectId: string): Promise<{ cleanupDeferred?: boolean }>`。
- **`packages/app/src/lib/shell-utils.ts`**：
  - `createLocalStorageLastActiveApi` 实现 `clearLastActiveProject()`（`try { localStorage.removeItem(storageKey); } catch {}`）。
- **`packages/app/src/test/capabilities.ts`**：
  - `ALL_APP_CAPABILITIES` 补充 `"browser.deleteProject"`。

### 4.2 `ProjectSwitcher` 的「更多」子菜单收纳
- 在 `packages/app/src/features/project-panel/ProjectSwitcher.tsx` 当前空间操作区末尾新增：
  - 仅 `projectDeleteEnabled` 为真时渲染「更多」`DropdownMenuSub`（Desktop / Web 不渲染空菜单）；
  - 复用 `openSubOnHover`、`subMenuSide`、`subMenuSideOffset`、`subMenuAlignOffset` 与 `finalFocus={menuFinalFocus}`，兼容桌面悬停与移动端触屏点击向下展开；
  - 子菜单内放置 `variant="destructive"` 的「删除空间」项（`exporting || importing` 时禁用），点击设 `setSuppressMenuReturnFocus(true)` 并快照 `setDeleteProjectId(activeProjectId)`（不直接绑定变动中的 `activeProjectId`）；
  - 保持现有「备份当前空间」一级入口位置与行为不动。

### 4.3 前端彻底清理、草稿防回写与无闪烁跳转
- **窄 selector**：在 `packages/app/src/features/chat/runtime/selectors.ts` 导出 `useProjectHasStreamingSession(projectId: string | null): boolean`。
- **聊天草稿清理与防回写**：
  - 新增 `packages/app/src/lib/localstorage/chat-drafts.ts`：以单调递增代次记录每个被删会话的清理代次（`purgeSessionDrafts` 递增代次并移除 `spherse:draft:${id}`），`Composer.tsx` 在挂载/切换会话时记录 `mountEpoch`，在 **300ms 防抖保存回调** 与 **卸载 cleanup** 两处检查 `!isSessionDraftPurgedSince(sessionId, mountEpoch)`——既彻底拦截在途 `Composer` 回写，又不影响同页从备份重新导入后恢复同 `sessionId` 的草稿保存。
  - 在 `packages/app/src/queries/project/sessions.ts` 新增命令式只读助手 `getCachedProjectSessionIds(projectId: string): string[]`，合并 `projectQueryKeys.sessions(projectId)` 列表缓存与 `["projects", projectId, "session"]` 单条会话缓存中的 ID（连同 `useChatSessionStore` 中的活跃会话 ID 一起清理；从未加载到客户端缓存的旧会话草稿属 best-effort）。
- **App Store 与生命周期编排（避免 `ProjectScope` 闪现 `pages.projectNotFound`）**：
  - `packages/app/src/stores/app-store.ts`：
    - `deleteProject(bridge, projectId)`：
      1. 调用 `const result = await bridge.browserProject.deleteProject(projectId)`；
      2. 在 `set(...)` **之前**计算 `nextActiveId`（若删除的是 `activeProjectId`，按剩余空间 `lastOpened` 降序选最近空间，无剩余为 `null`），仅当 `activeProjectId` 变化时在 `try/catch` 内完成 `setLastActiveProject` / `clearLastActiveProject?.()`；
      3. 执行同步 `set({ projects, activeProjectId: nextActiveId })` 并立刻返回 `{ nextProjectId: nextActiveId, cleanupDeferred: result.cleanupDeferred }`，确保调用方紧接的 `navigate(..., { replace: true, state: { skipLeaveGuard: true } })` 与 `set(...)` 处于同一同步/微任务轮次，避免 `<ProjectScope>` 在中间帧卸载 `<ProjectSwitcher>` 或闪现「找不到空间」。
    - `refreshProjects` 当 `active === null && activeBefore !== null` 时同样调用 `clearLastActiveProject?.()`（加 `try/catch`）。
  - `packages/app/src/layouts/project-lifecycle.ts`：
    - 抽取共享 `cleanupProjectClientState(projectId)`（覆盖全部 12 个 per-project stores：11 个 `clearProject` store + `useChatSessionStore.disconnectProject`，以及 React Query 缓存、`pendingInitialMessages`、`projectNavHistory`、`lastRoute`）；
    - `deleteProjectCascade(bridge, projectId)`：
      1. 先收集 `sessionIds`（`useChatSessionStore` + `getCachedProjectSessionIds(projectId)`）；
      2. 调用后端 `bridge.browserProject.deleteProject(projectId)`（通过 `useAppStore.getState().deleteProject` 或由 `deleteProjectCascade` 在提交 store 变更前先调用 `purgeSessionDrafts(sessionIds)`！具体地：先 `await bridge.browserProject.deleteProject(projectId)` → `purgeSessionDrafts(sessionIds)` → `cleanupProjectClientState(projectId)` → `await useAppStore.getState().commitDeletedProject(bridge, projectId)`，保证 `Composer` 卸载前草稿已被标记 purged，且 `set(...)` 后同步紧跟 `navigate`）；
      3. 返回 `{ nextProjectId, cleanupDeferred }`。
  - `packages/app/src/features/project-panel/use-project-actions.ts`：
    - `handleDeleteProject(projectId, projectName)` 负责调用 `deleteProjectCascade`、按 `cleanupDeferred` 弹出 `deleteSuccess` 或 `deletePartialWarning` toast，并以 `{ replace: true, state: { skipLeaveGuard: true } }` 导航到下一空间或 `"/"`（不依赖弹窗挂载状态）。

---

## 5. i18n 三语规范（用户文案统一用「空间 / 空間 / Space」）

在 `packages/i18n/src/locales/{zh-CN,zh-TW,en}.ts` 新增并同步以下 20 个 key（`zh-CN.ts` 附完整 UI 位置与状态注释，`zh-TW` 统一用「聊天紀錄」，`en` 统一用弯引号 `\u201C{name}\u201D`）：
- `project-panel.more`：更多 / 更多 / More
- `project-panel.deleteProject`：删除空间 / 刪除空間 / Delete Space
- `project-panel.deleteDialog.title`：删除空间「{name}」 / 刪除空間「{name}」 / Delete space \u201C{name}\u201D
- `project-panel.deleteDialog.description`：此操作将从浏览器本地存储中永久移除该空间的全部文件、聊天记录与配置，且无法恢复。删除前必须先下载完整备份。 / 此操作將從瀏覽器本機儲存中永久移除該空間的全部檔案、聊天紀錄與設定，且無法復原。刪除前必須先下載完整備份。 / This will permanently remove all files, chat history, and settings for this space from browser storage and cannot be undone. You must download a full backup before deleting.
- `project-panel.deleteDialog.streamingWarning`：当前空间有正在进行的对话，删除将立即中止对话并永久清除数据。 / 目前空間有正在進行的對話，刪除將立即中止對話並永久清除資料。 / This space has an active conversation in progress. Deleting it will immediately stop the conversation and permanently erase all data.
- `project-panel.deleteDialog.step1Title`：第 1 步：下载完整备份 / 第 1 步：下載完整備份 / Step 1: Download Full Backup
- `project-panel.deleteDialog.step1Description`：完整备份包含该空间的全部文件、聊天记录、智能体记忆与附件，触发下载后才可解锁删除。 / 完整備份包含該空間的全部檔案、聊天紀錄、智能體記憶與附件，觸發下載後才可解鎖刪除。 / A full backup includes all files, chat history, agent memory, and attachments. Deletion unlocks after the backup download starts.
- `project-panel.deleteDialog.downloadBackup`：下载完整备份 / 下載完整備份 / Download Full Backup
- `project-panel.deleteDialog.downloadingBackup`：正在打包并下载备份… / 正在打包並下載備份… / Packaging and downloading backup…
- `project-panel.deleteDialog.retryBackup`：重试下载备份 / 重試下載備份 / Retry Backup Download
- `project-panel.deleteDialog.redownloadBackup`：重新下载 / 重新下載 / Download Again
- `project-panel.deleteDialog.backupReady`：已触发下载：{filename} / 已觸發下載：{filename} / Download started: {filename}
- `project-panel.deleteDialog.backupFailed`：完整备份失败：{message} / 完整備份失敗：{message} / Full backup failed: {message}
- `project-panel.deleteDialog.step2Title`：第 2 步：确认永久删除 / 第 2 步：確認永久刪除 / Step 2: Confirm Permanent Deletion
- `project-panel.deleteDialog.confirmCheckbox`：我已确认备份文件已妥善保存，了解删除后无法恢复 / 我已確認備份檔案已妥善儲存，了解刪除後無法復原 / I have saved the backup file and understand deletion cannot be undone
- `project-panel.deleteDialog.confirmAction`：永久删除空间 / 永久刪除空間 / Permanently Delete Space
- `project-panel.deleteDialog.deletingAction`：正在删除… / 正在刪除… / Deleting…
- `project-panel.deleteDialog.deleteSuccess`：已删除空间「{name}」 / 已刪除空間「{name}」 / Space \u201C{name}\u201D deleted
- `project-panel.deleteDialog.deletePartialWarning`：空间「{name}」已移出列表，残留的浏览器存储数据将在下次打开时自动清理 / 空間「{name}」已移出清單，殘留的瀏覽器儲存資料將在下次開啟時自動清理 / Space \u201C{name}\u201D was removed; remaining browser storage files will be cleaned up automatically on next load
- `project-panel.deleteDialog.deleteFailed`：删除空间失败：{message} / 刪除空間失敗：{message} / Failed to delete space: {message}

---

## 6. 受影响契约守卫与测试计划

1. **受影响的既有守卫与 Mock 同步清单**：
   - `packages/rpc/src/__tests__/method-schema-map.test.ts`、`packages/rpc/src/__tests__/method-result-samples.ts`
   - `packages/server/src/__tests__/rpc-method-map.test.ts`
   - `packages/browser/src/__tests__/host-groups.node.test.ts`、`packages/browser/src/__tests__/worker-rpc.browser.test.ts`
   - `packages/app/src/lib/feature-registry.test.ts`、`packages/app/src/test/capabilities.ts`
   - 构造 `BrowserProjectHostApi` 的既有测试：`App.test.tsx`、`OnboardingPage.test.tsx`、`ProjectMarketDialog.test.tsx`、`ProjectSwitcher.test.tsx`、`HelpPanel.test.tsx`
2. **新增核心单测与组件测试**：
   - Browser Worker & Registry（Node + Browser Vitest）：正常物理删 OPFS（重开同名得空目录）、活跃 chat 中止、并发 `create(sameName)` / `remove` / `delete` 竞态、OPFS 删除失败进入 `pendingDeletes` 并返回 `{ ok: true, cleanupDeferred: true }` 且下次 `load()` 自动清理、双失败抛错、损坏空间删除、保留 `browser.removeProject` 原语义；
   - App 单测：`DeleteSpaceDialog.test.tsx`、`ProjectSwitcher.test.tsx`、`project-lifecycle.test.ts`、`app-store.test.ts`、`Composer.test.tsx`（草稿防回写）。
3. **Browser Playwright E2E（`packages/browser/e2e/browser-runtime.spec.ts`）**：
   - 验证「更多 → 删除空间」弹窗未备份不可删、强制下载完整 ZIP 备份并捕获 `download` 事件、勾选确认后永久删除、路由正确跳转、刷新重载后已删空间不复现且 OPFS 无残留、用刚才下载的备份 ZIP 可完整恢复原空间。
4. **全量验证**：
   - `npm run verify` + `packages/browser` Playwright E2E。
