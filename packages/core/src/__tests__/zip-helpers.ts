import type AdmZip from "adm-zip";

export function setRawEntryName(zip: AdmZip, entryName: string, rawEntryName: string): void {
  const entry = zip.getEntry(entryName);
  if (!entry) throw new Error(`zip has no entry "${entryName}"`);
  entry.entryName = rawEntryName;
}
