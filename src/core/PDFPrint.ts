export interface PrintPDFOptions {
  pages: number[];
  grayscale?: boolean;
  dpi?: number;
  signal?: AbortSignal;
  onProgress?: (completed: number, total: number) => void;
}

export function parsePrintPageRange(value: string, totalPages: number): number[] {
  const trimmed = value.trim();
  if (!trimmed) return Array.from({ length: totalPages }, (_, i) => i + 1);
  const pages = new Set<number>();
  for (const part of trimmed.split(',')) {
    const match = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(part);
    const start = Number(match?.[1]);
    const end = Number(match?.[2] ?? match?.[1]);
    if (!match || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end > totalPages) {
      throw new Error(`Enter pages from 1 to ${totalPages}, such as 1, 3-5.`);
    }
    for (let page = start; page <= end; page++) pages.add(page);
  }
  return [...pages].sort((a, b) => a - b);
}

/**
 * Renders the selected PDF pages at high DPI into an isolated print iframe and
 * triggers window.print() so unsaved edits/annotations and grayscale print reliably.
 */
export async function printPDFBytes(data: ArrayBuffer | Uint8Array, options: PrintPDFOptions): Promise<void> {
  const { pages, grayscale = false, dpi = 150, signal, onProgress } = options;
  signal?.throwIfAborted();
  if (!pages.length) throw new Error('Select at least one page to print.');

  const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data.slice(0));
  const { loadPDFDocument } = await import('./PDFDocument');
  const pdf = await loadPDFDocument(bytes);

  const rendered: Array<{ dataUrl: string; widthPt: number; heightPt: number }> = [];
  try {
    const scale = Math.max(1, Math.min(3, dpi / 72));
    for (let i = 0; i < pages.length; i++) {
      signal?.throwIfAborted();
      const pageNumber = pages[i];
      const page = await pdf.getPage(pageNumber);
      const baseViewport = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas rendering is unavailable for printing.');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas: null, canvasContext: ctx, viewport }).promise;
      if (grayscale) {
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        for (let offset = 0; offset < img.data.length; offset += 4) {
          const lum = Math.round(0.299 * img.data[offset] + 0.587 * img.data[offset + 1] + 0.114 * img.data[offset + 2]);
          img.data[offset] = lum;
          img.data[offset + 1] = lum;
          img.data[offset + 2] = lum;
        }
        ctx.putImageData(img, 0, 0);
      }
      rendered.push({
        dataUrl: canvas.toDataURL('image/png'),
        widthPt: baseViewport.width,
        heightPt: baseViewport.height,
      });
      onProgress?.(i + 1, pages.length);
    }
  } finally {
    await pdf.destroy();
  }

  signal?.throwIfAborted();

  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.setAttribute('aria-hidden', 'true');
  document.body.appendChild(iframe);

  try {
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    if (!doc || !win) throw new Error('Could not prepare the print frame.');
    doc.open();
    doc.write(`<!doctype html><html><head><style>
      @page { margin: 0; }
      html, body { margin: 0; padding: 0; background: #fff; }
      .print-page { page-break-after: always; break-after: page; display: flex; align-items: center; justify-content: center; width: 100%; height: 100vh; }
      .print-page:last-child { page-break-after: auto; break-after: auto; }
      .print-page img { max-width: 100%; max-height: 100%; object-fit: contain; display: block; }
    </style></head><body></body></html>`);
    doc.close();

    const loadPromises: Promise<void>[] = [];
    for (const item of rendered) {
      const wrapper = doc.createElement('div');
      wrapper.className = 'print-page';
      const img = doc.createElement('img');
      img.src = item.dataUrl;
      loadPromises.push(new Promise<void>(resolve => {
        img.onload = () => resolve();
        img.onerror = () => resolve();
      }));
      wrapper.appendChild(img);
      doc.body.appendChild(wrapper);
    }
    await Promise.all(loadPromises);
    signal?.throwIfAborted();
    win.focus();
    win.print();
  } finally {
    setTimeout(() => {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    }, 1500);
  }
}
