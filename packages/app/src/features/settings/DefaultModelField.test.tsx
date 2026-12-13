import { cleanup, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../../test/render";
import { DefaultModelField } from "./DefaultModelField";
import type { ProviderConfig } from "./types";

const IMAGE_PROVIDERS: Record<string, ProviderConfig> = {
  openai: {
    id: "openai",
    name: "OpenAI",
    auth: { type: "apiKey", envKeys: ["SPHERSE_IMAGE_API_KEY"] },
    models: [
      { id: "gpt-image-2", name: "GPT Image 2", provider: "openai", api: "openai-images", reasoning: false, input: ["text", "image"] },
      { id: "dall-e-3", name: "DALL·E 3", provider: "openai", api: "openai-images", reasoning: false, input: ["text"] },
    ],
  },
};

afterEach(() => {
  cleanup();
});

describe("DefaultModelField image-to-image badge", () => {
  it("shows image-to-image badge only for models with image input when enabled", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <DefaultModelField
        providers={IMAGE_PROVIDERS}
        configured={{ openai: true }}
        value="openai/gpt-image-2"
        onChange={vi.fn()}
        showImageInputBadge
      />,
    );

    const trigger = screen.getByRole("combobox");
    expect(trigger).toHaveTextContent("GPT Image 2");
    expect(trigger).toHaveTextContent("图生图");

    await user.click(trigger);

    const options = await screen.findAllByRole("option");
    const gptOption = options.find((el) => el.textContent?.includes("GPT Image 2"));
    const dalleOption = options.find((el) => el.textContent?.includes("DALL·E 3"));
    expect(gptOption).toHaveTextContent("图生图");
    expect(dalleOption).not.toHaveTextContent("图生图");
  });

  it("does not show image-to-image badge when showImageInputBadge is omitted", () => {
    renderWithProviders(
      <DefaultModelField
        providers={IMAGE_PROVIDERS}
        configured={{ openai: true }}
        value="openai/gpt-image-2"
        onChange={vi.fn()}
      />,
    );

    expect(screen.getByRole("combobox")).not.toHaveTextContent("图生图");
  });
});
