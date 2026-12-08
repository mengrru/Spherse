export function injectHeadScript(html: string, scriptTag: string, marker: string): string {
  if (html.includes(marker)) return html;
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (match) => `${match}${scriptTag}`);
  }
  if (/<html[^>]*>/i.test(html)) {
    return html.replace(/<html[^>]*>/i, (match) => `${match}<head>${scriptTag}</head>`);
  }
  return `${scriptTag}${html}`;
}
