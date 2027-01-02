import { screen, waitFor, fireEvent } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../../test/render";
import { CustomProviderDialog } from "./CustomProviderDialog";
import type { CustomProviderDef } from "@spherse/core";

function renderDialog(props: { open: boolean; initial?: CustomProviderDef } = { open: true }) {
  const onClose = vi.fn();
  const onSubmit = vi.fn();
  renderWithProviders(
    <CustomProviderDialog open={props.open} onClose={onClose} onSubmit={onSubmit} initial={props.initial} />,
  );
  return { onClose, onSubmit };
}

async function fillValidForm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("名称"), "My Provider");
  await user.type(screen.getByLabelText("Base URL"), "https://api.example/v1");
  await user.type(screen.getByLabelText("模型 ID"), "m1, m2\nm3\n\nm1");
}

describe("CustomProviderDialog", () => {
  it("switches the title between add and edit modes", () => {
    renderDialog();
    expect(screen.getByText("添加自定义供应商")).toBeInTheDocument();
  });

  it("shows edit title and prefills fields from initial when open", async () => {
    renderDialog({
      open: true,
      initial: {
        id: "custom-x",
        name: "Existing",
        baseUrl: "https://existing.example",
        models: ["m1", "m2"],
        keyless: false,
        contextWindow: 128000,
        maxTokens: 8192,
      },
    });
    expect(screen.getByText("编辑自定义供应商")).toBeInTheDocument();
    expect(screen.getByLabelText("名称")).toHaveValue("Existing");
    expect(screen.getByLabelText("Base URL")).toHaveValue("https://existing.example");
    expect(screen.getByLabelText("模型 ID")).toHaveValue("m1\nm2");
    expect(screen.getByLabelText("上下文长度")).toHaveValue(128000);
    expect(screen.getByLabelText("最大输出长度")).toHaveValue(8192);
  });

  it("disables Save while required fields are empty and shows errors", async () => {
    const user = userEvent.setup();
    renderDialog();

    const save = screen.getByRole("button", { name: "保存" });
    expect(save).toBeDisabled();

    await user.type(screen.getByLabelText("名称"), "X");
    expect(screen.getByText("请输入 Base URL")).toBeInTheDocument();
    expect(screen.getByText("请至少填写一个模型 ID")).toBeInTheDocument();
    expect(save).toBeDisabled();
  });

  it("rejects a non-http baseUrl", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.type(screen.getByLabelText("名称"), "X");
    await user.type(screen.getByLabelText("Base URL"), "ftp://api.example");
    await user.type(screen.getByLabelText("模型 ID"), "m1");
    expect(screen.getByText("Base URL 必须是合法的 http(s) 地址")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
  });

  it("rejects non-positive-integer limits while empty means default", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.type(screen.getByLabelText("名称"), "X");
    await user.type(screen.getByLabelText("Base URL"), "https://api.example");
    await user.type(screen.getByLabelText("模型 ID"), "m1");
    await user.type(screen.getByLabelText("上下文长度"), "-5");
    expect(screen.getByText("请输入正整数")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();

    await user.clear(screen.getByLabelText("上下文长度"));
    await waitFor(() => expect(screen.queryByText("请输入正整数")).not.toBeInTheDocument());
  });

  it("parses model ids (split on comma/newline, trim, drop empties, dedupe) and submits the def", async () => {
    const user = userEvent.setup();
    const { onSubmit, onClose } = renderDialog();

    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(onSubmit).toHaveBeenCalledWith({
      id: "",
      name: "My Provider",
      baseUrl: "https://api.example/v1",
      models: ["m1", "m2", "m3"],
      keyless: false,
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("preserves initial.id in edit mode and applies the keyless switch", async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderDialog({
      open: true,
      initial: { id: "custom-x", name: "Existing", baseUrl: "https://existing.example", models: ["m1"], keyless: false },
    });

    await user.click(screen.getByRole("switch", { name: "无需 API Key" }));
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(onSubmit).toHaveBeenCalledWith({
      id: "custom-x",
      name: "Existing",
      baseUrl: "https://existing.example",
      models: ["m1"],
      keyless: true,
    });
  });

  it("defaults supportsImageInput to unchecked and submits supportsImageInput: true when enabled via label or switch", async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderDialog();

    const visionSwitch = screen.getByRole("switch", { name: "支持图片输入" });
    expect(visionSwitch).not.toBeChecked();

    await fillValidForm(user);
    await user.click(screen.getByText("支持图片输入"));
    expect(visionSwitch).toBeChecked();
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(onSubmit).toHaveBeenCalledWith({
      id: "",
      name: "My Provider",
      baseUrl: "https://api.example/v1",
      models: ["m1", "m2", "m3"],
      keyless: false,
      supportsImageInput: true,
    });
  });

  it("prefills supportsImageInput: false as unchecked and omits the key on submit", async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderDialog({
      open: true,
      initial: {
        id: "custom-text",
        name: "TextOnly",
        baseUrl: "https://txt.example/v1",
        models: ["t1"],
        keyless: false,
        supportsImageInput: false,
      },
    });

    const visionSwitch = screen.getByRole("switch", { name: "支持图片输入" });
    expect(visionSwitch).not.toBeChecked();

    await user.click(screen.getByRole("button", { name: "保存" }));
    const submitted = onSubmit.mock.calls[0][0] as Record<string, unknown>;
    expect(submitted).toEqual({
      id: "custom-text",
      name: "TextOnly",
      baseUrl: "https://txt.example/v1",
      models: ["t1"],
      keyless: false,
    });
    expect(Object.hasOwn(submitted, "supportsImageInput")).toBe(false);
  });

  it("prefills supportsImageInput in edit mode and omits it when toggled off", async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderDialog({
      open: true,
      initial: {
        id: "custom-vl",
        name: "Vision",
        baseUrl: "https://vl.example/v1",
        models: ["vl-1"],
        keyless: false,
        supportsImageInput: true,
      },
    });

    const visionSwitch = screen.getByRole("switch", { name: "支持图片输入" });
    expect(visionSwitch).toBeChecked();

    await user.click(visionSwitch);
    expect(visionSwitch).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "保存" }));

    const submitted = onSubmit.mock.calls[0][0] as Record<string, unknown>;
    expect(submitted).toEqual({
      id: "custom-vl",
      name: "Vision",
      baseUrl: "https://vl.example/v1",
      models: ["vl-1"],
      keyless: false,
    });
    expect(Object.hasOwn(submitted, "supportsImageInput")).toBe(false);
  });

  it("prefills headers from initial when open", () => {
    renderDialog({
      open: true,
      initial: {
        id: "custom-x",
        name: "Existing",
        baseUrl: "https://existing.example",
        models: ["m1"],
        keyless: false,
        headers: { "X-Custom": "abc", "X-Other": "def" },
      },
    });
    expect(screen.getByLabelText("自定义 Header")).toHaveValue("X-Custom: abc\nX-Other: def");
  });

  it("rejects invalid header lines while empty means none", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.type(screen.getByLabelText("名称"), "X");
    await user.type(screen.getByLabelText("Base URL"), "https://api.example");
    await user.type(screen.getByLabelText("模型 ID"), "m1");
    await user.type(screen.getByLabelText("自定义 Header"), "X-Custom");
    expect(screen.getByText("第 1 行 Header 格式非法：需为非空的 Name: Value")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();

    await user.clear(screen.getByLabelText("自定义 Header"));
    await user.type(screen.getByLabelText("自定义 Header"), "X-Ok: v\nBad Name: v");
    expect(screen.getByText("第 2 行 Header 格式非法：需为非空的 Name: Value")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();

    await user.clear(screen.getByLabelText("自定义 Header"));
    await user.type(screen.getByLabelText("自定义 Header"), "X-Empty:");
    expect(screen.getByText("第 1 行 Header 格式非法：需为非空的 Name: Value")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();

    await user.clear(screen.getByLabelText("自定义 Header"));
    fireEvent.change(screen.getByLabelText("自定义 Header"), {
      target: { value: "X-Ctl: a\x00b" },
    });
    expect(screen.getByText("第 1 行 Header 格式非法：需为非空的 Name: Value")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();

    fireEvent.change(screen.getByLabelText("自定义 Header"), { target: { value: "" } });
    await waitFor(() =>
      expect(screen.queryByText(/^第 \d+ 行 Header 格式非法/)).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled();
  });

  it("parses header lines (split on newline, trim, drop empties, later duplicates win) and submits the def", async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderDialog();

    await fillValidForm(user);
    await user.type(
      screen.getByLabelText("自定义 Header"),
      "  X-Custom:  abc  \n\nX-Dup: first\nX-Dup: second\n",
    );
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(onSubmit).toHaveBeenCalledWith({
      id: "",
      name: "My Provider",
      baseUrl: "https://api.example/v1",
      models: ["m1", "m2", "m3"],
      keyless: false,
      headers: { "X-Custom": "abc", "X-Dup": "second" },
    });
  });

  it("drops headers in edit mode when the field is cleared", async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderDialog({
      open: true,
      initial: {
        id: "custom-x",
        name: "Existing",
        baseUrl: "https://existing.example",
        models: ["m1"],
        keyless: false,
        headers: { "X-Custom": "abc" },
      },
    });

    await user.clear(screen.getByLabelText("自定义 Header"));
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(onSubmit).toHaveBeenCalledWith({
      id: "custom-x",
      name: "Existing",
      baseUrl: "https://existing.example",
      models: ["m1"],
      keyless: false,
    });
  });

  it("constrains dialog height with a scrollable form body and pinned header/footer", () => {
    renderDialog();

    const content = document.querySelector<HTMLElement>('[data-slot="dialog-content"]');
    const header = document.querySelector<HTMLElement>('[data-slot="dialog-header"]');
    const footer = document.querySelector<HTMLElement>('[data-slot="dialog-footer"]');
    const fieldGroup = document.querySelector<HTMLElement>('[data-slot="field-group"]');

    expect(content).toHaveClass("flex", "flex-col", "max-h-[85dvh]", "overflow-hidden");
    expect(header).toHaveClass("shrink-0");
    expect(footer).toHaveClass("shrink-0");
    expect(fieldGroup?.parentElement).toHaveClass("min-h-0", "flex-1", "overflow-y-auto");
  });
});
