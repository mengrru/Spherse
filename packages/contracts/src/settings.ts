import { Type, type Static } from "@sinclair/typebox";

export const MAX_PROJECT_NAME_LENGTH = 64;
export const MAX_FLOATING_PANELS = 20;
export const MIN_FLOATING_PANEL_WIDTH = 120;
export const MIN_FLOATING_PANEL_HEIGHT = 80;
export const MAX_FLOATING_PANEL_DEFAULT_WIDTH = 2400;
export const MAX_FLOATING_PANEL_DEFAULT_HEIGHT = 1800;
export const MAX_FLOATING_PANEL_OFFSET = 4000;

const floatingPanelAnchor = Type.Union([
  Type.Literal("top-left"),
  Type.Literal("top-right"),
  Type.Literal("bottom-left"),
  Type.Literal("bottom-right"),
]);

const floatingPanelDefaultSize = Type.Object({
  width: Type.Number({
    minimum: MIN_FLOATING_PANEL_WIDTH,
    maximum: MAX_FLOATING_PANEL_DEFAULT_WIDTH,
  }),
  height: Type.Number({
    minimum: MIN_FLOATING_PANEL_HEIGHT,
    maximum: MAX_FLOATING_PANEL_DEFAULT_HEIGHT,
  }),
});

const floatingPanelDefaultPosition = Type.Object({
  anchor: floatingPanelAnchor,
  offsetX: Type.Optional(Type.Number({ minimum: 0, maximum: MAX_FLOATING_PANEL_OFFSET })),
  offsetY: Type.Optional(Type.Number({ minimum: 0, maximum: MAX_FLOATING_PANEL_OFFSET })),
});

const floatingPanelConfig = Type.Object({
  id: Type.String(),
  path: Type.String(),
  name: Type.Optional(Type.String()),
  hidden: Type.Optional(Type.Boolean()),
  defaultSize: Type.Optional(floatingPanelDefaultSize),
  defaultPosition: Type.Optional(floatingPanelDefaultPosition),
});

const providerModelItem = Type.Object({
  id: Type.String(),
  name: Type.String(),
  provider: Type.String(),
  api: Type.String(),
  reasoning: Type.Boolean(),
  input: Type.Array(Type.String()),
  contextWindow: Type.Optional(Type.Number()),
  maxTokens: Type.Optional(Type.Number()),
});

const providerCatalogItem = Type.Object({
  id: Type.String(),
  name: Type.String(),
  auth: Type.Object({
    type: Type.Union([
      Type.Literal("apiKey"),
      Type.Literal("external"),
      Type.Literal("cloud"),
      Type.Literal("unknown"),
    ]),
    envKeys: Type.Array(Type.String()),
  }),
  models: Type.Array(providerModelItem),
  custom: Type.Optional(Type.Boolean()),
  keyless: Type.Optional(Type.Boolean()),
  baseUrl: Type.Optional(Type.String()),
});

const samplingParams = Type.Object({
  temperature: Type.Optional(Type.Number()),
  topP: Type.Optional(Type.Number()),
});

const thinkingLevel = Type.Union([
  Type.Literal("off"),
  Type.Literal("low"),
  Type.Literal("medium"),
  Type.Literal("high"),
]);

const customProviderDef = Type.Object({
  id: Type.String(),
  name: Type.String(),
  baseUrl: Type.String(),
  models: Type.Array(Type.String()),
  keyless: Type.Boolean(),
  supportsImageInput: Type.Optional(Type.Boolean()),
  contextWindow: Type.Optional(Type.Number()),
  maxTokens: Type.Optional(Type.Number()),
  headers: Type.Optional(Type.Record(Type.String(), Type.String())),
});

const providerCredentialsWrite = Type.Object({
  apiKey: Type.Optional(Type.String()),
});

const modelGroupPublic = Type.Object({
  defaultModel: Type.String(),
  providers: Type.Record(Type.String(), Type.Object({ configured: Type.Boolean() })),
  sampling: Type.Optional(samplingParams),
  thinkingLevel: Type.Optional(thinkingLevel),
});

const imageGroupPublic = Type.Object({
  defaultModel: Type.String(),
  providers: Type.Record(Type.String(), Type.Object({ configured: Type.Boolean() })),
});

const modelGroupWrite = Type.Object({
  defaultModel: Type.String(),
  providers: Type.Optional(Type.Record(Type.String(), providerCredentialsWrite)),
  sampling: Type.Optional(samplingParams),
  thinkingLevel: Type.Optional(thinkingLevel),
});

const imageGroupWrite = Type.Object({
  defaultModel: Type.String(),
  providers: Type.Optional(Type.Record(Type.String(), providerCredentialsWrite)),
});

export const schemas = {
  providerCatalogItem,
  providerCatalog: Type.Record(Type.String(), providerCatalogItem),
  basicInfoSettingsRequest: Type.Object({
    name: Type.String(),
  }),
  basicInfoSettingsResponse: Type.Object({
    ok: Type.Boolean(),
    name: Type.String(),
  }),
  aiAccessSettingsRequest: Type.Object({
    deniedPaths: Type.Array(Type.String()),
  }),
  aiAccessSettingsResponse: Type.Object({
    ok: Type.Boolean(),
    deniedPaths: Type.Array(Type.String()),
  }),
  welcomePageSettingsRequest: Type.Object({
    path: Type.Union([Type.Null(), Type.String()]),
  }),
  welcomePageSettingsResponse: Type.Object({
    ok: Type.Boolean(),
    path: Type.Union([Type.Null(), Type.String()]),
  }),
  sidePanelSettingsRequest: Type.Object({
    path: Type.Union([Type.Null(), Type.String()]),
  }),
  sidePanelSettingsResponse: Type.Object({
    ok: Type.Boolean(),
    path: Type.Union([Type.Null(), Type.String()]),
  }),
  floatingPanelAnchor,
  floatingPanelDefaultSize,
  floatingPanelDefaultPosition,
  floatingPanelConfig,
  floatingPanelsSettingsResponse: Type.Object({
    ok: Type.Boolean(),
    panels: Type.Array(floatingPanelConfig),
  }),
  floatingPanelAddRequest: Type.Object({
    path: Type.String({ minLength: 1 }),
    name: Type.Optional(Type.String()),
    hidden: Type.Optional(Type.Boolean()),
    defaultSize: Type.Optional(floatingPanelDefaultSize),
    defaultPosition: Type.Optional(floatingPanelDefaultPosition),
  }),
  floatingPanelUpdateRequest: Type.Object({
    id: Type.String({ minLength: 1 }),
    path: Type.Optional(Type.String()),
    name: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    hidden: Type.Optional(Type.Boolean()),
    defaultSize: Type.Optional(Type.Union([floatingPanelDefaultSize, Type.Null()])),
    defaultPosition: Type.Optional(Type.Union([floatingPanelDefaultPosition, Type.Null()])),
  }),
  floatingPanelRemoveRequest: Type.Object({
    id: Type.String({ minLength: 1 }),
  }),
  floatingPanelMutationResponse: Type.Object({
    ok: Type.Boolean(),
    panel: floatingPanelConfig,
    panels: Type.Array(floatingPanelConfig),
  }),
  floatingPanelRemoveResponse: Type.Object({
    ok: Type.Boolean(),
    removed: floatingPanelConfig,
    panels: Type.Array(floatingPanelConfig),
  }),
  themeSettingsRequest: Type.Object({
    content: Type.String(),
  }),
  themeSettingsResponse: Type.Object({
    ok: Type.Boolean(),
    content: Type.String(),
  }),
  modelSettingsRequest: Type.Object({
    models: Type.Object({
      text: modelGroupWrite,
      image: imageGroupWrite,
    }),
    customProviders: Type.Optional(Type.Array(customProviderDef)),
  }),
  modelSettingsResponse: Type.Object({
    models: Type.Object({
      text: modelGroupPublic,
      image: imageGroupPublic,
    }),
    customProviders: Type.Array(customProviderDef),
  }),
} as const;

export type ProviderCatalogItemContract = Static<typeof providerCatalogItem>;
export type ProviderCatalogContract = Static<typeof schemas.providerCatalog>;
export type BasicInfoSettingsRequest = Static<typeof schemas.basicInfoSettingsRequest>;
export type BasicInfoSettingsResponse = Static<typeof schemas.basicInfoSettingsResponse>;
export type AiAccessSettingsRequest = Static<typeof schemas.aiAccessSettingsRequest>;
export type AiAccessSettingsResponse = Static<typeof schemas.aiAccessSettingsResponse>;
export type WelcomePageSettingsRequest = Static<typeof schemas.welcomePageSettingsRequest>;
export type WelcomePageSettingsResponse = Static<typeof schemas.welcomePageSettingsResponse>;
export type SidePanelSettingsRequest = Static<typeof schemas.sidePanelSettingsRequest>;
export type SidePanelSettingsResponse = Static<typeof schemas.sidePanelSettingsResponse>;
export type FloatingPanelAnchorContract = Static<typeof floatingPanelAnchor>;
export type FloatingPanelDefaultSizeContract = Static<typeof floatingPanelDefaultSize>;
export type FloatingPanelDefaultPositionContract = Static<typeof floatingPanelDefaultPosition>;
export type FloatingPanelConfigContract = Static<typeof schemas.floatingPanelConfig>;
export type FloatingPanelsSettingsResponse = Static<typeof schemas.floatingPanelsSettingsResponse>;
export type FloatingPanelAddRequest = Static<typeof schemas.floatingPanelAddRequest>;
export type FloatingPanelUpdateRequest = Static<typeof schemas.floatingPanelUpdateRequest>;
export type FloatingPanelRemoveRequest = Static<typeof schemas.floatingPanelRemoveRequest>;
export type FloatingPanelMutationResponse = Static<typeof schemas.floatingPanelMutationResponse>;
export type FloatingPanelRemoveResponse = Static<typeof schemas.floatingPanelRemoveResponse>;
export type ThemeSettingsRequest = Static<typeof schemas.themeSettingsRequest>;
export type ThemeSettingsResponse = Static<typeof schemas.themeSettingsResponse>;
export type CustomProviderDefContract = Static<typeof customProviderDef>;
export type ModelSettingsRequest = Static<typeof schemas.modelSettingsRequest>;
export type ModelSettingsResponse = Static<typeof schemas.modelSettingsResponse>;
