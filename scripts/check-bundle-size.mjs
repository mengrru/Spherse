import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const STRICT = process.argv.includes("--strict");
const KIB = 1024;

function gzipSize(buf) {
  return gzipSync(buf, { level: 9 }).length;
}

function walkFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function measureFiles(paths) {
  let raw = 0;
  let gzip = 0;
  for (const filePath of paths) {
    const buf = readFileSync(filePath);
    raw += buf.length;
    gzip += gzipSize(buf);
  }
  return { raw, gzip };
}

function resolveHtmlAsset(distDir, rawRef, basePrefix = "") {
  let clean = rawRef.split("?")[0].split("#")[0];
  if (basePrefix && clean.startsWith(basePrefix)) {
    clean = clean.slice(basePrefix.length);
  }
  clean = clean.replace(/^\.\//, "").replace(/^\//, "");
  const direct = join(distDir, clean);
  if (existsSync(direct)) return direct;
  const assetsIdx = clean.indexOf("assets/");
  if (assetsIdx > 0) {
    const anchored = join(distDir, clean.slice(assetsIdx));
    if (existsSync(anchored)) return anchored;
  }
  throw new Error(`Referenced asset "${rawRef}" not found under ${distDir} (resolved ${direct})`);
}

function measureInitialFromHtml(distDir, basePrefix = "") {
  const htmlPath = join(distDir, "index.html");
  if (!existsSync(htmlPath)) {
    throw new Error(`Missing build output: ${htmlPath} (run "npm run build" first)`);
  }
  const html = readFileSync(htmlPath, "utf8");
  const jsFiles = new Set();
  const cssFiles = new Set();

  for (const match of html.matchAll(/<script\b[^>]*\bsrc="([^"]+\.js(?:\?[^"]*)?)"[^>]*>/gi)) {
    jsFiles.add(resolveHtmlAsset(distDir, match[1], basePrefix));
  }
  for (const match of html.matchAll(/<link\b([^>]+)>/gi)) {
    const attrs = match[1];
    const relMatch = /\brel="([^"]+)"/i.exec(attrs);
    const hrefMatch = /\bhref="([^"]+)"/i.exec(attrs);
    if (!relMatch || !hrefMatch) continue;
    const relType = relMatch[1].toLowerCase();
    const rawHref = hrefMatch[1];
    const pathOnly = rawHref.split("?")[0].split("#")[0];
    if (relType === "modulepreload" && pathOnly.endsWith(".js")) {
      jsFiles.add(resolveHtmlAsset(distDir, rawHref, basePrefix));
    } else if (relType === "stylesheet" && pathOnly.endsWith(".css")) {
      cssFiles.add(resolveHtmlAsset(distDir, rawHref, basePrefix));
    }
  }

  if (jsFiles.size === 0) {
    throw new Error(`No initial JS assets discovered in ${htmlPath}`);
  }

  return {
    js: measureFiles([...jsFiles]),
    css: measureFiles([...cssFiles]),
  };
}

function measureBrowserWorker(distDir) {
  const assetsDir = join(distDir, "assets");
  if (!existsSync(assetsDir)) {
    throw new Error(`Missing browser assets directory: ${assetsDir}`);
  }
  const workerFiles = readdirSync(assetsDir)
    .filter((name) => /^worker-[^/]+\.js$/.test(name))
    .map((name) => join(assetsDir, name));
  if (workerFiles.length === 0) {
    throw new Error(`No browser runtime worker entry chunk (assets/worker-*.js) found in ${assetsDir}`);
  }
  return measureFiles(workerFiles);
}

function assertNoWorkerEntryBackImports(distDir) {
  const assetsDir = join(distDir, "assets");
  const files = readdirSync(assetsDir).filter((name) => name.endsWith(".js"));
  const mainFiles = files.filter((name) => /^main-[^/]+\.js$/.test(name));
  let workerEntry = null;
  for (const mainFile of mainFiles) {
    const content = readFileSync(join(assetsDir, mainFile), "utf8");
    const match =
      /new Worker\s*\([\s\S]{0,200}?["'](?:[^"']*\/)?(worker-(?!shared-)[A-Za-z0-9_-]+\.js)["']/.exec(
        content,
      );
    if (match) {
      workerEntry = match[1];
      break;
    }
  }
  if (!workerEntry) {
    throw new Error(`Could not locate Worker entry filename referenced by main-*.js in ${assetsDir}`);
  }
  const backImporters = [];
  for (const file of files) {
    if (file === workerEntry || mainFiles.includes(file)) continue;
    const content = readFileSync(join(assetsDir, file), "utf8");
    if (content.includes(workerEntry)) {
      backImporters.push(file);
    }
  }
  if (backImporters.length > 0) {
    throw new Error(
      `Browser worker entry "${workerEntry}" is back-imported by ${backImporters.length} chunk(s): ${backImporters.join(", ")}`,
    );
  }
}

function formatKiB(bytes) {
  return `${(bytes / KIB).toFixed(1)} KiB`;
}

const browserDist = join(ROOT, "packages/browser/dist");
const webDist = join(ROOT, "packages/web/dist");
const desktopRendererDist = join(ROOT, "packages/desktop/dist/renderer");
const landingDist = join(ROOT, "packages/landing/dist");

const rawBrowserBase = process.env.SPHERSE_BROWSER_BASE ?? "/";
const browserBasePrefix = rawBrowserBase.endsWith("/") ? rawBrowserBase : `${rawBrowserBase}/`;

const browserInit = measureInitialFromHtml(browserDist, browserBasePrefix);
const browserWorker = measureBrowserWorker(browserDist);
assertNoWorkerEntryBackImports(browserDist);
const browserTotal = measureFiles(walkFiles(browserDist));
const webInit = measureInitialFromHtml(webDist);
const desktopInit = measureInitialFromHtml(desktopRendererDist);
const landingInit = measureInitialFromHtml(landingDist);

const checks = [
  { name: "browser:initial-js", measured: browserInit.js, maxRawKiB: 1580, maxGzipKiB: 480 },
  { name: "browser:initial-css", measured: browserInit.css, maxRawKiB: 140, maxGzipKiB: 25 },
  { name: "browser:worker-entry", measured: browserWorker, maxRawKiB: 1300, maxGzipKiB: 275 },
  { name: "browser:dist-total", measured: browserTotal, maxRawKiB: 5450, maxGzipKiB: 1450 },
  { name: "web:initial-js", measured: webInit.js, maxRawKiB: 1560, maxGzipKiB: 475 },
  { name: "web:initial-css", measured: webInit.css, maxRawKiB: 140, maxGzipKiB: 25 },
  { name: "desktop:initial-js", measured: desktopInit.js, maxRawKiB: 1530, maxGzipKiB: 465 },
  { name: "desktop:initial-css", measured: desktopInit.css, maxRawKiB: 140, maxGzipKiB: 25 },
  { name: "landing:initial-js", measured: landingInit.js, maxRawKiB: 355, maxGzipKiB: 115 },
  { name: "landing:initial-css", measured: landingInit.css, maxRawKiB: 40, maxGzipKiB: 10 },
];

const warnings = [];
console.log("\nBundle Size Report (KiB = 1024 B, gzip level 9)");
console.log("-".repeat(88));
console.log(
  `${"Target".padEnd(24)} ${"Raw".padStart(12)} ${"Budget".padStart(12)} ${"Gzip".padStart(12)} ${"Budget".padStart(12)}  Status`,
);
console.log("-".repeat(88));

for (const check of checks) {
  const rawKiB = check.measured.raw / KIB;
  const gzipKiB = check.measured.gzip / KIB;
  const rawOver = rawKiB > check.maxRawKiB;
  const gzipOver = gzipKiB > check.maxGzipKiB;
  const status = rawOver || gzipOver ? "WARN" : "OK";
  console.log(
    `${check.name.padEnd(24)} ${formatKiB(check.measured.raw).padStart(12)} ${`${check.maxRawKiB} KiB`.padStart(12)} ${formatKiB(check.measured.gzip).padStart(12)} ${`${check.maxGzipKiB} KiB`.padStart(12)}  ${status}`,
  );
  if (rawOver) {
    warnings.push(`${check.name} raw size ${rawKiB.toFixed(1)} KiB exceeds budget ${check.maxRawKiB} KiB`);
  }
  if (gzipOver) {
    warnings.push(`${check.name} gzip size ${gzipKiB.toFixed(1)} KiB exceeds budget ${check.maxGzipKiB} KiB`);
  }
}
console.log("-".repeat(88));

if (warnings.length > 0) {
  console.log("");
  for (const msg of warnings) {
    if (process.env.GITHUB_ACTIONS === "true") {
      console.log(`::warning title=Bundle Size Budget::${msg}`);
    } else {
      console.warn(`[bundle-size warning] ${msg}`);
    }
  }
  if (STRICT) {
    process.exitCode = 1;
  }
} else {
  console.log("All bundle size metrics are within budget.");
}
