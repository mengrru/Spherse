import { flushOpfsJsonWrites, readOpfsJson, writeOpfsJson } from "../worker/opfs-json.js";

const workerScope = self as unknown as {
  addEventListener: typeof self.addEventListener;
  postMessage(message: unknown): void;
};

workerScope.addEventListener(
  "message",
  (ev: MessageEvent<{ filename: string; mode?: "basic" | "retry-and-serialize" }>) => {
    const { filename, mode = "basic" } = ev.data;
    void (async () => {
      const proto = FileSystemFileHandle.prototype as unknown as {
        createWritable?: FileSystemFileHandle["createWritable"];
        createSyncAccessHandle?: () => Promise<unknown>;
        getFile: FileSystemFileHandle["getFile"];
      };
      const origWritable = proto.createWritable;
      const origSync = proto.createSyncAccessHandle!;
      const origGetFile = proto.getFile;
      proto.createWritable = undefined;
      const secondaryFilename = `${filename}-peer`;
      try {
        if (mode === "retry-and-serialize") {
          let syncFailures = 2;
          let active = 0;
          let maxActive = 0;
          const track = async <T>(fn: () => Promise<T>): Promise<T> => {
            active += 1;
            if (active > maxActive) maxActive = active;
            try {
              await new Promise((r) => setTimeout(r, 4));
              return await fn();
            } finally {
              active -= 1;
            }
          };

          proto.createSyncAccessHandle = function () {
            if (syncFailures > 0) {
              syncFailures -= 1;
              return Promise.reject(new DOMException("transient sync lock", "NoModificationAllowedError"));
            }
            return track(() => origSync.call(this));
          };

          let readFailures = 1;
          proto.getFile = function () {
            if (readFailures > 0) {
              readFailures -= 1;
              return Promise.reject(new DOMException("transient read lock", "NotReadableError"));
            }
            return track(() => origGetFile.call(this));
          };

          await Promise.all([
            writeOpfsJson(filename, { slot: "a1" }),
            writeOpfsJson(secondaryFilename, { slot: "b1" }),
            writeOpfsJson(filename, { slot: "a2" }),
            readOpfsJson<{ slot: string }>(filename, { slot: "fallback" }),
            readOpfsJson<{ slot: string }>(secondaryFilename, { slot: "fallback" }),
          ]);
          await flushOpfsJsonWrites();
          const loadedA = await readOpfsJson<{ slot: string }>(filename, { slot: "fallback" });
          const loadedB = await readOpfsJson<{ slot: string }>(secondaryFilename, { slot: "fallback" });
          workerScope.postMessage({ ok: true, result: { maxActive, loadedA, loadedB } });
          return;
        }

        await Promise.all([
          writeOpfsJson(filename, { step: 1 }),
          writeOpfsJson(filename, { step: 2 }),
          writeOpfsJson(filename, { step: 3 }),
        ]);
        await flushOpfsJsonWrites();
        const loaded = await readOpfsJson<{ step: number }>(filename, { step: -1 });
        workerScope.postMessage({ ok: true, loaded });
      } catch (err) {
        workerScope.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) });
      } finally {
        proto.createWritable = origWritable;
        proto.createSyncAccessHandle = origSync;
        proto.getFile = origGetFile;
        try {
          const root = await navigator.storage.getDirectory();
          await root.removeEntry(filename).catch(() => {});
          await root.removeEntry(secondaryFilename).catch(() => {});
        } catch {
          void 0;
        }
      }
    })();
  },
);
