import { describe } from "vitest";
import { JsonlMemoryStore } from "../../store/jsonl-memory-store.js";
import { OpfsFsPort } from "../../store/opfs-fs-port.js";
import { runMemoryStorePortContract } from "./port-contracts.js";

describe("JsonlMemoryStore (OpfsFsPort)", () => {
  runMemoryStorePortContract("JsonlMemoryStore (OpfsFsPort)", async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const fsPort = await OpfsFsPort.open(`memory-contract-${suffix}`);
    const store = new JsonlMemoryStore(fsPort, ".spherse/agents/main");
    return {
      store,
      close: async () => {
        await store.close();
        await fsPort.destroy();
      },
    };
  });
});
