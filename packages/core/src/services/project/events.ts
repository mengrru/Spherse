import type { FsWatchEvent } from "../../store/fs-port.js";
import type { ProjectService } from "./project-service.js";

export interface ProjectUpdatedPayload {
  readonly projectId: string;
  readonly name: string;
}

declare module "cordis" {
  interface Events {
    "fs/changed"(this: ProjectService, event: FsWatchEvent): void;
    "project/updated"(this: ProjectService, payload: ProjectUpdatedPayload): Promise<void> | void;
  }
}
