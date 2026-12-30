import { asset } from "@/lib/utils";
import type { TranslationKey } from "../i18n";

export type ShowcaseMedia =
  | {
      type: "image";
      src: string;
    }
  | {
      type: "video";
      src: string;
      poster: string;
    };

export interface CanvasShot {
  id: string;
  media: ShowcaseMedia;
  aspectClass: string;
  frameClass: string;
  objectClass?: string;
}

export interface Slide {
  id: string;
  theme: string;
  accentColor: string;
  titleKey: TranslationKey;
  captionKey: TranslationKey;
  shots: CanvasShot[];
}

export const slides: Slide[] = [
  {
    id: "momo-bbs",
    theme: asset("themes/screenshot-3.css"),
    accentColor: "#ff2d95",
    titleKey: "showcase.world.title",
    captionKey: "showcase.world.caption",
    shots: [
      {
        id: "momo-desktop",
        media: {
          type: "image",
          src: asset("screenshots/carousel-3.png"),
        },
        aspectClass: "aspect-[16/10]",
        frameClass:
          "left-[3%] top-[10%] w-[94%] rotate-[0.6deg] md:left-auto md:right-[3%] md:top-[8.5%] md:w-[68%] md:rotate-[0.9deg]",
      },
      {
        id: "momo-mobile",
        media: {
          type: "image",
          src: asset("screenshots/carousel-mobile-3.png"),
        },
        aspectClass: "aspect-[1206/2622]",
        frameClass:
          "left-[5%] top-[35%] w-[52%] -rotate-[1.4deg] sm:w-[34%] md:left-[4.5%] md:top-[9%] md:w-[21.5%] md:max-w-[300px] md:-rotate-[1.8deg]",
        objectClass: "object-top",
      },
    ],
  },
  {
    id: "journal",
    theme: asset("themes/screenshot-4.css"),
    accentColor: "#c8987e",
    titleKey: "showcase.journal.title",
    captionKey: "showcase.journal.caption",
    shots: [
      {
        id: "journal-desktop",
        media: {
          type: "image",
          src: asset("screenshots/carousel-4.png"),
        },
        aspectClass: "aspect-[16/10]",
        frameClass:
          "left-[3%] top-[10%] w-[94%] -rotate-[0.5deg] md:left-[3.5%] md:top-[8%] md:w-[67.5%] md:-rotate-[0.8deg]",
      },
      {
        id: "journal-mobile",
        media: {
          type: "image",
          src: asset("screenshots/carousel-mobile-4.png"),
        },
        aspectClass: "aspect-[1206/2622]",
        frameClass:
          "right-[5%] top-[35%] w-[52%] rotate-[1.2deg] sm:w-[34%] md:right-[4.5%] md:top-[9.5%] md:w-[21.5%] md:max-w-[300px] md:rotate-[1.5deg]",
        objectClass: "object-top",
      },
    ],
  },
];
