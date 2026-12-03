import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { buildSearchText, compileSearchRegExp, findTextMatches, type TextSearchOptions } from './textSearch';
import type { RedactionArea } from '../editing/types';
import { createHighlightAnnotation, useAnnotationStore } from '../store/annotationStore';
import { useEditingStore } from '../store/editingStore';

export interface SearchMatchRect {
  pageNumber: number;
  x: number;
  y: number;
  width: number;
  height: number;
  quadPoints: number[][];
  matchedText: string;
}

export interface SearchRegexPreset {
  id: string;
  labelKey: string;
  pattern: string;
}

export const SEARCH_REGEX_PRESETS: readonly SearchRegexPreset[] = [
  { id: 'email', labelKey: 'search.preset.email', pattern: '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}' },
  { id: 'phone', labelKey: 'search.preset.phone', pattern: '(?:\\+?\\d{1,3}[\\s-]?)?(?:\\(?\\d{3,4}\\)?[\\s-]?)\\d{3,4}[\\s-]?\\d{4}' },
  { id: 'cn-id', labelKey: 'search.preset.cnId', pattern: '\\b[1-9]\\d{5}(?:19|20)\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])\\d{3}[\\dXx]\\b' },
  { id: 'card', labelKey: 'search.preset.card', pattern: '\\b(?:\\d{4}[\\s-]?){3}\\d{4}\\b' },
];

interface RawTextItem {
  str: string;
  transform?: number[];
  width?: number;
  height?: number;
}

function itemPdfRect(item: RawTextItem, startRatio: number, endRatio: number): { x: number; y: number; width: number; height: number } | null {
  const tx = item.transform;
  if (!tx || tx.length < 6) return null;
  const fontHeight = Math.max(4, Math.abs(item.height ?? 0) || Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]) || 12);
  const fullWidth = Math.max(1, Math.abs(item.width ?? 0) || fontHeight * Math.max(1, item.str.length) * 0.5);
  const x = tx[4] + fullWidth * startRatio;
  const width = Math.max(2, fullWidth * (endRatio - startRatio));
  const y = tx[5] - fontHeight * 0.2;
  const height = fontHeight * 1.15;
  return { x, y, width, height };
}

export async function locateSearchMatchesOnPage(
  page: PDFPageProxy,
  query: string,
  options: TextSearchOptions,
): Promise<SearchMatchRect[]> {
  if (!query) return [];
  const textContent = await page.getTextContent();
  const { text, segments } = buildSearchText(textContent.items);
  const matches = findTextMatches(text, query, options);
  if (!matches.length) return [];

  const results: SearchMatchRect[] = [];
  for (const match of matches) {
    const quads: number[][] = [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const seg of segments) {
      if (seg.end <= match.start || seg.start >= match.end) continue;
      const item = textContent.items[seg.itemIndex] as RawTextItem | undefined;
      if (!item || typeof item.str !== 'string' || !item.str.length) continue;
      const segLen = Math.max(1, seg.end - seg.start);
      const fromRatio = Math.max(0, (match.start - seg.start) / segLen);
      const toRatio = Math.min(1, (match.end - seg.start) / segLen);
      const rect = itemPdfRect(item, fromRatio, toRatio);
      if (!rect) continue;
      const x1 = rect.x, y1 = rect.y, x2 = rect.x + rect.width, y2 = rect.y + rect.height;
      quads.push([x1, y2, x2, y2, x1, y1, x2, y1]);
      minX = Math.min(minX, x1);
      minY = Math.min(minY, y1);
      maxX = Math.max(maxX, x2);
      maxY = Math.max(maxY, y2);
    }
    if (quads.length && Number.isFinite(minX)) {
      results.push({
        pageNumber: page.pageNumber,
        x: minX,
        y: minY,
        width: Math.max(2, maxX - minX),
        height: Math.max(4, maxY - minY),
        quadPoints: quads,
        matchedText: text.slice(match.start, match.end),
      });
    }
  }
  return results;
}

export async function locateAllSearchMatches(
  document: PDFDocumentProxy,
  query: string,
  options: TextSearchOptions,
  signal?: AbortSignal,
): Promise<SearchMatchRect[]> {
  const all: SearchMatchRect[] = [];
  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
    signal?.throwIfAborted();
    const page = await document.getPage(pageNumber);
    signal?.throwIfAborted();
    const rects = await locateSearchMatchesOnPage(page, query, options);
    all.push(...rects);
  }
  return all;
}

export async function highlightAllSearchMatches(
  document: PDFDocumentProxy,
  query: string,
  options: TextSearchOptions,
  color = '#FFFF00',
  signal?: AbortSignal,
): Promise<number> {
  const matches = await locateAllSearchMatches(document, query, options, signal);
  if (!matches.length) return 0;
  const store = useAnnotationStore.getState();
  for (const match of matches) {
    store.addAnnotation(createHighlightAnnotation(
      match.pageNumber,
      match.quadPoints,
      color,
      0.45,
      match.matchedText,
    ));
  }
  return matches.length;
}

export async function markSearchMatchesForRedaction(
  document: PDFDocumentProxy,
  query: string,
  options: TextSearchOptions,
  fillColor = '#000000',
  signal?: AbortSignal,
): Promise<number> {
  const matches = await locateAllSearchMatches(document, query, options, signal);
  if (!matches.length) return 0;
  const editing = useEditingStore.getState();
  for (const match of matches) {
    const area: Omit<RedactionArea, 'id' | 'applied'> = {
      pageNumber: match.pageNumber,
      rect: {
        x: match.x,
        y: match.y,
        width: match.width,
        height: match.height,
      },
      overlayColor: fillColor,
    };
    editing.addRedaction(area);
  }
  editing.setMode('redact');
  return matches.length;
}

export async function replaceTextInDocument(
  document: PDFDocumentProxy,
  query: string,
  replacement: string,
  options: TextSearchOptions,
  targetPageNumber?: number,
  signal?: AbortSignal,
): Promise<{ replacedBlocks: number; replacedOccurrences: number }> {
  if (!query) return { replacedBlocks: 0, replacedOccurrences: 0 };
  const compiled = compileSearchRegExp(query, options);
  if (!compiled.expression) {
    throw new Error(compiled.error || 'Invalid search pattern.');
  }

  const editing = useEditingStore.getState();
  const pages = targetPageNumber
    ? [targetPageNumber]
    : Array.from({ length: document.numPages }, (_, i) => i + 1);

  let replacedBlocks = 0;
  let replacedOccurrences = 0;

  for (const pageNumber of pages) {
    signal?.throwIfAborted();
    let blocks = editing.textBlocks.get(pageNumber);
    if (!blocks || !blocks.length) {
      const page = await document.getPage(pageNumber);
      signal?.throwIfAborted();
      const { detectTextBlocks } = await import('../editing/TextBlockDetector');
      blocks = await detectTextBlocks(page, 'paragraph');
      editing.setTextBlocks(pageNumber, blocks);
    }
    for (const block of blocks) {
      if (!block.editable) continue;
      const existingEdit = editing.textEdits.find(e => e.blockId === block.id);
      const currentText = existingEdit ? existingEdit.newText : block.text;
      const matches = findTextMatches(currentText, query, options);
      if (!matches.length) continue;

      const freshRegex = compileSearchRegExp(query, options).expression;
      if (!freshRegex) continue;
      const nextText = currentText.replace(freshRegex, replacement);
      if (nextText !== currentText) {
        editing.updateBlockText(block.id, nextText, `replace-${query}`);
        replacedBlocks++;
        replacedOccurrences += matches.length;
      }
    }
  }
  return { replacedBlocks, replacedOccurrences };
}
