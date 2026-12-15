import { useEffect } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PageTransition } from "./PageTransition";
import {
  resolveAppTransitionKey,
  resolveProjectTransitionKey,
} from "../lib/route-transition";

describe("PageTransition", () => {
  it("alternates animation keyframes on transitionKey change without remounting children", () => {
    const onMount = vi.fn();
    function Child({ label }: { label: string }) {
      useEffect(() => {
        onMount();
      }, []);
      return <span>{label}</span>;
    }

    const { container, rerender } = render(
      <PageTransition transitionKey="/project/p1/chat/s1" duration="view">
        <Child label="first" />
      </PageTransition>,
    );

    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.className).toContain("sp-fade-in-a");
    expect(wrapper.className).toContain("motion-reduce:animate-none");
    expect(onMount).toHaveBeenCalledTimes(1);

    rerender(
      <PageTransition transitionKey="/project/p1/chat/s1" duration="view">
        <Child label="same" />
      </PageTransition>,
    );
    expect(wrapper.className).toContain("sp-fade-in-a");

    rerender(
      <PageTransition transitionKey="/project/p1/chat/s2" duration="view">
        <Child label="second" />
      </PageTransition>,
    );
    expect(wrapper.className).toContain("sp-fade-in-b");
    expect(screen.getByText("second")).toBeInTheDocument();
    expect(onMount).toHaveBeenCalledTimes(1);
  });

  it("supports skipping initial mount animation when animateOnMount is false", () => {
    const { container, rerender } = render(
      <PageTransition transitionKey="a" animateOnMount={false}>
        <div>body</div>
      </PageTransition>,
    );

    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.className).not.toContain("sp-fade-in");

    rerender(
      <PageTransition transitionKey="b" animateOnMount={false}>
        <div>body</div>
      </PageTransition>,
    );
    expect(wrapper.className).toContain("sp-fade-in-b");
  });
});

describe("route transition key resolvers", () => {
  it("groups all project sub-routes under project for top-level transitions", () => {
    expect(resolveAppTransitionKey("/")).toBe("root");
    expect(resolveAppTransitionKey("/project/p1")).toBe("project");
    expect(resolveAppTransitionKey("/project/p1/chat/s1")).toBe("project");
    expect(resolveAppTransitionKey("/project/p1/content")).toBe("project");
  });

  it("strips messageId and normalizes browser url queries for project transitions", () => {
    expect(resolveProjectTransitionKey("/project/p1/chat/s1", "?messageId=42")).toBe(
      "/project/p1/chat/s1",
    );
    expect(resolveProjectTransitionKey("/project/p1/content", "?path=docs%2Fa.md")).toBe(
      "/project/p1/content?path=docs%2Fa.md",
    );
    expect(
      resolveProjectTransitionKey("/project/p1/browser", "?url=http%3A%2F%2Flocalhost%3A3000"),
    ).toBe("/project/p1/browser");
    expect(
      resolveProjectTransitionKey("/project/p1/browser/", "?url=http%3A%2F%2Flocalhost%3A4000"),
    ).toBe("/project/p1/browser");
  });
});
