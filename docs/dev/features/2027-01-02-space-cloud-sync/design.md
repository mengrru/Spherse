# 空间数据云同步（阶段 A：单人多端异步云同步，Desktop + Browser 同构）

- 日期：2027-01-02
- 状态：reviewed（已通过 Design Reviewer subagent 审查并吸收全部 Critical / Important / Medium / Minor 修订）
- 关联决策：`docs/dev/decisions/0021-go-cloud-platform-supabase-bff.md`、`docs/dev/decisions/0024-storage-package-opfs-gateway.md`、`docs/dev/decisions/0017-project-path-canonicalization.md`、`docs/dev/decisions/0019-unified-fs-watch-events.md`、`docs/dev/decisions/0020-unified-surface-feature-gate.md`

---

## 1. 背景、目标与分期演进

Spherse 的 Desktop（Electron + 本地目录）与 Browser（DedicatedWorker + OPFS）已共享 `@spherse/storage`（`FsPort`）、`@spherse/core`、`@spherse/rpc` 与 `@spherse/app`。用户需要在 Desktop 与 Browser 之间异步同步同一空间的数据（用户文件、HTML Workspace、`*.data.json`、Agent 配置/主题/技能/记忆、`project.yaml` 等），同时保持 local-first 体验与零静默丢数据。

### 1.1 阶段 A 核心设计前提（已拍板）

1. **会话不共享**：`.spherse/agents/*/sessions/**` 留在本地；敏感与本机态（`mcp.json`、`.spherse/plugins/**`、本机面板拖拽布局、`tmp/tool-outputs/`、`attachments/`）不参与同步。`triggers/**` 阶段 A1 先整体不同步（后续拆出开关/运行态为独立文件后再同步触发器定义）；`memory/**`（`core.md` + `entries.jsonl`）在阶段 A1 同步。
2. **异步同步 + 冲突保留全部副本（方案 4A + 结构化合并扩展点）**：云端存 origin（按空间隔离的内容寻址 Blob + 单调递增 `space_revision` + 删除墓碑）；客户端基于 `FsPort` 维护本地基线做三方比对。`memory/entries.jsonl` 内置确定性条目归约合并器（零冲突）；其余同文件并发修改保留本地冲突副本并推送，配合同步面板一键处理与 Agent 协助合并。
3. **复用现成基建、只写最薄核心**：复用 `services/cloud`（Go + Supabase Auth + Postgres）与 Cloudflare R2 预签名直传/直下（Go 侧保留标准 S3v4 `BlobStore` 抽象，可随时切换阿里云 OSS）；阶段 A1 先做纯 HTTP 增量同步，阶段 A2 再叠加轻量近实时推送。
4. **原生面向阶段 B（同空间多人异步共创）与阶段 C（HTML 级跨空间授权共享）演进**：
   - 云端鉴权自第一天经 `cloud.space_members(space_id, user_id, role)` 裁决，绝不写死 `owner_user_id`；空间存储计费归属单独通过 `cloud.spaces.billing_owner_id` 建模，避免多 owner 计费歧义；
   - 文件与提交均记录 `updated_by` / `author_user_id` / `device_id`，提交协议预留逐操作 `expectedRevision` 与响应可选 `conflicts[]` 以支持阶段 B 升级路径级非阻塞并发提交；
   - 客户端引擎内置可插拔 `FileMerger` 接口（A1 接入 `entries.jsonl`，B 期可无缝接入 `*.data.json` `$manifest` 项级合并与 `project.yaml` 字段级合并，显著降低多人共创冲突率）；
   - 阶段 A2 引入 Cloudflare Durable Object WebSocket 唤醒通道后，阶段 B 可在同一通道叠加轻量编辑态提示（presence）以进一步收窄并发窗口。

### 1.2 明确非目标（阶段 A1 Out of Scope）

- **Desktop 端云端登录与同步接入**：本次迭代先仅上线 **Browser 本地版** 云同步；`@spherse/sync` 引擎、云端接口、`SyncStateStore` 与 `@spherse/rpc` 同步方法组保持完全平台无关，Desktop 端 OAuth Loopback 与 `NodeFsPort` 装配留待下一阶段直接复用接入。
- 会话同步（`sessions/**`）与聊天附件同步（`attachments/**`）。
- 实时字符级协同编辑（CRDT / OT）。
- 多人邀请/成员管理 UI 与跨空间 HTML 分享 UI（阶段 B / C）。
- Web 壳（`packages/web`）独立云端登录或远程发起同步写操作（阶段 A1 `cloud-sync` 仅对 `LOCAL_HOST` 开放，Desktop server 侧按客户端来源/gate 收敛）。
- 触发器同步（待后续将 `triggers/index.yml` 的 `enabled`/`boundSessionId` 拆为本机态文件后再开放）。

---

## 2. 总体架构与包边界

```mermaid
flowchart LR
  subgraph Desktop["Desktop (Electron + Fastify Server)"]
    DUI["@spherse/app\nProjectSyncBridge + Sync UI"]
    DAuth["Desktop Loopback OAuth\n+ safeStorage Bearer"]
    DSync["@spherse/sync\nSpaceSyncEngine"]
    DFs["NodeFsPort + FileWriteMutex\n+ userData/sync-state"]
    DUI <-- "/ws/rpc + bus:sync" --> DSync
    DSync --> DFs
    DSync --> DAuth
  end

  subgraph Browser["Browser (DedicatedWorker + OPFS)"]
    BUI["@spherse/app\nProjectSyncBridge + Sync UI"]
    BSync["@spherse/sync\nSpaceSyncEngine"]
    BFs["OpfsFsPort + FileWriteMutex\n+ OPFS spherse-sync/ (A/B slots)"]
    BUI <-- "Worker RPC + bus:sync" --> BSync
    BSync --> BFs
  end

  subgraph Cloud["services/cloud (Go Container on CF Workers)"]
    AuthMW["RequireAuth\n(Cookie+CSRF | Bearer sp_sess_)"]
    SyncAPI["/v1/spaces/**\nCAS Commit / Changes / Presign"]
    BlobStore["S3v4 BlobStore"]
    AuthMW --> SyncAPI --> BlobStore
  end

  PG[("Supabase Postgres\ncloud.{spaces,space_members,\nblobs,blob_gc_queue,\nspace_files,space_revisions}")]
  R2[("Cloudflare R2\nspaces/{space_id}/blobs/{sha[0:2]}/{sha}/{obj_id}")]

  DSync -- "HTTPS + Bearer" --> AuthMW
  BSync -- "HTTPS + HttpOnly Cookie" --> AuthMW
  SyncAPI -- "pgxpool ExecMode" --> PG
  DSync -- "Presigned PUT/GET (Node fetch)" --> R2
  BSync -- "Presigned PUT/GET (CORS)" --> R2
  BlobStore -- "HeadObject / DeleteObject" --> R2
```

### 2.1 Monorepo 依赖方向与新建包 `@spherse/sync`

仓库拓扑序（由 `scripts/check-deps.mjs` 强校验）：
`i18n`, `presets`, `sdk`, `storage` → `core` → `contracts` → **`sync`（新增）** → `rpc` → `server` → `app` → `browser` / `web` / `desktop` / `landing`。

- **为何独立为 `@spherse/sync`**：
  1. `contracts` 依赖 `core`，故 `core` 无法引用 `@spherse/contracts` 的云端同步 schema；独立包 `@spherse/sync` 可同时依赖 `@spherse/storage`、`@spherse/core` 与 `@spherse/contracts`，无循环依赖。
  2. 延续 ADR-0024 抽离 `@spherse/storage` 的分层原则：`@spherse/core` 保持纯粹的本地 Agent 运行时。
  3. `@spherse/sync` 全包 browser-safe（仅用标准 `fetch` 与 `crypto.subtle.digest("SHA-256")`，无 `node:*`、无 `cordis` 直接导入），需在根 `eslint.config.js` 为 `packages/sync/src/**/*.ts` 添加与 `packages/rpc/src/**` 同等的 browser-safe 规则守卫，且不引入额外第三方依赖（`yaml` 若使用必须与 `@spherse/core` 保持精确一致版本，同时控制 `browser:worker-entry` 包体在预算内）。

---

## 3. 云端数据模型与 API 协议（`services/cloud`）

### 3.1 Postgres Schema（`0003_init_cloud_sync.sql`）

遵循既有 `cloud` schema 安全基线：对全部新表与序列执行 `REVOKE ALL FROM PUBLIC / anon / authenticated` 与 `ALTER TABLE ... ENABLE ROW LEVEL SECURITY`（不建任何 policy），并在 `services/cloud/internal/db/migrate_test.go` 增加逐表静态断言。全部列采用 `TEXT` + 约束替代 `CHAR(64)`（避免 `bpchar` 填充与 `pgx.QueryExecModeExec` 比较差异）。

```sql
CREATE TABLE IF NOT EXISTS cloud.spaces (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  billing_owner_id UUID NOT NULL,
  head_revision BIGINT NOT NULL DEFAULT 0 CHECK (head_revision >= 0),
  min_incremental_revision BIGINT NOT NULL DEFAULT 0 CHECK (min_incremental_revision >= 0),
  storage_bytes BIGINT NOT NULL DEFAULT 0 CHECK (storage_bytes >= 0),
  active_file_count INTEGER NOT NULL DEFAULT 0 CHECK (active_file_count >= 0),
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS spaces_billing_owner_active_idx
  ON cloud.spaces (billing_owner_id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS spaces_deleted_at_idx
  ON cloud.spaces (deleted_at)
  WHERE deleted_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS cloud.space_members (
  space_id UUID NOT NULL REFERENCES cloud.spaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (space_id, user_id)
);

CREATE INDEX IF NOT EXISTS space_members_user_id_idx
  ON cloud.space_members (user_id, space_id);

CREATE TABLE IF NOT EXISTS cloud.blobs (
  space_id UUID NOT NULL REFERENCES cloud.spaces(id) ON DELETE CASCADE,
  sha256 TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  storage_key TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'ready')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  unreferenced_at TIMESTAMPTZ,
  PRIMARY KEY (space_id, sha256)
);

CREATE INDEX IF NOT EXISTS blobs_pending_gc_idx
  ON cloud.blobs (created_at)
  WHERE state = 'pending';

CREATE INDEX IF NOT EXISTS blobs_unreferenced_gc_idx
  ON cloud.blobs (unreferenced_at)
  WHERE unreferenced_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS cloud.blob_gc_queue (
  id BIGSERIAL PRIMARY KEY,
  storage_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cloud.space_files (
  space_id UUID NOT NULL REFERENCES cloud.spaces(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  deleted BOOLEAN NOT NULL DEFAULT FALSE,
  blob_sha256 TEXT,
  size_bytes BIGINT NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  revision BIGINT NOT NULL CHECK (revision > 0),
  updated_by UUID NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (space_id, path),
  CHECK (
    (deleted = TRUE AND blob_sha256 IS NULL AND size_bytes = 0) OR
    (deleted = FALSE AND size_bytes = 0 AND blob_sha256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855') OR
    (deleted = FALSE AND size_bytes > 0 AND blob_sha256 ~ '^[0-9a-f]{64}$' AND blob_sha256 <> 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  )
);

CREATE INDEX IF NOT EXISTS space_files_revision_idx
  ON cloud.space_files (space_id, revision, path);

CREATE INDEX IF NOT EXISTS space_files_live_blob_idx
  ON cloud.space_files (space_id, blob_sha256)
  WHERE deleted = FALSE AND size_bytes > 0;

CREATE UNIQUE INDEX IF NOT EXISTS space_files_live_lower_path_uniq
  ON cloud.space_files (space_id, lower(path))
  WHERE deleted = FALSE;

CREATE TABLE IF NOT EXISTS cloud.space_revisions (
  space_id UUID NOT NULL REFERENCES cloud.spaces(id) ON DELETE CASCADE,
  revision BIGINT NOT NULL CHECK (revision > 0),
  author_user_id UUID NOT NULL,
  device_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  ops_count INTEGER NOT NULL CHECK (ops_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (space_id, revision),
  UNIQUE (space_id, author_user_id, idempotency_key)
);

REVOKE ALL ON TABLE
  cloud.spaces,
  cloud.space_members,
  cloud.blobs,
  cloud.blob_gc_queue,
  cloud.space_files,
  cloud.space_revisions
FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA cloud FROM PUBLIC;

ALTER TABLE cloud.spaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE cloud.space_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE cloud.blobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE cloud.blob_gc_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE cloud.space_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE cloud.space_revisions ENABLE ROW LEVEL SECURITY;
```

（迁移 SQL 同样通过 `DO $$ ... $$` 块对存在的 `anon`/`authenticated` 角色执行 `REVOKE ALL`。）

关键不变量：
1. **带随机 `object_id` 的空间隔离 CAS 存储键**：`storage_key = spaces/{space_id}/blobs/{sha256[0:2]}/{sha256}/{object_id}`（`object_id` 为每次新建/重新分配 `pending` 时的随机 16 字节 hex）。配合事务内入队 `cloud.blob_gc_queue`，彻底杜绝 GC `R2.Delete` 与同哈希重传/重引用之间的竞态删库风险。
2. **0 字节空文件严格双蕴涵**：`size_bytes = 0` 当且仅当 `blob_sha256 = e3b0c442...`，不落 `cloud.blobs`、不走 R2 预签名（`presign-upload` 拒绝 `sizeBytes <= 0`）。
3. **跨平台大小写与文件/目录前缀防碰撞**：
   - `space_files_live_lower_path_uniq` 禁止同空间同时存在大小写变体活跃文件；
   - `POST /commits` 事务内（先执行所有 `delete` 再执行 `upsert`）校验每个新增/活跃路径不能与任意现存活跃路径互为大小写不敏感的前缀祖先或子孙（防止 `foo` 与 `foo/bar.md` 同存卡死 `mkdirp`）。
4. **严格写事务锁序（防死锁与跨空间配额竞态）**：
   1. `SELECT pg_advisory_xact_lock(hashtextextended('sync_owner:' || $billing_owner_id::text, 0))`（`POST /spaces`、`presign-upload` 及 `POST /commits` 中 `delta > 0` 时获取）；
   2. `SELECT ... FROM cloud.spaces WHERE id = $1 FOR UPDATE`；
   3. `cloud.blobs` 按 `sha256 ASC`；
   4. `cloud.space_files` 按 `path ASC`（先 `delete` 后 `upsert`）。
5. **超限保护与删除免阻**：当 `delta <= 0`（删除或缩容提交）时绝不因 `quota_exceeded` 阻断；`presign-upload` 配额检查将当前 `state = 'pending'` 的字节数纳入计算并设 pending 上限（默认单空间 ≤200 MiB 且 ≤500 个 pending blob），防止未提交上传打爆 R2。

### 3.2 对象存储抽象与 S3v4 预签名（`internal/blobstore`）

```go
type PutPresignResult struct {
    URL       string
    Method    string
    Headers   map[string]string
    ExpiresAt time.Time
}

type BlobStore interface {
    PresignPut(ctx context.Context, key string, sizeBytes int64, sha256Hex string, ttl time.Duration) (PutPresignResult, error)
    PresignGet(ctx context.Context, key string, ttl time.Duration) (string, time.Time, error)
    Head(ctx context.Context, key string) (sizeBytes int64, exists bool, err error)
    Delete(ctx context.Context, key string) error
}
```

- **防内容投毒的 S3v4 预签名 PUT**：
  - `PresignPut` 将 `content-length`、`content-type`（`application/octet-stream`）与 `x-amz-checksum-sha256`（32 字节原始 SHA-256 的 Base64 编码）纳入 SigV4 `SignedHeaders`（canonical payload hash 按 S3 预签名规范置 `UNSIGNED-PAYLOAD`），并返回 `headers: { "Content-Type": "application/octet-stream", "x-amz-checksum-sha256": "<base64>" }`（**不在 `headers` 返回 `Content-Length`**，浏览器与 Node `fetch` 会自动按 `Uint8Array` 体长发送 `Content-Length`，避免 Forbidden Request Header 行为差异）。R2/S3 在接收 PUT 时强制校验真实请求体 SHA-256 与长度精确匹配，杜绝恶意/缺陷客户端向哈希槽写入垃圾字节永久投毒。
  - `presign-upload` 遇 `state = 'ready'` 且 `existing.size_bytes != req.sizeBytes` 时直接返回 `409 blob_size_mismatch`；遇 `state = 'pending'` 时重新分配新 `object_id`（旧 `storage_key` 入 `blob_gc_queue`）并更新 `size_bytes`/`created_at`，避免坏 pending 槽卡死。
- **防下载 XSS 的预签名 GET**：
  - `PresignGet` 强制附带查询参数 `response-content-type=application/octet-stream` 与 `response-content-disposition=attachment`（纳入 SigV4 签名），即便预签名 URL 泄露并在浏览器地址栏直接打开也绝不渲染执行 HTML/SVG；R2 Bucket 关闭公开访问。
- **事务外 `HeadObject` + 事务内晋升 + 可靠两阶段 GC**：
  - `POST /commits` 事务外对本批引用的 `pending` blob（单批最多 50 个新 `pending` blob，与 `presign-upload` 批上限对齐）并发 16 路调用 `Head`（单次超时 3s），验证 `exists && actualSize == blob.size_bytes == op.sizeBytes` 后**不提前写库**，仅将已校验的 `(sha256 -> storageKey)` 传入 `Commit` 事务；只有在幂等、`baseRevision`、冲突与配额校验全部通过后，才在同一事务内将 `pending` 晋升为 `state = 'ready', unreferenced_at = NULL`（失败 Commit 回滚后保留 `pending` 态，杜绝孤儿泄漏与绕过配额）。本路由通过 `http.NewResponseController(w).SetWriteDeadline(time.Now().Add(60 * time.Second))` 放宽默认 15s 写超时。
  - Commit 短事务内：将本批引用的所有 blob 置 `unreferenced_at = NULL`；对被覆盖或删除的 `old_sha256`，借 `space_files_live_blob_idx` 检查无活跃引用后置 `unreferenced_at = now()`。
  - GC 后台任务：**容器启动后 30 秒执行首次扫描，之后每 5 分钟执行一次**（适配 Cloudflare Container `sleepAfter: "10m"` 避免 15m 定时器饿死）：
    1. 短事务中持空间锁 `FOR UPDATE SKIP LOCKED`，回收超 2 小时的 `pending` blob 与超 7 天的 `unreferenced_at` blob（二次校验 `NOT EXISTS` 活跃 `space_files`），同事务 `DELETE FROM cloud.blobs RETURNING storage_key` 并 `INSERT INTO cloud.blob_gc_queue`；
    2. 回收软删超 7 天的 `cloud.spaces`：先将其下全部 `cloud.blobs.storage_key` 入 `blob_gc_queue`，再物理删 `cloud.spaces`；
    3. 非事务消费 `cloud.blob_gc_queue`（每次 ≤100 条，不跨外网 `R2.Delete` 占数据库连接池；因 `object_id` 随机且 404 视为幂等成功，多实例并发消费无数据风险）：调 `BlobStore.Delete(storage_key)` 成功后删除队列行。

### 3.3 云端 HTTP API 契约（`services/cloud/openapi.yaml` + `@spherse/contracts`）

所有 `/v1/spaces/**` 路由均挂 `RequireAuth` + 独立 per-user Sync 限流器（默认 10 RPS / burst 30）+ 显式 `withMaxBodyBytes`（`/commits` 2 MiB，其余 POST 64 KiB），并在 `withSecurityHeaders` 中纳入 `/v1/spaces/` 强制返回 `Cache-Control: no-store` 与 `Referrer-Policy: no-referrer`。

| 方法与路径 | 权限 | 请求/查询参数 | 响应与不变量 |
|---|---|---|---|
| `GET /v1/spaces` | 登录用户 | — | `200 { spaces: CloudSpaceSummary[], quota: CloudSyncQuota }` |
| `POST /v1/spaces` | 登录用户 | `{ name: string }`（NFC、1–64 code points） | `201 { space: CloudSpaceSummary }`；持 owner 锁检活跃空间数上限（默认 20，超限 `403 space_limit_exceeded`） |
| `GET /v1/spaces/{spaceId}` | `viewer`+ | — | `200 { space: CloudSpaceSummary, quota: CloudSyncQuota }` |
| `DELETE /v1/spaces/{spaceId}` | `owner` | — | `204`；软删空间（`deleted_at = now()`） |
| `GET /v1/spaces/{spaceId}/changes` | `viewer`+ | `since`（uint64，默认 0）、`limit`（1–500，默认 200）、`cursor`（base64 `(rev, path)`） | 在 **`REPEATABLE READ READ ONLY`** 事务中执行，返回 `200 { headRevision, role, resetRequired, entries: CloudFileEntry[], hasMore, nextCursor }`；仅返回 `revision > since AND revision <= headRevision`；`CloudFileEntry` 含 `{ path, deleted, sha256?, sizeBytes, revision, updatedBy, updatedAt }` |
| `POST /v1/spaces/{spaceId}/blobs/presign-upload` | `editor`+ | `{ blobs: [{ sha256, sizeBytes }] }`（1–50 项，`sizeBytes > 0`） | `200 { results: [{ sha256, status: "exists" \| "upload", uploadUrl?, method?, headers?, expiresAt? }] }`；校验单文件上限（20 MiB → `413 file_too_large`）、pending 上限与空间/用户配额（`402 quota_exceeded`） |
| `POST /v1/spaces/{spaceId}/blobs/presign-download` | `viewer`+ | `{ sha256s: string[] }`（1–50 项） | `200 { urls: Record<sha256, { downloadUrl, sizeBytes, expiresAt }> }`；强制校验每个 `sha256` 属于该 `spaceId` 且 `state='ready'` |
| `POST /v1/spaces/{spaceId}/commits` | `editor`+ | `{ baseRevision, idempotencyKey, deviceId, spaceName?, ops: CommitOp[] }`（1–200 项，单批新 pending blob ≤50；每项含可选 `expectedRevision`） | `200 { revision, headRevision, storageBytes, idempotentReplay }`；**先检 `(space_id, author_user_id, idempotency_key)`**（`request_hash` 不同报 `409 idempotency_key_conflict`），再检 `baseRevision == head_revision`（不等回 `409 { error: { code: "revision_conflict", message }, headRevision, conflicts?: [] }`）；批内禁重复 `lower(path)`、先 `delete`（仅墓碑化已有活跃行）后 `upsert`、检前缀碰撞与活跃文件数上限（10,000）；`spaceName` 变更限 `editor`+ |

- **服务端严格路径校验（双端对齐）**：
  - 要求 UTF-8 ≤512 字节、NFC 归一化、无控制字符/BiDi 控制符（`U+202A–202E`, `U+2066–2069`）、无 `\`、无前导/尾随 `/`、无空段 `//`、无 `.`/`..` 段；
  - 逐段拒绝 Windows 禁用字符 `:*?"<>|`、尾部 `.` 或空格、Windows 保留设备名（`CON`/`PRN`/`AUX`/`NUL`/`COM1-9`/`LPT1-9` 大小写无关及带扩展名变体）；
  - **`.spherse/**` 强制默认拒绝（Default-DENY 白名单）**：将路径小写后仅放行 §4 白名单内的 `.spherse` 子路径，其余 `.spherse/**`（含 `.spherse/plugins/**`、`mcp.json`、`sessions/**`、`triggers/**`、`attachments/**`、`tmp/**` 等）一律 `400 invalid_path` 拒收。
- **CORS 与 `wrangler.jsonc`**：
  - `services/cloud/internal/httpapi/middleware.go` 将 `Access-Control-Allow-Methods` 扩为 `GET, POST, PUT, DELETE, OPTIONS`；
  - `services/cloud/cloudflare/src/index.ts` 的 `Env` 与 `FORWARDED_ENV_KEYS` 增补 R2/S3 与 Sync 配额环境变量。

### 3.4 Desktop 云端鉴权补齐（PR 2）

新增迁移 `0004_init_desktop_oauth_codes.sql`（含 `REVOKE ALL` + `ENABLE ROW LEVEL SECURITY` + `migrate_test.go` 断言）：`cloud.desktop_oauth_codes(code_hash BYTEA PRIMARY KEY, user_id UUID, email, display_name, avatar_url, provider, access_token_enc, refresh_token_enc, access_expires_at, code_challenge TEXT, expires_at TIMESTAMPTZ, used_at TIMESTAMPTZ)`，加密密文 AAD 绑定 `hex(code_hash)`，后台 GC 清理过期/已用行。

关键安全边界：
1. **统一且互斥的会话提取 `extractSessionToken(r)`**：供 `RequireAuth`、`HandleMe` 与 `HandleLogout` 共用——若请求带 `Authorization` 头，则**仅**解析 `Bearer sp_sess_<64hex>`，绝不回退读 Cookie、绝不写 `Set-Cookie`/`Clear-Cookie`；若无 `Authorization` 头，则走既有 Cookie + CSRF 路径。
2. **`POST /v1/auth/desktop/exchange`**：挂载 `withMaxBodyBytes(64 << 10)` 与 `withAuthRateLimit`；在 `withCSRF` 中显式豁免（该接口不消费 Cookie，由一次性 `code` + PKCE `codeVerifier` 鉴权）；数据库侧采用单条原子 `UPDATE ... SET used_at = now() WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING ...`，通过 `session.Manager.CreateDesktop(...)` 签发 `sp_sess_<64hex>` 并以 `SHA256(token)` 存入 `cloud.sessions.id`。
3. **不破坏同机浏览器会话**：`HandleCallback` 见 `client=desktop` 时绝不调用 `setSessionCookie` 也不删除已有浏览器 `prevSID`；成功与失败/取消均 302 跳转回 `http://127.0.0.1:{port}/callback`（带 `code`+`state` 或 `error`+`state`），防止 Desktop 本地监听服务挂死 5 分钟。
4. **Desktop 侧收口**：
   - 本地临时回调服务器仅处理 `/callback`（忽略 `/favicon.ico` 等无关请求不中断流程）、`crypto.timingSafeEqual` 校验 `state`、响应附 `Cache-Control: no-store` 与 `Referrer-Policy: no-referrer`；
   - 凭据存 `<userData>/cloud-session.bin`，带模式前缀（`v1:enc:` 表示 `safeStorage.encryptString` 密文；不支持密钥环时降级 `v1:plain:` + `0o600` 权限）；
   - `packages/server` 新增基于 Desktop Bearer Token 的 `CloudTokenProvider` 并接入 `host.models.configureCloudProvider(...)` 与登录态变更回调，使 Desktop 完整复用 `AccountPanel`、`AuthNoticeBridge` 与云端模型能力；`cloud-auth` 门控放开至 `LOCAL_HOST`。

---

## 4. 精确同步白名单、排除规则与特殊文件处理

单一纯函数 `classifySyncPath(relPath: string): "sync" | "exclude"` 位于 `@spherse/sync`（服务端同步实施一致的 `.spherse/**` 默认拒绝白名单校验）：

- **`.spherse/**` 严格白名单（默认拒绝一切未列出项）**：
  - `.spherse/project.yaml`（同步，剥离本地 `id`）
  - `.spherse/theme.css`
  - `.spherse/skills/**`
  - `.spherse/data/cards/**`
  - `.spherse/generated-images/**`
  - `.spherse/agents/{slug}/profile.md`
  - `.spherse/agents/{slug}/theme.css`
  - `.spherse/agents/{slug}/skills/**`
  - `.spherse/agents/{slug}/assets/**`
  - `.spherse/agents/{slug}/memory/core.md`
  - `.spherse/agents/{slug}/memory/entries.jsonl`（同步，走 §4.2 确定性归约合并器）
- **`.spherse/**` 显式排除（落入默认拒绝）**：
  - `sessions/**`、`sessions.migrating/**`、`sessions.db*`、`memory/memory.db*`、`mcp.json`、`triggers/**`（阶段 A1 暂不同步，后续拆出开关/运行态文件后开放）、`attachments/**`、`plugins/**`（安全红线）、`tmp/**`、`.tmp-skill-*`。
- **空间根目录与用户文件**：
  - 同步所有普通用户文件（含 HTML Workspace、`*.data.json`、`AGENTS.md`、`.agents/skills/**`、冲突副本 `*.conflict-*` 与 `_sync-conflicts/**`）；
  - 全局排除任意层级的：`node_modules/**`、`.git/**`、`__MACOSX/**`、`.DS_Store`、`Thumbs.db`、`desktop.ini`、`*.spdata.tmp`、`*.spmem.tmp`、`*.spmeta.tmp`、`*.sptrim.tmp`、`*.spsync.tmp`、`*.tmp-skill-*`、`*.corrupt-*`；
  - **符号链接防御**：在 `@spherse/storage` `FsEntry` 新增可选 `isSymbolicLink?: boolean`（`NodeFsPort.readdir` 由 `dirent.isSymbolicLink()` 填充），同步扫描与拉取一律跳过符号链接，杜绝通过符号链接外泄宿主机外部文件。
  - 同步将 `*.spsync.tmp` 加入 `packages/core/src/store/project-zip.ts` 与 `packages/rpc/src/bus/fs-watch-channel.ts` 的临时文件过滤表。

### 4.1 `.spherse/project.yaml` 本地 `id` 保活与容错

- **出站**：解析 YAML，剥离顶层 `id` 字段后按确定性键序序列化为 `canonicalBytes` 参与哈希与上传；若本地 `project.yaml` 存在语法损坏，则跳过该文件并记入同步告警，不阻塞其余文件同步。
- **入站**：先校验远端字节为合法对象 YAML；若损坏则写入 `_sync-conflicts/` 不覆写有效本地文件；合法则经 `ProjectService.applySyncedConfig(canonicalBytes)` 注入本机 `localProjectId` 并同步更新内存 `this.config`（不改本机路由/Registry/`localStorage` 键）。

### 4.2 `.spherse/agents/{slug}/memory/entries.jsonl` 确定性归约合并器

为彻底避免与 `JsonlMemoryStore.maybeCompactUnlocked()` 冲突：
1. `@spherse/core` 侧改造 `JsonlMemoryStore`：
   - 接入项目级 `FileWriteMutex`（锁 `entries.jsonl` 与 `core.md`）；
   - 在 `EntryState` 中保留每条存活记录的原始获胜 `opId`，压缩 `maybeCompactUnlocked()` 时**复用原 `opId`** 而非重铸新 UUID。
2. `@spherse/sync` 的 `entries.jsonl` `FileMerger`：
   - 合并本地与远端全部合法操作行；若发现高于 `MEMORY_OP_VERSION` 的行或全部损坏则安全降级回冲突副本；
   - 按条目 `id` 复用与 `JsonlMemoryStore` 一致的确定性归约规则折叠（按 `time` 较大者胜，同 `time` 时 `delete` 胜于 `upsert`，再按 `opId` 字典序破平），输出规范排序的压缩 JSONL，确保双端逐字节收敛。

---

## 5. 客户端同步引擎（`@spherse/sync`）与双端集成

### 5.1 本地基线存储端口（`SyncStateStore`）与防损坏设计

本地基线**严禁落在 `.spherse/` 内**：
- **Desktop**：`<userData>/sync-state/bindings.json` 与 `<userData>/sync-state/baselines/{spaceId}.json`（tmp+rename 原子写）；
- **Browser**：OPFS `{scope}spherse-sync/{dirName}.a.json` / `{dirName}.b.json` **双槽位 A/B 版本化落盘**（含单调递增 `generation`；写前总写较旧槽位，读时取合法且 `generation` 较大者），防止 iOS Safari `pagehide` 强杀 Worker 时撕裂覆盖导致基线清空；`BrowserProjectRegistry.delete()` 一并清理两个槽位；
- **基线字段**：`version`, `generation`, `cloudSpaceId`, `cloudSpaceName`, `deviceId`, `role`, `lastSyncedRevision`, `files`, `inProgressPulls: Record<relPath, expectedSha256>`, `pendingConflicts`, `skippedOversized`。

### 5.2 三方比对、多页拉取一致性与冲突副本

- **多页增量拉取**：循环拉取 `GET /changes?since=lastSyncedRevision` 直至 `hasMore === false`，按 `Map<path, entry>` 归并（同路径跨页出现取较大 `revision`），仅以**最后一页的 `headRevision`** 作为本次远端头版本，彻底消除分页期间并发提交漏更。若返回 `resetRequired: true`，则把本次 `since=0` 全量活跃快照视为权威远端状态并与基线差集推导删除。
- **空间被删 / 权限吊销处理**：遇 `404 space_not_found` 或 `403 forbidden` 时暂停自动同步、**绝不删除任何本地文件**，在同步状态中向用户提供「解绑本地空间」或「作为新云空间重新上传」操作。
- **三方判定与方案 4A 冲突副本**：
  - 单边变更、双边一致、改-删（保护本地不删重推）、删-改（拉回远端）均无副本；
  - 双边不同内容修改/新建：先查 `FileMerger`（如 `entries.jsonl`）；未命中则将本地字节保存至冲突副本（用户文件同目录 `{stem}.conflict-{YYYYMMDD-HHmmss}-{dev4}{ext}`，保留 `.data.json` 复合后缀；`.spherse/**` 放 `_sync-conflicts/{YYYYMMDD-HHmmss}-{dev4}/...`），规范路径写远端版本并记入 `pendingConflicts`，副本文件作为普通文件同步至云端；
  - 客户端 Pull 执行顺序固定为 **先 `delete` 后 `upsert`**（兼容仅大小写改名与文件/目录互换）。
- **只读角色守卫**：`role === "viewer"` 时仅拉不推。

### 5.3 `FileWriteMutex` 协作、防回声与 iOS Safari 崩溃恢复

- **锁内 TOCTOU 复核**：Pull 下载与 `SHA-256` 校验在锁外完成；写/删前进入 `project.fileWriteMutex.run(relPath, ...)`，二次读取当前本地哈希，若下载期间本地已被用户或 Agent 改写则当场转入冲突副本保留。
- **OPFS 中断拉取保护**：批量写盘前先将本批待写路径写入基线的 `inProgressPulls`（A/B 原子提交）；若写入途中被 iOS Safari `pagehide` 强杀导致个别文件半写/0 字节，恢复启动时见该路径位于 `inProgressPulls` 且磁盘哈希不等于 `expectedSha256`，将其判为「未完成的 Pull」并从云端重拉，**绝不误判为本地 0 字节修改推上云**！批次全量写完后清空 `inProgressPulls` 并推进 `lastSyncedRevision`。
- **主线程 → Worker 恢复桥接**：Browser 主线程 `lifecycle-coordinator.ts` 的 `onForegroundResume` 与 `online` 事件经 RPC `sync.onForegroundResume` 通知 DedicatedWorker 内的同步调度器触发增量同步。
- **双层防回声循环**：
  - Layer 1：`fs/changed` 事件先过 `classifySyncPath(relPath) === "sync"` 且跳过纯目录 `add`；`recentlyPulled`（2s TTL）同时记录拉取写入（`sha256`）与拉取删除（`deleted: true`），抑制引擎自身重推，同时不阻断 `busFsWatchChannel` 向 UI 刷新；
  - Layer 2：Pull 同步更新 `Baseline[relPath]`，即使 OS watcher 延迟触发扫描，三方比对产出 0 变更、0 请求。

---

## 6. 远端 Pull 后的内存服务与 UI 缓存热刷新

- **`ProjectService.applySyncedConfig(canonicalBytes)` / `reloadConfig()`**：单次获取 `fileWriteMutex`，校验/保活 `localProjectId` 并经 `writeUnlocked` 落盘及刷新 `ProjectConfigStore.config`（**杜绝非重入互斥锁自死锁**），若 `name` 变化发 `project/updated`。
- **`AgentsService.reconcileFromDisk()`**：引入内部串行化队列统一串行 `create`/`delete`/`reconcileFromDisk`（防并发双建），同时为 `AgentProfileStore.saveTheme` 与 `parseFile` 补齐 `FileWriteMutex`：
  - 新增 `profile.md`：打开 `AgentStore` + 发 `agent/created`；
  - 修改 `profile.md`：重读刷新 `_profile` + 发 `agent/updated`；
  - 同 `id` 跨 slug 目录搬迁：更新 `AgentStore` 目录指向与内存映射；
  - 删除 `profile.md`：跑 `beforeDelete` drains（驱逐会话与记忆 store）+ 发 `agent/deleted` + 关 store + 移除 map + 发 `agent/delete-completed`（不物理删除本机残留 `sessions/`；`MemoryService.retiring` 在 `agent/delete-completed` / `agent/created` 时清理，避免后续恢复同 `agentId` 永久 404）。
- **`MemoryService.reloadAgent(agentId)`**：不写入 `retiring` 集合，等待写链排空并关闭旧 `JsonlMemoryStore`（下次读取按需重读磁盘）。
- **前端 `ProjectSyncBridge`**：订阅 `bus:{projectId}:sync`，在收到 `pulled` 事件后失效 `projectQueryKeys.skills`、项目配置 queries、`useWatchedHtmlFile`（含子资产变更），刷新 `appStore.projects`，并在存在 `pendingConflicts` / `skippedOversized` 时驱动同步面板徽标与一键解决操作。

---

## 7. 阶段 A1 → A2 → B 演进衔接点

- **A1（本设计落地）**：纯 HTTP 增量同步（空间打开 + 手动 + `fs/changed` 防抖 3–5s + 前台恢复/联网 15s 冷却 + 活跃可见期 60s 低频轮询）。
- **A2（轻量近实时推送）**：Cloudflare Durable Object WebSocket Hibernation 按 `space_id` 广播 `{ spaceId, headRevision, actorDeviceId }`，客户端收信唤醒既有 A1 `pull()`。
- **B（同空间多人异步共创）**：复用 `cloud.space_members` 增邀请/成员接口；启用 `POST /commits` 已预留的 `expectedRevision` 与 `conflicts[]` 升级路径级 CAS；`FileMerger` 注册表扩展 `*.data.json` `$manifest` 项级合并与 `project.yaml` 字段级合并；复用 A2 DO WebSocket 广播轻量 presence。

---

## 8. 分 PR 实施路线与人工控制台清单

| PR | 范围 | 核心交付物 | 独立验证门槛 |
|---|---|---|---|
| **PR 1** | `services/cloud` + `@spherse/contracts` | `0003_init_cloud_sync.sql`、`internal/blobstore`（S3v4 含 `x-amz-checksum-sha256` + 下载防 XSS + GC）、`internal/sync`（Store/Service/Handlers）、`/v1/spaces/**` 路由 + CORS/限流/body 上限/60s commit 超时、`wrangler.jsonc` & `FORWARDED_ENV_KEYS`、`openapi.yaml`、`@spherse/contracts` `cloud-sync.ts` | `go test -race -tags=integration ./...`（fake S3 + 真实 PG 并发 CAS / 多页一致性 / 大小写与前缀碰撞 / GC 竞态 / 配额 / 幂等）、`golangci-lint`、`govulncheck`、`docker build`、`contracts` 单测 |
| **PR 2** | `services/cloud` + `desktop` + `server` + `app` | `0004_init_desktop_oauth_codes.sql`、Desktop Loopback OAuth PKCE + 互斥 `extractSessionToken`（`Bearer sp_sess_`）、`safeStorage` 带版本前缀持久化、`ElectronHostBridge.auth`、`packages/server` 接入 `configureCloudProvider`、`cloud-auth` 放开至 `LOCAL_HOST` | Go 鉴权与 CSRF 测试 + Desktop IPC/`safeStorage` 单测 + macOS 真机 OAuth 冒烟 |
| **PR 3** | `storage` + `core` + `sync`（新包）+ `rpc` | `FsEntry.isSymbolicLink`、`ProjectService.applySyncedConfig`、`AgentsService.reconcileFromDisk`、`JsonlMemoryStore` 接 `FileWriteMutex` 与保 `opId` 压缩、`MemoryService.reloadAgent` 与 `retiring` 修复、`*.spsync.tmp` 过滤；新建 `@spherse/sync`（含 `eslint.config.js` browser-safe 守卫、`MemoryFsPort` 与 50+ 确定性/乱序/崩溃压测） | `npm run verify`（含 `check:deps`）、确定性与模糊压力测试 |
| **PR 4** | `contracts` + `rpc` + `server` + `desktop` + `browser` | `sync.*` RPC 方法组 + `bus:{projectId}:sync`；Desktop（server + `<userData>/sync-state/`）与 Browser（Worker + OPFS A/B 槽位 + `inProgressPulls` + 主线程前台恢复桥接）对称装配 | 跨层契约测试 + Node/Browser 双端 mock cloud 集成测试 |
| **PR 5** | `i18n` + `app` + E2E | 三语文案、`ProjectSyncBridge`、Project Settings「云同步」弹窗（含一键冲突解决）、`ProjectSwitcher`/`OnboardingPage`「从云端打开空间」、`cloud-sync` Feature Gate、双端 Playwright E2E | `npm run verify` + Electron & Browser Playwright E2E |

### 人工控制台前置清单（部署 PR 1 至 dev / prod 前）
1. **Cloudflare R2**：创建 `spherse-sync-dev` 与 `spherse-sync-prod` 两个 Bucket（关闭公开访问）；配置 CORS（dev：`https://dev.spherse.app` + `http://localhost:5173`；prod：`https://spherse.app`；方法 `GET, PUT, HEAD`；请求头 `Content-Type, Content-Length, x-amz-checksum-sha256`；暴露头 `ETag`）；分别创建单 Bucket Object Read & Write API Token。
2. **Cloudflare Secrets**：4 项 R2 配置必须成组配置（缺项启动 fail-fast）：`wrangler secret put --env dev` / `--env prod` 写入 `BLOB_S3_ENDPOINT`、`BLOB_S3_BUCKET`、`BLOB_S3_ACCESS_KEY_ID`、`BLOB_S3_SECRET_ACCESS_KEY`（或将前两项非敏感项写入 `wrangler.jsonc` `vars`、后两项写入 secrets）。
3. **Postgres 迁移**：确认 GitHub Actions `CLOUD_MIGRATION_DATABASE_URL_DEV` / `PROD` 可执行 `cmd/migrate` 应用 `0003` / `0004`。
