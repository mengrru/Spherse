import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorEventCode } from "@spherse/contracts";
import { renderWithProviders } from "../../test/render";
import { useAppUiStore } from "../../stores/app-ui-store";
import { ErrorMessageSection } from "./ErrorMessageSection";

function renderError(props: { errorCode?: ErrorEventCode; onRetry?: () => void } = {}) {
  renderWithProviders(
    <ErrorMessageSection error="raw failure text" errorCode={props.errorCode} onRetry={props.onRetry} />,
  );
}

describe("ErrorMessageSection", () => {
  beforeEach(() => {
    useAppUiStore.setState({ settingsModalOpen: false, settingsModalTab: "models" });
  });

  it("collapses the raw error behind the summary trigger and expands on click", async () => {
    const user = userEvent.setup();
    renderError();

    expect(screen.getByRole("button", { name: /回复生成失败/ })).toBeInTheDocument();
    expect(screen.queryByText("raw failure text")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /回复生成失败/ }));
    expect(screen.getByText("raw failure text")).toBeInTheDocument();
  });

  it("renders the model-not-configured hint and open-settings button for that code", async () => {
    const user = userEvent.setup();
    renderError({ errorCode: ErrorEventCode.ModelNotConfigured });

    await user.click(screen.getByRole("button", { name: /回复生成失败/ }));
    expect(screen.getByText(/尚未配置模型/)).toBeInTheDocument();
    expect(screen.queryByText("raw failure text")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "打开设置" }));
    const { useAppUiStore } = await import("../../stores/app-ui-store");
    expect(useAppUiStore.getState().settingsModalOpen).toBe(true);
    expect(useAppUiStore.getState().settingsModalTab).toBe("models");
  });

  it("renders an open-settings button for auth errors that opens the models settings", async () => {
    const user = userEvent.setup();
    renderError({ errorCode: ErrorEventCode.Auth });

    const openSettings = screen.getByRole("button", { name: "打开设置" });
    await user.click(openSettings);

    const { useAppUiStore } = await import("../../stores/app-ui-store");
    expect(useAppUiStore.getState().settingsModalOpen).toBe(true);
    expect(useAppUiStore.getState().settingsModalTab).toBe("models");
  });

  it("does not render the open-settings button for other codes", () => {
    renderError({ errorCode: ErrorEventCode.Transient });
    expect(screen.queryByRole("button", { name: "打开设置" })).not.toBeInTheDocument();
  });

  it("wires the retry button when provided", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    renderError({ onRetry });

    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("expands insufficient-credits error by default, offers open-settings, and hides retry", async () => {
    const user = userEvent.setup();
    renderError({ errorCode: ErrorEventCode.InsufficientCredits, onRetry: vi.fn() });

    expect(screen.getByText(/额度已用尽/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重试" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "打开设置" }));
    const { useAppUiStore } = await import("../../stores/app-ui-store");
    expect(useAppUiStore.getState().settingsModalOpen).toBe(true);
    expect(useAppUiStore.getState().settingsModalTab).toBe("models");
  });

  it("omits the retry button when not provided", () => {
    renderError();
    expect(screen.queryByRole("button", { name: "重试" })).not.toBeInTheDocument();
  });

  it("renders localized messages and hides retry for RuntimeClosed, SessionNotFound, and SessionBusy", async () => {
    const user = userEvent.setup();
    const cases: Array<[ErrorEventCode, RegExp]> = [
      [ErrorEventCode.RuntimeClosed, /连接已关闭/],
      [ErrorEventCode.SessionNotFound, /找不到该会话/],
      [ErrorEventCode.SessionBusy, /正在生成回复/],
    ];
    for (const [code, pattern] of cases) {
      renderError({ errorCode: code, onRetry: vi.fn() });
      const triggers = screen.getAllByRole("button", { name: /回复生成失败/ });
      await user.click(triggers[triggers.length - 1]);
      expect(screen.getByText(pattern)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "重试" })).not.toBeInTheDocument();
    }
  });
});
