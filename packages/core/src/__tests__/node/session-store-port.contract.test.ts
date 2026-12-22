import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { JsonlSessionStore } from "../../store/jsonl-session-store.js";
import { NodeFsPort } from "@spherse/storage/node";
import { runSessionStorePortContract } from "../store/port-contracts.js";

runSessionStorePortContract("JsonlSessionStore (NodeFsPort)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "port-contract-session-"));
  const store = new JsonlSessionStore(new NodeFsPort(tmpDir), ".spherse/agents/contract", "contract-agent");
  return {
    store,
    close: async () => {
      await store.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
});
