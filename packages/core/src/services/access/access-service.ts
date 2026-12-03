import { Service, type Context } from "../../cordis.js";
import type { AgentProfile } from "../../types.js";
import { llmAccessPolicy, serverAccessPolicy, type AccessPolicy } from "./access-policy.js";
import type { PathRule } from "./path-category.js";
import type { ProjectService } from "../project/project-service.js";

export class AccessService extends Service {
  static inject = ["project"];

  private readonly home: Context;
  private readonly project: ProjectService;
  private registeredRules: readonly PathRule[] = [];
  private cachedServerPolicy: AccessPolicy | undefined;

  constructor(ctx: Context) {
    super(ctx, "access");
    this.home = ctx;
    this.project = ctx.project;
  }

  register(rule: PathRule): () => void {
    const dispose = this.ctx.effect(() => {
      this.registeredRules = [...this.registeredRules, rule];
      return () => {
        this.registeredRules = this.registeredRules.filter((r) => r !== rule);
      };
    });
    return () => {
      void dispose();
    };
  }

  rules(): readonly PathRule[] {
    return this.registeredRules;
  }

  forAgent(_profile: AgentProfile): AccessPolicy {
    const current = (): AccessPolicy =>
      llmAccessPolicy(this.project.rootPath, this.project.getAiAccessSettings().deniedPaths, this.registeredRules);
    return {
      assertRead: (rel) => current().assertRead(rel),
      assertWrite: (rel) => current().assertWrite(rel),
      assertTransferDest: (rel) => current().assertTransferDest(rel),
      assertMoveSource: (rel) => current().assertMoveSource(rel),
      canRead: (rel) => current().canRead(rel),
      canWrite: (rel) => current().canWrite(rel),
      canTransferDest: (rel) => current().canTransferDest(rel),
      canMoveSource: (rel) => current().canMoveSource(rel),
    };
  }

  serverPolicy(): AccessPolicy {
    this.cachedServerPolicy ??= serverAccessPolicy(this.project.rootPath);
    return this.cachedServerPolicy;
  }
}

declare module "cordis" {
  interface Context {
    access: AccessService;
  }
}
