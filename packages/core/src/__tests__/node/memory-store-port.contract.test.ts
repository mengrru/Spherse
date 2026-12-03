import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { SqliteMemoryStore } from "../../node/sqlite-memory-store.js";
import { NodeFsPort } from "../../node/node-fs-port.js";
import { runMemoryStorePortContract } from "../store/port-contracts.js";

runMemoryStorePortContract("SqliteMemoryStore", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "port-contract-memory-"));
  const store = new SqliteMemoryStore(tmpDir, new NodeFsPort(tmpDir));
  return { store, close: () => { store.close(); fs.rmSync(tmpDir, { recursive: true, force: true }); } };
});
