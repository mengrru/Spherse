import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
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

  it("renders collapsible error details for thrown Error instances", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderErrorRoute(new TypeError("Failed to fetch dynamically imported module"));

    expect(screen.getByText("查看错误详情")).toBeTruthy();
    expect(screen.getByText(/TypeError: Failed to fetch dynamically imported module/)).toBeTruthy();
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

  it("resets non-home hash and reloads when clicking go home", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const replace = vi.fn();
    const reload = vi.fn();
    vi.stubGlobal("location", {
      pathname: "/app/",
      search: "?a=1",
      hash: "#wechat_redirect",
      replace,
      reload,
    });

    renderErrorRoute(new Error("boom"));
    fireEvent.click(screen.getByRole("button", { name: "返回项目" }));

    expect(replace).toHaveBeenCalledWith("/app/?a=1#/");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reloads directly when already at home hash", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const replace = vi.fn();
    const reload = vi.fn();
    vi.stubGlobal("location", {
      pathname: "/",
      search: "",
      hash: "#/",
      replace,
      reload,
    });

    renderErrorRoute(new Error("boom"));
    fireEvent.click(screen.getByRole("button", { name: "返回项目" }));

    expect(replace).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
