import YAML from "yaml";
import { nanoid } from "nanoid";
import {
  normalizeDeniedPath,
  normalizeDeniedPaths,
} from "../services/access/denied-paths.js";
import type {
  FloatingPanelAnchor,
  FloatingPanelConfig,
  FloatingPanelDefaultPosition,
  FloatingPanelDefaultSize,
  ProjectConfig,
} from "../types.js";
import { type Logger, createSilentLogger } from "../logger.js";
import {
  NotFoundError,
  ValidationError,
  ProjectConfigNotFoundError,
  ProjectConfigParseError,
} from "../errors.js";
import { categorizePath } from "../services/access/path-category.js";
import type { FileWriteMutex } from "../utils/file-write-mutex.js";
import type { FsPort } from "./fs-port.js";

const WELCOME_PAGE_EXTENSIONS = new Set(["html", "htm", "png", "jpg", "jpeg", "gif", "webp", "svg"]);
const HTML_PAGE_EXTENSIONS = new Set(["html", "htm"]);
const DRIVE_PREFIX_RE = /^[a-zA-Z]:/;
const FLOATING_PANEL_ID_RE = /^[a-zA-Z0-9_-]{1,32}$/;
const MAX_FLOATING_PANEL_NAME_LENGTH = 64;
export const MAX_PROJECT_NAME_LENGTH = 64;
const VALID_FLOATING_PANEL_ANCHORS = new Set<FloatingPanelAnchor>([
  "top-left",
  "top-right",
  "bottom-left",
  "bottom-right",
]);

export const FLOATING_PANEL_LIMITS = {
  maxPanels: 20,
  minWidth: 120,
  minHeight: 80,
  maxDefaultWidth: 2400,
  maxDefaultHeight: 1800,
  maxOffset: 4000,
} as const;

function normalizeProjectPagePath(input: string, extensions: ReadonlySet<string>): string | null {
  const trimmed = input.trim().replace(/\\/g, "/");
  if (
    !trimmed ||
    trimmed === "." ||
    trimmed.startsWith("/") ||
    trimmed.endsWith("/") ||
    DRIVE_PREFIX_RE.test(trimmed) ||
    trimmed.includes("..")
  ) {
    return null;
  }
  const segments = trimmed.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.length === 0) return null;
  const normalized = segments.join("/");
  if (DRIVE_PREFIX_RE.test(normalized)) return null;
  const lower = normalized.toLowerCase();
  if (lower === ".spherse" || lower.startsWith(".spherse/")) return null;
  if (categorizePath(normalized) !== "userFiles") return null;
  const fileName = segments[segments.length - 1];
  const dotIdx = fileName.lastIndexOf(".");
  if (dotIdx <= 0) return null;
  const ext = fileName.slice(dotIdx + 1).toLowerCase();
  if (!extensions.has(ext)) return null;
  return normalized;
}

const normalizeWelcomePagePath = (input: string) => normalizeProjectPagePath(input, WELCOME_PAGE_EXTENSIONS);
const normalizeSidePanelPath = (input: string) => normalizeProjectPagePath(input, HTML_PAGE_EXTENSIONS);
const normalizeFloatingPanelPath = (input: string) => normalizeProjectPagePath(input, HTML_PAGE_EXTENSIONS);

function hasControlChar(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function stripControlCharsToSpace(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    out += code <= 0x1f || code === 0x7f ? " " : input[i];
  }
  return out;
}

export function normalizeProjectName(input: string): string {
  if (typeof input !== "string") {
    throw new ValidationError("Project name must be a string");
  }
  const normalized = input.normalize("NFC");
  if (hasControlChar(normalized)) {
    throw new ValidationError("Project name must not contain control characters");
  }
  const trimmed = normalized.trim();
  if (trimmed.length === 0) {
    throw new ValidationError("Project name cannot be empty");
  }
  if (Array.from(trimmed).length > MAX_PROJECT_NAME_LENGTH) {
    throw new ValidationError(
      `Project name must be at most ${MAX_PROJECT_NAME_LENGTH} characters`,
    );
  }
  return trimmed;
}

export function sanitizeStoredProjectName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = stripControlCharsToSpace(raw.normalize("NFC")).trim();
  if (cleaned.length === 0) return null;
  const truncated = Array.from(cleaned).slice(0, MAX_PROJECT_NAME_LENGTH).join("").trim();
  return truncated.length > 0 ? truncated : null;
}

function normalizeFloatingPanelName(input: string | undefined | null): string | undefined {
  if (input === undefined || input === null) return undefined;
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > MAX_FLOATING_PANEL_NAME_LENGTH) {
    throw new ValidationError(
      `Floating panel name must be at most ${MAX_FLOATING_PANEL_NAME_LENGTH} characters`,
    );
  }
  return trimmed;
}

function normalizeFloatingPanelDefaultSize(
  input: unknown,
  strict: boolean,
): FloatingPanelDefaultSize | undefined {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== "object" || Array.isArray(input)) {
    if (strict) throw new ValidationError("Floating panel defaultSize must be an object");
    return undefined;
  }
  const rec = input as Record<string, unknown>;
  const { width, height } = rec;
  if (
    typeof width !== "number" ||
    !Number.isFinite(width) ||
    typeof height !== "number" ||
    !Number.isFinite(height)
  ) {
    if (strict) {
      throw new ValidationError("Floating panel defaultSize width and height must be finite numbers");
    }
    return undefined;
  }
  const roundedWidth = Math.round(width);
  const roundedHeight = Math.round(height);
  if (
    roundedWidth < FLOATING_PANEL_LIMITS.minWidth ||
    roundedWidth > FLOATING_PANEL_LIMITS.maxDefaultWidth ||
    roundedHeight < FLOATING_PANEL_LIMITS.minHeight ||
    roundedHeight > FLOATING_PANEL_LIMITS.maxDefaultHeight
  ) {
    if (strict) {
      throw new ValidationError(
        `Floating panel defaultSize must be within ${FLOATING_PANEL_LIMITS.minWidth}..${FLOATING_PANEL_LIMITS.maxDefaultWidth} x ${FLOATING_PANEL_LIMITS.minHeight}..${FLOATING_PANEL_LIMITS.maxDefaultHeight}`,
      );
    }
    return undefined;
  }
  return { width: roundedWidth, height: roundedHeight };
}

function normalizeFloatingPanelDefaultPosition(
  input: unknown,
  strict: boolean,
): FloatingPanelDefaultPosition | undefined {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== "object" || Array.isArray(input)) {
    if (strict) throw new ValidationError("Floating panel defaultPosition must be an object");
    return undefined;
  }
  const rec = input as Record<string, unknown>;
  const { anchor, offsetX, offsetY } = rec;
  if (typeof anchor !== "string" || !VALID_FLOATING_PANEL_ANCHORS.has(anchor as FloatingPanelAnchor)) {
    if (strict) {
      throw new ValidationError(
        "Floating panel defaultPosition.anchor must be one of top-left, top-right, bottom-left, bottom-right",
      );
    }
    return undefined;
  }
  const parseOffset = (value: unknown, field: "offsetX" | "offsetY"): number | undefined => {
    if (value === undefined) return undefined;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      if (strict) {
        throw new ValidationError(`Floating panel defaultPosition.${field} must be a finite number`);
      }
      return Number.NaN;
    }
    if (value < 0) {
      if (strict) {
        throw new ValidationError(
          `Floating panel defaultPosition.${field} must be between 0 and ${FLOATING_PANEL_LIMITS.maxOffset}`,
        );
      }
      return Number.NaN;
    }
    const rounded = Math.round(value);
    if (rounded > FLOATING_PANEL_LIMITS.maxOffset) {
      if (strict) {
        throw new ValidationError(
          `Floating panel defaultPosition.${field} must be between 0 and ${FLOATING_PANEL_LIMITS.maxOffset}`,
        );
      }
      return Number.NaN;
    }
    return rounded === 0 ? 0 : rounded;
  };
  const parsedOffsetX = parseOffset(offsetX, "offsetX");
  const parsedOffsetY = parseOffset(offsetY, "offsetY");
  if (Number.isNaN(parsedOffsetX) || Number.isNaN(parsedOffsetY)) {
    return undefined;
  }
  return {
    anchor: anchor as FloatingPanelAnchor,
    ...(parsedOffsetX !== undefined ? { offsetX: parsedOffsetX } : {}),
    ...(parsedOffsetY !== undefined ? { offsetY: parsedOffsetY } : {}),
  };
}

function cloneFloatingPanel(panel: FloatingPanelConfig): FloatingPanelConfig {
  return {
    id: panel.id,
    path: panel.path,
    ...(panel.name !== undefined ? { name: panel.name } : {}),
    ...(panel.hidden === true ? { hidden: true } : {}),
    ...(panel.defaultSize !== undefined ? { defaultSize: { ...panel.defaultSize } } : {}),
    ...(panel.defaultPosition !== undefined ? { defaultPosition: { ...panel.defaultPosition } } : {}),
  };
}

function sanitizeFloatingPanels(raw: unknown): FloatingPanelConfig[] {
  if (!Array.isArray(raw)) return [];
  const result: FloatingPanelConfig[] = [];
  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();

  for (const item of raw) {
    if (result.length >= FLOATING_PANEL_LIMITS.maxPanels) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const candidate = item as Record<string, unknown>;
    if (typeof candidate.id !== "string") continue;
    const id = candidate.id.trim();
    if (!FLOATING_PANEL_ID_RE.test(id) || seenIds.has(id)) continue;
    if (typeof candidate.path !== "string") continue;
    const normalizedPath = normalizeFloatingPanelPath(candidate.path);
    if (!normalizedPath || seenPaths.has(normalizedPath)) continue;

    let name: string | undefined;
    if (typeof candidate.name === "string") {
      const trimmed = candidate.name.trim();
      if (trimmed) {
        name = trimmed.slice(0, MAX_FLOATING_PANEL_NAME_LENGTH);
      }
    }
    const hidden = candidate.hidden === true ? true : undefined;
    const defaultSize = normalizeFloatingPanelDefaultSize(candidate.defaultSize, false);
    const defaultPosition = normalizeFloatingPanelDefaultPosition(candidate.defaultPosition, false);

    seenIds.add(id);
    seenPaths.add(normalizedPath);
    result.push({
      id,
      path: normalizedPath,
      ...(name !== undefined ? { name } : {}),
      ...(hidden ? { hidden: true } : {}),
      ...(defaultSize !== undefined ? { defaultSize } : {}),
      ...(defaultPosition !== undefined ? { defaultPosition } : {}),
    });
  }

  return result;
}

export class ProjectConfigStore {
  private fsPort: FsPort;
  private relConfigPath: string;
  private fileWriteMutex: FileWriteMutex;
  private config: ProjectConfig | null = null;
  private logger: Logger;

  constructor(fsPort: FsPort, relConfigPath: string, fileWriteMutex: FileWriteMutex, logger?: Logger) {
    this.fsPort = fsPort;
    this.relConfigPath = relConfigPath;
    this.fileWriteMutex = fileWriteMutex;
    this.logger = logger ?? createSilentLogger();
  }

  private async writeUnlocked(config: ProjectConfig): Promise<void> {
    await this.fsPort.writeFile(this.relConfigPath, YAML.stringify(config));
    this.config = config;
  }

  async read(): Promise<ProjectConfig> {
    if ((await this.fsPort.stat(this.relConfigPath)) === null) {
      throw new ProjectConfigNotFoundError(`project.yaml not found at ${this.relConfigPath}`);
    }

    const raw = await this.fsPort.readFile(this.relConfigPath);
    let parsed: unknown;
    try {
      parsed = YAML.parse(raw);
    } catch (err) {
      throw new ProjectConfigParseError(
        `project.yaml is not valid YAML at ${this.relConfigPath}: ${(err as Error).message}`,
      );
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new ProjectConfigParseError(`project.yaml is empty or invalid at ${this.relConfigPath}`);
    }
    const loaded = parsed as ProjectConfig;

    if (typeof loaded.id !== "string" || !loaded.id.trim()) {
      const next = { ...loaded, id: nanoid(8) };
      await this.write(next);
      this.logger.info({ id: next.id }, "project id generated for legacy project");
      return next;
    }

    this.config = loaded;
    return loaded;
  }

  async reloadPreservingId(expectedId: string): Promise<ProjectConfig> {
    return this.fileWriteMutex.run(this.relConfigPath, async () => {
      if ((await this.fsPort.stat(this.relConfigPath)) === null) {
        throw new ProjectConfigNotFoundError(`project.yaml not found at ${this.relConfigPath}`);
      }
      const raw = await this.fsPort.readFile(this.relConfigPath);
      const loaded = this.parseConfigYaml(raw);
      if (loaded.id !== expectedId) {
        const next: ProjectConfig = { ...loaded, id: expectedId };
        await this.writeUnlocked(next);
        return next;
      }
      this.config = loaded;
      return loaded;
    });
  }

  async applySyncedYaml(rawYaml: string, expectedId: string): Promise<ProjectConfig> {
    const loaded = this.parseConfigYaml(rawYaml);
    const next: ProjectConfig = { ...loaded, id: expectedId };
    await this.fileWriteMutex.run(this.relConfigPath, () => this.writeUnlocked(next));
    return next;
  }

  private parseConfigYaml(raw: string): ProjectConfig {
    let parsed: unknown;
    try {
      parsed = YAML.parse(raw);
    } catch (err) {
      throw new ProjectConfigParseError(
        `project.yaml is not valid YAML at ${this.relConfigPath}: ${(err as Error).message}`,
      );
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new ProjectConfigParseError(`project.yaml is empty or invalid at ${this.relConfigPath}`);
    }
    return parsed as ProjectConfig;
  }

  async write(config: ProjectConfig): Promise<void> {
    await this.fileWriteMutex.run(this.relConfigPath, () => this.writeUnlocked(config));
  }

  get(): ProjectConfig {
    if (!this.config) throw new Error("Project config not loaded");
    return this.config;
  }

  getProjectId(): string {
    return this.get().id;
  }

  getProjectName(fallbackName: string): string {
    return (
      sanitizeStoredProjectName(this.get().name) ??
      sanitizeStoredProjectName(fallbackName) ??
      "space"
    );
  }

  async updateProjectName(name: string): Promise<{ name: string }> {
    const normalized = normalizeProjectName(name);
    await this.fileWriteMutex.run(this.relConfigPath, async () => {
      await this.writeUnlocked({ ...this.get(), name: normalized });
    });
    return { name: normalized };
  }

  async regenerateProjectId(newId: string): Promise<void> {
    await this.fileWriteMutex.run(this.relConfigPath, async () => {
      const next = { ...this.get(), id: newId };
      await this.writeUnlocked(next);
      this.logger.info({ newId }, "project id regenerated");
    });
  }

  getAiAccessSettings(): { deniedPaths: string[] } {
    return { deniedPaths: [...(this.get().aiAccess?.deniedPaths ?? [])] };
  }

  async updateAiAccessSettings(
    deniedPaths: string[],
  ): Promise<{ deniedPaths: string[] }> {
    for (const deniedPath of deniedPaths) {
      if (!normalizeDeniedPath(deniedPath)) {
        throw new ValidationError(`Invalid AI denied path: ${deniedPath}`);
      }
    }

    const aiAccess = { deniedPaths: normalizeDeniedPaths(deniedPaths) };
    await this.fileWriteMutex.run(this.relConfigPath, async () => {
      await this.writeUnlocked({ ...this.get(), aiAccess });
    });
    return { deniedPaths: [...aiAccess.deniedPaths] };
  }

  getWelcomePageSettings(): { path: string | null } {
    return { path: this.get().welcomePage?.path ?? null };
  }

  async updateWelcomePageSettings(
    welcomePath: string | null,
  ): Promise<{ path: string | null }> {
    let normalized: string | null = null;
    if (welcomePath !== null) {
      normalized = normalizeWelcomePagePath(welcomePath);
      if (!normalized) {
        throw new ValidationError(`Invalid welcome page path: ${welcomePath}`);
      }
    }

    return this.fileWriteMutex.run(this.relConfigPath, async () => {
      if (normalized !== null) {
        await this.writeUnlocked({ ...this.get(), welcomePage: { path: normalized } });
        return { path: normalized };
      }

      const { welcomePage: _, ...rest } = this.get();
      await this.writeUnlocked(rest as ProjectConfig);
      return { path: null };
    });
  }

  getSidePanelSettings(): { path: string | null } {
    return { path: this.get().sidePanel?.path ?? null };
  }

  async updateSidePanelSettings(
    sidePanelPath: string | null,
  ): Promise<{ path: string | null }> {
    let normalized: string | null = null;
    if (sidePanelPath !== null) {
      normalized = normalizeSidePanelPath(sidePanelPath);
      if (!normalized) {
        throw new ValidationError(`Invalid side panel path: ${sidePanelPath}`);
      }
    }

    return this.fileWriteMutex.run(this.relConfigPath, async () => {
      if (normalized !== null) {
        await this.writeUnlocked({ ...this.get(), sidePanel: { path: normalized } });
        return { path: normalized };
      }

      const { sidePanel: _, ...rest } = this.get();
      await this.writeUnlocked(rest as ProjectConfig);
      return { path: null };
    });
  }

  getFloatingPanelSettings(): { panels: FloatingPanelConfig[] } {
    return { panels: sanitizeFloatingPanels(this.get().floatingPanels).map(cloneFloatingPanel) };
  }

  async addFloatingPanel(input: {
    path: string;
    name?: string;
    hidden?: boolean;
    defaultSize?: FloatingPanelDefaultSize;
    defaultPosition?: FloatingPanelDefaultPosition;
  }): Promise<{ panel: FloatingPanelConfig; panels: FloatingPanelConfig[] }> {
    const normalizedPath = normalizeFloatingPanelPath(input.path);
    if (!normalizedPath) {
      throw new ValidationError(`Invalid floating panel path: ${input.path}`);
    }
    const name = normalizeFloatingPanelName(input.name);
    const hidden = input.hidden === true ? true : undefined;
    const defaultSize = normalizeFloatingPanelDefaultSize(input.defaultSize, true);
    const defaultPosition = normalizeFloatingPanelDefaultPosition(input.defaultPosition, true);

    return this.fileWriteMutex.run(this.relConfigPath, async () => {
      const current = sanitizeFloatingPanels(this.get().floatingPanels);
      if (current.length >= FLOATING_PANEL_LIMITS.maxPanels) {
        throw new ValidationError(
          `Maximum of ${FLOATING_PANEL_LIMITS.maxPanels} floating panels allowed`,
        );
      }
      if (current.some((item) => item.path === normalizedPath)) {
        throw new ValidationError(`Duplicate floating panel path: ${normalizedPath}`);
      }

      const existingIds = new Set(current.map((item) => item.id));
      let id = nanoid(8);
      while (existingIds.has(id)) {
        id = nanoid(8);
      }

      const panel: FloatingPanelConfig = {
        id,
        path: normalizedPath,
        ...(name !== undefined ? { name } : {}),
        ...(hidden ? { hidden: true } : {}),
        ...(defaultSize !== undefined ? { defaultSize } : {}),
        ...(defaultPosition !== undefined ? { defaultPosition } : {}),
      };
      const nextPanels = [...current, panel];
      await this.writeUnlocked({ ...this.get(), floatingPanels: nextPanels });
      return {
        panel: cloneFloatingPanel(panel),
        panels: nextPanels.map(cloneFloatingPanel),
      };
    });
  }

  async updateFloatingPanel(
    id: string,
    patch: {
      path?: string;
      name?: string | null;
      hidden?: boolean;
      defaultSize?: FloatingPanelDefaultSize | null;
      defaultPosition?: FloatingPanelDefaultPosition | null;
    },
  ): Promise<{ panel: FloatingPanelConfig; panels: FloatingPanelConfig[] }> {
    const trimmedId = id.trim();
    if (!FLOATING_PANEL_ID_RE.test(trimmedId)) {
      throw new NotFoundError(`Floating panel not found: ${id}`);
    }
    if (
      patch.path === undefined &&
      patch.name === undefined &&
      patch.hidden === undefined &&
      patch.defaultSize === undefined &&
      patch.defaultPosition === undefined
    ) {
      throw new ValidationError(
        "At least one field (path, name, hidden, defaultSize, or defaultPosition) must be provided",
      );
    }

    let normalizedPath: string | undefined;
    if (patch.path !== undefined) {
      const parsed = normalizeFloatingPanelPath(patch.path);
      if (!parsed) {
        throw new ValidationError(`Invalid floating panel path: ${patch.path}`);
      }
      normalizedPath = parsed;
    }

    const hasNamePatch = patch.name !== undefined;
    const normalizedName = hasNamePatch ? normalizeFloatingPanelName(patch.name) : undefined;
    const hasDefaultSizePatch = patch.defaultSize !== undefined;
    const normalizedDefaultSize = hasDefaultSizePatch
      ? normalizeFloatingPanelDefaultSize(patch.defaultSize, true)
      : undefined;
    const hasDefaultPositionPatch = patch.defaultPosition !== undefined;
    const normalizedDefaultPosition = hasDefaultPositionPatch
      ? normalizeFloatingPanelDefaultPosition(patch.defaultPosition, true)
      : undefined;

    return this.fileWriteMutex.run(this.relConfigPath, async () => {
      const current = sanitizeFloatingPanels(this.get().floatingPanels);
      const index = current.findIndex((item) => item.id === trimmedId);
      if (index < 0) {
        throw new NotFoundError(`Floating panel not found: ${id}`);
      }

      const existing = current[index];
      const nextPath = normalizedPath ?? existing.path;
      if (current.some((item, i) => i !== index && item.path === nextPath)) {
        throw new ValidationError(`Duplicate floating panel path: ${nextPath}`);
      }

      const nextName = hasNamePatch ? normalizedName : existing.name;
      const nextHidden = patch.hidden !== undefined ? (patch.hidden ? true : undefined) : existing.hidden;
      const nextDefaultSize = hasDefaultSizePatch ? normalizedDefaultSize : existing.defaultSize;
      const nextDefaultPosition = hasDefaultPositionPatch
        ? normalizedDefaultPosition
        : existing.defaultPosition;

      const updated: FloatingPanelConfig = {
        id: existing.id,
        path: nextPath,
        ...(nextName !== undefined ? { name: nextName } : {}),
        ...(nextHidden ? { hidden: true } : {}),
        ...(nextDefaultSize !== undefined ? { defaultSize: nextDefaultSize } : {}),
        ...(nextDefaultPosition !== undefined ? { defaultPosition: nextDefaultPosition } : {}),
      };
      const nextPanels = current.map((item, i) => (i === index ? updated : item));
      await this.writeUnlocked({ ...this.get(), floatingPanels: nextPanels });
      return {
        panel: cloneFloatingPanel(updated),
        panels: nextPanels.map(cloneFloatingPanel),
      };
    });
  }

  async removeFloatingPanel(
    id: string,
  ): Promise<{ removed: FloatingPanelConfig; panels: FloatingPanelConfig[] }> {
    const trimmedId = id.trim();
    if (!FLOATING_PANEL_ID_RE.test(trimmedId)) {
      throw new NotFoundError(`Floating panel not found: ${id}`);
    }

    return this.fileWriteMutex.run(this.relConfigPath, async () => {
      const current = sanitizeFloatingPanels(this.get().floatingPanels);
      const index = current.findIndex((item) => item.id === trimmedId);
      if (index < 0) {
        throw new NotFoundError(`Floating panel not found: ${id}`);
      }

      const removed = current[index];
      const nextPanels = current.filter((_, i) => i !== index);
      if (nextPanels.length > 0) {
        await this.writeUnlocked({ ...this.get(), floatingPanels: nextPanels });
      } else {
        const { floatingPanels: _, ...rest } = this.get();
        await this.writeUnlocked(rest as ProjectConfig);
      }

      return {
        removed: cloneFloatingPanel(removed),
        panels: nextPanels.map(cloneFloatingPanel),
      };
    });
  }
}
