import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { GlobalErrorBoundary } from "./GlobalErrorBoundary";

function renderErrorRoute(throwValue: unknown) {
  function Boom(): null {
    throw throwValue;
  }
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: <Boom />,
        errorElement: <GlobalErrorBoundary />,
      },
    ],
    { initialEntries: ["/"] },
  );
  return render(<RouterProvider router={router} />);
}

describe("GlobalErrorBoundary", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("renders collapsible error details for thrown Error instances without duplicating header", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const err = new TypeError("Failed to fetch dynamically imported module");
    err.stack = "TypeError: Failed to fetch dynamically imported module\n    at load (app.js:1:1)";
    renderErrorRoute(err);

    expect(screen.getByText("查看错误详情")).toBeTruthy();
    const pre = screen.getByText(/Failed to fetch dynamically imported module/);
    expect(pre.textContent?.match(/TypeError: Failed to fetch dynamically imported module/g)).toHaveLength(1);
  });

  it("renders status details for router 404 responses", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <div>home</div>,
          errorElement: <GlobalErrorBoundary />,
        },
      ],
      { initialEntries: ["/wechat_redirect"] },
    );
    render(<RouterProvider router={router} />);

    expect(screen.getByText(/404 Not Found/)).toBeTruthy();
  });

  it("resets non-home hash via history.replaceState and reloads when clicking go home", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const replaceState = vi.spyOn(window.history, "replaceState").mockImplementation(() => {});
    const replace = vi.fn();
    const reload = vi.fn();
    vi.stubGlobal("location", {
      pathname: "/app/",
      search: "?a=1",
      hash: "#wechat_redirect",
      replace,
      reload,
    });

    const user = userEvent.setup();
    renderErrorRoute(new Error("boom"));
    await user.click(screen.getByRole("button", { name: "返回项目" }));

    expect(replaceState).toHaveBeenCalledWith(null, "", "/app/?a=1#/");
    expect(replace).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("falls back to location.replace if history.replaceState throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(window.history, "replaceState").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    const replace = vi.fn();
    const reload = vi.fn();
    vi.stubGlobal("location", {
      pathname: "/",
      search: "",
      hash: "#/project/bad",
      replace,
      reload,
    });

    const user = userEvent.setup();
    renderErrorRoute(new Error("boom"));
    await user.click(screen.getByRole("button", { name: "返回项目" }));

    expect(replace).toHaveBeenCalledWith("/#/");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reloads directly when already at home hash", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const replaceState = vi.spyOn(window.history, "replaceState").mockImplementation(() => {});
    const reload = vi.fn();
    vi.stubGlobal("location", {
      pathname: "/",
      search: "",
      hash: "#/",
      replace: vi.fn(),
      reload,
    });

    const user = userEvent.setup();
    renderErrorRoute(new Error("boom"));
    await user.click(screen.getByRole("button", { name: "返回项目" }));

    expect(replaceState).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
