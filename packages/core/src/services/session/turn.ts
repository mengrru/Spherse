import { ConflictError } from "../../errors.js";
import type { NamespaceToolSet } from "./events.js";
import type { AnyAgentTool } from "./tool-types.js";

const SAME_NAMESPACE = "same-namespace";

export class ToolNamespaces implements NamespaceToolSet {
  private base: readonly AnyAgentTool[] = [];
  private readonly registry = new Map<string, readonly AnyAgentTool[]>();

  constructor(private readonly commit: (tools: AnyAgentTool[]) => void) {}

  reset(base: readonly AnyAgentTool[]): void {
    this.base = [...base];
    this.registry.clear();
    this.commit([...this.base]);
  }

  replaceNamespace(namespace: string, tools: readonly AnyAgentTool[]): void {
    const next = [...tools];
    const owners = new Map<string, string>();
    for (const tool of this.base) owners.set(tool.name, "a mounted tool");
    for (const [owner, owned] of this.registry) {
      if (owner === namespace) continue;
      for (const tool of owned) owners.set(tool.name, `namespace "${owner}"`);
    }
    for (const tool of next) {
      const holder = owners.get(tool.name);
      if (holder !== undefined) {
        const other = holder === SAME_NAMESPACE ? `another tool in namespace "${namespace}"` : holder;
        throw new ConflictError(`Tool "${tool.name}" in namespace "${namespace}" conflicts with ${other}`);
      }
      owners.set(tool.name, SAME_NAMESPACE);
    }
    if (next.length === 0) {
      this.registry.delete(namespace);
    } else {
      this.registry.set(namespace, next);
    }
    this.commit([...this.base, ...[...this.registry.values()].flat()]);
  }

  toolsOf(namespace: string): readonly AnyAgentTool[] {
    return this.registry.get(namespace) ?? [];
  }

  namespaces(): readonly string[] {
    return [...this.registry.keys()];
  }
}

export class ContextRegions {
  private readonly regions = new Map<string, string>();

  set(kind: string, text: string | null): void {
    if (text === null) {
      this.regions.delete(kind);
    } else {
      this.regions.set(kind, text);
    }
  }

  clear(): void {
    this.regions.clear();
  }

  render(base: string): string {
    const parts = [base];
    for (const kind of [...this.regions.keys()].sort()) {
      parts.push(this.regions.get(kind) ?? "");
    }
    return parts.filter((text) => text.trim() !== "").join("\n\n");
  }
}
