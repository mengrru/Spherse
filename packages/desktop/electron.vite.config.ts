import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      outDir: "dist/main",
      rollupOptions: {
        external: [/^node:/],
        input: {
          index: resolve(__dirname, "electron/bootstrap.ts"),
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      outDir: "dist/preload",
      lib: {
        entry: resolve(__dirname, "electron/preload.ts"),
        formats: ["cjs"],
        fileName: () => "index.js",
      },
      rollupOptions: {
        output: {
          format: "cjs",
          entryFileNames: "index.js",
        },
      },
    },
  },
  renderer: {
    plugins: [react(), tailwindcss()],
    root: resolve(__dirname, "src"),
    resolve: {
      alias: {
        "@": resolve(__dirname, "../app/src"),
        "@spherse/i18n/react": resolve(__dirname, "../i18n/dist/react.js"),
        "@spherse/i18n": resolve(__dirname, "../i18n/dist/index.js"),
      },
    },
    build: {
      outDir: resolve(__dirname, "dist/renderer"),
      minify: true,
      rollupOptions: {
        input: {
          index: resolve(__dirname, "src/index.html"),
        },
        output: {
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
      },
    },
  },
});
