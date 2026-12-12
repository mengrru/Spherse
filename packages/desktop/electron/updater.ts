import { app, powerMonitor } from "electron";
import type { BrowserWindow } from "electron";
import electronUpdater from "electron-updater";
const { autoUpdater, CancellationToken } = electronUpdater;
type CancellationTokenType = electronUpdater.CancellationToken;
import type { UpdateState, UpdateEvent } from "./types.js";
import { getMainWindow } from "./window.js";

// 更新检测源：CI publish-oss job 每次发版自动维护的 OSS 清单（国内可达，
// 与 landing page 下载按钮同源）。替代此前 GitHub API / electron-updater
// GitHub feed（后者 latest.yml 自 ba8c049 起不再上传，检测必然 404）。
const OSS_BUCKET_BASE_URL =
  "https://mengru-open-source.oss-cn-beijing.aliyuncs.com/spherse";
const OSS_UPDATE_MANIFEST_URL = `${OSS_BUCKET_BASE_URL}/latest.json`;
const OSS_MANIFEST_TIMEOUT_MS = 10_000;
const OSS_BUCKET_PARSED = new URL(OSS_BUCKET_BASE_URL);
const OSS_BUCKET_PATH_PREFIX = OSS_BUCKET_PARSED.pathname.endsWith("/")
  ? OSS_BUCKET_PARSED.pathname
  : `${OSS_BUCKET_PARSED.pathname}/`;

function combineSignals(primary: AbortSignal, external?: AbortSignal): AbortSignal {
  return external ? AbortSignal.any([primary, external]) : primary;
}

function assertTrustedOssUrl(rawUrl: unknown): URL {
  if (typeof rawUrl !== "string") {
    throw new Error("Invalid update download URL");
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid update download URL: ${rawUrl}`);
  }
  if (url.protocol !== "https:") {
    throw new Error(`Untrusted update URL protocol: ${url.protocol}`);
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("Untrusted update URL credentials");
  }
  if (url.origin !== OSS_BUCKET_PARSED.origin) {
    throw new Error(`Untrusted update URL origin: ${url.origin}`);
  }
  if (
    !url.pathname.startsWith(OSS_BUCKET_PATH_PREFIX) ||
    url.pathname.length <= OSS_BUCKET_PATH_PREFIX.length ||
    url.pathname.endsWith("/")
  ) {
    throw new Error(`Untrusted update URL path: ${url.pathname}`);
  }
  const authorityStart = rawUrl.indexOf("://");
  const pathStart = authorityStart >= 0 ? rawUrl.indexOf("/", authorityStart + 3) : -1;
  const rawPath = pathStart >= 0 ? rawUrl.slice(pathStart).split(/[?#]/, 1)[0] : "";
  const pathsToCheck = [url.pathname, rawPath];
  for (const candidatePath of pathsToCheck) {
    if (!candidatePath.startsWith("/")) {
      throw new Error(`Untrusted update URL path: ${url.pathname}`);
    }
    for (const segment of candidatePath.slice(1).split("/")) {
      let decoded: string;
      try {
        decoded = decodeURIComponent(segment);
      } catch {
        throw new Error(`Untrusted update URL path encoding: ${url.pathname}`);
      }
      if (
        decoded === "" ||
        decoded === "." ||
        decoded === ".." ||
        decoded.includes("/") ||
        decoded.includes("\\")
      ) {
        throw new Error(`Untrusted update URL path segment: ${url.pathname}`);
      }
    }
  }
  return url;
}

async function fetchReleaseNotes(version: string, signal?: AbortSignal): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3_000);
  try {
    const response = await fetch(`${OSS_BUCKET_BASE_URL}/changelog.json`, {
      signal: combineSignals(controller.signal, signal),
    });
    if (!response.ok) return "";
    const data: unknown = await response.json();
    if (!data || typeof data !== "object" || !("releases" in data) || !Array.isArray(data.releases)) return "";
    const target = version.trim().replace(/^v/, "");
    const release: unknown = data.releases.find((entry: unknown) =>
      entry !== null && typeof entry === "object" && "version" in entry &&
      typeof entry.version === "string" && entry.version.trim().replace(/^v/, "") === target,
    );
    if (!release || typeof release !== "object" || !("notes" in release) || !Array.isArray(release.notes)) return "";
    const notes: string[] = [];
    for (const note of release.notes as unknown[]) {
      if (!note || typeof note !== "object" || !("text" in note) || typeof note.text !== "string") return "";
      const text = note.text.replace(/\s+/g, " ").trim();
      if (text) notes.push(`- ${text.replace(/[!-/:-@[-`{-~]/g, "\\$&")}`);
    }
    return notes.join("\n");
  } catch {
    return "";
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * OSS latest.json 清单结构（与 landing `resolveDownloadUrl` / CI `publish-oss`
 * 生成端对齐；`win.setup` 为旧版清单键名，保留兼容回退；`linux.x64` 与 `win.arm64`
 * 为可选键——旧版本 release 缺失时 CI 省略，读取端回退）。
 */
export interface OssUpdateManifest {
  version: string;
  mac?: { arm64?: string; intel?: string };
  win?: { x64?: string; arm64?: string; setup?: string };
  linux?: { x64?: string };
}

export function resolveDownloadUrlFromManifest(
  manifest: OssUpdateManifest,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | undefined {
  if (platform === "darwin") {
    // x64 Mac 跑的是 intel 包（反之亦然，缺键时互为回退）；全缺 → undefined
    return arch === "arm64"
      ? (manifest.mac?.arm64 ?? manifest.mac?.intel)
      : (manifest.mac?.intel ?? manifest.mac?.arm64);
  }
  if (platform === "win32") {
    // x64 包在 ARM64 Windows 可模拟运行（与 landing 语义一致）
    if (arch === "arm64") {
      return manifest.win?.arm64 ?? manifest.win?.x64 ?? manifest.win?.setup;
    }
    return manifest.win?.x64 ?? manifest.win?.setup;
  }
  if (platform === "linux") {
    return manifest.linux?.x64;
  }
  return undefined;
}

autoUpdater.autoDownload = false;
autoUpdater.autoInstallOnAppQuit = false;

export interface Updater {
  checkForUpdates(opts: { silent: boolean }): Promise<void>;
  downloadUpdate(): Promise<void>;
  installUpdate(): Promise<void>;
  cancelUpdate(): Promise<void>;
  getState(): UpdateState;
  dispose(): void;
}

export function compareVersions(a: string, b: string): number {
  const pa = a
    .replace(/^v/, "")
    .split(".")
    .map((n) => Number.parseInt(n, 10));
  const pb = b
    .replace(/^v/, "")
    .split(".")
    .map((n) => Number.parseInt(n, 10));
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (Number.isNaN(x) || Number.isNaN(y)) return 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

function inAppUpdateSupported(): boolean {
  return process.platform === "win32" && app.isPackaged;
}

/**
 * 从 manifest 下载 URL 派生 electron-updater generic feed 基址：
 * CI 将 latest.yml / latest-arm64.yml 与安装包上传到同一 `releases/{ver}/` 目录，
 * yml 内相对文件名以该基址解析。导出仅供测试。
 */
export function deriveFeedBaseUrl(downloadUrl: string): string {
  const url = assertTrustedOssUrl(downloadUrl);
  const lastSlash = url.pathname.lastIndexOf("/");
  url.pathname = lastSlash >= 0 ? url.pathname.slice(0, lastSlash + 1) : "/";
  if (!url.pathname.startsWith(OSS_BUCKET_PATH_PREFIX)) {
    throw new Error(`Untrusted update feed path: ${url.pathname}`);
  }
  url.search = "";
  url.hash = "";
  return url.toString();
}

interface OssManifestUpdate {
  version: string;
  downloadUrl: string;
}

async function fetchOssManifestJson(signal?: AbortSignal): Promise<Partial<OssUpdateManifest>> {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new Error("OSS manifest request timed out")),
    OSS_MANIFEST_TIMEOUT_MS,
  );
  try {
    const res = await fetch(OSS_UPDATE_MANIFEST_URL, {
      signal: combineSignals(controller.signal, signal),
    });
    if (!res.ok) {
      throw new Error(`OSS manifest responded ${res.status}`);
    }
    const data: unknown = await res.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("Invalid OSS manifest payload");
    }
    return data as Partial<OssUpdateManifest>;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchOssManifestUpdate(signal?: AbortSignal): Promise<OssManifestUpdate | null> {
  const data = await fetchOssManifestJson(signal);
  const version = typeof data.version === "string" ? data.version : "";
  if (!version || compareVersions(version, app.getVersion()) <= 0) return null;
  const rawDownloadUrl = resolveDownloadUrlFromManifest(data as OssUpdateManifest);
  if (rawDownloadUrl === undefined) return null;
  const downloadUrl = assertTrustedOssUrl(rawDownloadUrl).toString();
  return { version, downloadUrl };
}

export function createUpdater(getWindow: () => BrowserWindow | null): Updater {
  let currentState: UpdateState = { status: "idle" };
  let activeCancellationToken: CancellationTokenType | null = null;
  let activeDownloadAbortController: AbortController | null = null;
  let activeDownloadPromise: Promise<void> | null = null;
  let manualCheckId = 0;
  let downloadGeneration = 0;
  let activeDownloadCancelled = false;
  let suppressAutoUpdaterEvents = false;
  let disposed = false;
  const disposeController = new AbortController();

  function sendEvent(event: UpdateEvent): void {
    if (disposed) return;
    getWindow()?.webContents.send(event.type, event);
  }

  function reportDownloadError(err: unknown): void {
    if (disposed) return;
    const errorMessage =
      err instanceof Error ? err.message : String(err ?? "");
    currentState = { status: "error", errorMessage, errorPhase: "download" };
    sendEvent({ type: "update-error", message: errorMessage, phase: "download" });
  }

  const onDownloadProgress = (progress: { percent: number }): void => {
    if (disposed || suppressAutoUpdaterEvents) return;
    const percent = Math.round(progress.percent);
    currentState = { ...currentState, status: "downloading", percent };
    sendEvent({ type: "download-progress", percent });
  };

  const onUpdateDownloaded = (): void => {
    if (disposed || suppressAutoUpdaterEvents) return;
    activeCancellationToken = null;
    currentState = {
      status: "downloaded",
      version: currentState.version,
      releaseNotes: currentState.releaseNotes,
      downloadUrl: currentState.downloadUrl,
      inAppUpdate: currentState.inAppUpdate,
    };
    sendEvent({ type: "update-downloaded" });
  };

  const onError = (err: unknown): void => {
    if (disposed || suppressAutoUpdaterEvents) return;
    activeCancellationToken = null;
    const errorMessage =
      err instanceof Error ? err.message : String(err ?? "");
    currentState = { status: "error", errorMessage, errorPhase: "download" };
    sendEvent({ type: "update-error", message: errorMessage, phase: "download" });
  };

  autoUpdater.on("download-progress", onDownloadProgress);
  autoUpdater.on("update-downloaded", onUpdateDownloaded);
  autoUpdater.on("error", onError);

  async function checkForUpdatesViaOss(silent: boolean): Promise<void> {
    if (disposed) return;
    const checkId = silent ? manualCheckId : ++manualCheckId;
    if (!silent) currentState = { status: "checking" };
    try {
      const data = await fetchOssManifestJson(disposeController.signal);
      if (disposed) return;
      const version = typeof data.version === "string" ? data.version : "";
      const current = app.getVersion();
      if (compareVersions(version, current) > 0) {
        if (silent && (currentState.status === "downloading" || currentState.status === "downloaded")) {
          return;
        }
        const rawDownloadUrl = resolveDownloadUrlFromManifest(
          data as OssUpdateManifest,
        );
        const downloadUrl =
          rawDownloadUrl !== undefined
            ? assertTrustedOssUrl(rawDownloadUrl).toString()
            : undefined;
        const releaseNotes = !silent ? await fetchReleaseNotes(version, disposeController.signal) : "";
        if (disposed) return;
        if (!silent && checkId !== manualCheckId) return;
        const inAppUpdate = inAppUpdateSupported();
        if (!silent) {
          currentState = {
            status: "available",
            version,
            releaseNotes,
            downloadUrl,
            inAppUpdate,
          };
        }
        sendEvent({
          type: "update-available",
          version,
          releaseNotes,
          downloadUrl,
          silent,
          inAppUpdate,
        });
      } else {
        if (silent || checkId !== manualCheckId) return;
        currentState = { status: "upToDate" };
        sendEvent({ type: "update-not-available" });
      }
    } catch (err: unknown) {
      if (disposed || silent || checkId !== manualCheckId) return;
      const errorMessage =
        err instanceof Error ? err.message : String(err ?? "");
      currentState = { status: "error", errorMessage, errorPhase: "check" };
      sendEvent({ type: "update-error", message: errorMessage, phase: "check" });
    }
  }

  return {
    async checkForUpdates(opts: { silent: boolean }): Promise<void> {
      if (disposed) return;
      if (!app.isPackaged) {
        if (opts.silent) return;
        currentState = { status: "upToDate" };
        sendEvent({ type: "update-not-available" });
        return;
      }
      await checkForUpdatesViaOss(opts.silent);
    },

    downloadUpdate(): Promise<void> {
      if (disposed || !inAppUpdateSupported()) return Promise.resolve();
      if (currentState.status === "downloaded") return Promise.resolve();
      if (
        !activeDownloadCancelled &&
        (activeDownloadPromise !== null || currentState.status === "downloading")
      ) {
        return Promise.resolve();
      }
      const previous = activeDownloadPromise;
      activeDownloadCancelled = false;
      const generation = ++downloadGeneration;
      const downloadAbort = new AbortController();

      let task: Promise<void> | null = null;
      task = (async () => {
        let token: CancellationTokenType | null = null;
        try {
          if (previous) {
            await previous.catch(() => {});
            if (disposed || generation !== downloadGeneration) return;
          }
          activeDownloadAbortController = downloadAbort;
          let manifest: OssManifestUpdate | null;
          try {
            manifest = await fetchOssManifestUpdate(
              combineSignals(downloadAbort.signal, disposeController.signal),
            );
          } catch (err: unknown) {
            if (disposed || generation !== downloadGeneration) return;
            reportDownloadError(err);
            return;
          } finally {
            if (activeDownloadAbortController === downloadAbort) {
              activeDownloadAbortController = null;
            }
          }
          if (disposed || generation !== downloadGeneration) return;
          if (!manifest) {
            reportDownloadError(new Error("no newer update available in OSS manifest"));
            return;
          }

          let feedUrl: string;
          try {
            feedUrl = deriveFeedBaseUrl(manifest.downloadUrl);
          } catch (err: unknown) {
            reportDownloadError(err);
            return;
          }

          if (disposed || generation !== downloadGeneration) return;
          suppressAutoUpdaterEvents = false;

          try {
            if (process.arch === "arm64") {
              autoUpdater.channel = "latest-arm64";
              autoUpdater.allowDowngrade = false;
            }
            autoUpdater.setFeedURL({ provider: "generic", url: feedUrl });

            const result = await autoUpdater.checkForUpdates();
            if (disposed || generation !== downloadGeneration) return;
            const feedVersion = result?.updateInfo?.version?.trim().replace(/^v/, "") ?? "";
            const manifestVersion = manifest.version.trim().replace(/^v/, "");
            if (!result?.isUpdateAvailable) {
              reportDownloadError(new Error(
                `update feed has no newer version (expected ${manifestVersion})`,
              ));
              return;
            }
            if (feedVersion !== manifestVersion) {
              reportDownloadError(new Error(
                `update feed version ${feedVersion} does not match manifest version ${manifestVersion}`,
              ));
              return;
            }

            currentState = {
              status: "downloading",
              version: manifest.version,
              releaseNotes: currentState.releaseNotes,
              downloadUrl: manifest.downloadUrl,
              inAppUpdate: true,
            };
            token = new CancellationToken();
            activeCancellationToken = token;
            await autoUpdater.downloadUpdate(token);
          } catch {
            return;
          }
        } finally {
          if (token && activeCancellationToken === token && currentState.status !== "downloading") {
            activeCancellationToken = null;
          }
          if (activeDownloadAbortController === downloadAbort) {
            activeDownloadAbortController = null;
          }
          if (activeDownloadPromise === task) {
            activeDownloadPromise = null;
          }
        }
      })();
      activeDownloadPromise = task;
      return task;
    },

    installUpdate(): Promise<void> {
      if (disposed || !inAppUpdateSupported() || currentState.status !== "downloaded") {
        return Promise.resolve();
      }
      autoUpdater.quitAndInstall(true, true);
      return Promise.resolve();
    },

    async cancelUpdate(): Promise<void> {
      if (disposed || !inAppUpdateSupported()) return;
      if (currentState.status !== "downloading" && activeDownloadPromise === null) return;
      activeDownloadCancelled = true;
      suppressAutoUpdaterEvents = true;
      downloadGeneration += 1;
      activeDownloadAbortController?.abort();
      activeDownloadAbortController = null;
      activeCancellationToken?.cancel();
      activeCancellationToken = null;
      if (currentState.status === "downloading") {
        currentState = {
          status: "available",
          version: currentState.version,
          releaseNotes: currentState.releaseNotes,
          downloadUrl: currentState.downloadUrl,
          inAppUpdate: currentState.inAppUpdate,
        };
        sendEvent({
          type: "update-cancelled",
          version: currentState.version,
          releaseNotes: currentState.releaseNotes,
          downloadUrl: currentState.downloadUrl,
          inAppUpdate: currentState.inAppUpdate,
        });
      } else if (activeDownloadPromise !== null && currentState.status === "available") {
        sendEvent({
          type: "update-cancelled",
          version: currentState.version,
          releaseNotes: currentState.releaseNotes,
          downloadUrl: currentState.downloadUrl,
          inAppUpdate: currentState.inAppUpdate,
        });
      }
    },

    getState(): UpdateState {
      return { ...currentState };
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      activeDownloadCancelled = true;
      suppressAutoUpdaterEvents = true;
      downloadGeneration += 1;
      disposeController.abort();
      activeDownloadAbortController?.abort();
      activeDownloadAbortController = null;
      activeCancellationToken?.cancel();
      activeCancellationToken = null;
      autoUpdater.removeListener("download-progress", onDownloadProgress);
      autoUpdater.removeListener("update-downloaded", onUpdateDownloaded);
      autoUpdater.removeListener("error", onError);
    },
  };
}

export const updater = createUpdater(() => getMainWindow());

const AUTO_CHECK_STARTUP_DELAY_MS = 5_000;
const AUTO_CHECK_TICK_MS = 60 * 60 * 1000;
const AUTO_CHECK_MIN_INTERVAL_MS = 24 * 60 * 60 * 1000;
const AUTO_CHECK_USER_ACTIVE_IDLE_SEC = 300;

export function startAutoUpdateChecks(): () => void {
  let lastCheckAt = 0;
  let stopped = false;
  const runCheck = (): void => {
    if (stopped) return;
    lastCheckAt = Date.now();
    void updater.checkForUpdates({ silent: true });
  };
  const startupTimer = setTimeout(runCheck, AUTO_CHECK_STARTUP_DELAY_MS);
  const intervalTimer = setInterval(() => {
    if (Date.now() - lastCheckAt < AUTO_CHECK_MIN_INTERVAL_MS) return;
    if (powerMonitor.getSystemIdleTime() > AUTO_CHECK_USER_ACTIVE_IDLE_SEC) {
      return;
    }
    runCheck();
  }, AUTO_CHECK_TICK_MS);
  return () => {
    stopped = true;
    clearTimeout(startupTimer);
    clearInterval(intervalTimer);
  };
}
