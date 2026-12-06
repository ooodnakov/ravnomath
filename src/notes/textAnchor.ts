export interface HighlightRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface SelectionAnchorData {
  quote: string;
  prefix: string;
  suffix: string;
  anchorRect: HighlightRect;
  highlightRects: HighlightRect[];
}

interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

interface CollectedText {
  fullText: string;
  segments: TextSegment[];
}

const CONTEXT_CHARS = 48;
const MAX_QUOTE_CHARS = 500;
const MIN_QUOTE_CHARS = 2;

function isInsideSkippedElement(node: Node, root: HTMLElement): boolean {
  let cur: Node | null = node.parentNode;
  while (cur && cur !== root) {
    if (cur instanceof Element) {
      if (cur.classList.contains('katex-mathml') || cur.getAttribute('aria-hidden') === 'true' && cur.classList.contains('sr-only')) {
        return true;
      }
      const tag = cur.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'ANNOTATION') {
        return true;
      }
    }
    cur = cur.parentNode;
  }
  return false;
}

function collectVisibleText(root: HTMLElement): CollectedText {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const segments: TextSegment[] = [];
  let fullText = '';
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const value = textNode.nodeValue ?? '';
    if (value.length > 0 && !isInsideSkippedElement(textNode, root)) {
      const start = fullText.length;
      fullText += value;
      segments.push({ node: textNode, start, end: fullText.length });
    }
    current = walker.nextNode();
  }
  return { fullText, segments };
}

function offsetFromBoundary(
  segments: TextSegment[],
  container: Node,
  offset: number,
  isEnd: boolean,
): number | null {
  if (container.nodeType === Node.TEXT_NODE) {
    for (const seg of segments) {
      if (seg.node === container) {
        return seg.start + Math.max(0, Math.min(offset, seg.end - seg.start));
      }
    }
  }

  // Fallback for element-node boundaries (e.g. triple-click or cross-element KaTeX selection)
  const boundaryRange = document.createRange();
  try {
    boundaryRange.setStart(container, offset);
    boundaryRange.collapse(true);
  } catch {
    return null;
  }

  for (const seg of segments) {
    const segRange = document.createRange();
    segRange.selectNodeContents(seg.node);
    const cmpStart = boundaryRange.compareBoundaryPoints(Range.START_TO_START, segRange);
    if (cmpStart <= 0) {
      return seg.start;
    }
    const cmpEnd = boundaryRange.compareBoundaryPoints(Range.START_TO_END, segRange);
    if (cmpEnd <= 0) {
      return isEnd ? seg.end : seg.start;
    }
  }

  return segments.length > 0 ? segments[segments.length - 1].end : 0;
}

function normalizeRects(rawRects: HighlightRect[]): HighlightRect[] {
  const filtered = rawRects.filter((r) => r.width >= 2 && r.height >= 2);
  if (filtered.length <= 1) return filtered;

  filtered.sort((a, b) => (Math.abs(a.top - b.top) <= 6 ? a.left - b.left : a.top - b.top));

  const merged: HighlightRect[] = [];
  for (const rect of filtered) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      Math.abs(prev.top - rect.top) <= 6 &&
      Math.abs(prev.height - rect.height) <= 10 &&
      rect.left <= prev.left + prev.width + 6
    ) {
      const right = Math.max(prev.left + prev.width, rect.left + rect.width);
      const top = Math.min(prev.top, rect.top);
      const bottom = Math.max(prev.top + prev.height, rect.top + rect.height);
      prev.left = Math.min(prev.left, rect.left);
      prev.top = top;
      prev.width = right - prev.left;
      prev.height = bottom - top;
    } else {
      merged.push({ ...rect });
    }
  }
  return merged;
}

export function measureHighlightRects(stageEl: HTMLElement, range: Range): HighlightRect[] {
  const stageBox = stageEl.getBoundingClientRect();
  const clientRects = Array.from(range.getClientRects());
  const relative: HighlightRect[] = clientRects.map((r) => ({
    top: r.top - stageBox.top,
    left: r.left - stageBox.left,
    width: r.width,
    height: r.height,
  }));
  return normalizeRects(relative);
}

export function boundingBoxOfRects(rects: HighlightRect[]): HighlightRect | null {
  if (rects.length === 0) return null;
  let minLeft = Infinity;
  let minTop = Infinity;
  let maxRight = -Infinity;
  let maxBottom = -Infinity;
  for (const r of rects) {
    if (r.left < minLeft) minLeft = r.left;
    if (r.top < minTop) minTop = r.top;
    if (r.left + r.width > maxRight) maxRight = r.left + r.width;
    if (r.top + r.height > maxBottom) maxBottom = r.top + r.height;
  }
  return {
    top: minTop,
    left: minLeft,
    width: Math.max(0, maxRight - minLeft),
    height: Math.max(0, maxBottom - minTop),
  };
}

export function extractSelectionAnchor(
  bodyEl: HTMLElement,
  stageEl: HTMLElement,
  range: Range,
): SelectionAnchorData | null {
  if (range.collapsed) return null;
  if (!bodyEl.contains(range.startContainer) || !bodyEl.contains(range.endContainer)) {
    return null;
  }

  const { fullText, segments } = collectVisibleText(bodyEl);
  if (!fullText || segments.length === 0) return null;

  const rawStart = offsetFromBoundary(segments, range.startContainer, range.startOffset, false);
  const rawEnd = offsetFromBoundary(segments, range.endContainer, range.endOffset, true);
  if (rawStart === null || rawEnd === null || rawEnd <= rawStart) return null;

  let start = rawStart;
  let end = rawEnd;
  while (start < end && /\s/.test(fullText[start])) start += 1;
  while (end > start && /\s/.test(fullText[end - 1])) end -= 1;

  const quote = fullText.slice(start, end);
  if (quote.length < MIN_QUOTE_CHARS || quote.length > MAX_QUOTE_CHARS) return null;

  const prefix = fullText.slice(Math.max(0, start - CONTEXT_CHARS), start);
  const suffix = fullText.slice(end, Math.min(fullText.length, end + CONTEXT_CHARS));

  const highlightRects = measureHighlightRects(stageEl, range);
  const anchorRect = boundingBoxOfRects(highlightRects);
  if (!anchorRect || highlightRects.length === 0) return null;

  return { quote, prefix, suffix, anchorRect, highlightRects };
}

function buildRangeFromOffsets(
  segments: TextSegment[],
  startOffset: number,
  endOffset: number,
): Range | null {
  let startNode: Text | null = null;
  let startPos = 0;
  let endNode: Text | null = null;
  let endPos = 0;

  for (const seg of segments) {
    if (!startNode && startOffset >= seg.start && startOffset < seg.end) {
      startNode = seg.node;
      startPos = startOffset - seg.start;
    }
    if (endOffset > seg.start && endOffset <= seg.end) {
      endNode = seg.node;
      endPos = endOffset - seg.start;
      break;
    }
  }

  if (!startNode || !endNode) return null;
  const range = document.createRange();
  try {
    range.setStart(startNode, startPos);
    range.setEnd(endNode, endPos);
    return range;
  } catch {
    return null;
  }
}

function scoreContextMatch(
  fullText: string,
  index: number,
  quoteLen: number,
  prefix: string,
  suffix: string,
): number {
  let score = 0;
  if (prefix) {
    const before = fullText.slice(Math.max(0, index - prefix.length), index);
    for (let i = 1; i <= Math.min(before.length, prefix.length); i += 1) {
      if (before[before.length - i] === prefix[prefix.length - i]) score += 2;
      else break;
    }
  }
  if (suffix) {
    const after = fullText.slice(index + quoteLen, index + quoteLen + suffix.length);
    for (let i = 0; i < Math.min(after.length, suffix.length); i += 1) {
      if (after[i] === suffix[i]) score += 2;
      else break;
    }
  }
  return score;
}

function collapseWithMap(text: string): { compact: string; map: number[] } {
  let compact = '';
  const map: number[] = [];
  let inSpace = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      if (!inSpace && compact.length > 0) {
        compact += ' ';
        map.push(i);
        inSpace = true;
      }
    } else {
      compact += ch;
      map.push(i);
      inSpace = false;
    }
  }
  return { compact, map };
}

export function findAnchorRange(
  bodyEl: HTMLElement,
  anchor: { quote?: string; prefix?: string; suffix?: string },
): Range | null {
  const quote = anchor.quote?.trim() ?? '';
  if (!quote) return null;

  const { fullText, segments } = collectVisibleText(bodyEl);
  if (!fullText || segments.length === 0) return null;

  const prefix = anchor.prefix ?? '';
  const suffix = anchor.suffix ?? '';

  // 1. Exact substring search with prefix/suffix disambiguation
  const matches: number[] = [];
  let cursor = fullText.indexOf(quote);
  while (cursor !== -1) {
    matches.push(cursor);
    cursor = fullText.indexOf(quote, cursor + 1);
  }

  if (matches.length > 0) {
    let bestIndex = matches[0];
    let bestScore = -1;
    for (const idx of matches) {
      const score = scoreContextMatch(fullText, idx, quote.length, prefix, suffix);
      if (score > bestScore) {
        bestScore = score;
        bestIndex = idx;
      }
    }
    return buildRangeFromOffsets(segments, bestIndex, bestIndex + quote.length);
  }

  // 2. Fallback: whitespace-normalized search (handles subtle whitespace differences across wraps)
  const normQuote = quote.replace(/\s+/g, ' ').trim();
  if (!normQuote) return null;
  const { compact, map } = collapseWithMap(fullText);
  const idx = compact.indexOf(normQuote);
  if (idx === -1) return null;

  const origStart = map[idx];
  const lastCompactIdx = idx + normQuote.length - 1;
  const origEnd = (map[lastCompactIdx] ?? origStart) + 1;
  return buildRangeFromOffsets(segments, origStart, origEnd);
}

export function findHitHighlightId<T extends { id: string; rects: HighlightRect[] }>(
  items: readonly T[],
  x: number,
  y: number,
  pad = 2,
): string | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    for (const r of item.rects) {
      if (
        x >= r.left - pad &&
        x <= r.left + r.width + pad &&
        y >= r.top - pad &&
        y <= r.top + r.height + pad
      ) {
        return item.id;
      }
    }
  }
  return null;
}
