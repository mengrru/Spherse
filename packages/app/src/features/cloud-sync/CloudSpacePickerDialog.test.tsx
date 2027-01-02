import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncListCloudSpacesResponse } from "@spherse/contracts";
import type { GlobalRpcClient } from "../../lib/rpc/typed";
import type { AuthHostApi } from "../../lib/host-bridge";
import { createMockHostBridge } from "../../test/host-bridge";
import { renderWithProviders } from "../../test/render";
import { useAppStore } from "../../stores/app-store";
import { DEFAULT_QUERY_RETRIES, queryClient } from "../../queries/client";
import { CloudSpacePickerDialog } from "./CloudSpacePickerDialog";

function makeAuth(signedIn: boolean): AuthHostApi {
  const state = signedIn
    ? {
        status: "signed-in" as const,
        user: {
          id: "u1",
          email: "u@example.com",
          displayName: "Tester",
          avatarUrl: null,
          provider: "github" as const,
        },
      }
    : { status: "signed-out" as const };
  return {
    getAuthState: vi.fn(async () => state),
    refreshAuthState: vi.fn(async () => state),
    signInWithOAuth: vi.fn(),
    signOut: vi.fn(async () => {}),
    onAuthStateChange: vi.fn(() => () => {}),
    providers: ["github"],
    consumeCallbackNotice: () => null,
  };
}

describe("CloudSpacePickerDialog", () => {
  beforeEach(() => {
    queryClient.clear();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    });
  });

  afterEach(() => {
    cleanup();
    queryClient.clear();
    queryClient.setDefaultOptions({
      queries: { retry: DEFAULT_QUERY_RETRIES, staleTime: Number.POSITIVE_INFINITY },
    });
    useAppStore.setState({ projects: new Map(), activeProjectId: null });
    vi.clearAllMocks();
  });

  it("prompts to sign in when user is signed out", async () => {
    const rpcCall = vi.fn();
    renderWithProviders(
      <CloudSpacePickerDialog
        open={true}
        onOpenChange={vi.fn()}
        rpc={{ call: rpcCall } as unknown as GlobalRpcClient}
      />,
      {
        bridge: createMockHostBridge({ surface: "browser", auth: makeAuth(false) }),
        queryClient,
      },
    );

    expect(await screen.findByText(/请先登录/)).toBeInTheDocument();
    expect(rpcCall).not.toHaveBeenCalled();
  });

  it("retries when auth check or space listing fails", async () => {
    const user = userEvent.setup();
    const getAuthState = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({
        status: "signed-in" as const,
        user: {
          id: "u1",
          email: "u@example.com",
          displayName: "Tester",
          avatarUrl: null,
          provider: "github" as const,
        },
      });
    const rpcCall = vi
      .fn()
      .mockRejectedValueOnce(new Error("server 500"))
      .mockResolvedValueOnce({
        spaces: [],
        quota: {
          usedBytes: 0,
          maxUserBytes: 1_073_741_824,
          maxSpaceBytes: 524_288_000,
          maxFileBytes: 20_971_520,
          spaceCount: 0,
          maxSpacesPerUser: 20,
        },
        boundProjects: {},
      });

    renderWithProviders(
      <CloudSpacePickerDialog
        open={true}
        onOpenChange={vi.fn()}
        rpc={{ call: rpcCall } as unknown as GlobalRpcClient}
      />,
      {
        bridge: createMockHostBridge({
          surface: "browser",
          auth: { ...makeAuth(true), getAuthState },
        }),
        queryClient,
      },
    );

    expect(await screen.findByText("无法检查登录状态，请检查网络后重试。")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));

    expect(await screen.findByText("加载云端空间列表失败")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));

    expect(await screen.findByText(/云端暂无已同步的空间/)).toBeInTheDocument();
  });

  it("lists cloud spaces, opens already-local spaces, and pulls remote spaces into local store", async () => {
    const user = userEvent.setup();
    const listRes: SyncListCloudSpacesResponse = {
      spaces: [
        {
          id: "sp-local",
          name: "Local Bound Space",
          role: "owner",
          headRevision: 2,
          storageBytes: 1024,
          activeFileCount: 3,
          createdAt: "2027-01-01T00:00:00Z",
          updatedAt: "2027-01-02T00:00:00Z",
        },
        {
          id: "sp-remote",
          name: "Remote Only Space",
          role: "owner",
          headRevision: 4,
          storageBytes: 4096,
          activeFileCount: 7,
          createdAt: "2027-01-01T00:00:00Z",
          updatedAt: "2027-01-02T00:00:00Z",
        },
      ],
      quota: {
        usedBytes: 5120,
        maxUserBytes: 1_073_741_824,
        maxSpaceBytes: 524_288_000,
        maxFileBytes: 20_971_520,
        spaceCount: 2,
        maxSpacesPerUser: 20,
      },
      boundProjects: { "sp-local": "p-local" },
    };

    const rpcCall = vi.fn(async (method: string) => {
      if (method === "sync.listCloudSpaces") return listRes;
      if (method === "sync.pullCloudSpace") {
        return { projectId: "p-pulled", projectRoot: "/projects/remote-only", name: "Remote Only Space" };
      }
      return { ok: true };
    });

    const onOpenChange = vi.fn();
    const setLastActiveProject = vi.fn(async () => {});
    const bridge = createMockHostBridge({
      surface: "browser",
      auth: makeAuth(true),
      project: {
        restoreProjects: vi.fn(async () => [
          {
            id: "p-local",
            name: "Local Bound Space",
            path: "/projects/local-bound",
            lastOpened: "2027-01-02T00:00:00Z",
          },
          {
            id: "p-pulled",
            name: "Remote Only Space",
            path: "/projects/remote-only",
            lastOpened: "2027-01-02T00:00:00Z",
          },
        ]),
        setLastActiveProject,
        getLastActiveProject: vi.fn(async () => null),
      },
    });

    renderWithProviders(
      <CloudSpacePickerDialog
        open={true}
        onOpenChange={onOpenChange}
        rpc={{ call: rpcCall } as unknown as GlobalRpcClient}
      />,
      {
        bridge,
        queryClient,
      },
    );

    expect(await screen.findByText("Local Bound Space")).toBeInTheDocument();
    expect(screen.getByText("已在本机")).toBeInTheDocument();
    expect(screen.getByText("Remote Only Space")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "打开" }));
    await waitFor(() => {
      expect(setLastActiveProject).toHaveBeenCalledWith("p-local");
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    onOpenChange.mockClear();
    await user.click(screen.getByRole("button", { name: "拉取并打开" }));
    await waitFor(() => {
      expect(rpcCall).toHaveBeenCalledWith("sync.pullCloudSpace", { cloudSpaceId: "sp-remote" });
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
  });
});
