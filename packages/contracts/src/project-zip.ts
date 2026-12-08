export const MAX_PROJECT_ZIP_BYTES = 100 * 1024 * 1024;

export const PROJECT_ZIP_ERROR_CODES = {
  FILE_TOO_LARGE: "file_too_large",
  MISSING_PROJECT_CONFIG: "missing_project_config",
  QUOTA_EXCEEDED: "quota_exceeded",
} as const;

export type ProjectZipErrorCode =
  (typeof PROJECT_ZIP_ERROR_CODES)[keyof typeof PROJECT_ZIP_ERROR_CODES];
