import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

const webVersion = JSON.parse(
  readFileSync(resolve(__dirname, "package.json"), "utf-8"),
).version as string;

const isDevDeploy = process.env.WEB_ENV === "dev";

function devDeployPlugin() {
  if (!isDevDeploy) return;
  return {
    name: "spherse-web-dev-deploy",
    transformIndexHtml(html: string) {
      return html
        .replace("<title>Spherse</title>", "<title>Spherse Dev</title>")
        .replace(
          '<meta name="apple-mobile-web-app-title" content="Spherse" />',
          '<meta name="apple-mobile-web-app-title" content="Spherse Dev" />',
        );
    },
  };
}

export default defineConfig({
  define: {
    __SPHERSE_WEB_VERSION__: JSON.stringify(webVersion),
    __SPHERSE_WEB_ENV__: JSON.stringify(process.env.WEB_ENV ?? ""),
  },
  plugins: [
    react(),
    tailwindcss(),
    devDeployPlugin(),
    VitePWA({
      registerType: "autoUpdate",
      injectRegister: "inline",
      includeAssets: [
        "favicon.svg",
        "icons/apple-touch-icon.png",
        "icons/pwa-192x192.png",
      ],
      manifest: {
        name: isDevDeploy ? "Spherse Dev" : "Spherse",
        short_name: isDevDeploy ? "Spherse Dev" : "Spherse",
        description: isDevDeploy
          ? "AI 辅助文字创作与演绎的桌面工具 — 移动端(dev 分支构建)"
          : "AI 辅助文字创作与演绎的桌面工具 — 移动端",
        display: "standalone",
        orientation: "portrait",
        background_color: "#fafafa",
        theme_color: "#fafafa",
        icons: [
          {
            src: "icons/pwa-192x192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "icons/pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
          },
          {
            src: "icons/maskable-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,ico,woff,woff2}"],
        navigateFallback: "index.html",
        navigateFallbackDenylist: [/^\/api\//, /^\/ws\//, /^\/preview\//],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        cleanupOutdatedCaches: true,
        importScripts: ["sw-update-handler.js"],
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  root: ".",
  base: "./",
  resolve: {
    alias: {
      "@": resolve(__dirname, "../app/src"),
      "@spherse/i18n/react": resolve(__dirname, "../i18n/dist/react.js"),
      "@spherse/i18n": resolve(__dirname, "../i18n/dist/index.js"),
    },
  },
  build: {
    outDir: "dist",
    rollupOptions: {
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
});
