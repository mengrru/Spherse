import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { JsonlMemoryStore } from "../../store/jsonl-memory-store.js";
import { NodeFsPort } from "../../node/node-fs-port.js";
import { runMemoryStorePortContract } from "../store/port-contracts.js";

runMemoryStorePortContract("JsonlMemoryStore (NodeFsPort)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "port-contract-memory-"));
  const store = new JsonlMemoryStore(new NodeFsPort(tmpDir), ".spherse/agents/contract");
  return {
    store,
    close: async () => {
      await store.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
});
