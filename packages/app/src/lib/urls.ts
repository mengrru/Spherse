declare global {
  interface ImportMeta {
    readonly env: {
      readonly MODE: string;
      readonly BASE_URL: string;
    };
  }
}

const SITE_ORIGIN = "https://spherse.mengru.work";
const DEV_WEB_APP_URL = "https://web-dev.spherse.app/";

const IS_DEV_CLIENT = import.meta.env.MODE === "development";

export const WEB_APP_URL = IS_DEV_CLIENT ? DEV_WEB_APP_URL : `${SITE_ORIGIN}/web/`;
export const DOCS_URL = `${SITE_ORIGIN}/docs`;
export const DOWNLOAD_PAGE_URL = `${SITE_ORIGIN}/`;
