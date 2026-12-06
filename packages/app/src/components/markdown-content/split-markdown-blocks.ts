const TOP_BACKTICK_FENCE = /^ {0,3}(`{3,})[^`]*$/;
const TOP_TILDE_FENCE = /^ {0,3}(~{3,}).*$/;
const LIST_BACKTICK_FENCE = /^ *(`{3,})[^`]*$/;
const LIST_TILDE_FENCE = /^ *(~{3,}).*$/;
const TOP_CLOSE_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const LIST_CLOSE_FENCE = /^ *(`{3,}|~{3,})[ \t]*$/;
const LIST_ITEM_START = /^ {0,3}(?:[-*+]|\d+[.)])\s/;
const INCOMPLETE_LIST_PREFIX = /^ {0,3}(?:[-*+]|\d+[.)]?)$/;
const INDENTED_CONTINUATION = /^(?: {2,}|\t)/;
const BLOCKQUOTE_LINE = /^ {0,3}>/;
const BLANK_LINE = /^[ \t]*$/;

function matchOpeningFence(line: string, inListContext: boolean): { char: "`" | "~"; len: number } | null {
  const backtick = line.match(inListContext ? LIST_BACKTICK_FENCE : TOP_BACKTICK_FENCE);
  if (backtick) return { char: "`", len: backtick[1].length };
  const tilde = line.match(inListContext ? LIST_TILDE_FENCE : TOP_TILDE_FENCE);
  if (tilde) return { char: "~", len: tilde[1].length };
  return null;
}

export function splitMarkdownBlocks(markdown: string): string[] {
  if (!markdown) return [];

  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: string[] = [];
  let currentLines: string[] = [];
  let pendingBlankLines: string[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let inListContext = false;
  let inQuoteContext = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const isLastLine = i === lines.length - 1;

    if (fenceChar !== null) {
      if (pendingBlankLines.length > 0) {
        currentLines.push(...pendingBlankLines);
        pendingBlankLines = [];
      }
      currentLines.push(line);
      const closeMatch = line.match(inListContext ? LIST_CLOSE_FENCE : TOP_CLOSE_FENCE);
      if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }

    if (BLANK_LINE.test(line)) {
      if (currentLines.length > 0) {
        pendingBlankLines.push(line);
      }
      continue;
    }

    if (pendingBlankLines.length > 0 && currentLines.length > 0) {
      const continueList =
        inListContext &&
        (LIST_ITEM_START.test(line) ||
          INDENTED_CONTINUATION.test(line) ||
          (isLastLine && INCOMPLETE_LIST_PREFIX.test(line)));
      const continueQuote = inQuoteContext && BLOCKQUOTE_LINE.test(line);

      if (continueList || continueQuote) {
        currentLines.push(...pendingBlankLines);
      } else {
        blocks.push(currentLines.join("\n"));
        currentLines = [];
        inListContext = false;
        inQuoteContext = false;
      }
      pendingBlankLines = [];
    }

    currentLines.push(line);

    const fence = matchOpeningFence(line, inListContext);
    if (fence) {
      fenceChar = fence.char;
      fenceLen = fence.len;
    } else {
      if (LIST_ITEM_START.test(line)) {
        inListContext = true;
      }
      inQuoteContext = BLOCKQUOTE_LINE.test(line);
    }
  }

  if (currentLines.length > 0) {
    blocks.push(currentLines.join("\n"));
  }

  return blocks;
}
