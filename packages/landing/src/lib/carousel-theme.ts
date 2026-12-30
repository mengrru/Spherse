const FALLBACK_SWAP_TIMEOUT_MS = 1500;

let activeLink: HTMLLinkElement | null = null;
let activeHref: string | null = null;
let pendingLink: HTMLLinkElement | null = null;
let pendingHref: string | null = null;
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
  if (pendingHref === href && pendingLink && document.head.contains(pendingLink)) {
    return;
  }
  if (
    pendingHref === null &&
    activeHref === href &&
    activeLink &&
    document.head.contains(activeLink)
  ) {
    return;
  }

  if (pendingLink) {
    pendingLink.remove();
    pendingLink = null;
    pendingHref = null;
  }

  const token = ++swapToken;
  const previous = activeLink;
  const next = document.createElement("link");
  next.rel = "stylesheet";
  next.href = href;
  pendingLink = next;
  pendingHref = href;

  let settled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const cleanup = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    next.removeEventListener("load", onLoad);
    next.removeEventListener("error", onError);
  };

  const onLoad = () => {
    if (settled) return;
    settled = true;
    cleanup();
    if (token !== swapToken) {
      next.remove();
      return;
    }
    pendingLink = null;
    pendingHref = null;
    if (previous && previous !== next) {
      previous.remove();
    }
    activeLink = next;
    activeHref = href;
  };

  const onError = () => {
    if (settled) return;
    settled = true;
    cleanup();
    next.remove();
    if (token === swapToken) {
      pendingLink = null;
      pendingHref = null;
    }
  };

  next.addEventListener("load", onLoad, { once: true });
  next.addEventListener("error", onError, { once: true });
  timer = setTimeout(onLoad, FALLBACK_SWAP_TIMEOUT_MS);
  document.head.appendChild(next);
}

export function resetCarouselThemeForTest(): void {
  activeLink?.remove();
  pendingLink?.remove();
  activeLink = null;
  activeHref = null;
  pendingLink = null;
  pendingHref = null;
  swapToken = 0;
  preloaded.clear();
}
