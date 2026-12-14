import { useState } from "react";
import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@spherse/i18n/react";
import type { ConnectPayload } from "@spherse/app/connect-payload";
import { ManualPanel } from "../pages/connect/ManualPanel";

function renderManualPanel(opts?: {
  initialBaseUrl?: string;
  initialToken?: string;
  submitting?: boolean;
  onSubmit?: (conn: ConnectPayload) => void;
  onBack?: () => void;
}) {
  const onSubmit = opts?.onSubmit ?? vi.fn();
  const onBack = opts?.onBack ?? vi.fn();

  function Harness() {
    const [baseUrl, setBaseUrl] = useState(opts?.initialBaseUrl ?? "");
    const [token, setToken] = useState(opts?.initialToken ?? "");
    return (
      <I18nProvider locale="zh-CN">
        <ManualPanel
          baseUrl={baseUrl}
          token={token}
          submitting={opts?.submitting ?? false}
          onBaseUrlChange={setBaseUrl}
          onTokenChange={setToken}
          onBack={onBack}
          onSubmit={onSubmit}
        />
      </I18nProvider>
    );
  }

  return { ...render(<Harness />), onSubmit, onBack };
}

describe("ManualPanel", () => {
  it("masks the token input as password by default and toggles visibility via accessible button", async () => {
    const user = userEvent.setup();
    renderManualPanel({ initialToken: "super-secret" });

    const tokenInput = screen.getByLabelText("访问令牌");
    expect(tokenInput).toHaveAttribute("type", "password");
    expect(tokenInput).toHaveAttribute("autocomplete", "off");

    await user.click(screen.getByRole("button", { name: "显示访问令牌" }));
    expect(tokenInput).toHaveAttribute("type", "text");

    await user.click(screen.getByRole("button", { name: "隐藏访问令牌" }));
    expect(tokenInput).toHaveAttribute("type", "password");
  });

  it("blocks non-loopback plaintext http://, LAN http://, embedded credentials, and malformed URLs with FieldError", async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderManualPanel();

    const baseInput = screen.getByLabelText("服务器地址");
    const tokenInput = screen.getByLabelText("访问令牌");
    const submitBtn = screen.getByRole("button", { name: "连接" });

    expect(submitBtn).toBeDisabled();

    await user.type(tokenInput, "my-token");
    await user.type(baseInput, "http://remote.example.com");
    await user.click(submitBtn);

    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("仅本地地址");
    expect(baseInput).toHaveAttribute("aria-invalid", "true");

    await user.clear(baseInput);
    await user.type(baseInput, "http://192.168.1.50:3000");
    await user.click(submitBtn);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("仅本地地址");

    await user.clear(baseInput);
    await user.type(baseInput, "https://user:pass@example.com");
    await user.click(submitBtn);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("用户名或密码");

    await user.clear(baseInput);
    await user.type(baseInput, "example.com");
    await user.click(submitBtn);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("请输入有效的服务器地址");
  });

  it("submits normalized https:// and loopback http:// URLs", async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderManualPanel();

    const baseInput = screen.getByLabelText("服务器地址");
    const tokenInput = screen.getByLabelText("访问令牌");
    const submitBtn = screen.getByRole("button", { name: "连接" });

    await user.type(baseInput, "  https://App.TryCloudflare.com///  ");
    await user.type(tokenInput, "  tok-123  ");
    await user.click(submitBtn);

    expect(onSubmit).toHaveBeenCalledWith({
      baseUrl: "https://app.trycloudflare.com",
      token: "tok-123",
    });

    await user.clear(baseInput);
    await user.type(baseInput, "http://127.0.0.1:4123/");
    await user.click(submitBtn);

    expect(onSubmit).toHaveBeenLastCalledWith({
      baseUrl: "http://127.0.0.1:4123",
      token: "tok-123",
    });
  });

  it("shows FieldError immediately on blur without requiring form submission", async () => {
    const user = userEvent.setup();
    renderManualPanel();

    const baseInput = screen.getByLabelText("服务器地址");
    await user.type(baseInput, "http://public.example.com");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await user.tab();
    expect(screen.getByRole("alert")).toHaveTextContent("仅本地地址");
    expect(baseInput).toHaveAttribute("aria-invalid", "true");
  });

  it("supports clear buttons and back navigation", async () => {
    const user = userEvent.setup();
    const { onBack } = renderManualPanel({
      initialBaseUrl: "https://demo.example.com",
      initialToken: "secret",
    });

    const clearButtons = screen.getAllByRole("button", { name: "清除" });
    expect(clearButtons).toHaveLength(2);

    await user.click(clearButtons[0]);
    expect(screen.getByLabelText("服务器地址")).toHaveValue("");

    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
