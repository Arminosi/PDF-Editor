import { PDFDocument, rgb } from 'pdf-lib';

export type StandardPagePreset = 'a4' | 'letter' | 'legal' | 'a3' | 'a5';

export const PAGE_SIZE_PRESETS: Record<StandardPagePreset, { width: number; height: number; label: string }> = {
  a4: { width: 595.28, height: 841.89, label: 'A4 (210 × 297 mm)' },
  letter: { width: 612, height: 792, label: 'Letter (8.5 × 11 in)' },
  legal: { width: 612, height: 1008, label: 'Legal (8.5 × 14 in)' },
  a3: { width: 841.89, height: 1190.55, label: 'A3 (297 × 420 mm)' },
  a5: { width: 419.53, height: 595.28, label: 'A5 (148 × 210 mm)' },
};

export interface ResizePagesOptions {
  preset: StandardPagePreset;
  orientation: 'portrait' | 'landscape' | 'auto';
  fit: 'contain' | 'stretch';
  pages?: number[];
  signal?: AbortSignal;
}

export interface NUpOptions {
  pagesPerSheet: 2 | 4 | 6 | 9;
  sheetPreset: StandardPagePreset;
  orientation: 'portrait' | 'landscape';
  marginPt?: number;
  drawBorders?: boolean;
  booklet?: boolean;
  signal?: AbortSignal;
}

export interface SplitSpreadOptions {
  direction: 'vertical' | 'horizontal';
  rtl?: boolean;
  onlyWidePages?: boolean;
  pages?: number[];
  signal?: AbortSignal;
}

export interface ScanEnhanceOptions {
  pages: number[];
  whitenBackground?: boolean;
  contrastBoost?: number; // 1.0 - 2.0
  grayscale?: boolean;
  autoDeskew?: boolean;
  dpi?: number;
  signal?: AbortSignal;
  onProgress?: (completed: number, total: number) => void;
}

/**
 * Standardize page dimensions (e.g. normalize mixed scans to A4 or Letter)
 * while preserving vector content via embedded PDF pages.
 */
export async function resizePDFPages(source: ArrayBuffer, options: ResizePagesOptions): Promise<Uint8Array> {
  options.signal?.throwIfAborted();
  const srcDoc = await PDFDocument.load(source);
  const outDoc = await PDFDocument.create();
  const total = srcDoc.getPageCount();
  const targetSet = new Set(options.pages?.length ? options.pages : Array.from({ length: total }, (_, i) => i + 1));
  const presetDim = PAGE_SIZE_PRESETS[options.preset];

  for (let idx = 0; idx < total; idx++) {
    options.signal?.throwIfAborted();
    const pageNum = idx + 1;
    if (!targetSet.has(pageNum)) {
      const [copied] = await outDoc.copyPages(srcDoc, [idx]);
      outDoc.addPage(copied);
      continue;
    }

    const srcPage = srcDoc.getPage(idx);
    const { width: srcW, height: srcH } = srcPage.getSize();
    const isLandscape = options.orientation === 'landscape'
      || (options.orientation === 'auto' && srcW > srcH);
    const targetW = isLandscape ? Math.max(presetDim.width, presetDim.height) : Math.min(presetDim.width, presetDim.height);
    const targetH = isLandscape ? Math.min(presetDim.width, presetDim.height) : Math.max(presetDim.width, presetDim.height);

    const [embedded] = await outDoc.embedPdf(srcDoc, [idx]);
    const page = outDoc.addPage([targetW, targetH]);
    if (options.fit === 'stretch') {
      page.drawPage(embedded, { x: 0, y: 0, width: targetW, height: targetH });
    } else {
      const scale = Math.min(targetW / srcW, targetH / srcH);
      const drawW = srcW * scale;
      const drawH = srcH * scale;
      page.drawPage(embedded, {
        x: (targetW - drawW) / 2,
        y: (targetH - drawH) / 2,
        width: drawW,
        height: drawH,
      });
    }
  }
  return outDoc.save();
}

export function computeBookletOrder(totalPages: number): Array<number | null> {
  const padded = Math.ceil(totalPages / 4) * 4;
  const order: Array<number | null> = [];
  let left = 1;
  let right = padded;
  let front = true;
  while (left < right) {
    if (front) {
      order.push(right <= totalPages ? right : null);
      order.push(left <= totalPages ? left : null);
    } else {
      order.push(left <= totalPages ? left : null);
      order.push(right <= totalPages ? right : null);
    }
    left++;
    right--;
    front = !front;
  }
  return order;
}

/**
 * Arrange multiple source pages onto each output sheet (2-up, 4-up, 6-up, 9-up, or booklet).
 */
export async function createNUpPDF(source: ArrayBuffer, options: NUpOptions): Promise<Uint8Array> {
  options.signal?.throwIfAborted();
  const srcDoc = await PDFDocument.load(source);
  const outDoc = await PDFDocument.create();
  const total = srcDoc.getPageCount();
  const presetDim = PAGE_SIZE_PRESETS[options.sheetPreset];
  const sheetW = options.orientation === 'landscape' ? Math.max(presetDim.width, presetDim.height) : Math.min(presetDim.width, presetDim.height);
  const sheetH = options.orientation === 'landscape' ? Math.min(presetDim.width, presetDim.height) : Math.max(presetDim.width, presetDim.height);
  const margin = Math.max(0, options.marginPt ?? 18);
  const gap = 10;

  const perSheet = options.booklet ? 2 : options.pagesPerSheet;
  const [cols, rows] = perSheet === 2
    ? (sheetW >= sheetH ? [2, 1] : [1, 2])
    : perSheet === 4 ? [2, 2]
      : perSheet === 6 ? (sheetW >= sheetH ? [3, 2] : [2, 3])
        : [3, 3];

  const sequence: Array<number | null> = options.booklet
    ? computeBookletOrder(total)
    : Array.from({ length: total }, (_, i) => i + 1);

  const cellW = (sheetW - margin * 2 - gap * (cols - 1)) / cols;
  const cellH = (sheetH - margin * 2 - gap * (rows - 1)) / rows;

  const embeddedPages = await outDoc.embedPdf(srcDoc, Array.from({ length: total }, (_, i) => i));

  for (let start = 0; start < sequence.length; start += perSheet) {
    options.signal?.throwIfAborted();
    const sheet = outDoc.addPage([sheetW, sheetH]);
    const slice = sequence.slice(start, start + perSheet);
    slice.forEach((pageNum, slot) => {
      if (pageNum === null) return;
      const col = slot % cols;
      const row = Math.floor(slot / cols);
      const cellX = margin + col * (cellW + gap);
      const cellY = sheetH - margin - (row + 1) * cellH - row * gap;

      const embedded = embeddedPages[pageNum - 1];
      const scale = Math.min(cellW / embedded.width, cellH / embedded.height);
      const drawW = embedded.width * scale;
      const drawH = embedded.height * scale;
      sheet.drawPage(embedded, {
        x: cellX + (cellW - drawW) / 2,
        y: cellY + (cellH - drawH) / 2,
        width: drawW,
        height: drawH,
      });

      if (options.drawBorders) {
        sheet.drawRectangle({
          x: cellX,
          y: cellY,
          width: cellW,
          height: cellH,
          borderColor: rgb(0.75, 0.78, 0.82),
          borderWidth: 0.5,
        });
      }
    });
  }

  return outDoc.save();
}

/**
 * Split two-page spread scans down the middle into individual pages.
 */
export async function splitSpreadPages(source: ArrayBuffer, options: SplitSpreadOptions): Promise<Uint8Array> {
  options.signal?.throwIfAborted();
  const srcDoc = await PDFDocument.load(source);
  const outDoc = await PDFDocument.create();
  const total = srcDoc.getPageCount();
  const targetSet = new Set(options.pages?.length ? options.pages : Array.from({ length: total }, (_, i) => i + 1));

  for (let idx = 0; idx < total; idx++) {
    options.signal?.throwIfAborted();
    const pageNum = idx + 1;
    const srcPage = srcDoc.getPage(idx);
    const { width, height } = srcPage.getSize();
    const shouldSplit = targetSet.has(pageNum) && (!options.onlyWidePages || width > height * 1.15);

    if (!shouldSplit) {
      const [copied] = await outDoc.copyPages(srcDoc, [idx]);
      outDoc.addPage(copied);
      continue;
    }

    const halves = options.direction === 'vertical'
      ? (options.rtl
        ? [{ x: width / 2, y: 0, w: width / 2, h: height }, { x: 0, y: 0, w: width / 2, h: height }]
        : [{ x: 0, y: 0, w: width / 2, h: height }, { x: width / 2, y: 0, w: width / 2, h: height }])
      : [{ x: 0, y: height / 2, w: width, h: height / 2 }, { x: 0, y: 0, w: width, h: height / 2 }];

    for (const half of halves) {
      const [copy] = await outDoc.copyPages(srcDoc, [idx]);
      copy.setCropBox(half.x, half.y, half.w, half.h);
      copy.setMediaBox(half.x, half.y, half.w, half.h);
      outDoc.addPage(copy);
    }
  }

  return outDoc.save();
}

/**
 * Estimate slight scan skew angle (between -5° and +5°) via horizontal projection variance.
 */
export function estimateSkewAngle(gray: Uint8Array, width: number, height: number): number {
  const stepX = Math.max(1, Math.floor(width / 160));
  const stepY = Math.max(1, Math.floor(height / 200));
  let bestAngle = 0;
  let bestScore = -1;

  for (let angle = -4.5; angle <= 4.5; angle += 0.5) {
    const rad = (angle * Math.PI) / 180;
    const tan = Math.tan(rad);
    const bins = new Float64Array(height);
    for (let y = 0; y < height; y += stepY) {
      for (let x = 0; x < width; x += stepX) {
        if (gray[y * width + x] < 180) {
          const shiftedY = Math.round(y - (x - width / 2) * tan);
          if (shiftedY >= 0 && shiftedY < height) bins[shiftedY] += 1;
        }
      }
    }
    let score = 0;
    for (let i = 1; i < bins.length; i++) {
      const diff = bins[i] - bins[i - 1];
      score += diff * diff;
    }
    if (score > bestScore) {
      bestScore = score;
      bestAngle = angle;
    }
  }
  if (bestScore <= 0) return 0;
  return Math.abs(bestAngle) < 0.5 ? 0 : -bestAngle;
}

/**
 * Enhance scanned pages: whiten dark/gray paper background, boost contrast,
 * optional grayscale, and optional automatic deskew.
 */
export async function enhanceScannedPages(source: ArrayBuffer, options: ScanEnhanceOptions): Promise<Uint8Array> {
  options.signal?.throwIfAborted();
  const targetSet = new Set(options.pages);
  if (!targetSet.size) throw new Error('Select at least one page to enhance.');

  const srcDoc = await PDFDocument.load(source);
  const outDoc = await PDFDocument.create();
  const total = srcDoc.getPageCount();

  const { loadPDFDocument } = await import('./PDFDocument');
  const pdfJs = await loadPDFDocument(new Uint8Array(source.slice(0)));
  const dpi = options.dpi ?? 150;
  const scale = Math.max(1, Math.min(2.5, dpi / 72));
  const contrast = Math.max(1, Math.min(2.2, options.contrastBoost ?? 1.25));
  let processed = 0;

  try {
    for (let idx = 0; idx < total; idx++) {
      options.signal?.throwIfAborted();
      const pageNum = idx + 1;
      if (!targetSet.has(pageNum)) {
        const [copied] = await outDoc.copyPages(srcDoc, [idx]);
        outDoc.addPage(copied);
        continue;
      }

      const page = await pdfJs.getPage(pageNum);
      const baseViewport = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Canvas rendering is unavailable.');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas: null, canvasContext: ctx, viewport }).promise;

      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const pixels = imageData.data;
      const gray = new Uint8Array(canvas.width * canvas.height);

      // Compute background brightness (90th percentile luminance) for de-shadow / whitening
      const hist = new Uint32Array(256);
      for (let i = 0, p = 0; i < pixels.length; i += 4, p++) {
        const lum = Math.round(0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2]);
        gray[p] = lum;
        hist[lum]++;
      }
      let cumulative = 0;
      const p90Target = Math.floor(gray.length * 0.88);
      let whitePoint = 245;
      for (let b = 0; b < 256; b++) {
        cumulative += hist[b];
        if (cumulative >= p90Target) {
          whitePoint = Math.max(165, b);
          break;
        }
      }

      for (let i = 0; i < pixels.length; i += 4) {
        let r = pixels[i];
        let g = pixels[i + 1];
        let b = pixels[i + 2];

        if (options.whitenBackground) {
          const factor = 255 / whitePoint;
          r = Math.min(255, r * factor);
          g = Math.min(255, g * factor);
          b = Math.min(255, b * factor);
        }

        // Apply contrast boost centered at 128
        r = Math.max(0, Math.min(255, (r - 128) * contrast + 128));
        g = Math.max(0, Math.min(255, (g - 128) * contrast + 128));
        b = Math.max(0, Math.min(255, (b - 128) * contrast + 128));

        if (options.grayscale) {
          const lum = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
          r = g = b = lum;
        }

        pixels[i] = Math.round(r);
        pixels[i + 1] = Math.round(g);
        pixels[i + 2] = Math.round(b);
      }
      ctx.putImageData(imageData, 0, 0);

      let outputCanvas = canvas;
      if (options.autoDeskew) {
        const skew = estimateSkewAngle(gray, canvas.width, canvas.height);
        if (Math.abs(skew) >= 0.5) {
          const rotated = document.createElement('canvas');
          rotated.width = canvas.width;
          rotated.height = canvas.height;
          const rCtx = rotated.getContext('2d');
          if (rCtx) {
            rCtx.fillStyle = '#ffffff';
            rCtx.fillRect(0, 0, rotated.width, rotated.height);
            rCtx.translate(rotated.width / 2, rotated.height / 2);
            rCtx.rotate((skew * Math.PI) / 180);
            rCtx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
            outputCanvas = rotated;
          }
        }
      }

      const jpegUrl = outputCanvas.toDataURL('image/jpeg', 0.9);
      const base64 = jpegUrl.slice(jpegUrl.indexOf(',') + 1);
      const jpegBytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
      const embedded = await outDoc.embedJpg(jpegBytes);
      const outPage = outDoc.addPage([baseViewport.width, baseViewport.height]);
      outPage.drawImage(embedded, { x: 0, y: 0, width: baseViewport.width, height: baseViewport.height });

      processed++;
      options.onProgress?.(processed, targetSet.size);
    }
  } finally {
    await pdfJs.destroy();
  }

  return outDoc.save();
}
