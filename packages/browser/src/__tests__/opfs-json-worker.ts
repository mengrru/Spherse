import { flushOpfsJsonWrites, readOpfsJson, writeOpfsJson } from "../worker/opfs-json.js";

const workerScope = self as unknown as {
  addEventListener: typeof self.addEventListener;
  postMessage(message: unknown): void;
};

workerScope.addEventListener("message", (ev: MessageEvent<{ filename: string }>) => {
  const { filename } = ev.data;
  void (async () => {
    const proto = FileSystemFileHandle.prototype as unknown as {
      createWritable?: FileSystemFileHandle["createWritable"];
    };
    const origWritable = proto.createWritable;
    proto.createWritable = undefined;
    try {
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
      try {
        const root = await navigator.storage.getDirectory();
        await root.removeEntry(filename);
      } catch {
        void 0;
      }
    }
  })();
});
