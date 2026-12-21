# Design: Prevent WebKit Module Worker Re-Evaluation & Self-Steal Suicide

- Date: 2026-12-22
- Branch: `fix/ios-webkit-worker-entry-reexec-3f8d`
- Base: `origin/dev` (`40cee44b`, post-#264)

## 1. Root Cause (Proven by Real iOS Safari Diagnostic Trace)

Diagnostic log captured on real iOS Safari (`https://spherse.mengru.work/dev/browser/`):
```
00:43:04.774 chat:out:chat.send {"id":23}
00:43:04.802 chat:in:run_status {"scope":"ea87dfbde3","active":true}
00:43:04.805 chat:in:message_end {"scope":"ea87dfbde3"}
00:43:05.438 w:boot-start
...
00:43:10.441 w:lock-stolen
00:43:10.442 w:shutdown
00:43:10.446 w:lock-acquired {"stolen":true}
00:43:10.502 worker:error-signal {"detail":"worker runtime lock stolen","settled":true}
00:43:10.502 worker:reset {"notifyClosed":true}
```

Root-cause chain:
1. **Vite / Rollup worker entry back-imports**: In `packages/browser/vite.config.ts`, `worker.format: "es"` had no chunk split separating the Worker entry (`src/worker/index.ts`) from statically imported shared code (`@earendil-works/pi-ai` helpers, `@spherse/core`, etc.). Rollup merged shared symbols into the entry chunk `assets/worker-[hash].js`, so 15 lazy-loaded LLM provider chunks (`openai-completions-*.js`, `anthropic-messages-*.js`, `google-generative-ai-*.js`, `provider-retry-*.js`, etc.) emitted `import { ... } from "./worker-[hash].js"`.
2. **WebKit Module Worker bug**: When the first `chat.send` triggers `pi-ai`'s dynamic `import()` of an LLM provider chunk inside the `{ type: "module" }` DedicatedWorker, iOS Safari (WebKit) fails to deduplicate `./worker-[hash].js` against the top-level Worker entry script and **re-evaluates `worker-[hash].js` a second time** inside the exact same DedicatedWorker (`00:43:05.438 w:boot-start`, with zero `worker:spawn` on the main thread).
3. **5-second self-steal suicide**: The re-evaluated copy of `worker/index.ts` has fresh module-level variables (`appPromise = null`, `workerLock = null`) and runs `acquireWorkerRuntimeLock()` against Instance #1 (which holds `spherse:worker-runtime` in the same Worker).
   - Before PR #259/#264: Instance #2 quietly blocked forever (still leaking a duplicate `message` listener and duplicate `pi-ai` module state).
   - After PR #259/#264: Exactly `5_000ms` later (`00:43:10.441`, `DEFAULT_WORKER_LOCK_WAIT_MS`), Instance #2 timed out, stole `spherse:worker-runtime` via `{ steal: true }`, fired Instance #1's `onStolen` → `handleShutdown()` (aborting the active chat) → `ERROR_SIGNAL` → `self.close()`, killing the Worker mid-stream.

## 2. Two-Layer Defense-in-Depth Fix

### Layer 1: Eliminate Back-Imports to Worker Entry Chunk (`packages/browser/vite.config.ts`)
Add `worker.rollupOptions.output.manualChunks(id, { getModuleInfo })`:
- Keep `src/worker/index.ts` (`info.isEntry === true`) and dynamic entries (`info.dynamicImporters.length > 0`) unmanaged.
- Route boundary modules that are statically reachable from the Worker entry **and** also statically imported by non-entry (lazy) chunks into `"worker-shared"` (`assets/worker-shared-[hash].js`, ~46 KiB).
- Dynamically imported LLM provider chunks stay lazily split and import shared helpers from `./worker-shared-[hash].js` (side-effect free) instead of `./worker-[hash].js`.
- Because `assets/worker-shared-[hash].js` matches `^worker-[^/]+\.js$` in `scripts/check-bundle-size.mjs`, the `browser:worker-entry` budget check continues measuring the complete initial Worker payload (`worker-*.js` + `worker-shared-*.js`, with `maxGzipKiB` adjusted `265 → 275` for the two-stream gzip overhead).

### Layer 2: `globalThis` Process-Wide Bootstrap Idempotency Guard (`packages/browser/src/worker/index.ts` + `packages/browser/src/worker/bootstrap.ts`)
- Extract `startBrowserWorker(options?)` into `packages/browser/src/worker/bootstrap.ts` (making it cleanly unit-testable) and guard execution with a well-known symbol on `globalThis` (`Symbol.for("spherse.browser.worker.booted")`).
- Even if any browser engine or bundler ever re-evaluates `src/worker/index.ts` inside an already-booted Worker, `startBrowserWorker()` returns `false` immediately without attaching a duplicate `message` listener or calling `getApp()` / `acquireWorkerRuntimeLock()`.
- Keep `packages/browser/src/worker/index.ts` minimal: `import "./polyfills.js"; import { startBrowserWorker } from "./bootstrap.js"; startBrowserWorker();` — zero exports.

## 3. Automated Regression Tests

1. **Unit test (`packages/browser/src/__tests__/worker-bootstrap.node.test.ts`)**:
   - Calling `startBrowserWorker()` twice on the same `globalThis` returns `true` then `false`, attaches only 1 `message` listener, and invokes `acquireLock` / `createApp` only once.
   - Verifies `onStolen` awaits memoized `handleShutdown()`, posts `ERROR_SIGNAL`, and calls `close()`.
2. **Build-output invariant check (`scripts/check-bundle-size.mjs`)**:
   - `assertNoWorkerEntryBackImports(browserDist)` locates the Worker entry chunk referenced by `new Worker(new URL("...worker-*.js"...))` in `main-*.js` and throws if **any** other chunk in `packages/browser/dist/assets/` references it.

## 4. Verification & Doc Sync
- `npm run verify` (`lint`, `check:deps`, `check:docs`, `check:hygiene`, `test:scripts`, `turbo run build typecheck test`, `check:i18n`)
- `npm run check:bundle` (confirm `browser:worker-entry` stays well within budget)
- `npm run test:e2e --workspace=packages/browser` (11/11)
- Sync `docs/official/architecture/desktop.md` noting the `worker-shared` chunk isolation + `globalThis` bootstrap idempotency guard against WebKit Module Worker re-evaluation.
