import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { readFileSync } from "node:fs";

const browserVersion = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;
const rawBase = process.env.SPHERSE_BROWSER_BASE ?? "/";
const normalizedBase = rawBase.endsWith("/") ? rawBase : `${rawBase}/`;

function browserResourcePlanePlugin(): Plugin {
  const apiPrefix = `${normalizedBase}api/projects/`;
  const swPath = `${normalizedBase}src/sw/index.ts`;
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
      if (pathname.startsWith(apiPrefix)) {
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
      },
      external: (id) =>
        id === "@modelcontextprotocol/client/stdio" ||
        id.endsWith("/node_modules/@modelcontextprotocol/client/dist/stdio.mjs") ||
        id.startsWith("node:") ||
        (id.startsWith("node_modules/") && id.includes("node:")),
    },
  },
});
