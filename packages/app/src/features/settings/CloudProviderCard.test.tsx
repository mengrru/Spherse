import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AuthHostApi, CloudAuthState, CloudCreditsState } from "../../lib/host-bridge";
import { createMockHostBridge } from "../../test/host-bridge";
import { renderWithProviders } from "../../test/render";
import { CloudProviderCard } from "./CloudProviderCard";
import type { ProviderConfig } from "./types";

const SPHERSE_CONFIG: ProviderConfig = {
  id: "spherse",
  name: "Spherse",
  auth: { type: "cloud", envKeys: [] },
  models: [
    {
      id: "deepseek-flash",
      name: "DeepSeek V4.1 Flash",
      provider: "spherse",
      api: "openai-completions",
      reasoning: true,
      input: ["text", "image"],
      contextWindow: 1000000,
      maxTokens: 384000,
    },
  ],
};

function createCloudAuthMock(authState: CloudAuthState, creditsState: CloudCreditsState): AuthHostApi {
  const creditListeners = new Set<(state: CloudCreditsState) => void>();
  let currentCredits = creditsState;
  return {
    providers: ["github"],
    getAuthState: vi.fn(async () => authState),
    refreshAuthState: vi.fn(async () => authState),
    onAuthStateChange: vi.fn(() => () => {}),
    signInWithOAuth: vi.fn(),
    signOut: vi.fn(async () => {}),
    consumeCallbackNotice: vi.fn(() => null),
    getCreditsState: vi.fn(() => currentCredits),
    refreshCredits: vi.fn(async () => {
      for (const listener of creditListeners) listener(currentCredits);
      return currentCredits;
    }),
    onCreditsStateChange: vi.fn((cb) => {
      creditListeners.add(cb);
      return () => {
        creditListeners.delete(cb);
      };
    }),
  };
}

describe("CloudProviderCard", () => {
  it("shows sign-in hint without API key input when signed out and opens account tab on click", async () => {
    const user = userEvent.setup();
    const onOpenAccountTab = vi.fn();
    const auth = createCloudAuthMock({ status: "signed-out" }, { status: "idle" });
    const bridge = createMockHostBridge({ surface: "browser", channel: "dev", auth });

    renderWithProviders(
      <CloudProviderCard config={SPHERSE_CONFIG} onOpenAccountTab={onOpenAccountTab} />,
      { bridge },
    );

    expect(await screen.findByText("登录获得免费 DeepSeek 使用额度")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/API/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "登录" }));
    expect(onOpenAccountTab).toHaveBeenCalledTimes(1);
  });

  it("shows remaining credits without API key input when signed in and supports manual refresh", async () => {
    const user = userEvent.setup();
    const auth = createCloudAuthMock(
      {
        status: "signed-in",
        user: { id: "u-1", email: null, displayName: "Ada", avatarUrl: null, provider: "github" },
      },
      {
        status: "loaded",
        balance: {
          balanceMicro: 98_500_000,
          reservedMicro: 0,
          initialGrantMicro: 100_000_000,
          scale: 1_000_000,
          currency: "credits",
        },
      },
    );
    const bridge = createMockHostBridge({ surface: "browser", channel: "dev", auth });

    renderWithProviders(
      <CloudProviderCard config={SPHERSE_CONFIG} onOpenAccountTab={vi.fn()} />,
      { bridge },
    );

    expect(await screen.findByText("98.50 / 100 积分")).toBeInTheDocument();
    expect(screen.getByText("DeepSeek V4.1 Flash")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/API/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "刷新额度" }));
    expect(auth.refreshCredits).toHaveBeenCalledTimes(2);
  });

  it("shows exhausted badge and guidance when balance reaches zero", async () => {
    const auth = createCloudAuthMock(
      {
        status: "signed-in",
        user: { id: "u-1", email: null, displayName: "Ada", avatarUrl: null, provider: "github" },
      },
      {
        status: "loaded",
        balance: {
          balanceMicro: 0,
          reservedMicro: 0,
          initialGrantMicro: 100_000_000,
          scale: 1_000_000,
          currency: "credits",
        },
      },
    );
    const bridge = createMockHostBridge({ surface: "browser", channel: "dev", auth });

    renderWithProviders(
      <CloudProviderCard config={SPHERSE_CONFIG} onOpenAccountTab={vi.fn()} />,
      { bridge },
    );

    expect(await screen.findByText("额度已用尽")).toBeInTheDocument();
    expect(screen.getByText("0.00 / 100 积分")).toBeInTheDocument();
    expect(screen.getByText(/免费额度已用尽/)).toBeInTheDocument();
  });

  it("formats tiny positive micro-credit balances as < 0.01", async () => {
    const auth = createCloudAuthMock(
      {
        status: "signed-in",
        user: { id: "u-1", email: null, displayName: "Ada", avatarUrl: null, provider: "github" },
      },
      {
        status: "loaded",
        balance: {
          balanceMicro: 500,
          reservedMicro: 0,
          initialGrantMicro: 100_000_000,
          scale: 1_000_000,
          currency: "credits",
        },
      },
    );
    const bridge = createMockHostBridge({ surface: "browser", channel: "dev", auth });

    renderWithProviders(
      <CloudProviderCard config={SPHERSE_CONFIG} onOpenAccountTab={vi.fn()} />,
      { bridge },
    );

    expect(await screen.findByText("< 0.01 / 100 积分")).toBeInTheDocument();
  });
});
