import { describe, expect, it, vi } from "vitest";
import { createRunConfigFanout } from "../../model-settings/index.js";
import { createLogger, createSessions, toProject } from "./fixtures.js";

describe("createRunConfigFanout", () => {
  it("starts with empty defaults", () => {
    const fanout = createRunConfigFanout({ listProjects: () => [] });
    expect(fanout.defaults()).toStrictEqual({});
  });

  it("fans the default model, sampling and thinking level out to every project and records them", () => {
    const alpha = createSessions();
    const beta = createSessions();
    const listProjects = vi.fn(() => [toProject(alpha), toProject(beta)]);
    const fanout = createRunConfigFanout({ listProjects });

    fanout.onRunConfigChange({ defaultModel: "demo/m1", sampling: { temperature: 0.5 }, thinkingLevel: "low" });

    for (const sessions of [alpha, beta]) {
      expect(sessions.setDefaultModel).toHaveBeenCalledTimes(1);
      expect(sessions.setDefaultModel).toHaveBeenCalledWith("demo/m1");
      expect(sessions.setSampling).toHaveBeenCalledWith({ temperature: 0.5 });
      expect(sessions.setThinkingLevel).toHaveBeenCalledWith("low");
    }
    expect(fanout.defaults()).toStrictEqual({
      defaultModel: "demo/m1",
      sampling: { temperature: 0.5 },
      thinkingLevel: "low",
    });
  });

  it("fans out an empty default model as undefined alongside sampling and thinking level", () => {
    const sessions = createSessions();
    const fanout = createRunConfigFanout({ listProjects: () => [toProject(sessions)] });

    fanout.onRunConfigChange({ defaultModel: "", sampling: { temperature: 0.9 }, thinkingLevel: "off" });

    expect(sessions.setDefaultModel).toHaveBeenCalledWith(undefined);
    expect(sessions.setSampling).toHaveBeenCalledWith({ temperature: 0.9 });
    expect(sessions.setThinkingLevel).toHaveBeenCalledWith("off");
    expect(fanout.defaults()).toStrictEqual({ sampling: { temperature: 0.9 }, thinkingLevel: "off" });
  });

  it("forwards absent sampling and thinking level unconditionally", () => {
    const sessions = createSessions();
    const fanout = createRunConfigFanout({ listProjects: () => [toProject(sessions)] });

    fanout.onRunConfigChange({ defaultModel: "demo/m1", sampling: { temperature: 0.5 }, thinkingLevel: "low" });
    fanout.onRunConfigChange({ defaultModel: "demo/m1" });

    expect(sessions.setSampling).toHaveBeenLastCalledWith(undefined);
    expect(sessions.setThinkingLevel).toHaveBeenLastCalledWith(undefined);
    expect(fanout.defaults()).toStrictEqual({ defaultModel: "demo/m1" });
  });

  it("drops the recorded default model once it becomes empty and clears live projects", () => {
    const sessions = createSessions();
    const fanout = createRunConfigFanout({ listProjects: () => [toProject(sessions)] });

    fanout.onRunConfigChange({ defaultModel: "demo/m1" });
    fanout.onRunConfigChange({ defaultModel: "" });

    expect(sessions.setDefaultModel).toHaveBeenCalledTimes(2);
    expect(sessions.setDefaultModel).toHaveBeenLastCalledWith(undefined);
    expect(fanout.defaults()).toStrictEqual({});
  });

  it("logs a failing project and continues with the remaining projects", () => {
    const alpha = createSessions();
    const beta = createSessions();
    const failure = new Error("project gone");
    alpha.setDefaultModel.mockImplementation(() => {
      throw failure;
    });
    const { logger, error } = createLogger();
    const fanout = createRunConfigFanout({ listProjects: () => [toProject(alpha), toProject(beta)], logger });

    expect(() =>
      fanout.onRunConfigChange({ defaultModel: "demo/m1", sampling: { temperature: 0.5 }, thinkingLevel: "low" }),
    ).not.toThrow();

    expect(beta.setDefaultModel).toHaveBeenCalledWith("demo/m1");
    expect(alpha.setSampling).toHaveBeenCalledWith({ temperature: 0.5 });
    expect(alpha.setThinkingLevel).toHaveBeenCalledWith("low");
    expect(beta.setSampling).toHaveBeenCalledWith({ temperature: 0.5 });
    expect(beta.setThinkingLevel).toHaveBeenCalledWith("low");
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith({ err: failure }, "failed to update default model for project");
  });

  it("isolates each setter so one failure does not skip the others for the same project", () => {
    const sessions = createSessions();
    sessions.setSampling.mockImplementation(() => {
      throw new Error("sampling rejected");
    });
    const { logger, error } = createLogger();
    const fanout = createRunConfigFanout({ listProjects: () => [toProject(sessions)], logger });

    fanout.onRunConfigChange({ defaultModel: "demo/m1", sampling: { temperature: 0.5 }, thinkingLevel: "low" });

    expect(sessions.setDefaultModel).toHaveBeenCalledWith("demo/m1");
    expect(sessions.setThinkingLevel).toHaveBeenCalledWith("low");
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith({ err: expect.any(Error) }, "failed to update sampling for project");
  });

  it("swallows project failures when no logger is given", () => {
    const sessions = createSessions();
    sessions.setThinkingLevel.mockImplementation(() => {
      throw new Error("thinking level rejected");
    });
    const fanout = createRunConfigFanout({ listProjects: () => [toProject(sessions)] });

    expect(() => fanout.onRunConfigChange({ defaultModel: "demo/m1", thinkingLevel: "high" })).not.toThrow();

    expect(sessions.setDefaultModel).toHaveBeenCalledWith("demo/m1");
    expect(sessions.setThinkingLevel).toHaveBeenCalledWith("high");
  });

  it("reads the project list on every change so later projects receive new values", () => {
    const alpha = createSessions();
    const projects = [toProject(alpha)];
    const listProjects = vi.fn(() => projects);
    const fanout = createRunConfigFanout({ listProjects });

    fanout.onRunConfigChange({ defaultModel: "demo/m1" });
    const beta = createSessions();
    projects.push(toProject(beta));
    fanout.onRunConfigChange({ defaultModel: "demo/m2" });

    expect(alpha.setDefaultModel).toHaveBeenLastCalledWith("demo/m2");
    expect(beta.setDefaultModel).toHaveBeenCalledWith("demo/m2");
    expect(listProjects).toHaveBeenCalledTimes(2);
  });

  it("returns a fresh defaults object on every call", () => {
    const fanout = createRunConfigFanout({ listProjects: () => [] });
    fanout.onRunConfigChange({ defaultModel: "demo/m1" });

    const first = fanout.defaults();
    expect(fanout.defaults()).not.toBe(first);
    expect(first).toStrictEqual({ defaultModel: "demo/m1" });
  });
});
