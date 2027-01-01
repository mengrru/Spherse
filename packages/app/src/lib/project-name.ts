import { MAX_PROJECT_NAME_LENGTH } from "@spherse/contracts";

export type ProjectNameErrorKind = "empty" | "too_long" | "invalid_chars";

export type ProjectNameValidation =
  | { readonly ok: true; readonly value: string; readonly length: number }
  | { readonly ok: false; readonly error: ProjectNameErrorKind; readonly length: number };

function hasControlChar(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function validateProjectName(input: string): ProjectNameValidation {
  const normalized = input.normalize("NFC");
  const trimmed = normalized.trim();
  const length = Array.from(trimmed).length;
  if (hasControlChar(normalized)) {
    return { ok: false, error: "invalid_chars", length };
  }
  if (length === 0) {
    return { ok: false, error: "empty", length: 0 };
  }
  if (length > MAX_PROJECT_NAME_LENGTH) {
    return { ok: false, error: "too_long", length };
  }
  return { ok: true, value: trimmed, length };
}

export function projectNameInitial(name: string): string {
  return (Array.from(name)[0] ?? "").toUpperCase();
}
