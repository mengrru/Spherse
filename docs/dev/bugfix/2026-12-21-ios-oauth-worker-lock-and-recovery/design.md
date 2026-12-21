# Design: Fix iOS Safari OAuth Worker Lock Deadlock and Startup Recovery

- Date: 2026-12-21
- Branch: `fix/ios-oauth-login-hang-9c4b`
- Base: `origin/dev` (`49f71d5c`, post-#263 `@spherse/storage` & single OPFS gateway)
- Scope: Option A (strictly focused on Worker Web Lock self-healing, OAuth pre-navigation graceful Worker stop, and startup failure recovery UI; excludes `services/cloud` OAuth timeout taxonomy, `AccountPanel` slow-connect cancel UX, and cold-start Onboarding flash pre-navigation)

---

## 1. Problem & Root Cause Analysis

On iOS Safari (`https://spherse.app/`), signing in via GitHub OAuth causes the returning tab to:
1. Hang on 「加载中」 for ~30 seconds;
2. Simultaneously toast **「操作失败，请重试」** and **「登录成功」**;
3. Redirect to a broken `OnboardingPage` displaying **only 「创建空项目」**;
4. Fail identically on manual page refresh — only closing and reopening the tab recovers.

End-to-end root cause chain on current `origin/dev` (`49f71d5c`):

1. **Worker Web Lock deadlock across same-tab OAuth navigation (and refresh)**:
   - `cloud-auth.ts:signInWithOAuth` navigates away immediately via `window.location.assign(loginUrl)` without gracefully stopping the DedicatedWorker.
   - On `pagehide(persisted=false)`, `instance-lock.ts` synchronously releases main-thread `spherse:browser-instance` and calls `suspendDefaultRuntimeWorker()` → `worker.terminate()` without sending `SHUTDOWN_SIGNAL` / calling `workerLock.release()`. On iOS Safari / WebKit, hard-terminating a DedicatedWorker holding a Web Lock leaks `spherse:worker-runtime` in the tab's WebContent process across same-tab navigations and reloads.
   - On `pagehide(persisted=true)` (Safari BFCache), both `instance-lock.ts` and `runtime-transport.ts` return early, leaving a frozen historical document holding locks across forward OAuth return navigation.
   - On OAuth callback return (and every subsequent reload in that tab), the main thread acquires `spherse:browser-instance` and spawns a new Worker, which blocks forever in `acquireWorkerRuntimeLock()` (`packages/browser/src/worker/worker-lock.ts` has no wait timeout and no `steal: true` fallback) until `BOOT_TIMEOUT_MS = 30_000` kills the Worker.
2. **Simultaneous dual toasts at 30s**:
   - Both `restoreProjects()` and `bridge.auth.getAuthState() → onSyncAuthToRuntime(true)` queue behind the stuck Worker boot. When `BOOT_TIMEOUT_MS` rejects both at 30s:
     - `App.tsx` catches `restoreProjects()` rejection and toasts `onboarding.error.unexpected` ("操作失败，请重试") while navigating to `/`.
     - `cloud-auth.ts` swallows the `onSyncAuthToRuntime` failure in `ensureRuntimeSynced()` and emits `{ status: "signed-in" }`, causing `AuthNoticeBridge` to toast `settings.account.signInSuccess` ("登录成功") in the same tick.
3. **Crippled single-card Onboarding fallback**:
   - `app-store.ts:restoreProjects` sets `initializing: false` in `catch` without storing `connection.baseUrl`, leaving `baseUrl === ""`, `useGlobalApiClient() === null`, and `runtimeCapabilities === null`.
   - On `OnboardingPage`, the 3 capability-gated cards (`browser-quick-start`, `project-marketplace`, `project-zip-import`) stay hidden (Fail-Closed), leaving only the unguarded `isCreateNameMode` ("创建空项目") card.

---

## 2. Strict Non-Goals & Stability Red Lines

To ensure **zero regression** on active chat streaming or in-app navigation on iOS Safari:
- **No** `4s stallTimer`, `CLOSED_SIGNAL`, pong withholding, or active-chat watchdog in `RuntimeWorker`.
- **No** changes to `@spherse/storage`, `OpfsDriver`, `OpfsFsPort`, or the Worker binary channel semantics (beyond rejecting in-flight `pendingBinaryRequests` inside `gracefulStop()`).
- **No** changes to `services/cloud/**`, `AccountPanel.tsx`, `AuthNoticeBridge.tsx`, or `cloud-auth.ts` timeout error codes.
- `worker-lock.ts` only runs once during Worker cold boot (`getApp()`); `pagehide` never fires on SPA hash navigation, opening side panel, or modern iOS app-switching.

---

## 3. Detailed Design

### 3.1 Two-Phase Self-Healing Worker Lock (`packages/browser/src/worker/worker-lock.ts` & `index.ts`)
- Export `DEFAULT_WORKER_LOCK_WAIT_MS = 5_000` (longer than `DEFAULT_SHUTDOWN_TIMEOUT_MS = 3_000` so legitimate multi-tab takeover finishes graceful disposal without stealing).
- Extend `WorkerRuntimeLock` with `readonly stolen: boolean` and `AcquireWorkerRuntimeLockOptions` with:
  - `readonly waitTimeoutMs?: number` (default `5_000`; `<= 0` or non-finite disables timeout wait).
  - `readonly onStolen?: () => void`.
- **Phase 1 (Normal exclusive wait)**: request `navigator.locks.request(lockName, { mode: "exclusive", signal: effectiveSignal })` bounded by `waitTimeoutMs` (plus forwarding caller `signal` abort).
  - In the grant callback, check `settled || callerSignal?.aborted` (not `effectiveSignal.aborted`) so a grant racing with `waitTimer` firing in the same turn is validly accepted (`stolen: false`).
  - Once granted, if a later `steal: true` breaks this lock, Web Locks rejects the lock promise with `AbortError` → `release()` and invoke `onStolen?.()`.
- **Phase 2 (Steal recovery)**: only when Phase 1 aborts specifically because `waitTimedOut === true` (and caller `signal` is not aborted), call `navigator.locks.request(lockName, { mode: "exclusive", steal: true })` (Web Locks forbids combining `signal` with `steal: true`, so attach an `abort` listener on caller `signal` to reject immediately on abort and release any delayed grant, handle `isUnsupportedLockError`, and attach the same post-grant `AbortError` → `release()` + `onStolen?.()` handler). Return `{ stolen: true, release }`.
- In `packages/browser/src/worker/index.ts`:
  - Memoize `shutdownPromise: Promise<void> | null` in `handleShutdown()` so re-entrant calls await any in-flight `app.dispose()` / OPFS flush instead of returning early.
  - Pass `onStolen` to `acquireWorkerRuntimeLock`: log a warning, run `handleShutdown()`, and call `self.close()` in `finally` so a displaced Worker exits cleanly after flushing instead of competing on OPFS.
  - Log a warning when `lock.stolen === true`.

### 3.2 Graceful Pre-OAuth Worker Stop & Unconditional `pagehide` Release (`packages/browser/src/client/` & `auth/`)
- **`packages/browser/src/client/runtime-transport.ts`**:
  - Tighten `BOOT_TIMEOUT_MS` from `30_000` to `15_000` (well above `5_000` lock wait + normal OPFS boot, while halving worst-case failure wait).
  - Add `DEFAULT_GRACEFUL_STOP_TIMEOUT_MS = 1_000` and `RuntimeWorker.gracefulStop(timeoutMs = 1_000): Promise<void>` + exported helper `gracefulStopDefaultRuntimeWorker(timeoutMs?)`:
    - If `this.shutDown`, await `this.shutdownPromise ?? Promise.resolve()`.
    - If `!this.endpoint`, await all active `pendingStops` (no-op without emitting `closedListeners` or mutating `everOpenedOrClosed` when idle).
    - Otherwise synchronously clear `bootTimer`, `probe`, `endpoint`, `readyPromise`, `endpointReady`, `reconnectPromise = null`, reject any pending boot & `pendingBinaryRequests` (`new Error("spherse runtime worker stopped")`), set `closeInfo = { reason: "closed" }`, and notify `closedListeners` (keeping `pagehide` registered).
    - Does **not** set `this.suspended = true`, so if the user stops/cancels OAuth navigation or returns, subsequent calls or `resume` seamlessly spawn a new Worker.
    - Track active graceful stops in `pendingStops: Set<{ promise: Promise<void>; forceFinish: () => void }>` (so spawning a new Worker and stopping again never overwrites an earlier stop); post `SHUTDOWN_SIGNAL` (calling `finish()` immediately on throw) and wait up to `timeoutMs` for `SHUTDOWN_ACK_SIGNAL` before `target.dispose()`.
    - `suspend()` and `dispose()` synchronously invoke `forceFinish()` on all active `pendingStops` (clearing timers, detaching listeners, removing from set, calling `target.dispose()`, and resolving).
    - `shutdown()` awaits all active `pendingStops` (plus `stopTarget` if `this.endpoint` is non-null) via `Promise.all` **before** calling `this.dispose()`, avoiding premature hard-kill of a gracefully stopping Worker and avoiding double-emitting `notifyClosedListeners()`.
  - `handlePagehide`: remove `if (event.persisted) return;` so entering Safari BFCache also suspends the Worker instead of freezing it with live handles/locks.
- **`packages/browser/src/client/instance-lock.ts`**:
  - `onPagehide`: remove `if (event.persisted) return;` so entering Safari BFCache releases `spherse:browser-instance` (and invokes `onBeforePagehideRelease`) rather than stranding a returning OAuth document on `SingleInstanceGate`. On BFCache `pageshow(persisted=true)`, `setupBrowserResumeProbe` → `createBrowserResumeHandler` already re-acquires the lock and probes/restarts the Worker.
- **`packages/browser/src/auth/cloud-auth.ts` & `packages/browser/src/host-bridge-browser.tsx`**:
  - Add optional `onBeforeOAuthNavigate?: () => Promise<void>` to `BrowserAuthOptions`.
  - In `signInWithOAuth(provider)`: track `oauthNavGen` (invalidated on re-invocation or `dispose()`). When `onBeforeOAuthNavigate` is absent, call `navigate(loginUrl)` synchronously; when provided, run an async IIFE with `try { await onBeforeOAuthNavigate(); } catch {}` (catching both sync throws and async rejections) before calling `navigate(loginUrl)` if still active (`!disposed && navGen === oauthNavGen`).
  - `host-bridge-browser.tsx`: pass `onBeforeOAuthNavigate: () => gracefulStopDefaultRuntimeWorker()` and switch `startup.restoreFailureNotice` from `"unexpected"` to `"runtime-recovery"`.

### 3.3 Startup Recovery View & Onboarding Capability Gate (`packages/app` & `packages/i18n`)
- **`packages/app/src/lib/host-bridge.ts`**:
  - Extend `StartupPolicy.restoreFailureNotice` union to `"connect-failed" | "unexpected" | "runtime-recovery"`.
- **`packages/app/src/stores/app-store.ts`**:
  - Add `StartupRestoreError { readonly kind: "timeout" | "failed"; readonly message: string }` and `restoreError: StartupRestoreError | null` state (initially `null`).
  - Extend `RestoreProjectsOptions` with:
    - `recordRestoreError?: boolean` (default `false`, preserving Web `MobileConnectPage` candidate-connection contract where failed probe must NOT overwrite active connection or set `restoreError`).
    - `onBeforeRestore?: (connection: ConnectionConfig) => Promise<void>` (lets retry call `rpcClient.reconnect()` inside the same `try/catch` so a failed reconnect does not trigger a second boot wait).
  - In `restoreProjects` catch block: when `recordRestoreError === true`, classify `TimeoutError` / `/timeout|timed out/i` as `"timeout"` else `"failed"`, record `restoreError`, and keep `resolvedConnection` only if `get().connection.baseUrl === ""` (so `ConnectionCapabilitiesBridge` and `retryRestore` have the connection context once recovered).
  - Clear `restoreError: null` on successful `restoreProjects` and `refreshProjects`.
- **`packages/app/src/hooks/use-startup-restore.ts`**:
  - Extract startup restore + `useReconnectedSync` orchestration from `App.tsx`.
  - Guard `useReconnectedSync` and `retryRestore` with `inFlightRef` (using monotonic `restoreGenRef` so StrictMode double-mount never leaves stale runs resetting `inFlightRef`/`retrying`); if `restoreError !== null` when reconnected, run `runRestore({ initialGate: false, reconnectFirst: false, isRetry: false })` and track `retrying = true` whenever recovering from a non-null `restoreError`.
  - On `restoreFailureNotice === "runtime-recovery"`, do not toast `"onboarding.error.unexpected"` and do not redirect to `/`; call `useBusStore.getState().init(bridge)` on initial boot, or after a non-initial retry succeeds only when `useBusStore.getState().status === "idle"` (preventing a redundant `reconnect()` reset on an already-bound bus).
  - Expose `{ retrying, retryRestore }` where `retryRestore` calls `runRestore({ initialGate: false, reconnectFirst: true, isRetry: true })` (keeping `<StartupRecoveryView />` mounted with spinner instead of flashing full-screen loading).
- **`packages/app/src/components/StartupRecoveryView.tsx` & `packages/app/src/App.tsx`**:
  - Render `<StartupRecoveryView errorKind={restoreError.kind} retrying={retrying} onRetry={retryRestore} onReload={() => window.location.reload()} />` inside `<I18nProvider>` + `<TooltipProvider>` + `<div data-app-root ...>` + `<Toaster />` when `restoreError !== null`.
  - Keep `<AuthNoticeBridge />` and `<ConnectionCapabilitiesBridge />` mounted only in the normal (non-recovery) branch, and inside `ConnectionCapabilitiesBridge.tsx` also guard both the main effect and the `resumedAt` effect on `hasRestoreError` so capabilities pause cleanly while in error and re-fetch on recovery even with zero projects.
- **`packages/app/src/features/onboarding/OnboardingPage.tsx`**:
  - Read `runtimeCapabilities = useRuntimeCapabilities()`. When `isCreateNameMode && runtimeCapabilities === null`, render a clean waiting state (`onboarding.connectingRuntime`) instead of exposing the unguarded single `"创建空项目"` card.
- **`packages/i18n/src/locales/{zh-CN,zh-TW,en}.ts`**:
  - Add 8 keys (`app.startup.timeoutTitle`, `app.startup.timeoutDesc`, `app.startup.failedTitle`, `app.startup.failedDesc`, `app.startup.retry`, `app.startup.retrying`, `app.startup.reload`, `onboarding.connectingRuntime`) across all three locales.

---

## 4. Test & Verification Plan

1. **Browser unit tests (`packages/browser`)**:
   - Update `packages/browser/src/__tests__/worker-lock.browser.test.ts`: Phase 1 normal wait & handoff, Phase 1 timeout → Phase 2 `steal: true` recovery + `onStolen` callback on prior holder (and Phase 2 holder being stolen), `waitTimeoutMs <= 0`, caller `signal` abort during Phase 1 and Phase 2, unsupported `navigator.locks` fallback.
   - Update `packages/browser/src/__tests__/instance-lock.browser.test.ts`: verify both `persisted: false` and `persisted: true` `pagehide` release the lock and invoke `onBeforePagehideRelease`.
   - Update `packages/browser/src/__tests__/runtime-transport.browser.test.ts`: update `persisted: true` `pagehide` expectation and boot-timeout expectation (`15_000ms`); add tests for `gracefulStop` (ack, timeout, rejecting in-flight binary requests, concurrent `gracefulStop` + `shutdown`, non-suspended respawn on next call).
   - Update `packages/browser/src/__tests__/cloud-auth.node.test.ts`: verify `onBeforeOAuthNavigate` awaits before `navigate`, navigates even if `onBeforeOAuthNavigate` rejects, and respects `dispose()` / re-entry generation.
2. **App & Web unit tests (`packages/app`, `packages/web`)**:
   - New `packages/app/src/App.test.tsx`: startup failure renders `StartupRecoveryView` (timeout vs failed), retry calls `reconnect` + recovers without double boot and then mounts `AuthNoticeBridge`, `useReconnectedSync` auto-recovers from `restoreError` and is suppressed while `inFlight`.
   - Update `packages/app/src/stores/app-store.test.ts`: `recordRestoreError` behavior (true vs false default), `onBeforeRestore` error classification, preserving `connection` only when empty.
   - Update `packages/app/src/features/onboarding/OnboardingPage.test.tsx`: `waitingForRuntime` state when `isCreateNameMode && runtimeCapabilities === null`.
   - Update `packages/app/src/queries/capabilities.test.tsx` (or bridge test): `ConnectionCapabilitiesBridge` pauses on `restoreError` and fetches on recovery even with zero projects.
   - Verify `packages/web/src/__tests__/MobileConnectPage.test.tsx` remains untouched/green.
3. **Full verification**:
   - `npm run verify` (`lint`, `check:deps`, `check:docs`, `check:hygiene`, `test:scripts`, `turbo run build typecheck test`, `check:i18n`)
   - `npm run check:bundle`
   - `npm run test:e2e --workspace=packages/browser`
4. **Doc sync**:
   - Update `docs/official/architecture/desktop.md` and `docs/official/architecture/frontend.md` to reflect two-phase `worker-lock` recovery, `gracefulStop`, `pagehide` release, `StartupRecoveryView`, and `OnboardingPage` capability gating.
