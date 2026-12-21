import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decodePreviewRelPath,
  invalidateOpfsPreviewRegistry,
  parseByteRange,
  readOpfsPreviewResource,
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

  it("handles raw vs urlEncoded preview paths, strips legacy prefixes, and rejects malformed or slash-smuggled segments", () => {
    expect(decodePreviewRelPath("cards/demo.html")).toBe("cards/demo.html");
    expect(decodePreviewRelPath("reports/100%完成.html", false)).toBe("reports/100%完成.html");
    expect(decodePreviewRelPath("reports/a%20b.png", false)).toBe("reports/a%20b.png");
    expect(decodePreviewRelPath("reports/100%25%E5%AE%8C%E6%88%90.html", true)).toBe("reports/100%完成.html");
    expect(decodePreviewRelPath("__auth/tok123/cards/demo.html", true)).toBe("cards/demo.html");
    expect(decodePreviewRelPath("__ticket/tkt123/cards/demo.html", true)).toBe("cards/demo.html");
    expect(decodePreviewRelPath("%E0%A4%A", true)).toBeNull();
    expect(decodePreviewRelPath("__auth/tok/__auth/nested/a.html", true)).toBeNull();
  });

  it("parses byte ranges safely", () => {
    expect(parseByteRange("bytes=0-9", 100)).toEqual({ start: 0, end: 9 });
    expect(parseByteRange("bytes=90-", 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange("bytes=200-300", 100)).toBeNull();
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
                return {
                  size: 20,
                  lastModified: 1_700_000_000_001,
                  arrayBuffer: async () => {
                    throw new DOMException("modified mid-read", "NotReadableError");
                  },
                  text: async () => {
                    throw new DOMException("modified mid-read", "NotReadableError");
                  },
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
