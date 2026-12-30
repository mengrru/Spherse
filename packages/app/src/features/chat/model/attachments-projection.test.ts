import { describe, expect, it } from "vitest";
import { createEntryState } from "./entry-state";
import { applyPersistedEvents, reduceLiveEvents } from "./entry-reducer";
import { parseHistoryEntries } from "./history-entries";
import type { UserEntry } from "./entry";

const VALID_ATT = {
  type: "image" as const,
  path: ".spherse/attachments/1700000000000-abcdef12.webp",
  mimeType: "image/webp",
  width: 640,
  height: 480,
};

describe("user message _attachments projection across history, replay, and live events", () => {
  it("preserves _attachments in applyPersistedEvents (replay) and filters invalid entries", () => {
    const state = applyPersistedEvents(
      createEntryState(),
      [
        {
          seq: 0,
          time: 1000,
          type: "user/message",
          data: {
            message: {
              role: "user",
              content: [{ type: "text", text: "edit this" }],
              _attachments: [VALID_ATT, { type: "image", path: "" }, "broken"],
              timestamp: 1000,
            },
          },
        } as never,
      ],
      1000,
    );

    expect(state.entries).toHaveLength(1);
    const entry = state.entries[0] as UserEntry;
    expect(entry.kind).toBe("user");
    expect(entry.attachments).toEqual([VALID_ATT]);
  });

  it("preserves _attachments on live session_event user/message broadcast for remote peers", () => {
    const state = reduceLiveEvents(
      createEntryState(),
      [
        {
          type: "session_event",
          event: {
            type: "user/message",
            seq: 1,
            time: 2000,
            data: {
              message: {
                role: "user",
                content: [{ type: "text", text: "from mobile" }],
                _attachments: [VALID_ATT],
                timestamp: 2000,
              },
            },
          },
        } as never,
      ],
      2000,
    );

    expect(state.entries).toHaveLength(1);
    const entry = state.entries[0] as UserEntry;
    expect(entry.attachments).toEqual([VALID_ATT]);
  });

  it("validates _attachments in parseHistoryEntries", () => {
    const entries = parseHistoryEntries([
      {
        id: 2,
        message: {
          role: "user",
          content: [{ type: "text", text: "hi" }],
          _attachments: [VALID_ATT, { type: "unknown", path: "x", mimeType: "text/plain" }],
          timestamp: 3000,
        },
      },
    ]);

    expect(entries).toHaveLength(1);
    expect((entries[0] as UserEntry).attachments).toEqual([VALID_ATT]);
  });

  it("preserves file attachment name and size across replay, live events, and history", () => {
    const fileAtt = {
      type: "file" as const,
      path: ".spherse/attachments/1700000000000-abcdef12.pdf",
      mimeType: "application/pdf",
      name: "report.pdf",
      size: 4096,
    };

    const replayed = applyPersistedEvents(
      createEntryState(),
      [
        {
          seq: 0,
          time: 1000,
          type: "user/message",
          data: {
            message: {
              role: "user",
              content: [],
              _attachments: [fileAtt],
              timestamp: 1000,
            },
          },
        } as never,
      ],
      1000,
    );
    expect((replayed.entries[0] as UserEntry).attachments).toEqual([fileAtt]);

    const parsed = parseHistoryEntries([
      {
        id: 3,
        message: {
          role: "user",
          content: [],
          _attachments: [fileAtt],
          timestamp: 4000,
        },
      },
    ]);
    expect((parsed[0] as UserEntry).text).toBe("");
    expect((parsed[0] as UserEntry).attachments).toEqual([fileAtt]);
  });
});
