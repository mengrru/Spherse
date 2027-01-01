declare global {
  interface ImportMeta {
    readonly env: {
      readonly MODE: string;
      readonly BASE_URL: string;
    };
  }
}

const LEGACY_SITE_ORIGIN = "https://spherse.mengru.work";
const ABOUT_SITE_ORIGIN = "https://about.spherse.app";
const DEV_WEB_APP_URL = "https://web-dev.spherse.app/";

const IS_DEV_CLIENT = import.meta.env.MODE === "development";

export const WEB_APP_URL = IS_DEV_CLIENT ? DEV_WEB_APP_URL : `${LEGACY_SITE_ORIGIN}/web/`;
export const DOCS_URL = `${ABOUT_SITE_ORIGIN}/docs`;
export const DOWNLOAD_PAGE_URL = `${ABOUT_SITE_ORIGIN}/download`;
