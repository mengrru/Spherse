import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { defineConfig, transformWithEsbuild, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const browserVersion = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;
const rawBase = process.env.SPHERSE_BROWSER_BASE ?? "/";
const normalizedBase = rawBase.endsWith("/") ? rawBase : `${rawBase}/`;
const allowedSandboxHostOrigins = process.env.VITE_SANDBOX_ALLOWED_HOST_ORIGINS ?? "";

const BRIDGE_TS_PATH = resolve(__dirname, "./src/sandbox/bridge.ts");
const SANDBOX_SW_TS_PATH = resolve(__dirname, "./src/sw/sandbox-sw.ts");
const WORKER_POLYFILLS_SUFFIX = "/packages/browser/src/worker/polyfills.ts";
const workerStaticReachCache = new WeakMap<object, Set<string>>();

function getWorkerStaticFromEntry(
  getModuleInfo: (id: string) => { isEntry?: boolean; importedIds?: readonly string[] } | null,
  getModuleIds: () => IterableIterator<string>,
): Set<string> {
  const cached = workerStaticReachCache.get(getModuleInfo);
  if (cached) return cached;
  const reachable = new Set<string>();
  const queue: string[] = [];
  for (const moduleId of getModuleIds()) {
    const mod = getModuleInfo(moduleId);
    if (mod?.isEntry) {
      reachable.add(moduleId);
      queue.push(moduleId);
    }
  }
  while (queue.length > 0) {
    const current = queue.shift()!;
    const mod = getModuleInfo(current);
    for (const dep of mod?.importedIds ?? []) {
      if (!reachable.has(dep)) {
        reachable.add(dep);
        queue.push(dep);
      }
    }
  }
  workerStaticReachCache.set(getModuleInfo, reachable);
  return reachable;
}

async function compileBridgeHtml(): Promise<string> {
  const source = readFileSync(BRIDGE_TS_PATH, "utf8");
  const transformed = await transformWithEsbuild(source, BRIDGE_TS_PATH, {
    loader: "ts",
    target: "es2022",
    format: "iife",
    minify: true,
    define: {
      __SPHERSE_SANDBOX_ALLOWED_HOST_ORIGINS__: JSON.stringify(allowedSandboxHostOrigins),
    },
  });
  const escaped = transformed.code.replace(/<\/script>/gi, "<\\/script>");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Spherse Sandbox</title></head><body><script>${escaped}</script></body></html>`;
}

async function compileSandboxSwJs(): Promise<string> {
  const source = readFileSync(SANDBOX_SW_TS_PATH, "utf8");
  const transformed = await transformWithEsbuild(source, SANDBOX_SW_TS_PATH, {
    loader: "ts",
    target: "es2022",
    format: "iife",
    minify: true,
  });
  return transformed.code;
}

function browserResourcePlanePlugin(): Plugin {
  const apiPrefix = `${normalizedBase}api/projects/`;
  const swPath = `${normalizedBase}src/sw/index.ts`;
  const sandboxPrefix = `${normalizedBase}sandbox/`;
  const sandboxBridgePath = `${sandboxPrefix}bridge.html`;
  const sandboxSwPath = `${sandboxPrefix}sandbox-sw.js`;

  const attach = (middlewares: {
    use: (
      fn: (
        req: { url?: string },
        res: { statusCode: number; setHeader: (name: string, value: string) => void; end: (body?: string) => void },
        next: () => void,
      ) => void,
    ) => void;
  }) => {
    middlewares.use((req, res, next) => {
      const pathname = (req.url ?? "").split("?")[0];
      if (pathname === swPath) {
        res.setHeader("Service-Worker-Allowed", normalizedBase);
        next();
        return;
      }
      if (pathname === sandboxBridgePath) {
        void compileBridgeHtml()
          .then((html) => {
            res.statusCode = 200;
            res.setHeader("Content-Type", "text/html; charset=utf-8");
            res.setHeader("Cache-Control", "no-cache");
            res.end(html);
          })
          .catch(() => {
            res.statusCode = 500;
            res.end("Sandbox bridge compile failed");
          });
        return;
      }
      if (pathname === sandboxSwPath) {
        void compileSandboxSwJs()
          .then((js) => {
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/javascript; charset=utf-8");
            res.setHeader("Cache-Control", "no-cache");
            res.setHeader("Service-Worker-Allowed", sandboxPrefix);
            res.end(js);
          })
          .catch(() => {
            res.statusCode = 500;
            res.end("Sandbox SW compile failed");
          });
        return;
      }
      if (pathname.startsWith(apiPrefix) || pathname.startsWith(`${sandboxPrefix}__host/`)) {
        res.statusCode = 404;
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end("Not found");
        return;
      }
      next();
    });
  };
  return {
    name: "spherse-browser-resource-plane",
    configureServer(server) {
      attach(server.middlewares);
    },
    configurePreviewServer(server) {
      attach(server.middlewares);
    },
    async generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "sandbox/bridge.html",
        source: await compileBridgeHtml(),
      });
      this.emitFile({
        type: "asset",
        fileName: "sandbox/sandbox-sw.js",
        source: await compileSandboxSwJs(),
      });
    },
  };
}

export default defineConfig({
  root: ".",
  base: rawBase,
  define: {
    __SPHERSE_BROWSER_VERSION__: JSON.stringify(browserVersion),
    __SPHERSE_BROWSER_ENV__: JSON.stringify(process.env.BROWSER_ENV ?? ""),
  },
  plugins: [browserResourcePlanePlugin(), react(), tailwindcss()],
  resolve: {
    alias: {
      "@": resolve(__dirname, "../app/src"),
      "@spherse/i18n/react": resolve(__dirname, "../i18n/dist/react.js"),
      "@spherse/i18n": resolve(__dirname, "../i18n/dist/index.js"),
    },
  },
  worker: {
    format: "es",
    rollupOptions: {
      output: {
        entryFileNames: "assets/worker-[hash].js",
        manualChunks(id, { getModuleInfo, getModuleIds }) {
          if (id.replace(/\\/g, "/").endsWith(WORKER_POLYFILLS_SUFFIX)) {
            return "worker-shared";
          }
          const info = getModuleInfo(id);
          if (!info || info.isEntry || info.dynamicImporters.length > 0) return undefined;
          const staticFromEntry = getWorkerStaticFromEntry(getModuleInfo, getModuleIds);
          if (!staticFromEntry.has(id)) return undefined;
          return info.importers.some((importer) => !staticFromEntry.has(importer))
            ? "worker-shared"
            : undefined;
        },
      },
      external: (id: string) =>
        id === "@modelcontextprotocol/client/stdio" ||
        id.endsWith("/node_modules/@modelcontextprotocol/client/dist/stdio.mjs") ||
        id.startsWith("node:"),
    },
  },
  build: {
    outDir: "dist",
    rollupOptions: {
      input: {
        main: resolve(__dirname, "./index.html"),
        sw: resolve(__dirname, "./src/sw/index.ts"),
      },
      output: {
        entryFileNames: (chunk) => (chunk.name === "sw" ? "sw.js" : "assets/[name]-[hash].js"),
        manualChunks(id) {
          const normalized = id.replace(/\\/g, "/");
          if (!normalized.includes("/node_modules/")) return;
          if (
            normalized.includes("/react-markdown/") ||
            normalized.includes("/remark-") ||
            normalized.includes("/rehype-") ||
            normalized.includes("/unified/") ||
            normalized.includes("/micromark") ||
            normalized.includes("/mdast-") ||
            normalized.includes("/hast-")
          ) {
            return "vendor-markdown";
          }
          if (
            normalized.includes("/@base-ui/") ||
            normalized.includes("/@floating-ui/")
          ) {
            return "vendor-ui";
          }
          if (
            normalized.includes("/react-router") ||
            normalized.includes("/react-dom/") ||
            normalized.includes("/react/") ||
            normalized.includes("/scheduler/")
          ) {
            return "vendor-react";
          }
        },
      },
      external: (id) =>
        id === "@modelcontextprotocol/client/stdio" ||
        id.endsWith("/node_modules/@modelcontextprotocol/client/dist/stdio.mjs") ||
        id.startsWith("node:") ||
        (id.startsWith("node_modules/") && id.includes("node:")),
    },
  },
});
