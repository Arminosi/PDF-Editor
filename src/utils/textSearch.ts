export interface TextSearchOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex?: boolean;
}
export interface TextMatch { start: number; end: number }

export function compileSearchRegExp(query: string, options: TextSearchOptions): { expression: RegExp | null; error?: string } {
  if (!query) return { expression: null };
  const word = '[\\p{L}\\p{N}\\p{M}\\p{Pc}\\u200C\\u200D]';
  const flags = options.caseSensitive ? 'gu' : 'giu';
  if (options.regex) {
    try {
      const pattern = options.wholeWord ? `(?<!${word})(?:${query})(?!${word})` : query;
      return { expression: new RegExp(pattern, flags) };
    } catch (cause) {
      return { expression: null, error: cause instanceof Error ? cause.message : 'Invalid regular expression' };
    }
  }
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = options.wholeWord ? `(?<!${word})${literal}(?!${word})` : literal;
  return { expression: new RegExp(pattern, flags) };
}

/** Offsets always refer to the original UTF-16 text, including Unicode casing. */
export function findTextMatches(text: string, query: string, options: TextSearchOptions): TextMatch[] {
  if (!query) return [];
  const { expression } = compileSearchRegExp(query, options);
  if (!expression) return [];
  const matches: TextMatch[] = [];
  const maxMatches = 10_000;
  let match: RegExpExecArray | null;
  while ((match = expression.exec(text)) !== null) {
    if (match[0].length === 0) {
      expression.lastIndex++;
      continue;
    }
    matches.push({ start: match.index, end: match.index + match[0].length });
    if (matches.length >= maxMatches) break;
  }
  return matches;
}

/** The same text and item offsets drive both counting and visible highlights. */
export function buildSearchText(items: readonly unknown[]): {
  text: string;
  segments: Array<{ itemIndex: number; start: number; end: number }>;
} {
  const chunks: string[] = [], segments: Array<{ itemIndex: number; start: number; end: number }> = [];
  let offset = 0;
  items.forEach((item, itemIndex) => {
    if (!item || typeof item !== 'object' || !('str' in item) || typeof item.str !== 'string') return;
    const start = offset; chunks.push(item.str); offset += item.str.length;
    segments.push({ itemIndex, start, end: offset });
    if ('hasEOL' in item && item.hasEOL) { chunks.push('\n'); offset++; }
  });
  return { text: chunks.join(''), segments };
}
