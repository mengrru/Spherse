export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

export class AccessDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccessDeniedError";
  }
}

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

export class ModelNotConfiguredError extends Error {
  constructor() {
    super("Model is not configured. Please select a model in Settings.");
    this.name = "ModelNotConfiguredError";
  }
}

export class MigrationRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MigrationRequiredError";
  }
}

export class ProjectConfigNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectConfigNotFoundError";
  }
}

export class ProjectConfigParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectConfigParseError";
  }
}

export class VersionConflictError extends Error {
  constructor(public currentVersion: string) {
    super("version conflict");
    this.name = "VersionConflictError";
  }
}

export class ManifestStaleError extends Error {
  constructor(
    public entry: string,
    public kind: "query" | "mutation",
    public validNames: string[],
  ) {
    super(`manifest entry stale: ${entry}`);
    this.name = "ManifestStaleError";
  }
}

export class UnknownEntryError extends Error {
  constructor(
    public entry: string,
    public kind: "query" | "mutation",
    public validNames: string[],
  ) {
    super(`unknown manifest entry: ${entry}`);
    this.name = "UnknownEntryError";
  }
}

export class DataValidationError extends Error {
  constructor(
    message: string,
    public fields: Record<string, string> = {},
  ) {
    super(message);
    this.name = "DataValidationError";
  }
}

export class DataFileCorruptedError extends Error {
  constructor(public file: string) {
    super(`data file corrupted (unparsable JSON): ${file}`);
    this.name = "DataFileCorruptedError";
  }
}

export class ForbiddenKeyError extends Error {
  constructor(public key: string) {
    super(`key with "$" prefix is reserved: ${key}`);
    this.name = "ForbiddenKeyError";
  }
}

export class StoreClosedError extends Error {
  constructor(message = "Store is closed") {
    super(message);
    this.name = "StoreClosedError";
  }
}
