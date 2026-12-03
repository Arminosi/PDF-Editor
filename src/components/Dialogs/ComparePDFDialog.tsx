import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { useLocale, t } from '../../i18n';
import { LanguageSwitcher } from '../Workspace/LanguageSwitcher';
import { ErrorMessage } from '../Feedback/ErrorMessage';
import { loadPDFDocument } from '../../core/PDFDocument';
import { computeVisualDiff, diffPageTexts, type PageTextDiffResult } from '../../core/PDFCompare';
import { buildSearchText } from '../../utils/textSearch';
import './ComparePDFDialog.css';

export interface ComparePDFDialogProps {
  currentFileName: string;
  readCurrentPDF: (signal: AbortSignal) => Promise<{ data: Uint8Array; fileName: string }>;
  onClose: () => void;
}

type CompareViewMode = 'side-by-side' | 'visual-diff' | 'text-diff';

export function ComparePDFDialog({ currentFileName, readCurrentPDF, onClose }: ComparePDFDialogProps) {
  useLocale();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const leftCanvasRef = useRef<HTMLCanvasElement>(null);
  const rightCanvasRef = useRef<HTMLCanvasElement>(null);
  const diffCanvasRef = useRef<HTMLCanvasElement>(null);
  const leftScrollRef = useRef<HTMLDivElement>(null);
  const rightScrollRef = useRef<HTMLDivElement>(null);
  const syncingScroll = useRef(false);

  const [leftDoc, setLeftDoc] = useState<PDFDocumentProxy | null>(null);
  const [rightDoc, setRightDoc] = useState<PDFDocumentProxy | null>(null);
  const [rightFileName, setRightFileName] = useState<string>('');
  const [mode, setMode] = useState<CompareViewMode>('side-by-side');
  const [pageNumber, setPageNumber] = useState(1);
  const [scale, setScale] = useState(1.0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [textDiffs, setTextDiffs] = useState<PageTextDiffResult[]>([]);
  const [visualDiffPct, setVisualDiffPct] = useState<number | null>(null);

  useEffect(() => {
    const el = dialogRef.current;
    el?.showModal();
    const controller = new AbortController();
    let mounted = true;
    let openedLeft: PDFDocumentProxy | null = null;
    void (async () => {
      try {
        const { data } = await readCurrentPDF(controller.signal);
        const doc = await loadPDFDocument(new Uint8Array(data));
        if (!mounted) { await doc.destroy(); return; }
        openedLeft = doc;
        setLeftDoc(doc);
      } catch (cause) {
        if (mounted && !controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : t('compare.loadError'));
        }
      }
    })();
    return () => {
      mounted = false;
      controller.abort();
      el?.close();
      void openedLeft?.destroy();
    };
  }, [readCurrentPDF]);

  useEffect(() => {
    return () => {
      void rightDoc?.destroy();
    };
  }, [rightDoc]);

  const totalPages = Math.max(leftDoc?.numPages ?? 0, rightDoc?.numPages ?? 0);

  const handleChooseSecondFile = async (file: File) => {
    setLoading(true);
    setError(null);
    try {
      const buf = await file.arrayBuffer();
      const doc = await loadPDFDocument(new Uint8Array(buf));
      if (rightDoc) void rightDoc.destroy();
      setRightDoc(doc);
      setRightFileName(file.name);
      setPageNumber(1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('compare.loadSecondError'));
    } finally {
      setLoading(false);
    }
  };

  // Compute text diffs across all pages when both documents are loaded
  useEffect(() => {
    if (!leftDoc || !rightDoc) { setTextDiffs([]); return; }
    let cancelled = false;
    void (async () => {
      const count = Math.max(leftDoc.numPages, rightDoc.numPages);
      const list: PageTextDiffResult[] = [];
      for (let p = 1; p <= count; p++) {
        if (cancelled) return;
        let lText = '';
        let rText = '';
        if (p <= leftDoc.numPages) {
          const lp = await leftDoc.getPage(p);
          lText = buildSearchText((await lp.getTextContent()).items).text;
        }
        if (p <= rightDoc.numPages) {
          const rp = await rightDoc.getPage(p);
          rText = buildSearchText((await rp.getTextContent()).items).text;
        }
        list.push({ pageNumber: p, ...diffPageTexts(lText, rText) });
      }
      if (!cancelled) setTextDiffs(list);
    })();
    return () => { cancelled = true; };
  }, [leftDoc, rightDoc]);

  // Render canvases for side-by-side and visual diff
  useEffect(() => {
    if (!leftDoc || !rightDoc || mode === 'text-diff') return;
    let cancelled = false;
    void (async () => {
      try {
        const renderPage = async (doc: PDFDocumentProxy, p: number, target: HTMLCanvasElement) => {
          const ctx = target.getContext('2d', { willReadFrequently: true });
          if (!ctx) return null;
          if (p > doc.numPages) {
            target.width = 400;
            target.height = 520;
            ctx.fillStyle = '#f8f9fa';
            ctx.fillRect(0, 0, target.width, target.height);
            return ctx.getImageData(0, 0, target.width, target.height);
          }
          const page = await doc.getPage(p);
          const viewport = page.getViewport({ scale });
          target.width = Math.max(1, Math.round(viewport.width));
          target.height = Math.max(1, Math.round(viewport.height));
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, target.width, target.height);
          await page.render({ canvas: null, canvasContext: ctx, viewport }).promise;
          return ctx.getImageData(0, 0, target.width, target.height);
        };

        if (mode === 'side-by-side') {
          if (leftCanvasRef.current) await renderPage(leftDoc, pageNumber, leftCanvasRef.current);
          if (!cancelled && rightCanvasRef.current) await renderPage(rightDoc, pageNumber, rightCanvasRef.current);
        } else if (mode === 'visual-diff' && diffCanvasRef.current) {
          const tmpL = document.createElement('canvas');
          const tmpR = document.createElement('canvas');
          const lImg = await renderPage(leftDoc, pageNumber, tmpL);
          const rImg = await renderPage(rightDoc, pageNumber, tmpR);
          if (cancelled || !lImg || !rImg) return;
          const diff = computeVisualDiff(lImg.data, lImg.width, lImg.height, rImg.data, rImg.width, rImg.height);
          const outCanvas = diffCanvasRef.current;
          outCanvas.width = diff.width;
          outCanvas.height = diff.height;
          const outCtx = outCanvas.getContext('2d');
          if (outCtx) {
            const imgData = outCtx.createImageData(diff.width, diff.height);
            imgData.data.set(diff.data);
            outCtx.putImageData(imgData, 0, 0);
          }
          setVisualDiffPct(Math.round(diff.diffRatio * 10000) / 100);
        }
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : t('compare.renderError'));
      }
    })();
    return () => { cancelled = true; };
  }, [leftDoc, rightDoc, pageNumber, scale, mode]);

  const syncScroll = (source: 'left' | 'right') => {
    if (syncingScroll.current) return;
    const from = source === 'left' ? leftScrollRef.current : rightScrollRef.current;
    const to = source === 'left' ? rightScrollRef.current : leftScrollRef.current;
    if (!from || !to) return;
    syncingScroll.current = true;
    to.scrollTop = from.scrollTop;
    to.scrollLeft = from.scrollLeft;
    requestAnimationFrame(() => { syncingScroll.current = false; });
  };

  const changedPages = textDiffs.filter(d => d.hasChanges).map(d => d.pageNumber);
  const currentTextDiff = textDiffs.find(d => d.pageNumber === pageNumber);

  return (
    <dialog
      ref={dialogRef}
      className="compare-dialog"
      aria-labelledby="compare-title"
      onCancel={e => { e.preventDefault(); onClose(); }}
      onKeyDown={e => e.stopPropagation()}
    >
      <header>
        <div>
          <h2 id="compare-title">{t('compare.title')}</h2>
          <p>{t('compare.subtitle')}</p>
        </div>
        <div className="dialog-language"><LanguageSwitcher /></div>
        <button type="button" aria-label={t('m.close.bbfa77')} onClick={onClose}>×</button>
      </header>

      <div className="compare-toolbar">
        <div className="compare-files">
          <span className="compare-file-badge">{t('compare.docA')}: <strong>{currentFileName}</strong></span>
          <label className="compare-file-picker">
            <span>{rightFileName ? `${t('compare.docB')}: ${rightFileName}` : t('compare.chooseSecond')}</span>
            <input type="file" accept=".pdf,application/pdf" onChange={e => {
              const file = e.target.files?.[0]; e.target.value = '';
              if (file) void handleChooseSecondFile(file);
            }} />
          </label>
        </div>

        {rightDoc && (
          <div className="compare-controls">
            <div className="compare-mode-group" role="tablist" aria-label={t('compare.viewMode')}>
              <button type="button" role="tab" aria-selected={mode === 'side-by-side'} onClick={() => setMode('side-by-side')}>{t('compare.mode.sideBySide')}</button>
              <button type="button" role="tab" aria-selected={mode === 'visual-diff'} onClick={() => setMode('visual-diff')}>{t('compare.mode.visualDiff')}</button>
              <button type="button" role="tab" aria-selected={mode === 'text-diff'} onClick={() => setMode('text-diff')}>{t('compare.mode.textDiff')}</button>
            </div>

            <div className="compare-pager">
              <button type="button" disabled={pageNumber <= 1} onClick={() => setPageNumber(p => Math.max(1, p - 1))}>←</button>
              <span>{t('compare.pageOf', { page: pageNumber, total: totalPages })}</span>
              <button type="button" disabled={pageNumber >= totalPages} onClick={() => setPageNumber(p => Math.min(totalPages, p + 1))}>→</button>
              {mode !== 'text-diff' && (
                <>
                  <button type="button" onClick={() => setScale(s => Math.max(0.5, Math.round((s - 0.25) * 100) / 100))}>−</button>
                  <span>{Math.round(scale * 100)}%</span>
                  <button type="button" onClick={() => setScale(s => Math.min(2.5, Math.round((s + 0.25) * 100) / 100))}>+</button>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {rightDoc && (
        <div className="compare-summary-bar">
          <span>
            {changedPages.length > 0
              ? t('compare.changedPagesSummary', { count: changedPages.length })
              : t('compare.noTextChanges')}
          </span>
          {changedPages.length > 0 && (
            <div className="compare-jump-chips">
              {changedPages.slice(0, 15).map(p => (
                <button
                  key={p}
                  type="button"
                  className={p === pageNumber ? 'active' : ''}
                  onClick={() => setPageNumber(p)}
                >
                  {t('m.page.523251', { v0: p })}
                </button>
              ))}
            </div>
          )}
          {mode === 'visual-diff' && visualDiffPct !== null && (
            <span className="compare-visual-stat">{t('compare.pixelDiffPct', { pct: visualDiffPct })}</span>
          )}
        </div>
      )}

      {error && <div className="compare-error" role="alert"><ErrorMessage error={error} /></div>}

      <div className="compare-workspace">
        {!rightDoc ? (
          <div className="compare-empty">
            <p>{loading ? t('m.loading.pdf.3f59ed') : t('compare.emptyHint')}</p>
          </div>
        ) : mode === 'side-by-side' ? (
          <div className="compare-split-grid">
            <div className="compare-pane" ref={leftScrollRef} onScroll={() => syncScroll('left')}>
              <div className="compare-pane-label">{currentFileName}</div>
              <canvas ref={leftCanvasRef} className="compare-canvas" />
            </div>
            <div className="compare-pane" ref={rightScrollRef} onScroll={() => syncScroll('right')}>
              <div className="compare-pane-label">{rightFileName}</div>
              <canvas ref={rightCanvasRef} className="compare-canvas" />
            </div>
          </div>
        ) : mode === 'visual-diff' ? (
          <div className="compare-visual-pane">
            <div className="compare-legend">
              <span className="legend-removed">{t('compare.legendRemoved')}</span>
              <span className="legend-added">{t('compare.legendAdded')}</span>
              <span className="legend-modified">{t('compare.legendModified')}</span>
            </div>
            <canvas ref={diffCanvasRef} className="compare-canvas" />
          </div>
        ) : (
          <div className="compare-text-pane">
            {currentTextDiff ? (
              <>
                <div className="compare-text-stats">
                  <span className="stat-added">+{currentTextDiff.addedWords}</span>
                  <span className="stat-removed">−{currentTextDiff.removedWords}</span>
                </div>
                <div className="compare-text-content">
                  {currentTextDiff.segments.length === 0 ? (
                    <p>{t('compare.emptyPageText')}</p>
                  ) : (
                    currentTextDiff.segments.map((seg, idx) => (
                      <span key={idx} className={`diff-seg diff-${seg.kind}`}>{seg.text}</span>
                    ))
                  )}
                </div>
              </>
            ) : (
              <p>{t('m.loading.b04ba4')}</p>
            )}
          </div>
        )}
      </div>

      <footer>
        <button type="button" onClick={onClose}>{t('m.close.bbfa77')}</button>
      </footer>
    </dialog>
  );
}

export default ComparePDFDialog;
