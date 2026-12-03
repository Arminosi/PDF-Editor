import { useRef, useState } from 'react';
import type { PDFPageProxy } from 'pdfjs-dist';
import { getEffectiveRotation } from '../../core/PDFRenderer';
import { recognizeImageRegion } from '../../ocr/recognizePDF';
import { createFreeTextAnnotation, useAnnotationStore } from '../../store/annotationStore';
import { showAppNotice } from '../../store/appDialogStore';
import { useLocale, t } from '../../i18n';
import './RegionOCRLayer.css';

interface RegionOCRLayerProps {
  page: PDFPageProxy;
  pageNumber: number;
  scale: number;
  rotation: number;
  active: boolean;
  onExit: () => void;
}

interface BoxRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function RegionOCRLayer({ page, pageNumber, scale, rotation, active, onExit }: RegionOCRLayerProps) {
  useLocale();
  const hostRef = useRef<HTMLDivElement>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const [selection, setSelection] = useState<BoxRect | null>(null);
  const [busy, setBusy] = useState(false);
  const [recognizedText, setRecognizedText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!active) return null;

  const effectiveRotation = getEffectiveRotation(page, rotation);
  const viewport = page.getViewport({ scale, rotation: effectiveRotation });

  const localCoords = (clientX: number, clientY: number) => {
    const bounds = hostRef.current?.getBoundingClientRect();
    if (!bounds) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(bounds.width, clientX - bounds.left)),
      y: Math.max(0, Math.min(bounds.height, clientY - bounds.top)),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || busy) return;
    if ((e.target as HTMLElement).closest('.region-ocr-popover')) return;
    e.preventDefault();
    e.stopPropagation();
    const pt = localCoords(e.clientX, e.clientY);
    startRef.current = pt;
    setSelection({ left: pt.x, top: pt.y, width: 0, height: 0 });
    setRecognizedText(null);
    setError(null);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!startRef.current) return;
    const pt = localCoords(e.clientX, e.clientY);
    setSelection({
      left: Math.min(startRef.current.x, pt.x),
      top: Math.min(startRef.current.y, pt.y),
      width: Math.abs(pt.x - startRef.current.x),
      height: Math.abs(pt.y - startRef.current.y),
    });
  };

  const handlePointerUp = async (e: React.PointerEvent<HTMLDivElement>) => {
    if (!startRef.current) return;
    const origin = startRef.current;
    startRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const end = localCoords(e.clientX, e.clientY);
    const box: BoxRect = {
      left: Math.min(origin.x, end.x),
      top: Math.min(origin.y, end.y),
      width: Math.abs(end.x - origin.x),
      height: Math.abs(end.y - origin.y),
    };
    if (box.width < 12 || box.height < 12) {
      setSelection(null);
      return;
    }
    setSelection(box);
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    setError(null);

    try {
      // Render page at 200 DPI equivalent for crisp OCR, then crop the selected region
      const ocrScale = Math.max(2, scale * 2);
      const hiViewport = page.getViewport({ scale: ocrScale, rotation: effectiveRotation });
      const ratioX = hiViewport.width / Math.max(1, viewport.width);
      const ratioY = hiViewport.height / Math.max(1, viewport.height);

      const fullCanvas = document.createElement('canvas');
      fullCanvas.width = Math.max(1, Math.round(hiViewport.width));
      fullCanvas.height = Math.max(1, Math.round(hiViewport.height));
      const fullCtx = fullCanvas.getContext('2d');
      if (!fullCtx) throw new Error('Canvas rendering unavailable.');
      fullCtx.fillStyle = '#ffffff';
      fullCtx.fillRect(0, 0, fullCanvas.width, fullCanvas.height);
      await page.render({ canvas: null, canvasContext: fullCtx, viewport: hiViewport }).promise;
      controller.signal.throwIfAborted();

      const cropCanvas = document.createElement('canvas');
      const sx = Math.max(0, Math.floor(box.left * ratioX));
      const sy = Math.max(0, Math.floor(box.top * ratioY));
      const sw = Math.max(1, Math.min(fullCanvas.width - sx, Math.ceil(box.width * ratioX)));
      const sh = Math.max(1, Math.min(fullCanvas.height - sy, Math.ceil(box.height * ratioY)));
      cropCanvas.width = sw;
      cropCanvas.height = sh;
      const cropCtx = cropCanvas.getContext('2d');
      if (!cropCtx) throw new Error('Canvas crop unavailable.');
      cropCtx.drawImage(fullCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

      const pngUrl = cropCanvas.toDataURL('image/png');
      const base64 = pngUrl.slice(pngUrl.indexOf(',') + 1);
      const pngBytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
      const result = await recognizeImageRegion(pngBytes, 'chi_sim+eng', controller.signal);
      setRecognizedText(result.text || '');
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : t('ocr.region.failed'));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async () => {
    if (!recognizedText) return;
    try {
      await navigator.clipboard.writeText(recognizedText);
      showAppNotice(t('textExport.copied'));
    } catch {
      setError(t('textExport.copyFailed'));
    }
  };

  const handleInsertTextBox = () => {
    if (!recognizedText || !selection) return;
    const [x1, y1] = viewport.convertToPdfPoint(selection.left, selection.top + selection.height);
    const [x2, y2] = viewport.convertToPdfPoint(selection.left + selection.width, selection.top);
    const rect: [number, number, number, number] = [
      Math.min(x1, x2),
      Math.min(y1, y2),
      Math.max(40, Math.abs(x2 - x1)),
      Math.max(24, Math.abs(y2 - y1)),
    ];
    useAnnotationStore.getState().addAnnotation(createFreeTextAnnotation(pageNumber, rect, recognizedText));
    showAppNotice(t('ocr.region.inserted'));
    setSelection(null);
    setRecognizedText(null);
    onExit();
  };

  return (
    <div
      ref={hostRef}
      className="region-ocr-layer"
      style={{ width: viewport.width, height: viewport.height }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={e => void handlePointerUp(e)}
    >
      {!selection && (
        <div className="region-ocr-banner" role="status">
          <span>{t('ocr.region.hint')}</span>
          <button type="button" onClick={e => { e.stopPropagation(); onExit(); }}>{t('m.cancel.77dfd2')}</button>
        </div>
      )}

      {selection && (
        <div
          className="region-ocr-box"
          style={{ left: selection.left, top: selection.top, width: selection.width, height: selection.height }}
        />
      )}

      {selection && (busy || recognizedText !== null || error) && (
        <div
          className="region-ocr-popover"
          style={{
            left: Math.min(Math.max(8, selection.left), Math.max(8, viewport.width - 300)),
            top: Math.min(selection.top + selection.height + 8, Math.max(8, viewport.height - 190)),
          }}
          onPointerDown={e => e.stopPropagation()}
        >
          {busy ? (
            <div className="region-ocr-status" role="status">{t('ocr.region.recognizing')}</div>
          ) : error ? (
            <div className="region-ocr-error" role="alert">{error}</div>
          ) : (
            <>
              <textarea
                rows={4}
                value={recognizedText ?? ''}
                onChange={e => setRecognizedText(e.target.value)}
                aria-label={t('ocr.region.resultLabel')}
                placeholder={t('ocr.region.empty')}
              />
              <div className="region-ocr-actions">
                <button type="button" disabled={!recognizedText} onClick={() => void handleCopy()}>{t('textExport.copy')}</button>
                <button type="button" className="primary" disabled={!recognizedText} onClick={handleInsertTextBox}>{t('ocr.region.insertTextBox')}</button>
                <button type="button" onClick={() => { setSelection(null); setRecognizedText(null); }}>{t('m.close.bbfa77')}</button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
