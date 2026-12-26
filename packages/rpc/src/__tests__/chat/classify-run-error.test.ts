import { describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  ConflictError,
  ModelNotConfiguredError,
  NotFoundError,
  ValidationError,
} from "@spherse/core";
import { ErrorEventCode } from "@spherse/contracts";
import { classifyRunError } from "../../chat/classify-run-error.js";
import { classifyChatErrorMessage } from "../../chat/classify-error-message.js";
import { ChannelClosedError, RuntimeClosedError } from "../../chat/chat-errors.js";

describe("classifyRunError", () => {
  it("classifies ModelNotConfiguredError", () => {
    expect(classifyRunError(new ModelNotConfiguredError())).toBe(
      ErrorEventCode.ModelNotConfigured,
    );
  });

  it("classifies busy ConflictError and ValidationError as SessionBusy, others as Permanent", () => {
    expect(classifyRunError(new ConflictError("Session \"s1\" is already running"))).toBe(
      ErrorEventCode.SessionBusy,
    );
    expect(
      classifyRunError(new ValidationError("Session \"s1\" already has a turn in progress")),
    ).toBe(ErrorEventCode.SessionBusy);
    expect(classifyRunError(new ConflictError("duplicate tool name"))).toBe(
      ErrorEventCode.Permanent,
    );
    expect(classifyRunError(new ValidationError("no failed turn"))).toBe(ErrorEventCode.Permanent);
    expect(classifyRunError(new AccessDeniedError("forbidden"))).toBe(ErrorEventCode.Permanent);
  });

  it("classifies session NotFoundError as SessionNotFound and other NotFoundError as Permanent", () => {
    expect(classifyRunError(new NotFoundError("Session s1 not found"))).toBe(
      ErrorEventCode.SessionNotFound,
    );
    expect(classifyRunError(new NotFoundError('Session "s1" is not active'))).toBe(
      ErrorEventCode.SessionNotFound,
    );
    expect(classifyRunError(new NotFoundError('Session "s1" is not available'))).toBe(
      ErrorEventCode.SessionNotFound,
    );
    expect(classifyRunError(new NotFoundError('No active session "s1"'))).toBe(
      ErrorEventCode.SessionNotFound,
    );
    expect(classifyRunError(new NotFoundError("Attachment file not found"))).toBe(
      ErrorEventCode.Permanent,
    );
  });

  it("classifies 429 and 5xx as transient", () => {
    expect(classifyRunError(withStatus(429))).toBe(ErrorEventCode.Transient);
    expect(classifyRunError(withStatus(500))).toBe(ErrorEventCode.Transient);
    expect(classifyRunError(withStatus(502))).toBe(ErrorEventCode.Transient);
    expect(classifyRunError(withStatus(503))).toBe(ErrorEventCode.Transient);
  });

  it("classifies 402 as insufficient credits", () => {
    expect(classifyRunError(withStatus(402))).toBe(ErrorEventCode.InsufficientCredits);
  });

  it("classifies 401/403 and missing provider api key messages as auth", () => {
    expect(classifyRunError(withStatus(401))).toBe(ErrorEventCode.Auth);
    expect(classifyRunError(withStatus(403))).toBe(ErrorEventCode.Auth);
    expect(classifyRunError(new Error("No API key for provider: spherse"))).toBe(ErrorEventCode.Auth);
  });

  it("classifies 4xx (non-401/403/429) as permanent", () => {
    expect(classifyRunError(withStatus(400))).toBe(ErrorEventCode.Permanent);
    expect(classifyRunError(withStatus(404))).toBe(ErrorEventCode.Permanent);
  });

  it("classifies fetch TypeErrors and network errors as transient while non-network TypeErrors are permanent", () => {
    expect(classifyRunError(new TypeError("fetch failed"))).toBe(ErrorEventCode.Transient);
    expect(classifyRunError(new TypeError("Failed to fetch"))).toBe(ErrorEventCode.Transient);
    expect(classifyRunError(new TypeError("Load failed"))).toBe(ErrorEventCode.Transient);
    expect(classifyRunError(new Error("ETIMEDOUT"))).toBe(ErrorEventCode.Transient);
    expect(classifyRunError(new Error("ECONNRESET"))).toBe(ErrorEventCode.Transient);
    expect(classifyRunError(new TypeError("Cannot read properties of undefined"))).toBe(
      ErrorEventCode.Permanent,
    );
    expect(classifyRunError(new SyntaxError("Unexpected token"))).toBe(ErrorEventCode.Permanent);
    expect(classifyRunError(new RangeError("Maximum call stack size exceeded"))).toBe(
      ErrorEventCode.Permanent,
    );
  });

  it("defaults indeterminate errors to transient", () => {
    expect(classifyRunError(new Error("oops"))).toBe(ErrorEventCode.Transient);
    expect(classifyRunError("string error")).toBe(ErrorEventCode.Transient);
    expect(classifyRunError(null)).toBe(ErrorEventCode.Transient);
  });

  it("reads statusCode alias", () => {
    const err = Object.assign(new Error("rate limited"), { statusCode: 429 });
    expect(classifyRunError(err)).toBe(ErrorEventCode.Transient);
  });

  it("classifies ChannelClosedError and RuntimeClosedError as RuntimeClosed", () => {
    expect(classifyRunError(new ChannelClosedError())).toBe(ErrorEventCode.RuntimeClosed);
    expect(classifyRunError(new RuntimeClosedError())).toBe(ErrorEventCode.RuntimeClosed);
  });
});

describe("classifyChatErrorMessage", () => {
  it("prioritizes network fetch TypeErrors as transient while classifying programming errors as permanent", () => {
    expect(classifyChatErrorMessage("TypeError: fetch failed")).toBe(ErrorEventCode.Transient);
    expect(classifyChatErrorMessage("TypeError: Failed to fetch")).toBe(ErrorEventCode.Transient);
    expect(classifyChatErrorMessage("TypeError: Cannot read properties of null")).toBe(
      ErrorEventCode.Permanent,
    );
    expect(classifyChatErrorMessage("ValidationError: bad params")).toBe(ErrorEventCode.Permanent);
  });

  it("classifies runtime closed, session not found, session busy, and model not configured messages", () => {
    expect(classifyChatErrorMessage('Chat channel for session "s1" is closed')).toBe(
      ErrorEventCode.RuntimeClosed,
    );
    expect(classifyChatErrorMessage("Project runtime is not available")).toBe(
      ErrorEventCode.RuntimeClosed,
    );
    expect(classifyChatErrorMessage("Unknown project")).toBe(ErrorEventCode.RuntimeClosed);
    expect(classifyChatErrorMessage("Server is shutting down")).toBe(ErrorEventCode.RuntimeClosed);
    expect(classifyChatErrorMessage("Session s1 not found")).toBe(ErrorEventCode.SessionNotFound);
    expect(classifyChatErrorMessage('Session "s1" is not active')).toBe(
      ErrorEventCode.SessionNotFound,
    );
    expect(classifyChatErrorMessage('Session "s1" is not available')).toBe(
      ErrorEventCode.SessionNotFound,
    );
    expect(classifyChatErrorMessage('No active session "s1"')).toBe(ErrorEventCode.SessionNotFound);
    expect(classifyChatErrorMessage('Session "s1" already has a turn in progress')).toBe(
      ErrorEventCode.SessionBusy,
    );
    expect(classifyChatErrorMessage("Model is not configured")).toBe(
      ErrorEventCode.ModelNotConfigured,
    );
  });

  it("classifies HTTP 402 and context overflow with try again accurately", () => {
    expect(classifyChatErrorMessage("HTTP 402 Payment Required")).toBe(
      ErrorEventCode.InsufficientCredits,
    );
    expect(
      classifyChatErrorMessage(
        "This model's maximum context length is 128000 tokens. Please reduce the length of the messages and try again.",
      ),
    ).toBe(ErrorEventCode.Permanent);
    expect(classifyChatErrorMessage("prompt is too long, please try again")).toBe(
      ErrorEventCode.Permanent,
    );
  });

  it("matches HTTP 502/503/504 only with HTTP/status context", () => {
    expect(classifyChatErrorMessage("HTTP 502 error")).toBe(ErrorEventCode.Transient);
    expect(classifyChatErrorMessage("status code 503")).toBe(ErrorEventCode.Transient);
    expect(classifyChatErrorMessage("ValidationError: prompt has 502 tokens")).toBe(
      ErrorEventCode.Permanent,
    );
  });
});

function withStatus(status: number): Error {
  return Object.assign(new Error(`HTTP ${status}`), { status });
}
