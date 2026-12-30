import { ErrorEventCode, type ChatSessionEvent } from "@spherse/contracts";
import type { AssistantMessage, ToolResultMessage, UserMessage } from "@spherse/core";
import { isUserMessage, type AgentEvent } from "./agent-event-parse";
import { extractMessageText, extractToolCalls, extractUserAttachments } from "./chat-tool-projection";
import { classifyErrorMessageString } from "./classify-error";
import {
  isAssistantEntry,
  nextTransientId,
  persistedEntryId,
  toolResultEntryId,
  type AssistantEntry,
  type ChatEntry,
  type ControlProjection,
  type EntryError,
  type EntryId,
  type ErrorEntry,
  type ToolCallRef,
  type ToolResultEntry,
  type UserEntry,
} from "./entry";
import {
  advanceCursor,
  attachToolResultOwner,
  clearPendingControls,
  findToolCallOwner,
  indexOfId,
  mergeToolCalls,
  pruneRefs,
  removeSeqInterval,
  removeSeqs,
  replaceAt,
  settleUserEntry,
  type ChatEntryState,
} from "./entry-state";

export function projectUserEntry(
  seq: number,
  message: UserMessage,
  options?: {
    source?: "triggered";
    triggerName?: string;
    fallbackTime?: number;
  },
): UserEntry {
  const attachments = extractUserAttachments(message);
  const time = message.timestamp ?? options?.fallbackTime;
  return {
    kind: "user",
    id: persistedEntryId(seq),
    seq,
    text: extractMessageText(message.content),
    ...(attachments ? { attachments } : {}),
    ...(options?.source === "triggered" ? { triggered: true as const } : {}),
    ...(options?.source === "triggered" && options.triggerName !== undefined
      ? { triggerName: options.triggerName }
      : {}),
    ...(time !== undefined ? { time } : {}),
  };
}

export function projectAssistantEntry(
  seq: number,
  message: AssistantMessage,
  options?: {
    id?: EntryId;
    streamId?: string;
    existingToolCalls?: ToolCallRef[];
    streaming?: boolean;
    fallbackTime?: number;
  },
): AssistantEntry {
  const text = extractMessageText(message.content);
  const contentToolCalls: ToolCallRef[] = (extractToolCalls(message) ?? []).map((toolCall) => ({
    toolCallId: toolCall.toolCallId,
    toolName: toolCall.toolName,
    args: toolCall.args,
  }));
  const toolCalls = options?.existingToolCalls
    ? mergeToolCalls(options.existingToolCalls, contentToolCalls)
    : contentToolCalls;
  const error: EntryError | undefined = message.stopReason === "error"
    ? {
        message: message.errorMessage ?? "Unknown error",
        code: classifyErrorMessageString(message.errorMessage ?? "Unknown error"),
      }
    : undefined;
  const time = message.timestamp ?? options?.fallbackTime;
  return {
    kind: "assistant",
    id: options?.id ?? persistedEntryId(seq),
    seq,
    text,
    toolCalls,
    ...(options?.streaming !== undefined ? { streaming: options.streaming } : {}),
    ...(options?.streamId !== undefined ? { streamId: options.streamId } : {}),
    ...(message.stopReason !== undefined ? { stopReason: message.stopReason } : {}),
    ...(error ? { error } : {}),
    ...(time !== undefined ? { time } : {}),
  };
}

export function projectToolResultEntry(
  seq: number,
  message: ToolResultMessage,
  options?: {
    fallbackTime?: number;
  },
): ToolResultEntry {
  const time = message.timestamp ?? options?.fallbackTime;
  return {
    kind: "tool-result",
    id: persistedEntryId(seq),
    seq,
    toolCallId: message.toolCallId,
    ...(message.toolName ? { toolName: message.toolName } : {}),
    result: extractMessageText(message.content),
    ...(message.details !== undefined ? { details: message.details } : {}),
    ...(message.isError !== undefined ? { isError: message.isError } : {}),
    ...(time !== undefined ? { time } : {}),
  };
}

export function reduceLiveEvents<T extends ChatEntryState>(
  state: T,
  events: AgentEvent[],
  now: number,
): T {
  let next: ChatEntryState = state;
  for (const event of events) {
    next = event.type === "session_event"
      ? applySessionEvent(next, event.event, now, event.clientId)
      : applyEphemeralEvent(next, event, now);
  }
  return next as T;
}

export function applyPersistedEvents<T extends ChatEntryState>(
  state: T,
  events: ChatSessionEvent[],
  now: number,
): T {
  let next: ChatEntryState = state;
  for (const event of events) {
    next = applySessionEvent(next, event, now);
  }
  return next as T;
}

export function dropTransientProjections<T extends ChatEntryState>(state: T): T {
  let changed = false;
  const entries: ChatEntry[] = [];
  for (const entry of state.entries) {
    if (entry.seq !== undefined || (entry.kind !== "assistant" && entry.kind !== "tool-result")) {
      entries.push(entry);
      continue;
    }
    if (entry.kind === "tool-result" && entry.control !== undefined) {
      if (entry.partialResult !== undefined) {
        changed = true;
        const { partialResult: _partialResult, ...rest } = entry;
        entries.push(rest);
      } else {
        entries.push(entry);
      }
      continue;
    }
    changed = true;
  }
  if (!changed) return state;
  return { ...state, entries, ...pruneRefs(state, entries) } as T;
}

export function reconcileSessionReady<T extends ChatEntryState>(
  state: T,
  lastSeq: number,
  running: boolean,
): T {
  const withCursor = advanceCursor(state, lastSeq);
  if (running) {
    return withCursor.streaming ? withCursor : ({ ...withCursor, streaming: true } as T);
  }
  return clearRun(clearPendingControls(withCursor));
}

export function markRetrying<T extends ChatEntryState>(state: T): T {
  const index = state.entries.length - 1;
  const entry = state.entries[index];
  if (!entry || !isAssistantEntry(entry) || !entry.error) return state;
  const { error: _error, ...rest } = entry;
  const updated: AssistantEntry = { ...rest, streaming: true };
  return { ...state, entries: replaceAt(state.entries, index, updated) } as T;
}

export function clearRun<T extends ChatEntryState>(state: T): T {
  const openIndex = indexOfId(state.entries, state.openStreamId);
  let entries = state.entries;
  if (openIndex >= 0) {
    const entry = entries[openIndex];
    if (isAssistantEntry(entry) && entry.streaming) {
      entries = replaceAt(entries, openIndex, { ...entry, streaming: false });
    }
  }
  return {
    ...state,
    entries,
    openStreamId: null,
    ownerAssistantId: null,
    streaming: false,
  } as T;
}

function applySessionEvent(
  state: ChatEntryState,
  event: ChatSessionEvent,
  now: number,
  clientId?: string,
): ChatEntryState {
  const withCursor = advanceCursor(state, event.seq);
  switch (event.type) {
    case "user/message":
      return applyUserMessage(withCursor, event, now, clientId);
    case "assistant/message":
      return applyAssistantMessage(withCursor, event.seq, event.data.message, now);
    case "tool/result":
      return applyToolResult(withCursor, event.seq, event.data.message, now);
    case "turn/start":
      return {
        ...withCursor,
        streaming: true,
        openStreamId: null,
        ownerAssistantId: null,
      };
    case "turn/end":
      return clearRun(clearPendingControls(withCursor));
    case "turn/retried":
      return removeSeqs(withCursor, new Set(event.data.abandonedSeqs), event.seq);
    case "turn/withdrawn": {
      const removed = removeSeqInterval(withCursor, event.data.seq, event.seq);
      return removed === withCursor && !withCursor.pendingWithdraw
        ? withCursor
        : { ...removed, pendingWithdraw: false };
    }
    case "compaction/applied":
      return withCursor;
    case "control/requested":
      return applyControlRequested(withCursor, event);
    case "control/resolved":
      return applyControlResolved(withCursor, event);
  }
}

function applyEphemeralEvent(
  state: ChatEntryState,
  event: Exclude<AgentEvent, { type: "session_event" }>,
  now: number,
): ChatEntryState {
  switch (event.type) {
    case "assistant_stream":
      return applyAssistantStream(state, event.streamId, event.text, now);
    case "tool_start":
      return upsertEphemeralTool(state, {
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        args: toArgsRecord(event.args),
      }, now);
    case "tool_update":
      return upsertEphemeralTool(state, {
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        args: toArgsRecord(event.args),
        partialResult: event.partialResult,
      }, now);
    case "error":
      return applyError(state, event.message, event.code, now);
  }
}

function applyUserMessage(
  state: ChatEntryState,
  event: Extract<ChatSessionEvent, { type: "user/message" }>,
  now: number,
  clientId?: string,
): ChatEntryState {
  const message = event.data.message;
  const text = isUserMessage(message) ? extractMessageText(message.content) : "";
  const attachments = extractUserAttachments(message);
  const time = (isUserMessage(message) ? message.timestamp : undefined) ?? event.time ?? now;
  const match = event.data.source === "triggered"
    ? {}
    : clientId !== undefined
      ? { clientId }
      : {
          text,
          ...(attachments ? { attachmentPaths: attachments.map((item) => item.path) } : {}),
        };
  const entries = settleUserEntry(
    state.entries,
    {
      seq: event.seq,
      text,
      time,
      ...(attachments ? { attachments } : {}),
      ...(clientId !== undefined ? { clientId } : {}),
      ...(event.data.source === "triggered" ? { source: event.data.source } : {}),
      ...(event.data.source === "triggered" && event.data.triggerName !== undefined
        ? { triggerName: event.data.triggerName }
        : {}),
    },
    match,
  );
  return entries === state.entries ? state : { ...state, entries };
}

function applyAssistantStream(
  state: ChatEntryState,
  streamId: string,
  text: string,
  now: number,
): ChatEntryState {
  const exactIndex = findEntryByStreamId(state.entries, streamId);
  const targetIndex = exactIndex >= 0 ? exactIndex : indexOfId(state.entries, state.openStreamId);
  if (targetIndex >= 0) {
    const entry = state.entries[targetIndex];
    if (!isAssistantEntry(entry)) return state;
    if (
      entry.text === text &&
      entry.streaming === true &&
      entry.streamId === streamId &&
      state.openStreamId === entry.id
    ) {
      return state;
    }
    const updated: AssistantEntry = { ...entry, streamId, text, streaming: true };
    return {
      ...state,
      entries: replaceAt(state.entries, targetIndex, updated),
      openStreamId: updated.id,
      ownerAssistantId: state.ownerAssistantId ?? updated.id,
      streaming: true,
    };
  }
  const entry: AssistantEntry = {
    kind: "assistant",
    id: nextTransientId("s"),
    streamId,
    text,
    toolCalls: [],
    streaming: true,
    time: now,
  };
  return {
    ...state,
    entries: [...state.entries, entry],
    openStreamId: entry.id,
    ownerAssistantId: entry.id,
    streaming: true,
  };
}

function applyAssistantMessage(
  state: ChatEntryState,
  seq: number,
  message: AssistantMessage,
  now: number,
): ChatEntryState {
  const seqIndex = state.entries.findIndex((entry) => entry.seq === seq);
  if (seqIndex >= 0) {
    const previous = state.entries[seqIndex];
    if (!isAssistantEntry(previous)) return state;
    const updated = projectAssistantEntry(seq, message, {
      id: previous.id,
      streamId: previous.streamId,
      existingToolCalls: previous.toolCalls,
      streaming: false,
      fallbackTime: now,
    });
    let entries = replaceAt(state.entries, seqIndex, updated);
    if (state.openStreamId !== null && state.openStreamId !== previous.id) {
      const openIndex = indexOfId(entries, state.openStreamId);
      if (openIndex >= 0 && entries[openIndex].seq === undefined) {
        entries = entries.filter((_, index) => index !== openIndex);
      }
    }
    return {
      ...state,
      entries,
      openStreamId: null,
      ownerAssistantId: previous.id,
    };
  }

  const openIndex = indexOfId(state.entries, state.openStreamId);
  if (openIndex >= 0) {
    const previous = state.entries[openIndex];
    if (isAssistantEntry(previous) && previous.seq === undefined) {
      const updated = projectAssistantEntry(seq, message, {
        id: previous.id,
        streamId: previous.streamId,
        existingToolCalls: previous.toolCalls,
        streaming: false,
        fallbackTime: now,
      });
      return {
        ...state,
        entries: replaceAt(state.entries, openIndex, updated),
        openStreamId: null,
        ownerAssistantId: previous.id,
      };
    }
  }

  const entry = projectAssistantEntry(seq, message, {
    streaming: false,
    fallbackTime: now,
  });
  return {
    ...state,
    entries: [...state.entries, entry],
    openStreamId: null,
    ownerAssistantId: entry.id,
  };
}

function applyToolResult(
  state: ChatEntryState,
  seq: number,
  message: ToolResultMessage,
  now: number,
): ChatEntryState {
  const text = extractMessageText(message.content);
  const time = message.timestamp ?? now;
  const seqIndex = state.entries.findIndex((entry) => entry.seq === seq);
  if (seqIndex >= 0) {
    const previous = state.entries[seqIndex];
    if (previous.kind !== "tool-result") return state;
    const updated: ToolResultEntry = {
      ...previous,
      toolCallId: message.toolCallId,
      ...(previous.toolName || message.toolName ? { toolName: previous.toolName || message.toolName } : {}),
      result: text,
      ...(message.isError !== undefined ? { isError: message.isError } : {}),
      ...(message.details !== undefined ? { details: message.details } : {}),
      time,
    };
    return { ...state, entries: replaceAt(state.entries, seqIndex, updated) };
  }

  const transientIndex = state.entries.findIndex(
    (entry) => entry.kind === "tool-result" && entry.toolCallId === message.toolCallId && entry.seq === undefined,
  );
  if (transientIndex >= 0) {
    const previous = state.entries[transientIndex] as ToolResultEntry;
    const updated: ToolResultEntry = {
      ...previous,
      seq,
      ...(previous.toolName || message.toolName ? { toolName: previous.toolName || message.toolName } : {}),
      result: text,
      ...(message.isError !== undefined ? { isError: message.isError } : {}),
      ...(message.details !== undefined ? { details: message.details } : {}),
      time,
    };
    const entries = attachToolResultOwner(replaceAt(state.entries, transientIndex, updated), transientIndex);
    return { ...state, entries };
  }

  const entry = projectToolResultEntry(seq, message, { fallbackTime: now });
  const entries = attachToolResultOwner([...state.entries, entry], state.entries.length);
  return { ...state, entries };
}

function applyControlRequested(
  state: ChatEntryState,
  event: Extract<ChatSessionEvent, { type: "control/requested" }>,
): ChatEntryState {
  const { requestId, kind, toolCallId, toolName, args } = event.data;
  const existing = state.entries.find(
    (entry) => entry.kind === "tool-result" && entry.control?.requestId === requestId,
  );
  if (existing !== undefined) return state;

  const control: ControlProjection = {
    requestId,
    kind,
    status: "pending",
    seq: event.seq,
  };
  const argsRecord = toArgsRecord(args);
  const index = state.entries.findIndex(
    (entry) => entry.kind === "tool-result" && entry.toolCallId === toolCallId,
  );
  if (index >= 0) {
    const previous = state.entries[index] as ToolResultEntry;
    const updated: ToolResultEntry = {
      ...previous,
      toolName,
      ...(Object.keys(argsRecord).length > 0 ? { args: argsRecord } : {}),
      control,
    };
    return { ...state, entries: replaceAt(state.entries, index, updated) };
  }

  const ownerId = findToolCallOwner(state.entries, toolCallId) ?? state.ownerAssistantId ?? undefined;
  const entry: ToolResultEntry = {
    kind: "tool-result",
    id: toolResultEntryId(toolCallId),
    toolCallId,
    ...(ownerId !== undefined ? { ownerId } : {}),
    toolName,
    ...(Object.keys(argsRecord).length > 0 ? { args: argsRecord } : {}),
    control,
    time: event.time,
  };
  return { ...state, entries: [...state.entries, entry] };
}

function applyControlResolved(
  state: ChatEntryState,
  event: Extract<ChatSessionEvent, { type: "control/resolved" }>,
): ChatEntryState {
  const index = state.entries.findIndex(
    (entry) => entry.kind === "tool-result" && entry.control?.requestId === event.data.requestId,
  );
  if (index < 0) return state;
  const previous = state.entries[index] as ToolResultEntry;
  const controlSeq = previous.control?.seq;
  const control: ControlProjection = event.data.kind === "approval"
    ? {
        requestId: event.data.requestId,
        kind: "approval",
        status: event.data.approved ? "approved" : "rejected",
        ...(controlSeq !== undefined ? { seq: controlSeq } : {}),
        approved: event.data.approved ?? false,
        ...(event.data.reason !== undefined ? { reason: event.data.reason } : {}),
        ...(event.data.aborted !== undefined ? { aborted: event.data.aborted } : {}),
      }
    : {
        requestId: event.data.requestId,
        kind: "question",
        status: event.data.timedOut ? "timeout" : "answered",
        ...(controlSeq !== undefined ? { seq: controlSeq } : {}),
        ...(event.data.answer !== undefined ? { answer: event.data.answer } : {}),
        timedOut: event.data.timedOut ?? false,
        ...(event.data.aborted !== undefined ? { aborted: event.data.aborted } : {}),
      };
  return { ...state, entries: replaceAt(state.entries, index, { ...previous, control }) };
}

interface EphemeralToolPatch {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  partialResult?: unknown;
}

function upsertEphemeralTool(
  state: ChatEntryState,
  patch: EphemeralToolPatch,
  now: number,
): ChatEntryState {
  let entries = state.entries;
  let ownerAssistantId = state.ownerAssistantId;
  const ownerIndex = indexOfId(entries, ownerAssistantId);
  if (ownerIndex < 0 || !isAssistantEntry(entries[ownerIndex])) {
    const fallback = lastAssistantIndex(entries);
    if (fallback >= 0) {
      ownerAssistantId = entries[fallback].id;
    } else {
      const streamId = nextTransientId("s");
      const created: AssistantEntry = {
        kind: "assistant",
        id: streamId,
        streamId,
        text: "",
        toolCalls: [],
        streaming: true,
        time: now,
      };
      entries = [...entries, created];
      ownerAssistantId = created.id;
    }
  }

  const resolvedOwnerIndex = indexOfId(entries, ownerAssistantId);
  const owner = entries[resolvedOwnerIndex];
  if (isAssistantEntry(owner)) {
    const callIndex = owner.toolCalls.findIndex((call) => call.toolCallId === patch.toolCallId);
    const toolCalls = callIndex >= 0
      ? owner.toolCalls.map((call, index) => (
          index === callIndex
            ? { ...call, toolName: patch.toolName, args: patch.args }
            : call
        ))
      : [...owner.toolCalls, { toolCallId: patch.toolCallId, toolName: patch.toolName, args: patch.args }];
    entries = replaceAt(entries, resolvedOwnerIndex, { ...owner, toolCalls });
  }

  const resultIndex = entries.findIndex(
    (entry) => entry.kind === "tool-result" && entry.toolCallId === patch.toolCallId,
  );
  if (resultIndex >= 0) {
    const previous = entries[resultIndex] as ToolResultEntry;
    const updated: ToolResultEntry = {
      ...previous,
      ownerId: ownerAssistantId ?? undefined,
      toolName: patch.toolName,
      args: patch.args,
      ...(patch.partialResult !== undefined ? { partialResult: patch.partialResult } : {}),
    };
    entries = replaceAt(entries, resultIndex, updated);
  } else {
    const created: ToolResultEntry = {
      kind: "tool-result",
      id: toolResultEntryId(patch.toolCallId),
      toolCallId: patch.toolCallId,
      ...(ownerAssistantId !== null ? { ownerId: ownerAssistantId } : {}),
      toolName: patch.toolName,
      args: patch.args,
      ...(patch.partialResult !== undefined ? { partialResult: patch.partialResult } : {}),
      time: now,
    };
    entries = [...entries, created];
  }

  return {
    ...state,
    entries,
    ownerAssistantId,
  };
}

function applyError(
  state: ChatEntryState,
  message: string,
  code: ErrorEntry["code"] | undefined,
  now: number,
): ChatEntryState {
  const resolvedCode = code ?? classifyErrorMessageString(message);
  const keepStreaming = resolvedCode === ErrorEventCode.SessionBusy && state.streaming;
  const error: EntryError = {
    message,
    code: resolvedCode,
    ...(state.pendingWithdraw ? { retrySuppressed: true } : {}),
  };
  const openIndex = indexOfId(state.entries, state.openStreamId);
  if (openIndex >= 0 && !keepStreaming) {
    const entry = state.entries[openIndex];
    if (!isAssistantEntry(entry)) return state;
    const updated: AssistantEntry = { ...entry, streaming: false, error };
    return {
      ...state,
      entries: replaceAt(state.entries, openIndex, updated),
      openStreamId: null,
      ownerAssistantId: entry.id,
      streaming: false,
      pendingWithdraw: false,
    };
  }
  const entry: ErrorEntry = {
    kind: "error",
    id: nextTransientId("x"),
    message,
    code: resolvedCode,
    ...(state.pendingWithdraw ? { retrySuppressed: true } : {}),
    time: now,
  };
  return {
    ...state,
    entries: [...state.entries, entry],
    streaming: keepStreaming ? state.streaming : false,
    pendingWithdraw: false,
  };
}

function findEntryByStreamId(entries: ChatEntry[], streamId: string): number {
  return entries.findIndex(
    (entry) => entry.kind === "assistant" && entry.streamId === streamId && entry.seq === undefined,
  );
}

function lastAssistantIndex(entries: ChatEntry[]): number {
  for (let index = entries.length - 1; index >= 0; index--) {
    if (entries[index].kind === "assistant") return index;
  }
  return -1;
}

function toArgsRecord(args: unknown): Record<string, unknown> {
  return typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
}
