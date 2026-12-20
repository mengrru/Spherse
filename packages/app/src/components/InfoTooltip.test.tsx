import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";
import { Field, FieldLabel } from "./ui/field";
import { Input } from "./ui/input";
import { InfoTooltip } from "./InfoTooltip";

describe("InfoTooltip", () => {
  it("opens on click/tap, toggles closed on second click, and dismisses on outside click", async () => {
    const user = userEvent.setup();
    render(
      <div>
        <InfoTooltip label="More info">Helpful explanation</InfoTooltip>
        <button type="button">Outside</button>
      </div>,
    );

    const trigger = screen.getByRole("button", { name: "More info" });
    expect(screen.queryByText("Helpful explanation")).not.toBeInTheDocument();

    await user.click(trigger);
    expect(await screen.findByText("Helpful explanation")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Outside" }));
    await waitFor(() => {
      expect(screen.queryByText("Helpful explanation")).not.toBeInTheDocument();
    });

    fireEvent.pointerDown(trigger, { pointerType: "touch" });
    await user.click(trigger);
    expect(await screen.findByText("Helpful explanation")).toBeVisible();

    await user.click(trigger);
    await waitFor(() => {
      expect(screen.queryByText("Helpful explanation")).not.toBeInTheDocument();
    });
  });

  it("opens on mouse hover and closes when unhovering", async () => {
    const user = userEvent.setup();
    render(
      <div>
        <InfoTooltip label="Hover info">Hover explanation</InfoTooltip>
        <span>Elsewhere</span>
      </div>,
    );

    const trigger = screen.getByRole("button", { name: "Hover info" });
    await user.hover(trigger);
    expect(await screen.findByText("Hover explanation")).toBeVisible();

    await user.unhover(trigger);
    await waitFor(() => {
      expect(screen.queryByText("Hover explanation")).not.toBeInTheDocument();
    });
  });

  it("allows clicking interactive links inside the tooltip after tapping", async () => {
    const user = userEvent.setup();
    const onOpenLink = vi.fn();
    render(
      <InfoTooltip label="Provider hint">
        <span>
          See{" "}
          <a
            href="https://example.com"
            onClick={(e) => {
              e.preventDefault();
              onOpenLink();
            }}
          >
            DeepSeek
          </a>
        </span>
      </InfoTooltip>,
    );

    const trigger = screen.getByRole("button", { name: "Provider hint" });
    fireEvent.pointerDown(trigger, { pointerType: "touch" });
    await user.click(trigger);

    const link = await screen.findByRole("link", { name: "DeepSeek" });
    await user.click(link);
    expect(onOpenLink).toHaveBeenCalledTimes(1);
  });

  it("dismisses only the tooltip on Escape or inside-dialog click when nested in a Dialog", async () => {
    const user = userEvent.setup();
    const onDialogOpenChange = vi.fn();
    render(
      <Dialog open={true} onOpenChange={onDialogOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-1.5">
              Settings
              <InfoTooltip label="Security hint">Security details</InfoTooltip>
            </DialogTitle>
          </DialogHeader>
          <p>Dialog body</p>
        </DialogContent>
      </Dialog>,
    );

    await user.click(screen.getByRole("button", { name: "Security hint" }));
    expect(await screen.findByText("Security details")).toBeVisible();

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByText("Security details")).not.toBeInTheDocument();
    });
    expect(onDialogOpenChange).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Security hint" }));
    expect(await screen.findByText("Security details")).toBeVisible();

    await user.click(screen.getByText("Dialog body"));
    await waitFor(() => {
      expect(screen.queryByText("Security details")).not.toBeInTheDocument();
    });
    expect(onDialogOpenChange).not.toHaveBeenCalled();
  });

  it("does not submit enclosing forms or collide with FieldLabel htmlFor", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Field>
          <FieldLabel htmlFor="temp-input">
            Temperature
            <InfoTooltip label="Temperature hint">Controls randomness</InfoTooltip>
          </FieldLabel>
          <Input id="temp-input" />
        </Field>
      </form>,
    );

    await user.click(screen.getByText("Temperature"));
    expect(screen.getByRole("textbox")).toHaveFocus();
    expect(screen.queryByText("Controls randomness")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Temperature hint" }));
    expect(await screen.findByText("Controls randomness")).toBeVisible();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
