# Design: Extract `@spherse/storage` Package and Unify Browser OPFS Gateway (Step 1)

- Date: 2026-12-21
- Branch: `refactor/opfs-abstraction-step1-7e2a`
- Base: `origin/dev` (`b98f3e16`, post-#262 baseline)

## 1. Background & Goals

### Problem
1. **Misplaced storage backend in `@spherse/core`**: `@spherse/core` is intended to be a pure Agent Runtime, yet `packages/core/src/store/opfs-fs-port.ts` (762 lines) embeds browser-specific OPFS / WebKit `createSyncAccessHandle` logic that is exclusively consumed by `packages/browser`.
2. **Fragmented OPFS access across 5 implementations and 3 execution contexts**:
   - Worker: `OpfsFsPort` (per-instance `pathChains` + `treeChain` + `activeTreeBarrier`, duplicated 4× write branches, prefers `createWritable`, no transient lock retry, no stale root invalidation), `worker/opfs-json.ts` (independent `fileQueues` + direct OPFS writes), `worker/registry.ts` (`opfsProjectDirExists` directly walks `navigator.storage.getDirectory()`).
   - Main thread: `sandbox/host-sandbox.ts` → `sandbox/opfs-preview.ts` and `project-export.ts` (opens a second `OpfsFsPort` wrapped with `opfs-lock-retry.ts`), racing directly against the DedicatedWorker's OPFS handles.
   - `DataStore` ignores `fsPort.capabilities.atomicRename === false` and performs `writeBinaryFile(tmp) + rename(tmp, rel)` (copy+delete) on every OPFS data write.

### Goals (Step 1 — Strictly Isolated)
1. Extract a standalone, zero-runtime-dependency **`@spherse/storage`** workspace package at the bottom of the monorepo DAG, owning the `FsPort` contract, `ConflictError`, and the browser OPFS driver/port (`@spherse/storage/opfs`).
2. Cleanly integrate `@spherse/storage` into `@spherse/core` as a Cordis storage plugin (`createStoragePlugin` / `PlatformStorageComponent`), removing `OpfsFsPort` from `@spherse/core` while keeping `NodeFsPort` untouched in `@spherse/core/node` for this step.
3. Consolidate all Worker and main-thread OPFS access in `@spherse/browser` onto a single DedicatedWorker OPFS gateway (`OpfsDriver` + Transferable binary channel for sandbox preview and ZIP export).
4. Add DedicatedWorker OPFS concurrency/deadlock/retry stress tests and a Browser Playwright streaming concurrency E2E test.

### Strict Non-Goals (Red Lines for iOS Safari Isolation)
Following the real-device iOS Safari baseline verification after PR #262:
- **Zero changes** to `instance-lock.ts`, `worker-lock.ts`, `browser-resume-probe.ts`, `main.tsx`, `worker/index.ts`, `cloud-auth.ts`, `packages/app/**`, or `services/cloud/**`.
- **No** `4s stallTimer`, `probe-timeout` worker kill, `CLOSED_SIGNAL`, `15s` pong withholding, or `pagehide` modifications in `RuntimeWorker`.
- **No** changes to main-origin ServiceWorker (`packages/browser/src/sw/index.ts`) read-only subresource preview; it keeps calling `readOpfsPreviewResource` (with `retryOnOpfsLock`) untouched.
- **No** migration of `NodeFsPort` in this step (deferred to a separate follow-up so desktop/server stay untouched).

## 2. Architecture & Package Boundaries

### 2.1 DAG Position & Package Layout (`packages/storage`)
Root `package.json` `workspaces` order: place `packages/storage` before `packages/core`.
`@spherse/storage` has **zero runtime dependencies** (`dependencies` omitted) and must remain strictly browser-safe (enforced in `eslint.config.js`: no `node:*`, no `cordis`).

Exports (`packages/storage/package.json`):
- `.` (`src/index.ts`):
  - `ConflictError` (`src/errors.ts`)
  - `isMissingFileError` (`src/fs-port.ts`)
  - types: `FsPort`, `FsEntry`, `FsStat`, `FsWatchEvent`, `FsWatchEventKind`, `FsPortCapabilities`, `FsAppendOptions`
- `./opfs` (`src/opfs/index.ts`):
  - `OpfsFsPort` (`src/opfs/opfs-fs-port.ts`)
  - types: `OpfsFsPortOptions`, `OpfsFileSliceResult`, `OpfsSliceSelector`
- `./package.json`

### 2.2 `@spherse/core` Integration via Storage Plugin
- Add `"@spherse/storage": "*"` to `packages/core/package.json` `dependencies`.
- `packages/core/src/errors.ts`: `export { ConflictError } from "@spherse/storage";` (preserves single `ConflictError` class identity across `@spherse/storage`, `@spherse/core`, `@spherse/rpc`, `@spherse/server`, `@spherse/browser`).
- `packages/core/src/store/fs-port.ts`: re-export `FsPort` types and `isMissingFileError` from `@spherse/storage`.
- Delete `packages/core/src/store/opfs-fs-port.ts` and remove `OpfsFsPort` from `packages/core/src/index.ts`.
- `packages/core/src/host/platform-storage.ts`:
  - Introduce `StoragePlugin` (`Component` branded with an internal symbol and carrying resolved `ProjectStorageOptions`) and `createStoragePlugin(storage: ProjectStorageOptions): StoragePlugin`, exported from `@spherse/core`.
  - Extract shared synchronous `provideProjectStorage(ctx, resolved)` called directly by both `PlatformStorageComponent.apply` and `StoragePlugin.apply` (avoiding nested child fibers under `PROJECT_SERVICES` isolation).
  - Update `OpenProjectOptions.storage` to accept `ProjectStorageOptions | StoragePlugin` (discriminated via `isStoragePlugin`) so hosts plug storage into `openProject` via `createStoragePlugin({ fsPort })` while `createProject` and tests continue working seamlessly; remove unused `type PlatformStorageComponent` export from `packages/core/src/index.ts`.
- `packages/core/src/plugins/data/data-store.ts`:
  - In `persistLocked`, check `fsPort.capabilities.atomicRename`: use `.tmp + rename` only when `true`; otherwise call `fsPort.writeBinaryFile(rel, bytes)` directly.

## 3. `OpfsDriver` & `OpfsFsPort` Design (`@spherse/storage/opfs`)

### 3.1 Single Process-Wide FIFO Driver (`src/opfs/opfs-driver.ts`)
- Replace per-instance `pathChains`, `treeChain`, and `activeTreeBarrier` with one process-wide FIFO `opChain` via `enqueueOpfs(fn)`.
  - Guarantees zero intra-Worker `createSyncAccessHandle` / `getFile` / directory races across all projects and root JSON files (`spherse-registry.json`, `spherse-model-settings.json`).
  - Eliminates tree-barrier deadlock surfaces.
  - Because every op is short-grained (single file read/write/append/stat/readdir/slice), concurrent streaming `appendFile` and preview/directory/export reads interleave naturally in FIFO order without starvation.
- `cachedRoot: FileSystemDirectoryHandle | null` paired with `cachedGetDirectory`: lazily obtained via `navigator.storage.getDirectory()`, invalidated whenever `navigator.storage?.getDirectory !== cachedGetDirectory` (prevents Vitest stub leakage) or on `InvalidStateError` / `UnknownError` — when `cachedRoot` was already populated, invalidate and perform **one** immediate retry within the same op so the current op recovers transparently.
- Strict FIFO error isolation (`opChain` always settles via `finally { release(); }`) and non-reentrancy (helpers inside `enqueueOpfs` never call public queued methods).
- Write strategy:
  - Prefer `createSyncAccessHandle()` when available (DedicatedWorker across Safari/Chromium/Firefox): synchronous `truncate(0)` / `writeAllBytes` / `flush()` with `access.close()` guaranteed in `finally` **before** any orphan `removeOpfsEntry` cleanup; preserve zero-copy `toOwnedUint8Array` for full-buffer `Uint8Array`.
  - Fallback to `createWritable()` when `createSyncAccessHandle` is absent (main-thread tests/fallback): `write` + `close`, with `writable.abort().catch(() => {})` on error.
  - Preserve `bytes.byteLength > 0 || expectedSize !== undefined` guard in `appendOpfsBytes`, `expectedSize` CAS conflict semantics (`ConflictError` on size mismatch, missing file with `expectedSize > 0`, or exhausted `NoModificationAllowedError` lock conflict), and mid-write truncate rollback.
  - Preserve `writeFileIfMissing` atomicity (non-empty check via `access.getSize() > 0`, exhausted lock error maps to `false` without deleting the file, non-lock error cleanup removes newly created orphan file).
- `readFileSlice(relPath, select?)`: run `handle.getFile()` + `file.slice(start, end + 1).arrayBuffer()` (inclusive `{ start, end }`) inside one `retryOpfsRead` closure, return `null` on `NotFoundError`/`TypeMismatchError`, and do not retry errors thrown by `select`.
- Idempotent `destroy()`: no-op when `prefixSegments.length === 0`, ignores `NotFoundError`.
- Bounded transient retry:
  - Default delays `[20, 40, 80, 160, 320]` ms (configurable via `OpfsFsPortOptions.lockRetryDelaysMs` for fast unit tests).
  - Reads (`getFile`, `text`, `arrayBuffer`, `dir.values`) retry on `NoModificationAllowedError` and `NotReadableError`.
  - Writes / deletes retry on `NoModificationAllowedError`.

### 3.2 Thin `OpfsFsPort` (`src/opfs/opfs-fs-port.ts`)
- Holds only `prefixSegments`, `lockRetryDelaysMs`, and `watchers`.
- Implements all `FsPort` methods plus `readFileSlice(relPath, select?)` (for preview ETag / Range reads without reading full files on 304) and `destroy()`.
- **Watch dispatch outside the FIFO queue**: collect `(created, watchEvent)` inside `enqueueOpfs(...)`, and invoke `emitCreatedDirs` / `emitWatch` **after** `enqueueOpfs(...)` releases the FIFO gate. This guarantees a watcher callback that immediately triggers async or re-entrant `fsPort` calls can never contend with the in-flight queue slot.
- Zero `static getActiveOpDurationMs()` or watchdog state (not needed without stall-killer).

## 4. Browser Single OPFS Gateway (`@spherse/browser`)

### 4.1 Worker OPFS Unification
- Add `"@spherse/storage": "*"` to `packages/browser/package.json` `dependencies`.
- `packages/browser/src/worker/opfs-json.ts`: delegate `readOpfsJson` / `writeOpfsJson` / `getWorkerOpfsRootPort` to `OpfsFsPort.open("")` from `@spherse/storage/opfs` (clearing cached promise on rejection), tracking in-flight writes in `pendingWrites` and draining with a `while (pendingWrites.size > 0)` loop in `flushOpfsJsonWrites()`.
- `packages/browser/src/worker/registry.ts`: import `OpfsFsPort` from `@spherse/storage/opfs`, store `fsPort` on `ProjectRecord`, keep the `navigator.storage?.getDirectory` guard in `opfsProjectDirExists` before calling `getWorkerOpfsRootPort().stat(...)`, and mount project storage via `createStoragePlugin({ fsPort })`.

### 4.2 Pure Binary Transferable Channel (Additive Only)
- `packages/browser/src/sandbox/opfs-preview.ts`: extract pure `servePreviewResource(resolveVirtualRoot, rawRelPath, reader, options)` with **zero runtime import** of `@spherse/storage/opfs` (keeps `dist/sw.js` lean):
  - Worker (`rpc-app.ts`) calls `servePreviewResource` with lazy `resolveVirtualRoot` and `reader` backed by `record.fsPort.readFileSlice(...)` (preserving `400` / `200 sdk` / `403` / `404` precedence).
  - Main-origin `sw/index.ts` keeps calling `readOpfsPreviewResource(...)` unchanged.
- `packages/browser/src/project-export.ts`: export `exportProjectZipBytes(fsPort, projectName, options)` and `toStandaloneArrayBuffer(bytes)` for Worker execution; remove main-thread `OpfsFsPort.open` and `wrapFsPortWithLockRetry`.
- `packages/browser/src/worker/rpc-app.ts`:
  - Add `readPreviewResource(projectId, rawRelPath, options)` and `exportProjectZip(projectId, options)`.
  - Handle `BIN_REQ_SIGNAL` (`spherse-worker-bin-req`) in `attachPort` and reply with `BIN_RES_SIGNAL` (`spherse-worker-bin-res`) transferring the `ArrayBuffer` when `byteLength > 0`, preserving structured `{ message, name? }` on errors.
  - Guard against `this.disposed` and unknown ops with structured `{ ok: false, error }` responses.
- `packages/browser/src/client/runtime-transport.ts` (**strictly additive — zero lifecycle changes**):
  - Add `pendingBinaryRequests`, `requestBinary` (awaits `acquire().ready`, re-checks endpoint readiness, applies per-request timeout 15s preview / 60s export that only rejects the pending promise without touching Worker lifecycle, restores `error.name`), `readPreviewResource`, `exportProjectZip`, and default helpers `readPreviewFromDefaultRuntimeWorker`, `exportProjectZipFromDefaultRuntimeWorker`.
  - Filter `BIN_RES_SIGNAL` in the RPC frame listener so it never enters `parseRpcServerFrame` or affects `activeProbeId`.
  - Reject pending binary requests when `resetEndpoint`, `dispose`, `suspend`, or `shutdown` runs.
  - **Untouched**: `BOOT_TIMEOUT_MS`, `handlePagehide`, `probe()`, `acquire()` RPC framing, `worker-lock`, `instance-lock`, `worker/index.ts`.
- `packages/browser/src/sandbox/host-sandbox.ts` & `packages/browser/src/host-bridge-browser.tsx`:
  - `createBrowserPreviewSandbox({ readPreview, configOverride })` takes an injected `PreviewResourceReader` (`readPreviewFromDefaultRuntimeWorker`), forwarding `urlEncoded: true` for `MessagePort` requests and raw paths for `readPreviewResource`, guarding 0-byte `ArrayBuffer` transfer, and removing all OPFS imports from `host-sandbox.ts`.
  - `host-bridge-browser.tsx` routes `exportProjectZip` through `exportProjectZipFromDefaultRuntimeWorker`.

## 5. Testing & Verification Strategy

1. **`@spherse/storage` tests**:
   - `exports.test.ts` (node): snapshot `.` and `./opfs` value/type surfaces and `ConflictError` identity.
   - `opfs-fs-port.browser.test.ts` (browser): full `FsPort` contract suite + path normalization, watch event accuracy, watcher re-entrancy safety, orphan cleanup, zero-copy write, `readFileSlice` (full / range / skip / missing).
   - `opfs-fs-port.worker.browser.test.ts` + `opfs-sync-worker.ts` (DedicatedWorker):
     - `createSyncAccessHandle` preferred over `createWritable` for writes & appends;
     - FIFO ordering & no-deadlock under concurrent path/tree ops;
     - Watcher callback re-entrant `readFile` / `writeFile` does not deadlock;
     - 30-round mixed streaming `appendFile` + concurrent `readFile` / `readdir` / `stat` / `readFileSlice` stress test (monotonic lines, zero lock errors);
     - Transient `NoModificationAllowedError` / `NotReadableError` backoff retry succeeds;
     - Invalidated root handle (`InvalidStateError`) auto-recovers on subsequent op;
     - Mid-append error rollback + `expectedSize` CAS + Safari fallback without `createWritable`.
2. **`@spherse/core` tests**:
   - Update `exports.test.ts` (remove `OpfsFsPort` & `PlatformStorageComponent`, add `createStoragePlugin` and `StoragePlugin` type, assert `ConflictError === storage.ConflictError`).
   - Add `createStoragePlugin` unit test in `platform-storage.test.ts` + `openProject` plugin integration test.
   - Update `data-store-write.test.ts` to verify direct write when `atomicRename === false` and `.tmp + rename` when `atomicRename === true`.
   - Update `host/browser-storage.ts`, `store/memory-store-port.contract.browser.test.ts`, `store/session-store-port.contract.browser.test.ts`, and `store/skill-zip.browser.test.ts` to import `OpfsFsPort` from `@spherse/storage/opfs`; move OPFS-specific tests into `packages/storage/src/__tests__/` (keeping `store/fs-port-contracts.ts` in `packages/core` for `NodeFsPort`).
3. **`@spherse/browser` tests**:
   - Update `project-registry.node.test.ts`, `project-registry-lifecycle.node.test.ts`, `marketplace.browser.test.ts`, `project-registry.browser.test.ts` mocks/imports to `@spherse/storage/opfs`.
   - Update `opfs-json.browser.test.ts`, `project-import-export.browser.test.ts`, `opfs-preview.node.test.ts`, `worker-rpc.browser.test.ts`, `runtime-transport.browser.test.ts` (covering `BIN_REQ`/`BIN_RES` preview & ZIP export, timeout/disposal rejection, `err.name` preservation, and confirming zero main-thread OPFS calls in `host-sandbox`).
   - Add Playwright E2E in `packages/browser/e2e/browser-runtime.spec.ts`: during active chat streaming, open the default side panel, expand folder, switch between files/HTML preview and another session, return to the streaming session, and assert streaming completes cleanly with full content and no stuck loading states.
4. **Full verification gates**:
   - `npm run verify` (`lint`, `check:deps`, `check:docs`, `check:hygiene`, `test:scripts`, `turbo run build typecheck test`, `check:i18n`)
   - `npm run check:bundle`
   - `npm run test:e2e --workspace=packages/browser`

## 6. Documentation, CI & ADR Sync
- Add ADR `docs/dev/decisions/0024-storage-package-opfs-gateway.md` and update `docs/dev/decisions/README.md`.
- Add `packages/storage/README.md`.
- Update `.github/workflows/deploy-browser-dev.yml`, `.github/workflows/deploy-web-dev.yml`, and `.github/workflows/e2e.yml` to include `packages/storage/**` / `storage`.
- Update `eslint.config.js` to enforce zero-dep & browser-safety on `packages/storage/src/**/*.ts`.
- Update `AGENTS.md`, `docs/official/project-structure.md`, `docs/official/architecture/index.md`, `docs/official/architecture/core.md`, `docs/official/architecture/desktop.md`, `docs/official/data-conventions.md`, `packages/core/README.md`, `docs/dev/backlog.md`.
