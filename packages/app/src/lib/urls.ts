declare global {
  interface ImportMeta {
    readonly env: {
      readonly MODE: string;
      readonly BASE_URL: string;
    };
  }
}

const ABOUT_SITE_ORIGIN = "https://about.spherse.app";
const PROD_WEB_APP_URL = "https://web.spherse.app/";
const DEV_WEB_APP_URL = "https://web-dev.spherse.app/";

const IS_DEV_CLIENT = import.meta.env.MODE === "development";

export const WEB_APP_URL = IS_DEV_CLIENT ? DEV_WEB_APP_URL : PROD_WEB_APP_URL;
export const DOCS_URL = `${ABOUT_SITE_ORIGIN}/docs`;
export const DOWNLOAD_PAGE_URL = `${ABOUT_SITE_ORIGIN}/download`;
