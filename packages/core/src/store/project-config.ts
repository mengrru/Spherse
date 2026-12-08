import YAML from "yaml";
import { nanoid } from "nanoid";
import {
  normalizeDeniedPath,
  normalizeDeniedPaths,
} from "../services/access/denied-paths.js";
import type { ProjectConfig } from "../types.js";
import { type Logger, createSilentLogger } from "../logger.js";
import { ValidationError, ProjectConfigNotFoundError, ProjectConfigParseError } from "../errors.js";
import { categorizePath } from "../services/access/path-category.js";
import type { FileWriteMutex } from "../utils/file-write-mutex.js";
import type { FsPort } from "./fs-port.js";

const WELCOME_PAGE_EXTENSIONS = new Set(["html", "htm", "png", "jpg", "jpeg", "gif", "webp", "svg"]);
const SIDE_PANEL_EXTENSIONS = new Set(["html", "htm"]);
const DRIVE_PREFIX_RE = /^[a-zA-Z]:/;

function normalizeProjectPagePath(input: string, extensions: ReadonlySet<string>): string | null {
  const trimmed = input.trim().replace(/\\/g, "/");
  if (
    !trimmed ||
    trimmed === "." ||
    trimmed.startsWith("/") ||
    DRIVE_PREFIX_RE.test(trimmed) ||
    trimmed.includes("..")
  ) {
    return null;
  }
  const segments = trimmed.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.length === 0) return null;
  const normalized = segments.join("/");
  if (normalized.startsWith("/") || DRIVE_PREFIX_RE.test(normalized)) return null;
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
const normalizeSidePanelPath = (input: string) => normalizeProjectPagePath(input, SIDE_PANEL_EXTENSIONS);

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
}
