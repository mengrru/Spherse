import { describe, expect, it } from "vitest";
import { ErrorEventCode } from "@spherse/contracts";
import { classifyErrorMessageString } from "./classify-error";

describe("classifyErrorMessageString", () => {
  it("classifies transient signals", () => {
    expect(classifyErrorMessageString("Rate limit exceeded")).toBe(ErrorEventCode.Transient);
    expect(classifyErrorMessageString("429 Too Many Requests")).toBe(ErrorEventCode.Transient);
    expect(classifyErrorMessageString("Request timed out")).toBe(ErrorEventCode.Transient);
    expect(classifyErrorMessageString("fetch failed")).toBe(ErrorEventCode.Transient);
    expect(classifyErrorMessageString("the server is overloaded")).toBe(ErrorEventCode.Transient);
    expect(classifyErrorMessageString("Service Unavailable")).toBe(ErrorEventCode.Transient);
  });

  it("classifies permanent overflow errors before transient", () => {
    expect(classifyErrorMessageString("prompt is too long: 213462 tokens")).toBe(ErrorEventCode.Permanent);
    expect(classifyErrorMessageString("Your input exceeds the context window")).toBe(ErrorEventCode.Permanent);
    expect(classifyErrorMessageString("exceeded model token limit")).toBe(ErrorEventCode.Permanent);
  });

  it("classifies 402 and insufficient credits signals", () => {
    expect(classifyErrorMessageString('402: {"code":"insufficient_credits","message":"exhausted"}')).toBe(
      ErrorEventCode.InsufficientCredits,
    );
    expect(classifyErrorMessageString("Your free Spherse credits have been exhausted.")).toBe(
      ErrorEventCode.InsufficientCredits,
    );
  });

  it("classifies auth signals", () => {
    expect(classifyErrorMessageString("invalid api key")).toBe(ErrorEventCode.Auth);
    expect(classifyErrorMessageString("unauthorized access")).toBe(ErrorEventCode.Auth);
    expect(classifyErrorMessageString("401 Unauthorized")).toBe(ErrorEventCode.Auth);
    expect(classifyErrorMessageString("forbidden")).toBe(ErrorEventCode.Auth);
    expect(classifyErrorMessageString("No API key for provider: spherse")).toBe(ErrorEventCode.Auth);
  });

  it("classifies permanent hints", () => {
    expect(classifyErrorMessageString("invalid model")).toBe(ErrorEventCode.Permanent);
    expect(classifyErrorMessageString("unsupported request")).toBe(ErrorEventCode.Permanent);
  });

  it("defaults indeterminate errors to transient", () => {
    expect(classifyErrorMessageString("something went wrong")).toBe(ErrorEventCode.Transient);
    expect(classifyErrorMessageString("")).toBe(ErrorEventCode.Transient);
  });
});
