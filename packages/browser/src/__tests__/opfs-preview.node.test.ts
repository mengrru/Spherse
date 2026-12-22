import { afterEach, describe, expect, it, vi } from "vitest";
import { formatPreviewEtag, PREVIEW_MAX_HTML_BYTES } from "@spherse/sdk/preview";
import {
  invalidateOpfsPreviewRegistry,
  readOpfsPreviewResource,
  servePreviewResource,
} from "../sandbox/opfs-preview.js";

function createMockOpfs(files: Record<string, string>) {
  function makeDir(prefix: string): FileSystemDirectoryHandle {
    return {
      kind: "directory",
      name: prefix,
      async getDirectoryHandle(name: string) {
        const next = prefix ? `${prefix}/${name}` : name;
        const hasAny = Object.keys(files).some((key) => key.startsWith(`${next}/`));
        if (!hasAny) throw new DOMException("Not found", "NotFoundError");
        return makeDir(next);
      },
      async getFileHandle(name: string) {
        const key = prefix ? `${prefix}/${name}` : name;
        if (!(key in files)) throw new DOMException("Not found", "NotFoundError");
        const content = files[key];
        return {
          kind: "file",
          name,
          async getFile() {
            return new File([content], name, { lastModified: 1_700_000_000_000 });
          },
        } as unknown as FileSystemFileHandle;
      },
    } as unknown as FileSystemDirectoryHandle;
  }

  return makeDir("");
}

describe("opfs-preview helpers", () => {
  afterEach(() => {
    invalidateOpfsPreviewRegistry();
    vi.unstubAllGlobals();
  });

  it("rejects oversized HTML files with 413 without reading their body even when If-None-Match matches", async () => {
    const readData = vi.fn();
    const res = await servePreviewResource(
      "/projects/demo",
      "huge.html",
      async (_rel, select) => {
        const meta = { size: PREVIEW_MAX_HTML_BYTES + 1, mtime: 123 };
        const mode = select(meta);
        if (mode === "skip") {
          return { ...meta, data: null };
        }
        readData();
        return { ...meta, data: new ArrayBuffer(0) };
      },
      { ifNoneMatch: formatPreviewEtag(PREVIEW_MAX_HTML_BYTES + 1, 123) },
    );
    expect(res.status).toBe(413);
    expect(res.headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(readData).not.toHaveBeenCalled();
  });

  it("resets per-attempt range/status flags when reader retries select after file changes", async () => {
    const res = await servePreviewResource(
      "/projects/demo",
      "clip.mp4",
      async (_rel, select) => {
        const firstRange = select({ size: 1000, mtime: 1 });
        expect(firstRange).toEqual({ start: 500, end: 599 });
        const secondRange = select({ size: 10, mtime: 2 });
        expect(secondRange).toBeNull();
        return { size: 10, mtime: 2, data: new Uint8Array(10).buffer };
      },
      { range: "bytes=500-599" },
    );
    expect(res.status).toBe(200);
    expect(res.headers["Content-Range"]).toBeUndefined();
    expect(res.body.byteLength).toBe(10);
  });

  it("reads OPFS preview files with access policy, extension checks, percent filenames, and SVG CSP", async () => {
    const root = createMockOpfs({
      "spherse-registry.json": JSON.stringify({
        projects: [{ id: "p1", name: "Demo", dirName: "demo", createdAt: "2026-01-01" }],
      }),
      "projects/demo/reports/100%done.html": "<html><head></head><body>ok</body></html>",
      "projects/demo/icons/logo.svg": "<svg></svg>",
      "projects/demo/html": "not-an-html-extension",
      "projects/demo/.spherse/secret.json": '{"secret":true}',
    });
    vi.stubGlobal("navigator", {
      storage: {
        getDirectory: async () => root,
      },
    });

    const rawRes = await readOpfsPreviewResource("p1", "reports/100%done.html", {
      storageScopePrefix: "",
    });
    expect(rawRes.status).toBe(200);
    expect(new TextDecoder().decode(rawRes.body)).toContain("data-spherse-sdk");

    const encodedRes = await readOpfsPreviewResource("p1", "reports/100%25done.html", {
      storageScopePrefix: "",
      urlEncoded: true,
    });
    expect(encodedRes.status).toBe(200);

    const svgRes = await readOpfsPreviewResource("p1", "icons/logo.svg", {
      storageScopePrefix: "",
    });
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers["Content-Security-Policy"]).toBe("sandbox");

    const dotlessRes = await readOpfsPreviewResource("p1", "html", {
      storageScopePrefix: "",
    });
    expect(dotlessRes.status).toBe(403);

    const blockedRes = await readOpfsPreviewResource("p1", ".spherse/secret.json", {
      storageScopePrefix: "",
    });
    expect(blockedRes.status).toBe(403);

    const smuggledSlashRes = await readOpfsPreviewResource("p1", "reports%2F100%25done.html", {
      storageScopePrefix: "",
      urlEncoded: true,
    });
    expect(smuggledSlashRes.status).toBe(403);
  });

  it("re-fetches a fresh File snapshot when transient OPFS read/lock errors occur", async () => {
    let getFileCalls = 0;
    const files: Record<string, string> = {
      "spherse-registry.json": JSON.stringify({
        projects: [{ id: "p1", name: "Demo", dirName: "demo", createdAt: "2026-01-01" }],
      }),
    };
    const root: FileSystemDirectoryHandle = {
      kind: "directory",
      name: "",
      async getDirectoryHandle(name: string) {
        if (name === "projects" || name === "demo") {
          return root;
        }
        throw new DOMException("Not found", "NotFoundError");
      },
      async getFileHandle(name: string) {
        if (name === "spherse-registry.json") {
          return {
            kind: "file",
            name,
            async getFile() {
              return new File([files[name]], name, { lastModified: 1_700_000_000_000 });
            },
          } as unknown as FileSystemFileHandle;
        }
        if (name === "page.html") {
          return {
            kind: "file",
            name,
            async getFile() {
              getFileCalls += 1;
              if (getFileCalls === 1) {
                throw new DOMException("locked", "NoModificationAllowedError");
              }
              if (getFileCalls === 2) {
                const failRead = async () => {
                  throw new DOMException("modified mid-read", "NotReadableError");
                };
                return {
                  size: 20,
                  lastModified: 1_700_000_000_001,
                  text: failRead,
                  arrayBuffer: failRead,
                } as unknown as File;
              }
              return new File(["<html><head></head><body>fresh-snapshot</body></html>"], name, {
                lastModified: 1_700_000_000_002,
              });
            },
          } as unknown as FileSystemFileHandle;
        }
        throw new DOMException("Not found", "NotFoundError");
      },
    } as unknown as FileSystemDirectoryHandle;

    vi.stubGlobal("navigator", {
      storage: {
        getDirectory: async () => root,
      },
    });

    const res = await readOpfsPreviewResource("p1", "page.html", { storageScopePrefix: "" });
    expect(res.status).toBe(200);
    expect(getFileCalls).toBe(3);
    expect(new TextDecoder().decode(res.body)).toContain("fresh-snapshot");
  });
});
