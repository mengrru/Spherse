export function storageKeyScope(base: string = import.meta.env.BASE_URL): string {
  if (!base || base === "/" || base === "./") return "";
  return `:${base.split("/").filter(Boolean).join("-")}`;
}

export function opfsStorageScope(base: string = import.meta.env.BASE_URL): string {
  if (!base || base === "/" || base === "./") return "";
  return `${base.split("/").filter(Boolean).join("-")}/`;
}

export function assetBase(base: string = import.meta.env.BASE_URL): string {
  if (!base || base === "./") return "/";
  return base.endsWith("/") ? base : `${base}/`;
}
