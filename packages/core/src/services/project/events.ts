import type { FsWatchEvent } from "../../store/fs-port.js";
import type { ProjectService } from "./project-service.js";

declare module "cordis" {
  interface Events {
    "fs/changed"(this: ProjectService, event: FsWatchEvent): void;
  }
}
