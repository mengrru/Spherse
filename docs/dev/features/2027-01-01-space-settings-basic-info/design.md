# 空间设置：基本信息与修改空间名称

## 1. 背景与目标

当前 Spherse 空间（底层仍称 `project`）在侧边栏空间切换器（`ProjectSwitcher`）的「设置」子菜单下包含「首页」「主题」「侧边面板」「浮动面板」四项，但缺少「基本信息」入口，用户无法在应用内修改空间名称。

此外，现有三端对空间名称的真相源存在割裂：
- `.spherse/project.yaml` 已定义必填字段 `name`，新建空间与 Browser 导入 ZIP 时会写入；
- 但 Server `ProjectRegistry.listInfo()` / `getInfo()` 与 Desktop `electron-store` `openProjects` 硬编码 `path.basename(rootPath)`，忽略 `project.yaml.name`；
- Browser `BrowserProjectRegistry` 的列表与 ZIP 导出读取 `spherse-registry.json` 的 `entry.name`，与 `project.yaml.name` 未双向联动。

本需求目标：
1. 统一以 `.spherse/project.yaml` 的 `name` 为三端（Desktop / Browser / Web）唯一真相源，修改名称**绝不重命名** Desktop 本地目录或 Browser OPFS `dirName`；
2. 在「空间切换器 → 设置」子菜单首位新增「基本信息」弹窗，支持修改空间名称，并在 Desktop 端只读展示本地目录路径（支持复制与打开文件夹）；
3. 进入空间后同步更新页面/窗口标题为 `{空间名} - Spherse`（退出空间恢复 `Spherse`）；
4. 改名后实时同步侧边栏切换器、最近空间列表、页面标题、UI SDK `host.get`/`host` 事件、Browser 备份/模板 ZIP 导出文件名、Desktop `electron-store` 与 Web 远端连接；
5. `manage_project_config` 工具同步支持 `read` 返回 `name` 与 `update_name`（沿用现有免审策略）。

---

## 2. 名称真相源与校验规则

### 2.1 唯一真相源与回退
- 唯一真相源：`.spherse/project.yaml` 中的 `name` 字段。
- 读取回退（`ProjectService.getName()`）：
  - 若 `project.yaml` 中的 `name` 为字符串，经 NFC 归一化、将控制字符替换为空格、trim 并按 64 Unicode code points 截断后非空，则返回该值；
  - 否则通过跨平台分隔符无关的 `extractFolderName(rootPath)`（将 `\` 折为 `/`、去尾 `/` 后取末段）回退为目录名（修复 Windows 路径 `C:\Users\...\MySpace` 被 POSIX `basename` 返回整串路径的隐患，`createSkeleton()` 同步复用该提取与净化逻辑）。
- 不重命名目录：Desktop 本地文件夹与 Browser OPFS `dirName` 在改名后均保持不变。
- 允许重名：空间以 `projectId` 为唯一标识，改名不强制跨空间名称唯一（注：Browser `create(name)` 仍保留既有按实时展示名匹配已存在空间的语义）。

### 2.2 写入校验规则（Core + 前端共用语义）
新增纯函数 `normalizeProjectName(input: string): string`（常量 `MAX_PROJECT_NAME_LENGTH = 64`）：
1. 须为字符串，先做 `normalize("NFC")`；
2. 拒绝任意控制字符（`U+0000–U+001F` 与 `U+007F`，包含换行/制表符），抛出 `ValidationError`；
3. 执行 `trim()`；
4. 为空时抛出 `ValidationError`（禁止清空提交，不回退目录名）；
5. 按 Unicode code points（`Array.from(trimmed).length`）计数，超过 64 字符抛出 `ValidationError`。

---

## 3. 跨包接口与三端同步设计

### 3.1 `@spherse/core`
- **`store/project-config.ts`**：
  - 导出 `MAX_PROJECT_NAME_LENGTH = 64` 与 `normalizeProjectName(input: string): string`（经 `src/index.ts` 导出供 `@spherse/browser` 等运行时复用；renderer 不做运行时 import `@spherse/core`，在 `packages/app/src/lib/project-name.ts` 保留轻量纯函数校验并由单测验证与 core 行为一致）。
  - `ProjectConfigStore` 新增：
    - `getProjectName(fallbackName: string): string`
    - `updateProjectName(name: string): Promise<{ name: string }>`：经 `fileWriteMutex` 原子更新并写入 `project.yaml`，更新内存 `this.config`。
- **`services/project/events.ts`**：
  - 声明项目级 cordis 事件：
    ```ts
    export interface ProjectUpdatedPayload {
      readonly projectId: string;
      readonly name: string;
    }
    "project/updated"(this: ProjectService, payload: ProjectUpdatedPayload): Promise<void> | void;
    ```
- **`services/project/project-service.ts`**：
  - 新增 `getName(): string`、`getBasicInfo(): { name: string }`、`updateName(name: string): Promise<{ name: string }>`。
  - `createSkeleton()` 与 `getName()` 统一使用跨平台 `extractFolderName(this.rootPath)`（并经安全清洗）作为回退目录名。
  - `updateName` 写入成功后通过 `await this.home.parallel(this, "project/updated", { projectId: this.projectId, name: result.name })` 广播（捕获 listener 异常记 warn，不影响写盘结果）。
- **`plugins/project-config/tools/manage-project-config.ts`**：
  - `ProjectConfigSettings` 接口补充 `getBasicInfo(): { name: string }` 与 `updateName(name: string): Promise<{ name: string }>`；
  - `action` 枚举新增 `"update_name"`，参数新增可选 `name: Type.Optional(Type.String())`，同步更新顶层工具 `description` 与 `action` 说明；
  - `read` 返回 JSON 补充 `name` 字段，`details` 在 `read` 与 `update_name` 均填充 `name?: string`；
  - `update_name` 校验 `params.name !== undefined` 后调用 `project.updateName(params.name)`，沿用 `manage_project_config` 现有免审策略。

### 3.2 `@spherse/contracts` & `@spherse/rpc`
- **`packages/contracts/src/settings.ts` & `packages/contracts/src/index.ts`**：
  - 导出 `MAX_PROJECT_NAME_LENGTH = 64`；
  - 新增并从 `index.ts` 完整再导出 `basicInfoSettingsRequest`（`{ name: Type.String() }`）与 `basicInfoSettingsResponse`（`{ ok: Type.Boolean(), name: Type.String() }`）及其派生类型。
- **`packages/contracts/src/rpc-methods.ts`**：
  - 新增项目级 RPC 方法：
    - `"settings.getBasicInfo"`：`{ projectId }` → `basicInfoSettingsResponse`
    - `"settings.updateBasicInfo"`：`{ projectId, name }` → `basicInfoSettingsResponse`
  - `browser.createProject` 的 `name` TypeBox `maxLength` 放宽至 UTF-16 安全上界（如 `256`），由 `normalizeProjectName` 统一按 64 Unicode code points 校验（避免 33 个 emoji 被 UTF-16 误拒）。
- **`packages/rpc/src/methods/settings-project-group.ts`**：
  - 挂载 `"settings.getBasicInfo"`（调 `project.getBasicInfo()`）与 `"settings.updateBasicInfo"`（调 `project.updateName(params.name)`）。

### 3.3 `@spherse/server` & `@spherse/desktop`
- **`packages/server/src/registry.ts`**：
  - `listInfo()` 与 `getInfo()` 读取 `record.handle.project.getName()`，不再硬编码 `path.basename(rootPath)`。
  - `ProjectRegistryOptions` 新增可选 `onProjectUpdated?: (info: ProjectInfo) => void | Promise<void>`；`doRegister` 在 `this.projects.set(projectId, record)` 之后挂载 `handle.ctx.on("project/updated", ...)`，并守卫 `this.projects.get(projectId) === record`（卸载或冲突回收后不回调）。
- **`packages/server/src/index.ts`**：
  - `CreateServerOptions` 透传可选 `onProjectUpdated?: (info: ProjectInfo) => void | Promise<void>` 给 `ProjectRegistry`。
- **`packages/desktop/electron/`**：
  - `settings.ts`：
    - `addOpenProject(projectId, projectPath, name?)` 支持传入名称（缺省回退 `path.basename(projectPath)`）；
    - 新增 `updateOpenProjectName(projectId, name, projectPath?)`（按 `id` 或 `path` 匹配更新，支持在 `restore-projects` ID 重生时同步 `id`）。
  - `server.ts`：
    - `ensureServer()` 传入 `onProjectUpdated: (info) => updateOpenProjectName(info.id, info.name, info.rootPath)`；
    - `registerProject()` 返回 `{ projectId, name }`（取自 `ctx.handle.project.getName()`）；
    - 新增 `getRegisteredProjectName(projectId)` 供 `add-open-project` 回退查询。
  - `ipc/project.ts` & `preload.ts` & `types.ts`：
    - `open-project` IPC 返回 `{ projectId, name }`；
    - `add-open-project` IPC 透传可选第 3 参数 `name?: string`，仅在非空字符串时采信，否则依次回退 `getRegisteredProjectName(projectId)` 与 `path.basename(projectPath)`；
    - `restore-projects` IPC 使用 `registerProject` 返回的实时 `name`，与 `electron-store` 缓存（或 `id`）不一致时回写更新，同时 `warnUnsafeRestoredProjects` 使用实时名称。

### 3.4 `@spherse/browser`
- **`packages/browser/src/worker/registry.ts`**：
  - `toProjectInfo(record)` 直接读取 `record.handle.project.getName()`；
  - `reserveDisplayName(baseName)` 为 `-${i}` 后缀预留 code point 长度预算，防止 64 字重名追加 `-2` 后超限；
  - `installArchive()`（覆盖 `installFromZip` 与 `importFromZip`）改用 `deferPublish: true`（与 `createQuickStart` 对齐），统一先按需同步 `project.yaml.name` 与 `record.entry.name = displayName`，再发布至 `this.records` 与 `persistUpdate()`，彻底避免竞态与回写覆盖（注：`installFromZip` 延续市场包按 `archive.folderName` 命名及 `-2` 去重的既有约定，同步回写 `project.yaml.name` 以保证与注册表一致）；
  - `doOpen()` 打开项目后：
    - 非 `deferPublish` 路径以 `handle.project.getName()` 同步 `record.entry.name`；
    - 订阅 `handle.ctx.on("project/updated", async ({ name }) => ...)`：校验 `this.records.get(projectId) === record`，在 `persistUpdate` 中写入不可变副本 `{ ...current[idx], name }`，落盘成功后更新 `record.entry`（失败仅记 warn，避免写失败导致内存与 OPFS 漂移）；
  - `create(name)` 使用 `normalizeProjectName(name)` 校验，匹配既有空间时优先比对实时名称。
- **`packages/browser/src/worker/rpc-app.ts`**：
  - `exportProjectZip()` 将传给 `exportProjectZipBytes` 的项目名改为 `record.handle.project.getName()`，确保全量备份与模板分享 ZIP 根文件夹名及下载文件名（`spherse空间备份-{name}.zip` / `-template.zip`）即时反映改名结果。

### 3.5 `@spherse/app`（三端共享前端与实时同步）
- **`lib/project-name.ts`**：
  - 轻量纯函数 `validateProjectName`（导入 `@spherse/contracts` 的 `MAX_PROJECT_NAME_LENGTH`，零 `@spherse/core` 运行时依赖），与 core 规则保持单测对齐。
- **`lib/host-bridge.ts`**：
  - `DesktopProjectHostApi.openProject` 返回类型放宽兼容 `{ projectId: string; name?: string } | null`；
  - `DesktopProjectHostApi.addOpenProject` 签名支持可选 `name?: string`。
- **`stores/app-store.ts`**：
  - 新增 `setProjectName(projectId: string, name: string): void`（不可变更新 `projects` Map；仅名称实际变化时触发更新，避免无效重渲染）；
  - `openProjectAtPath` 使用 `result.name`（缺省再回退路径 basename），并传给 `addOpenProject`。
- **`queries/keys.ts` & `queries/basic-info.ts`**：
  - 新增 `projectQueryKeys.basicInfo(projectId)`；
  - 提供 `useBasicInfoSettings(projectId, rpc, enabled)`、`invalidateBasicInfo(projectId)`、`fetchAndSyncBasicInfo(projectId, rpc)`、`updateBasicInfoSettings(projectId, rpc, name)`；
  - `updateBasicInfoSettings` 与 `fetchAndSyncBasicInfo` 共用 per-project `getProjectGeneration`/`isCurrentProjectGeneration`（防关闭再打开脏写）与单调递增序列号守卫（防 `fs-watch` 与写返回乱序覆盖）。
- **`layouts/ProjectConfigQueryBridge.tsx`**：
  - 使用 `useProjectRpc(projectId)`（以 ref 镜像稳定引用并守卫空值 + 捕获异常）；
  - 在挂载/切换 `projectId`、收到 `.spherse/project.yaml` 的 `fs-watch` 变更、以及断线重连（`useReconnectedSync`）时，刷新 `basicInfo` 并回写 `useAppStore.setProjectName()`；
  - 借助此机制，Desktop ↔ Web 远端实时改名、多窗口、切回后台改名空间、Agent 通过 `manage_project_config` 改名及断线重连后均可自动刷新 `ProjectSwitcher`、UI SDK `host.get`/`host` 事件与 `document.title`。
- **页面 / 窗口标题同步（`layouts/ProjectScope.tsx`）**：
  - 首次读取并记录初始基础标题（保留 Web dev 部署的 `"Spherse Dev"`，默认 `"Spherse"`），进入空间后更新为 `${project.name} - ${baseTitle}`，卸载或 `!projectId || !project` 时恢复 `baseTitle`。
- **Emoji / 代理对首字修复**：
  - `ProjectSwitcher.tsx` 与 `ProjectAvatar.tsx` 头像首字符改为 `(Array.from(name)[0] ?? "").toUpperCase()`，避免 emoji 开头显示乱码代理对。

---

## 4. UI 交互与三语 i18n 设计

### 4.1 入口与菜单顺序
在 `packages/app/src/features/project-panel/ProjectSwitcher.tsx` 的「设置」子菜单首位新增「基本信息」：
1. 基本信息（`project-panel.settings.basicInfo`）
2. 首页（`project-panel.settings.welcomePage`）
3. 主题（`project-panel.settings.theme`）
4. 侧边面板（`project-panel.settings.sidePanel`）
5. 浮动面板（`project-panel.settings.floatingPanels`）

### 4.2 `BasicInfoSettingsDialog` 交互规格
路径：`packages/app/src/features/project-settings/basic-info-settings/index.tsx`（由 `ProjectSwitcher` 懒加载）。
- 风格与 `WelcomePageSettingsDialog` / `SidePanelSettingsDialog` 一致：`DialogContent`（`sm:max-w-[480px]`）、`DialogHeader`、`FieldGroup` / `Field` / `FieldLabel` / `FieldDescription` / `FieldError`、`DialogFooter`。
- **空间名称字段**：
  - 打开弹窗时经 `useBasicInfoSettings`（或 `rpc.call("settings.getBasicInfo")`）加载最新值，加载期间以 `app-store` 当前名作初始回退、加载完成后同步基准值；
  - 实时客户端校验（与 core `normalizeProjectName` 规则一致）：
    - 含控制字符 → 行内错误提示；
    - trim 后为空 → 行内错误提示；
    - 超过 64 code points → 行内错误提示；
  - 显示字数计数 `{count} / 64`（`text-muted-foreground`，超限时 `text-destructive`）；
  - 支持按 `Enter` 保存；未修改（trim 后等于当前保存值）、校验不通过、加载中或保存中时禁用「保存」按钮；
  - 保存成功弹出 `toast.success`，关闭弹窗；失败弹出 `toast.error`。
- **只读本地路径字段（仅 Desktop）**：
  - 通过 `useFeature("open-project-folder")` 门控（严禁直接访问 `bridge.surface`），且从 `useAppStore((s) => s.projects.get(projectId)?.path)` 读取路径（`ProjectSwitcher` 在 `OnboardingPage` 等 `ProjectProvider` 之外也会渲染，不调用 `useProjectCtx()`），仅当能力开启且路径非空时渲染；
  - 只读展示完整目录路径（等宽字、可选中、截断/换行合理处理），附「复制路径」按钮（守卫 `navigator.clipboard?.writeText` 可用性 + toast 反馈）与「打开文件夹」按钮（调用 `useAppStore.getState().openProjectFolder(bridge, projectId)`）；
  - 下方浅色说明文案提示修改名称不会重命名本地文件夹。

### 4.3 三语 i18n Key（严格遵循「空间 / 空間 / Space」术语）
新增以下 key（同步 `zh-CN.ts`、`zh-TW.ts`、`en.ts`，`zh-CN.ts` 附完整 UI 上下文注释）：
- `project-panel.settings.basicInfo`：基本信息 / 基本資訊 / Basic Info
- `basic-info-settings.title`：基本信息 / 基本資訊 / Basic Info
- `basic-info-settings.description`：查看或修改当前空间的基本信息。 / 檢視或修改目前空間的基本資訊。 / View or edit basic information for this space.
- `basic-info-settings.nameLabel`：空间名称 / 空間名稱 / Space Name
- `basic-info-settings.namePlaceholder`：输入空间名称 / 輸入空間名稱 / Enter space name
- `basic-info-settings.nameHint`：修改名称不会重命名本地文件夹。 / 修改名稱不會重新命名本機資料夾。 / Changing the name does not rename the local folder.
- `basic-info-settings.nameEmpty`：空间名称不能为空 / 空間名稱不能為空 / Space name cannot be empty
- `basic-info-settings.nameTooLong`：空间名称不能超过 {max} 个字符 / 空間名稱不能超過 {max} 個字元 / Space name must be {max} characters or fewer
- `basic-info-settings.nameInvalidChars`：空间名称不能包含控制字符 / 空間名稱不能包含控制字元 / Space name cannot contain control characters
- `basic-info-settings.locationLabel`：本地路径 / 本機路徑 / Local Path
- `basic-info-settings.copyPath`：复制路径 / 複製路徑 / Copy Path
- `basic-info-settings.pathCopied`：路径已复制到剪贴板 / 路徑已複製到剪貼簿 / Path copied to clipboard
- `basic-info-settings.copyPathFailed`：复制路径失败 / 複製路徑失敗 / Failed to copy path
- `basic-info-settings.openFolder`：打开文件夹 / 開啟資料夾 / Open Folder
- `basic-info-settings.saved`：基本信息已保存 / 基本資訊已儲存 / Basic info saved
- `basic-info-settings.loadFailed`：读取基本信息失败：{message} / 讀取基本資訊失敗：{message} / Failed to load basic info: {message}
- `basic-info-settings.saveFailed`：保存失败：{message} / 儲存失敗：{message} / Save failed: {message}

---

## 5. 测试与契约验证计划

1. **Core 单测**：
   - `project-config.test.ts`：`normalizeProjectName`（NFC、trim、空串、64 code points 含 emoji/中文边界、控制字符/换行）、`getProjectName` 回退、`updateProjectName` 写盘保未知字段；
   - `project-service.test.ts`：`getName` / `getBasicInfo` / `updateName` 触发 `"project/updated"` 事件；
   - `manage-project-config.test.ts`：`read` 返回 `name`、`update_name` 正常更新与校验报错。
2. **跨层非 mock 契约测试（遵守 `AGENTS.md` 红线）**：
   - `packages/rpc`：`settings-project-group.test.ts` 对真实 `ProjectService` 调用 `settings.getBasicInfo` / `settings.updateBasicInfo` 并验证 `project.yaml` 落盘；
   - `packages/server`：新增真实 `project.yaml` 契约测试 + `registry.test.ts` 验证 `listInfo()`/`getInfo()` 读取 `project.yaml.name` 与 `onProjectUpdated` 回调；
   - `packages/browser`：`project-registry.node.test.ts` / `project-import-export.browser.test.ts` 验证经真实 `settings.updateBasicInfo` 改名后 `spherse-registry.json`、`connection.projects`、重启恢复与 ZIP 导出文件名全部一致；
   - `packages/desktop`：`ipc/project.test.ts`、`settings.test.ts`、`server.test.ts` 验证 `open-project` / `restore-projects` 返回并刷新实时 `name`，`onProjectUpdated` 实时同步 `electron-store`。
3. **App 单测与组件测试**：
   - `BasicInfoSettingsDialog.test.tsx`（Testing Library）：加载、校验（空/超长/控制字符）、保存成功同步 `app-store`、Desktop 本地路径显示与复制/打开、Browser/Web 隐藏本地路径；
   - `ProjectSwitcher.test.tsx`：菜单首位展示「基本信息」并能打开弹窗；
   - `ProjectConfigQueryBridge.test.tsx`：`fs-watch` `.spherse/project.yaml` 与断线重连后自动同步 `app-store` 空间名；
   - `ProjectScope.test.tsx`：`document.title` 动态更新与卸载恢复；
   - `app-store.test.ts`：`setProjectName` 与 `openProjectAtPath` 使用返回 `name`。
4. **全量验证与受影响 E2E**：
   - `npm run verify`；
   - Electron E2E（受影响 spec + 新增/覆盖空间改名与持久化场景）与 Browser Playwright E2E。
