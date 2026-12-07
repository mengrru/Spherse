export { NodeFsPort } from "./node-fs-port.js";
export { createProject, type CreateProjectOptions } from "./create-project.js";
export type { OpenProjectHandle } from "../host/open-project.js";
export {
  installMarketplaceProjectZip,
  installMarketplaceProjectZipBytes,
} from "./marketplace-project.js";
export { isPathInside, resolveOsPath, type OsPathImpl } from "./os-path.js";
