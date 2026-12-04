import { afterEach, describe, expect, it } from "vitest";
import type { ModelSettingsRequest } from "@spherse/contracts";
import type { RpcProjectInfo } from "../../../context.js";
import { chatMethods } from "../../../methods/chat.js";
import { connectionMethods } from "../../../methods/connection.js";
import { settingsMethods } from "../../../methods/settings.js";
import { chatGroup } from "../../../methods/chat-group.js";
import { connectionGroup } from "../../../methods/connection-group.js";
import { settingsGlobalGroup } from "../../../methods/settings-global-group.js";
import { createModelSettingsPort, createModelSettingsStore } from "../../../model-settings/index.js";
import { callMethod, createHubMock, createRpcHarness, type ChatAttachmentMock, type RpcHarnessOptions } from "../../../testing.js";
import { appHarnessPool, notSubscribed, subscribedConn } from "./app-test-support.js";

interface WireFrame {
  ok: boolean;
  data?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

function outcome(frame: WireFrame) {
  return frame.ok ? { ok: true as const, data: frame.data } : { ok: false as const, error: frame.error };
}

type AttachmentSpies = Pick<
  ChatAttachmentMock,
  "sendMessage" | "retryLastTurn" | "withdrawLastTurn" | "abort" | "resolveControlRequest"
>;

function forwarded(attachment: AttachmentSpies) {
  return {
    sendMessage: attachment.sendMessage.mock.calls,
    retryLastTurn: attachment.retryLastTurn.mock.calls,
    withdrawLastTurn: attachment.withdrawLastTurn.mock.calls,
    abort: attachment.abort.mock.calls,
    resolveControlRequest: attachment.resolveControlRequest.mock.calls,
  };
}

const SESSION = { projectId: "p1", agentId: "a1", sessionId: "s1" };
const CHAT_SCOPE = "chat:p1:a1:s1";

interface ChatCase {
  label: string;
  method: string;
  params: unknown;
  subscribed: boolean;
  failReady?: boolean;
}

const chatCases: ChatCase[] = [
  { label: "send", method: "chat.send", params: { ...SESSION, content: "hello" }, subscribed: true },
  {
    label: "send with attachments and clientId",
    method: "chat.send",
    params: {
      ...SESSION,
      content: "hi",
      clientId: "c1",
      attachments: [{ type: "image", path: "a.png", mimeType: "image/png" }],
    },
    subscribed: true,
  },
  { label: "send with empty content", method: "chat.send", params: { ...SESSION, content: "" }, subscribed: true },
  { label: "send without subscription", method: "chat.send", params: { ...SESSION, content: "hello" }, subscribed: false },
  { label: "retry", method: "chat.retry", params: SESSION, subscribed: true },
  { label: "withdraw", method: "chat.withdraw", params: SESSION, subscribed: true },
  { label: "abort", method: "chat.abort", params: SESSION, subscribed: true },
  { label: "abort after a failed ready", method: "chat.abort", params: SESSION, subscribed: true, failReady: true },
  {
    label: "approval with a reason",
    method: "chat.resolveControlRequest",
    params: { ...SESSION, requestId: "r1", kind: "approval", approved: false, reason: "no" },
    subscribed: true,
  },
  {
    label: "question",
    method: "chat.resolveControlRequest",
    params: { ...SESSION, requestId: "r2", kind: "question", answer: "yes" },
    subscribed: true,
  },
  {
    label: "approval without a reason",
    method: "chat.resolveControlRequest",
    params: { ...SESSION, requestId: "r3", kind: "approval", approved: true },
    subscribed: true,
  },
  {
    label: "question with an empty answer",
    method: "chat.resolveControlRequest",
    params: { ...SESSION, requestId: "r4", kind: "question", answer: "" },
    subscribed: true,
  },
  { label: "retry without subscription", method: "chat.retry", params: SESSION, subscribed: false },
];

const projects: RpcProjectInfo[] = [
  { id: "p1", name: "alpha", rootPath: "/tmp/alpha", lastOpened: "2026-01-02T00:00:00.000Z" },
  { id: "p2", name: "beta", rootPath: "/tmp/beta" },
];

interface ConnectionCase {
  label: string;
  method: string;
  params: Record<string, unknown>;
  authRequired: boolean;
  appVersion: string;
}

const connectionCases: ConnectionCase[] = [
  { label: "info", method: "connection.info", params: {}, authRequired: false, appVersion: "test" },
  { label: "info with auth", method: "connection.info", params: {}, authRequired: true, appVersion: "1.2.3" },
  { label: "projects", method: "connection.projects", params: {}, authRequired: false, appVersion: "test" },
  { label: "projectInfo hit", method: "connection.projectInfo", params: { projectId: "p1" }, authRequired: false, appVersion: "test" },
  { label: "projectInfo miss", method: "connection.projectInfo", params: { projectId: "nope" }, authRequired: false, appVersion: "test" },
  { label: "projectInfo invalid params", method: "connection.projectInfo", params: { projectId: 7 }, authRequired: false, appVersion: "test" },
];

const request: ModelSettingsRequest = {
  models: {
    text: {
      defaultModel: "openai/gpt-4o",
      providers: { openai: { apiKey: "sk-parity" } },
      sampling: { temperature: 0.2 },
      thinkingLevel: "high",
    },
    image: { defaultModel: "", providers: { zhipu: { apiKey: "sk-image" } } },
  },
  customProviders: [{ id: "demo-parity", name: "Demo", baseUrl: "http://127.0.0.1:9/v1", models: ["m1"], keyless: false }],
};

const settingsCases: Array<{ label: string; method: string; params: unknown }> = [
  { label: "supportedProviders", method: "settings.supportedProviders", params: {} },
  { label: "imageProviders", method: "settings.imageProviders", params: {} },
  { label: "getModels before any update", method: "settings.getModels", params: {} },
  { label: "updateModels", method: "settings.updateModels", params: request },
  { label: "getModels after the update", method: "settings.getModels", params: {} },
  {
    label: "updateModels with an invalid payload",
    method: "settings.updateModels",
    params: { models: { text: { defaultModel: 7, providers: {} }, image: { defaultModel: "" } } },
  },
];

describe("host-level groups answer exactly like the legacy method tables", () => {
  const pool = appHarnessPool();
  afterEach(() => pool.disposeAll());

  it.each(chatCases)("chat: $label", async (testCase) => {
    const legacyHub = createHubMock();
    const legacy = createRpcHarness({ methods: chatMethods, hubMock: legacyHub });
    if (testCase.subscribed) legacy.receive({ type: "sub", id: 90, scope: CHAT_SCOPE });
    let ready = Promise.resolve();
    if (testCase.failReady) {
      ready = Promise.reject(new Error("restore failed"));
      ready.catch(() => {});
      legacyHub.attachments[0].ready = ready;
    }
    const legacyFrame = await callMethod(legacy, testCase.method, testCase.params);

    const current = await pool.create({ groups: [chatGroup] });
    const { conn, attachment } = subscribedConn(ready);
    const frame = await current.call(
      testCase.method,
      testCase.params,
      testCase.subscribed ? conn : notSubscribed,
    );

    expect(outcome(frame)).toEqual(outcome(legacyFrame));
    if (testCase.subscribed) {
      expect(forwarded(attachment)).toEqual(forwarded(legacyHub.attachments[0]));
    }
  });

  it.each(connectionCases)("connection: $label", async (testCase) => {
    const legacyOptions: RpcHarnessOptions = {
      methods: connectionMethods,
      registry: {
        listInfo: () => [...projects],
        getInfo: (projectId: string) => projects.find((info) => info.id === projectId),
      },
      authRequired: testCase.authRequired,
      appVersion: testCase.appVersion,
    };
    const legacyFrame = await callMethod(createRpcHarness(legacyOptions), testCase.method, testCase.params);

    const current = await pool.create({
      groups: [connectionGroup],
      config: {
        authRequired: testCase.authRequired,
        appVersion: testCase.appVersion,
        listProjects: () => [...projects],
        listProjectMethods: () => [],
      },
    });

    expect(outcome(await current.call(testCase.method, testCase.params))).toEqual(outcome(legacyFrame));
  });

  it.each(settingsCases)("settings: $label", async (testCase) => {
    const host = await pool.newHost();
    const store = createModelSettingsStore();
    const modelSettings = createModelSettingsPort({ store, models: host.models });
    const legacyOptions: RpcHarnessOptions = {
      methods: settingsMethods,
      registry: {
        getSupportedProviders: () => host.models.getSupportedProviders(),
        getImageSupportedProviders: () => host.models.getImageSupportedProviders(),
      },
      modelSettings: { ...modelSettings },
    };
    const legacyFrame = await callMethod(createRpcHarness(legacyOptions), testCase.method, testCase.params);

    const current = await pool.attach(host, { groups: [settingsGlobalGroup], config: { modelSettings } });

    expect(outcome(await current.call(testCase.method, testCase.params))).toEqual(outcome(legacyFrame));
  });
});
