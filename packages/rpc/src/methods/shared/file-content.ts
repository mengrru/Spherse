import {
  BINARY_SAMPLE_SIZE,
  isBinaryBuffer,
  shouldSkipDirEntry,
  type FsPort,
} from "@spherse/core";

export async function readFileContent(fsPort: FsPort, relPath: string): Promise<{ content: string; binary: boolean }> {
  const bytes = await fsPort.readBinaryFile(relPath);
  const head = bytes.subarray(0, BINARY_SAMPLE_SIZE);
  if (isBinaryBuffer(head)) {
    return { content: "", binary: true };
  }
  const content = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  return { content, binary: false };
}

export async function walkDir(fsPort: FsPort, relativeDir: string, files: string[]): Promise<void> {
  let entries;
  try {
    entries = await fsPort.readdir(relativeDir);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (shouldSkipDirEntry(entry.name)) continue;
    const relativePath = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
    if (entry.isDirectory) {
      await walkDir(fsPort, relativePath, files);
    } else {
      files.push(relativePath);
    }
  }
}
