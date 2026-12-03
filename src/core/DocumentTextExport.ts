import { loadMuPDF } from '../utils/mupdf';

export type TextExportFormat = 'markdown' | 'txt' | 'html';

export interface TextExportOptions {
  pages?: number[];
  format: TextExportFormat;
  includePageHeaders?: boolean;
  signal?: AbortSignal;
}

interface StructuredSpan {
  text: string;
  size: number;
  bold: boolean;
  italic: boolean;
}

interface StructuredLine {
  text: string;
  maxSize: number;
  boldRatio: number;
  spans: StructuredSpan[];
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function extractPageLinesFromStructuredJSON(rawJson: string): StructuredLine[] {
  try {
    const parsed = JSON.parse(rawJson) as {
      blocks?: Array<{
        type?: string;
        lines?: Array<{
          spans?: Array<{ text?: string; size?: number; font?: { name?: string; weight?: string; style?: string } }>;
          text?: string;
        }>;
      }>;
    };
    const lines: StructuredLine[] = [];
    for (const block of parsed.blocks ?? []) {
      if (block.type && block.type !== 'text') continue;
      for (const line of block.lines ?? []) {
        const spans: StructuredSpan[] = [];
        let maxSize = 0;
        let boldChars = 0;
        let totalChars = 0;
        if (line.spans?.length) {
          for (const span of line.spans) {
            const text = span.text ?? '';
            if (!text) continue;
            const size = Number(span.size) || 12;
            const fontName = String(span.font?.name ?? '').toLowerCase();
            const bold = span.font?.weight === 'bold' || /bold|black|heavy|semibold/.test(fontName);
            const italic = span.font?.style === 'italic' || /italic|oblique/.test(fontName);
            spans.push({ text, size, bold, italic });
            if (size > maxSize) maxSize = size;
            if (bold) boldChars += text.trim().length;
            totalChars += text.trim().length;
          }
        } else if (typeof line.text === 'string' && line.text.trim()) {
          spans.push({ text: line.text, size: 12, bold: false, italic: false });
          maxSize = 12;
          totalChars = line.text.trim().length;
        }
        const joined = spans.map(s => s.text).join('').trim();
        if (joined) {
          lines.push({
            text: joined,
            maxSize: maxSize || 12,
            boldRatio: totalChars > 0 ? boldChars / totalChars : 0,
            spans,
          });
        }
      }
    }
    return lines;
  } catch {
    return [];
  }
}

export function formatStructuredLinesAsMarkdown(
  pages: Array<{ pageNumber: number; lines: StructuredLine[] }>,
  includePageHeaders = true,
): string {
  const allSizes = pages.flatMap(p => p.lines.map(l => l.maxSize)).filter(s => s > 0).sort((a, b) => a - b);
  const medianSize = allSizes.length ? allSizes[Math.floor((allSizes.length - 1) / 2)] : 12;

  const output: string[] = [];
  for (const page of pages) {
    if (includePageHeaders && pages.length > 1) {
      output.push(`<!-- Page ${page.pageNumber} -->`);
      if (page.pageNumber > 1) output.push('---', '');
    }
    for (const line of page.lines) {
      const ratio = line.maxSize / Math.max(1, medianSize);
      if (ratio >= 1.55 && line.text.length < 160) {
        output.push(`# ${line.text}`, '');
      } else if (ratio >= 1.25 && line.text.length < 160) {
        output.push(`## ${line.text}`, '');
      } else if (ratio >= 1.1 && line.boldRatio >= 0.7 && line.text.length < 140) {
        output.push(`### ${line.text}`, '');
      } else if (/^[\u2022•▪◦-]\s+/.test(line.text)) {
        output.push(`- ${line.text.replace(/^[\u2022•▪◦-]\s+/, '')}`);
      } else {
        output.push(line.text);
      }
    }
    output.push('');
  }
  return output.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

export function formatStructuredLinesAsHTML(
  pages: Array<{ pageNumber: number; lines: StructuredLine[] }>,
  title = 'Exported PDF',
  includePageHeaders = true,
): string {
  const allSizes = pages.flatMap(p => p.lines.map(l => l.maxSize)).filter(s => s > 0).sort((a, b) => a - b);
  const medianSize = allSizes.length ? allSizes[Math.floor((allSizes.length - 1) / 2)] : 12;
  const sections: string[] = [];

  for (const page of pages) {
    const items: string[] = [];
    if (includePageHeaders && pages.length > 1) {
      items.push(`<div class="page-marker">Page ${page.pageNumber}</div>`);
    }
    for (const line of page.lines) {
      const ratio = line.maxSize / Math.max(1, medianSize);
      const safe = escapeHtml(line.text);
      if (ratio >= 1.55 && line.text.length < 160) items.push(`<h1>${safe}</h1>`);
      else if (ratio >= 1.25 && line.text.length < 160) items.push(`<h2>${safe}</h2>`);
      else if (ratio >= 1.1 && line.boldRatio >= 0.7 && line.text.length < 140) items.push(`<h3>${safe}</h3>`);
      else items.push(`<p>${safe}</p>`);
    }
    sections.push(`<section data-page="${page.pageNumber}">\n${items.join('\n')}\n</section>`);
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; max-width: 820px; margin: 2rem auto; padding: 0 1.25rem; line-height: 1.65; color: #1c2024; }
  section { margin-bottom: 2rem; }
  .page-marker { font-size: 0.75rem; color: #60646c; border-bottom: 1px solid #e0e1e6; padding-bottom: 0.25rem; margin-bottom: 1rem; }
</style>
</head>
<body>
${sections.join('\n')}
</body>
</html>
`;
}

export function formatStructuredLinesAsText(
  pages: Array<{ pageNumber: number; lines: StructuredLine[] }>,
  includePageHeaders = true,
): string {
  const parts: string[] = [];
  for (const page of pages) {
    if (includePageHeaders && pages.length > 1) {
      parts.push(`--- Page ${page.pageNumber} ---`);
    }
    for (const line of page.lines) {
      parts.push(line.text);
    }
    parts.push('');
  }
  return parts.join('\n').trim() + '\n';
}

export async function exportPDFToTextFormat(
  data: ArrayBuffer,
  options: TextExportOptions,
  title = 'document',
): Promise<{ content: string; extension: string; mimeType: string }> {
  options.signal?.throwIfAborted();
  const engine = await loadMuPDF();
  options.signal?.throwIfAborted();
  const doc = new engine.PDFDocument(data);
  try {
    if (doc.needsPassword()) throw new Error('Unlock this PDF before exporting text.');
    const total = doc.countPages();
    const targetPages = options.pages?.length
      ? [...new Set(options.pages)].filter(p => p >= 1 && p <= total).sort((a, b) => a - b)
      : Array.from({ length: total }, (_, i) => i + 1);

    const extracted: Array<{ pageNumber: number; lines: StructuredLine[] }> = [];
    for (const pageNumber of targetPages) {
      options.signal?.throwIfAborted();
      const page = doc.loadPage(pageNumber - 1);
      try {
        const stext = page.toStructuredText('preserve-whitespace');
        try {
          const json = stext.asJSON();
          let lines = extractPageLinesFromStructuredJSON(json);
          if (!lines.length) {
            const plain = stext.asText().trim();
            if (plain) {
              lines = plain.split(/\r?\n/).filter(Boolean).map(text => ({
                text: text.trim(),
                maxSize: 12,
                boldRatio: 0,
                spans: [{ text: text.trim(), size: 12, bold: false, italic: false }],
              }));
            }
          }
          extracted.push({ pageNumber, lines });
        } finally {
          stext.destroy();
        }
      } finally {
        page.destroy();
      }
    }

    const includeHeaders = options.includePageHeaders !== false;
    if (options.format === 'markdown') {
      return {
        content: formatStructuredLinesAsMarkdown(extracted, includeHeaders),
        extension: 'md',
        mimeType: 'text/markdown;charset=utf-8',
      };
    }
    if (options.format === 'html') {
      return {
        content: formatStructuredLinesAsHTML(extracted, title, includeHeaders),
        extension: 'html',
        mimeType: 'text/html;charset=utf-8',
      };
    }
    return {
      content: formatStructuredLinesAsText(extracted, includeHeaders),
      extension: 'txt',
      mimeType: 'text/plain;charset=utf-8',
    };
  } finally {
    doc.destroy();
  }
}
