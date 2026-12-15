import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { StoreClosedError } from "../../errors.js";
import type { SessionStorePort } from "../../store/session-port.js";
import type { MemoryStorePort } from "../../store/memory-port.js";
import type { SessionEvent } from "../../services/sessions/events.js";

function userMsg(text: string, timestamp: number): AgentMessage {
  return { role: "user", content: text, timestamp } as AgentMessage;
}

function assistantMsg(text: string, timestamp: number): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    stopReason: "stop",
    timestamp,
  } as unknown as AssistantMessage;
}

export interface SessionStoreContractSubject {
  store: SessionStorePort;
  close: () => void | Promise<void>;
}

export function runSessionStorePortContract(
  subjectName: string,
  createSubject: () => SessionStoreContractSubject | Promise<SessionStoreContractSubject>,
): void {
  describe(`SessionStorePort contract: ${subjectName}`, () => {
    let subject: SessionStoreContractSubject;

    const append = async (
      sessionId: string,
      events: Array<Omit<SessionEvent, "seq"> & { seq?: number }>,
    ) => {
      await subject.store.appendEvents(
        sessionId,
        events.map((event, index) => ({ seq: event.seq ?? index, ...event }) as SessionEvent),
        1,
      );
    };

    describe("appendEvents", () => {
      beforeEach(async () => {
        subject = await createSubject();
      });

      it("rejects a first batch that does not start at seq 0", async () => {
        const id = await subject.store.createSession();
        await expect(
          subject.store.appendEvents(
            id,
            [{ seq: 1, type: "turn/start", time: 1, data: {} }],
            1,
          ),
        ).rejects.toThrow();
      });

      it("rejects seq gaps inside a batch", async () => {
        const id = await subject.store.createSession();
        await expect(
          subject.store.appendEvents(
            id,
            [
              { seq: 0, type: "turn/start", time: 1, data: {} },
              { seq: 2, type: "user/message", time: 2, data: { message: userMsg("x", 2) } },
            ],
            1,
          ),
        ).rejects.toThrow();
      });

      it("advances updated_at on append", async () => {
        const id = await subject.store.createSession("t");
        const before = (await subject.store.getSession(id))!.updatedAt;
        await append(id, [{ type: "turn/start", time: Date.now() + 10, data: {} }]);
        const after = (await subject.store.getSession(id))!.updatedAt;
        expect(after).toBeGreaterThanOrEqual(before);
      });

      it("keeps the previous batch intact when the next batch violates seq continuity", async () => {
        const id = await subject.store.createSession();
        await append(id, [{ type: "turn/start", time: 1, data: {} }]);
        await expect(
          subject.store.appendEvents(
            id,
            [{ seq: 5, type: "user/message", time: 2, data: { message: userMsg("x", 2) } }],
            1,
          ),
        ).rejects.toThrow();
        expect(await subject.store.readEventCount(id)).toBe(1);
        expect(await subject.store.maxSeq(id)).toBe(0);
      });

      it("accepts a follow-up batch continuing at maxSeq + 1", async () => {
        const id = await subject.store.createSession();
        await append(id, [
          { type: "turn/start", time: 1, data: {} },
          { type: "user/message", time: 2, data: { message: userMsg("hello", 2) } },
        ]);
        await subject.store.appendEvents(
          id,
          [{ seq: 2, type: "assistant/message", time: 3, data: { message: assistantMsg("hi", 3) } }],
          1,
        );
        expect(await subject.store.readEventCount(id)).toBe(3);
        expect(await subject.store.maxSeq(id)).toBe(2);
      });
    });

    describe("readEventsAfter", () => {
      beforeEach(async () => {
        subject = await createSubject();
      });

      it("returns events strictly after since in ascending seq order", async () => {
        const id = await subject.store.createSession();
        await append(id, [
          { type: "turn/start", time: 1, data: {} },
          { type: "user/message", time: 2, data: { message: userMsg("a", 2) } },
          { type: "assistant/message", time: 3, data: { message: assistantMsg("b", 3) } },
        ]);
        const events = await subject.store.readEventsAfter(id, 0, 10);
        expect(events.map((event) => event.seq)).toEqual([1, 2]);
      });

      it("returns empty results for missing or empty sessions", async () => {
        const id = await subject.store.createSession();
        expect(await subject.store.readEvents(id)).toEqual([]);
        expect(await subject.store.readEventsAfter(id, -1, 10)).toEqual([]);
        expect(await subject.store.readEventCount(id)).toBe(0);
        expect(await subject.store.maxSeq(id)).toBeNull();
        expect(await subject.store.readEvents("missing-session")).toEqual([]);
        expect(await subject.store.maxSeq("missing-session")).toBeNull();
      });
    });

    describe("searchMessages", () => {
      beforeEach(async () => {
        subject = await createSubject();
      });

      it("matches ascii case-insensitively", async () => {
        const id = await subject.store.createSession("searchable");
        await append(id, [{ type: "user/message", time: 1, data: { message: userMsg("Find The Needle", 1) } }]);
        const hits = await subject.store.searchMessages("needle", 100);
        expect(hits.length).toBe(1);
        expect(hits[0].sessionId).toBe(id);
        const upper = await subject.store.searchMessages("NEEDLE", 100);
        expect(upper.length).toBe(1);
      });

      it("matches non-ascii substrings exactly", async () => {
        const id = await subject.store.createSession("zh");
        await append(id, [{ type: "user/message", time: 1, data: { message: userMsg("规划巴黎的旅程", 1) } }]);
        const hits = await subject.store.searchMessages("旅程", 100);
        expect(hits.length).toBe(1);
        expect(hits[0].sessionId).toBe(id);
        expect(await subject.store.searchMessages("旅成", 100)).toEqual([]);
      });
    });

    describe("session lifecycle", () => {
      beforeEach(async () => {
        subject = await createSubject();
      });

      it("lists, renames and archives sessions", async () => {
        const id = await subject.store.createSession("first");
        await subject.store.createSession("second");
        expect((await subject.store.listSessions()).length).toBe(2);
        const beforeRename = (await subject.store.getSession(id))!.updatedAt;
        await subject.store.updateSessionTitle(id, "renamed");
        const afterRename = (await subject.store.getSession(id))!;
        expect(afterRename.title).toBe("renamed");
        expect(afterRename.updatedAt).toBe(beforeRename);
        await subject.store.archiveSession(id);
        expect((await subject.store.listSessions()).length).toBe(1);
        expect((await subject.store.listSessionsPage(10, 0)).items.length).toBe(1);
      });

      it("rejects operations with StoreClosedError after close", async () => {
        await subject.store.close();
        await expect(subject.store.listSessions()).rejects.toBeInstanceOf(StoreClosedError);
        await expect(subject.store.createSession()).rejects.toBeInstanceOf(StoreClosedError);
      });
    });

    afterEach(async () => {
      await subject.close();
    });
  });
}

export interface MemoryStoreContractSubject {
  store: MemoryStorePort;
  close: () => void | Promise<void>;
}

export function runMemoryStorePortContract(
  subjectName: string,
  createSubject: () => MemoryStoreContractSubject | Promise<MemoryStoreContractSubject>,
): void {
  describe(`MemoryStorePort contract: ${subjectName}`, () => {
    let subject: MemoryStoreContractSubject;

    beforeEach(async () => {
      subject = await createSubject();
    });

    it("saves, lists, counts, updates and deletes entries", async () => {
      const saved = await subject.store.save("remember the milk", ["errand"]);
      expect(await subject.store.count()).toBe(1);
      expect((await subject.store.list())[0].content).toBe("remember the milk");
      const updated = await subject.store.update(saved.id, { content: "remember the oats" });
      expect(updated.content).toBe("remember the oats");
      await subject.store.deleteEntry(saved.id);
      expect(await subject.store.count()).toBe(0);
    });

    it("searches ascii case-insensitively over the hit set", async () => {
      await subject.store.save("Grocery PLAN for the week");
      await subject.store.save("unrelated note");
      const hits = await subject.store.search("grocery plan", 10);
      expect(hits.length).toBe(1);
      expect(hits[0].content).toBe("Grocery PLAN for the week");
    });

    it("matches non-ascii search terms exactly", async () => {
      await subject.store.save("巴黎行程安排");
      await subject.store.save("东京行程安排");
      const hits = await subject.store.search("巴黎", 10);
      expect(hits.length).toBe(1);
      expect(hits[0].content).toBe("巴黎行程安排");
    });

    it("maintains the core document through save and append", async () => {
      await subject.store.saveCore("# Core\n");
      const appended = await subject.store.appendCore("- one\n");
      expect(appended).toContain("- one");
      expect(await subject.store.getCore()).toContain("# Core");
      expect(await subject.store.getCore()).toContain("- one");
    });

    it("rejects operations with StoreClosedError after close", async () => {
      await subject.store.close();
      await expect(subject.store.list()).rejects.toBeInstanceOf(StoreClosedError);
      await expect(subject.store.save("after close")).rejects.toBeInstanceOf(StoreClosedError);
    });

    afterEach(async () => {
      await subject.close();
    });
  });
}
