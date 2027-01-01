import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useChatSessionStore } from "../chat/runtime/session-store";
import { createSessionState } from "../chat/runtime/session-state";
import { renderWithProviders } from "../../test/render";
import { DeleteSpaceDialog, type DeleteSpaceDialogProps } from "./DeleteSpaceDialog";

function renderDialog(overrides?: Partial<DeleteSpaceDialogProps>) {
  const onOpenChange = overrides?.onOpenChange ?? vi.fn();
  const onDownloadBackup =
    overrides?.onDownloadBackup ?? vi.fn(async () => ({ filename: "spherse空间备份-Alpha.zip" }));
  const onConfirmDelete = overrides?.onConfirmDelete ?? vi.fn(async () => {});
  const utils = renderWithProviders(
    <DeleteSpaceDialog
      open={overrides?.open ?? true}
      projectId={overrides?.projectId !== undefined ? overrides.projectId : "p1"}
      projectName={overrides?.projectName ?? "Alpha"}
      exporting={overrides?.exporting ?? false}
      onOpenChange={onOpenChange}
      onDownloadBackup={onDownloadBackup}
      onConfirmDelete={onConfirmDelete}
    />,
    { locale: "en" },
  );
  return { ...utils, onOpenChange, onDownloadBackup, onConfirmDelete };
}

afterEach(() => {
  cleanup();
  useChatSessionStore.setState({ sessions: {} });
});

describe("DeleteSpaceDialog", () => {
  it("keeps deletion locked until full backup succeeds and checkbox is confirmed", async () => {
    const user = userEvent.setup();
    const { onDownloadBackup, onConfirmDelete, onOpenChange } = renderDialog();

    const deleteButton = screen.getByRole("button", { name: "Permanently Delete Space" });
    const checkbox = screen.getByRole("checkbox");
    expect(deleteButton).toBeDisabled();
    expect(checkbox).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Download Full Backup" }));

    await waitFor(() => expect(onDownloadBackup).toHaveBeenCalledWith("p1"));
    expect(await screen.findByText("Download started: spherse空间备份-Alpha.zip")).toBeInTheDocument();
    expect(checkbox).toBeEnabled();
    expect(deleteButton).toBeDisabled();

    await user.click(checkbox);
    expect(deleteButton).toBeEnabled();

    await user.click(deleteButton);
    await waitFor(() => expect(onConfirmDelete).toHaveBeenCalledWith("p1", "Alpha"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("shows an inline alert and keeps deletion locked when backup fails, then unlocks on retry", async () => {
    const user = userEvent.setup();
    const onDownloadBackup = vi
      .fn<DeleteSpaceDialogProps["onDownloadBackup"]>()
      .mockRejectedValueOnce(new Error("OPFS read failed"))
      .mockResolvedValueOnce({ filename: "spherse空间备份-Alpha.zip" });
    const { onConfirmDelete } = renderDialog({ onDownloadBackup });

    await user.click(screen.getByRole("button", { name: "Download Full Backup" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Full backup failed: OPFS read failed");
    expect(screen.getByRole("checkbox")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Permanently Delete Space" })).toBeDisabled();
    expect(onConfirmDelete).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Retry Backup Download" }));
    expect(await screen.findByText("Download started: spherse空间备份-Alpha.zip")).toBeInTheDocument();
    expect(screen.getByRole("checkbox")).toBeEnabled();
  });

  it("shows a warning banner when the target space has an active streaming session", () => {
    useChatSessionStore.setState({
      sessions: {
        s1: {
          ...createSessionState("s1", "p1", "a1", 1),
          streaming: true,
        },
      },
    });

    renderDialog();

    expect(screen.getByRole("status")).toHaveTextContent(
      "This space has an active conversation in progress. Deleting it will immediately stop the conversation and permanently erase all data.",
    );
  });

  it("prevents closing while deletion is in flight and lets user retry without re-backing up on delete error", async () => {
    const user = userEvent.setup();
    let rejectDelete!: (err: Error) => void;
    const onConfirmDelete = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectDelete = reject;
        }),
    );
    const { onOpenChange } = renderDialog({ onConfirmDelete });

    await user.click(screen.getByRole("button", { name: "Download Full Backup" }));
    await screen.findByText("Download started: spherse空间备份-Alpha.zip");
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Permanently Delete Space" }));

    expect(screen.getByRole("button", { name: "Deleting…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    rejectDelete(new Error("worker busy"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Failed to delete space: worker busy");
    expect(screen.getByRole("button", { name: "Permanently Delete Space" })).toBeEnabled();
    expect(screen.getByText("Download started: spherse空间备份-Alpha.zip")).toBeInTheDocument();
  });

  it("ignores rapid double-clicks on backup and delete actions while a request is in flight", async () => {
    const user = userEvent.setup();
    let resolveBackup!: (value: { filename: string }) => void;
    const onDownloadBackup = vi.fn(
      () =>
        new Promise<{ filename: string }>((resolve) => {
          resolveBackup = resolve;
        }),
    );
    let resolveDelete!: () => void;
    const onConfirmDelete = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveDelete = resolve;
        }),
    );
    renderDialog({ onDownloadBackup, onConfirmDelete });

    const backupBtn = screen.getByRole("button", { name: "Download Full Backup" });
    fireEvent.click(backupBtn);
    fireEvent.click(backupBtn);
    expect(onDownloadBackup).toHaveBeenCalledTimes(1);

    resolveBackup({ filename: "spherse空间备份-Alpha.zip" });
    await screen.findByText("Download started: spherse空间备份-Alpha.zip");

    await user.click(screen.getByRole("checkbox"));
    const deleteBtn = screen.getByRole("button", { name: "Permanently Delete Space" });
    fireEvent.click(deleteBtn);
    fireEvent.click(deleteBtn);
    expect(onConfirmDelete).toHaveBeenCalledTimes(1);

    resolveDelete();
    await waitFor(() => expect(onConfirmDelete).toHaveBeenCalledTimes(1));
  });
});
