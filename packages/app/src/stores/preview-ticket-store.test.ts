import { beforeEach, describe, expect, it } from "vitest";
import {
  getPreviewTicket,
  usePreviewTicketStore,
} from "./preview-ticket-store";

describe("preview-ticket-store", () => {
  beforeEach(() => {
    usePreviewTicketStore.getState().clearAll();
  });

  it("bumps readyEpoch on initial issuance and reconnect, but keeps readyEpoch stable on silent rotation", () => {
    const store = usePreviewTicketStore.getState();
    const future = Date.now() + 60_000;

    store.setTicket("p1", { baseUrl: "http://localhost:53972", ticket: "t1", expiresAt: future });
    expect(usePreviewTicketStore.getState().byProject.p1.readyEpoch).toBe(1);
    expect(getPreviewTicket("http://localhost:53972", "p1")).toBe("t1");

    store.setTicket("p1", { baseUrl: "http://localhost:53972", ticket: "t2", expiresAt: future + 60_000 });
    expect(usePreviewTicketStore.getState().byProject.p1.readyEpoch).toBe(1);
    expect(getPreviewTicket("http://localhost:53972", "p1")).toBe("t2");

    store.setTicket(
      "p1",
      { baseUrl: "http://localhost:53972", ticket: "t3", expiresAt: future + 120_000 },
      { bumpEpoch: true },
    );
    expect(usePreviewTicketStore.getState().byProject.p1.readyEpoch).toBe(2);
    expect(getPreviewTicket("http://localhost:53972", "p1")).toBe("t3");
  });

  it("returns null for expired tickets or mismatched baseUrl, bumps epoch when replacing expired ticket, and clears per project", () => {
    const store = usePreviewTicketStore.getState();
    store.setTicket("p1", { baseUrl: "http://a", ticket: "t1", expiresAt: Date.now() - 1 });
    expect(getPreviewTicket("http://a", "p1")).toBeNull();
    expect(usePreviewTicketStore.getState().byProject.p1.readyEpoch).toBe(1);

    store.setTicket("p1", { baseUrl: "http://a", ticket: "t2", expiresAt: Date.now() + 60_000 });
    expect(usePreviewTicketStore.getState().byProject.p1.readyEpoch).toBe(2);
    expect(getPreviewTicket("http://b", "p1")).toBeNull();
    expect(getPreviewTicket("http://a", "p1")).toBe("t2");

    store.clearProject("p1");
    expect(getPreviewTicket("http://a", "p1")).toBeNull();
  });
});
