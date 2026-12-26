import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createMockHostBridge } from "../../test/host-bridge";
import { renderWithProviders } from "../../test/render";
import { createMockProjectRpc, createMockResourceClient } from "../../test/rpc";
import { buildCardFromToolResult } from "./model/chat-tool-projection";
import { ImageCardRenderer } from "./ImageCard";

vi.mock("../../lib/use-connection", () => ({
  useProjectRpc: () => createMockProjectRpc(),
  useResourceClient: () => createMockResourceClient(),
}));

describe("ImageCardRenderer error localization", () => {
  it("renders localized error messages for structured errorCode and errorParams", () => {
    renderWithProviders(
      <ImageCardRenderer
        card={{
          type: "image",
          status: "error",
          prompt: "a cat",
          errorCode: "reference_too_many",
          errorParams: { max: 4, count: 6 },
          errorMessage: "raw english fallback",
        }}
      />,
      { bridge: createMockHostBridge(), locale: "en" },
    );

    expect(screen.getByText("Too many reference images: up to 4 supported, got 6.")).toBeInTheDocument();
  });

  it("maps legacy not-configured errorMessage and interpolates provider_error", () => {
    const view = renderWithProviders(
      <ImageCardRenderer
        card={{
          type: "image",
          status: "error",
          prompt: "a cat",
          errorMessage: "not-configured",
        }}
      />,
      { bridge: createMockHostBridge(), locale: "zh-CN" },
    );
    expect(screen.getByText(/尚未配置图片生成模型/)).toBeInTheDocument();
    view.unmount();

    renderWithProviders(
      <ImageCardRenderer
        card={{
          type: "image",
          status: "error",
          prompt: "a cat",
          errorCode: "provider_error",
          errorMessage: "rate limit 429",
        }}
      />,
      { bridge: createMockHostBridge(), locale: "en" },
    );
    expect(screen.getByText("Image generation failed: rate limit 429")).toBeInTheDocument();
  });

  it("projects both modern and legacy error image cards in buildCardFromToolResult", () => {
    const modern = buildCardFromToolResult(
      "generate_image",
      { type: "toolCall", id: "tc1", name: "generate_image", arguments: {} },
      {
        type: "image",
        cardType: "image",
        status: "error",
        prompt: "p",
        errorCode: "no_image_returned",
        errorMessage: "Model did not return image content",
      },
    );
    expect(modern).toMatchObject({
      type: "image",
      status: "error",
      errorCode: "no_image_returned",
    });

    const legacy = buildCardFromToolResult(
      "generate_image",
      { type: "toolCall", id: "tc2", name: "generate_image", arguments: {} },
      {
        type: "image",
        status: "error",
        prompt: "p",
        errorMessage: "not-configured",
      },
    );
    expect(legacy).toMatchObject({
      type: "image",
      status: "error",
      errorMessage: "not-configured",
    });
  });
});
