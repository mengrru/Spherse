import { describe } from "vitest";
import { JsonlSessionStore } from "../../store/jsonl-session-store.js";
import { OpfsFsPort } from "../../store/opfs-fs-port.js";
import { runSessionStorePortContract } from "./port-contracts.js";

describe("JsonlSessionStore (OpfsFsPort)", () => {
  runSessionStorePortContract("JsonlSessionStore (OpfsFsPort)", async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const fsPort = await OpfsFsPort.open(`session-contract-${suffix}`);
    const store = new JsonlSessionStore(fsPort, ".spherse/agents/main", "agent-main");
    return {
      store,
      close: async () => {
        await store.close();
        await fsPort.destroy();
      },
    };
  });
});
