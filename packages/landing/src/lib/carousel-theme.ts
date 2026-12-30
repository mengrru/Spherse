let activeLink: HTMLLinkElement | null = null;
let currentHref: string | null = null;
let swapToken = 0;
const preloaded = new Set<string>();

export function preloadCarouselThemes(hrefs: readonly string[]): void {
  for (const href of hrefs) {
    if (preloaded.has(href)) continue;
    preloaded.add(href);
    const link = document.createElement("link");
    link.rel = "preload";
    link.as = "style";
    link.href = href;
    document.head.appendChild(link);
  }
}

export function setCarouselTheme(href: string): void {
  if (currentHref === href && activeLink && document.head.contains(activeLink)) return;
  currentHref = href;
  const token = ++swapToken;

  const previous = activeLink;
  const next = document.createElement("link");
  next.rel = "stylesheet";
  next.href = href;

  let settled = false;
  const finalize = () => {
    if (settled) return;
    settled = true;
    if (token !== swapToken) {
      next.remove();
      return;
    }
    if (previous && previous !== next) {
      previous.remove();
    }
    activeLink = next;
  };

  next.addEventListener("load", finalize, { once: true });
  next.addEventListener("error", finalize, { once: true });
  document.head.appendChild(next);
  setTimeout(finalize, 400);
}
