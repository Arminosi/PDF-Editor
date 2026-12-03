import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

export type TextPDFPageSize = 'a4' | 'letter';

export interface TextToPDFOptions {
  pageSize: TextPDFPageSize;
  marginPt?: number;
  fontSize?: number;
  mode: 'markdown' | 'plain';
  title?: string;
}

interface ParsedBlock {
  kind: 'h1' | 'h2' | 'h3' | 'bullet' | 'code' | 'hr' | 'paragraph';
  text: string;
}

const PAGE_DIMENSIONS: Record<TextPDFPageSize, { width: number; height: number }> = {
  a4: { width: 595.28, height: 841.89 },
  letter: { width: 612, height: 792 },
};

export function parseMarkdownBlocks(input: string, mode: 'markdown' | 'plain'): ParsedBlock[] {
  const normalized = input.replace(/\r\n/g, '\n');
  if (mode === 'plain') {
    return normalized.split('\n').map(line => ({ kind: 'paragraph' as const, text: line }));
  }

  const lines = normalized.split('\n');
  const blocks: ParsedBlock[] = [];
  let inCode = false;
  let codeLines: string[] = [];

  for (const raw of lines) {
    if (raw.trim().startsWith('```')) {
      if (inCode) {
        blocks.push({ kind: 'code', text: codeLines.join('\n') });
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(raw);
      continue;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      blocks.push({ kind: 'paragraph', text: '' });
      continue;
    }
    if (/^---+$|^\*\*\*+$/.test(trimmed)) {
      blocks.push({ kind: 'hr', text: '' });
    } else if (/^###\s+/.test(trimmed)) {
      blocks.push({ kind: 'h3', text: trimmed.replace(/^###\s+/, '') });
    } else if (/^##\s+/.test(trimmed)) {
      blocks.push({ kind: 'h2', text: trimmed.replace(/^##\s+/, '') });
    } else if (/^#\s+/.test(trimmed)) {
      blocks.push({ kind: 'h1', text: trimmed.replace(/^#\s+/, '') });
    } else if (/^[-*+]\s+/.test(trimmed)) {
      blocks.push({ kind: 'bullet', text: `• ${trimmed.replace(/^[-*+]\s+/, '')}` });
    } else {
      // Strip common inline markdown markers for clean text rendering
      const clean = trimmed
        .replace(/\*\*(.+?)\*\*/g, '$1')
        .replace(/__(.+?)__/g, '$1')
        .replace(/`([^`]+)`/g, '$1');
      blocks.push({ kind: 'paragraph', text: clean });
    }
  }
  if (codeLines.length) blocks.push({ kind: 'code', text: codeLines.join('\n') });
  return blocks;
}

function hasNonWinAnsi(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > 255) return true;
  }
  return false;
}

function wrapTextCanvas(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  if (!text) return [''];
  const lines: string[] = [];
  let current = '';
  for (const ch of text) {
    const next = current + ch;
    if (current && ctx.measureText(next).width > maxWidth) {
      // Try breaking at last space for Latin text
      const lastSpace = current.lastIndexOf(' ');
      if (lastSpace > current.length * 0.45 && ch !== ' ') {
        lines.push(current.slice(0, lastSpace));
        current = current.slice(lastSpace + 1) + ch;
      } else {
        lines.push(current);
        current = ch === ' ' ? '' : ch;
      }
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines;
}

async function createCanvasBackedTextPDF(blocks: ParsedBlock[], options: TextToPDFOptions): Promise<Uint8Array> {
  const { width, height } = PAGE_DIMENSIONS[options.pageSize];
  const margin = options.marginPt ?? 54;
  const baseFont = options.fontSize ?? 12;
  const scale = 2; // 144 DPI crisp text rendering for CJK & Unicode

  const pdf = await PDFDocument.create();
  if (options.title) pdf.setTitle(options.title);

  const pages: HTMLCanvasElement[] = [];
  const startPage = () => {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas rendering is unavailable.');
    ctx.scale(scale, scale);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    pages.push(canvas);
    return { canvas, ctx };
  };

  let { ctx } = startPage();
  let y = margin;
  const maxWidth = width - margin * 2;
  const maxY = height - margin;

  const ensureSpace = (needed: number) => {
    if (y + needed > maxY) {
      ({ ctx } = startPage());
      y = margin;
    }
  };

  for (const block of blocks) {
    if (block.kind === 'hr') {
      ensureSpace(16);
      ctx.strokeStyle = '#d0d5dd';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(margin, y + 8);
      ctx.lineTo(width - margin, y + 8);
      ctx.stroke();
      y += 18;
      continue;
    }
    if (!block.text) {
      y += baseFont * 0.8;
      continue;
    }
    const size = block.kind === 'h1' ? baseFont * 1.8
      : block.kind === 'h2' ? baseFont * 1.45
      : block.kind === 'h3' ? baseFont * 1.2
      : block.kind === 'code' ? baseFont * 0.9
      : baseFont;
    const weight = block.kind === 'h1' || block.kind === 'h2' || block.kind === 'h3' ? '700 ' : '';
    const family = block.kind === 'code'
      ? 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
      : 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
    ctx.font = `${weight}${size}px ${family}`;
    ctx.fillStyle = block.kind === 'code' ? '#273449' : '#111827';
    ctx.textBaseline = 'top';
    const lineHeight = size * 1.48;
    const indent = block.kind === 'bullet' ? 14 : block.kind === 'code' ? 10 : 0;

    for (const rawLine of block.text.split('\n')) {
      const wrapped = wrapTextCanvas(ctx, rawLine, maxWidth - indent);
      for (const line of wrapped) {
        ensureSpace(lineHeight);
        if (block.kind === 'code') {
          ctx.fillStyle = '#f3f4f6';
          ctx.fillRect(margin, y - 2, maxWidth, lineHeight);
          ctx.fillStyle = '#1f2937';
        }
        ctx.fillText(line, margin + indent, y);
        y += lineHeight;
      }
    }
    if (block.kind === 'h1' || block.kind === 'h2' || block.kind === 'h3') y += baseFont * 0.4;
  }

  for (const canvas of pages) {
    const dataUrl = canvas.toDataURL('image/png');
    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    const embedded = await pdf.embedPng(bytes);
    const page = pdf.addPage([width, height]);
    page.drawImage(embedded, { x: 0, y: 0, width, height });
  }

  return pdf.save();
}

/**
 * Generates a multi-page PDF from Markdown or Plain Text.
 * Uses native vector Helvetica/Courier when text is Latin/WinAnsi, and automatically
 * switches to high-DPI Unicode/CJK rendering when non-Latin characters (e.g. Chinese) are present.
 */
export async function createPDFFromText(input: string, options: TextToPDFOptions): Promise<Uint8Array> {
  if (!input.trim()) throw new Error('Enter some text or Markdown before creating a PDF.');
  const blocks = parseMarkdownBlocks(input, options.mode);

  if (hasNonWinAnsi(input) && typeof document !== 'undefined') {
    return createCanvasBackedTextPDF(blocks, options);
  }

  const { width, height } = PAGE_DIMENSIONS[options.pageSize];
  const margin = options.marginPt ?? 54;
  const baseFont = options.fontSize ?? 12;
  const maxWidth = width - margin * 2;

  const pdf = await PDFDocument.create();
  if (options.title) pdf.setTitle(options.title);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const mono = await pdf.embedFont(StandardFonts.Courier);

  let page = pdf.addPage([width, height]);
  let y = height - margin;

  const ensureSpace = (needed: number) => {
    if (y - needed < margin) {
      page = pdf.addPage([width, height]);
      y = height - margin;
    }
  };

  const wrapVector = (font: typeof regular, text: string, size: number, limit: number): string[] => {
    if (!text) return [''];
    const words = text.split(' ');
    const lines: string[] = [];
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (current && font.widthOfTextAtSize(candidate, size) > limit) {
        lines.push(current);
        current = word;
      } else {
        current = candidate;
      }
    }
    if (current) lines.push(current);
    return lines;
  };

  for (const block of blocks) {
    if (block.kind === 'hr') {
      ensureSpace(16);
      page.drawLine({
        start: { x: margin, y: y - 6 },
        end: { x: width - margin, y: y - 6 },
        thickness: 0.75,
        color: rgb(0.75, 0.78, 0.82),
      });
      y -= 16;
      continue;
    }
    if (!block.text) {
      y -= baseFont * 0.8;
      continue;
    }
    const font = block.kind === 'h1' || block.kind === 'h2' || block.kind === 'h3'
      ? bold
      : block.kind === 'code' ? mono : regular;
    const size = block.kind === 'h1' ? baseFont * 1.75
      : block.kind === 'h2' ? baseFont * 1.4
      : block.kind === 'h3' ? baseFont * 1.18
      : block.kind === 'code' ? baseFont * 0.92
      : baseFont;
    const lineHeight = size * 1.45;
    const indent = block.kind === 'bullet' ? 12 : block.kind === 'code' ? 8 : 0;

    // Sanitize bullet to ASCII hyphen if WinAnsi rejects a character
    const safeText = block.text.replace(/•/g, '-').replace(/[^\x20-\x7E\xA0-\xFF\n]/g, '?');
    for (const rawLine of safeText.split('\n')) {
      for (const line of wrapVector(font, rawLine, size, maxWidth - indent)) {
        ensureSpace(lineHeight);
        if (block.kind === 'code') {
          page.drawRectangle({
            x: margin,
            y: y - lineHeight + 3,
            width: maxWidth,
            height: lineHeight,
            color: rgb(0.95, 0.96, 0.97),
          });
        }
        page.drawText(line, {
          x: margin + indent,
          y: y - size,
          size,
          font,
          color: rgb(0.08, 0.1, 0.14),
        });
        y -= lineHeight;
      }
    }
    if (block.kind === 'h1' || block.kind === 'h2' || block.kind === 'h3') y -= baseFont * 0.35;
  }

  return pdf.save();
}
