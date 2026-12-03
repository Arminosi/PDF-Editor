import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocale, t } from '../../i18n';
import { LanguageSwitcher } from '../Workspace/LanguageSwitcher';
import { ErrorMessage } from '../Feedback/ErrorMessage';
import { parsePrintPageRange, printPDFBytes } from '../../core/PDFPrint';
import './PrintDialog.css';

export interface PrintDialogProps {
  totalPages: number;
  currentPage: number;
  preparePDF: (includeAnnotations: boolean, signal: AbortSignal) => Promise<ArrayBuffer>;
  onClose: () => void;
}

export function PrintDialog({ totalPages, currentPage, preparePDF, onClose }: PrintDialogProps) {
  useLocale();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const [rangeMode, setRangeMode] = useState<'all' | 'current' | 'custom'>('all');
  const [customRange, setCustomRange] = useState(totalPages === 1 ? '1' : `1-${totalPages}`);
  const [includeAnnotations, setIncludeAnnotations] = useState(true);
  const [grayscale, setGrayscale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ completed: 0, total: 1 });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const el = dialogRef.current;
    el?.showModal();
    return () => {
      controllerRef.current?.abort();
      el?.close();
    };
  }, []);

  const handleClose = () => {
    controllerRef.current?.abort();
    onClose();
  };

  const handlePrint = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError(null);

    let pages: number[];
    try {
      if (rangeMode === 'all') pages = Array.from({ length: totalPages }, (_, i) => i + 1);
      else if (rangeMode === 'current') pages = [currentPage];
      else pages = parsePrintPageRange(customRange, totalPages);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('print.invalidRange'));
      return;
    }

    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    setProgress({ completed: 0, total: pages.length });

    try {
      const pdfData = await preparePDF(includeAnnotations, controller.signal);
      await printPDFBytes(pdfData, {
        pages,
        grayscale,
        signal: controller.signal,
        onProgress: (completed, total) => setProgress({ completed, total }),
      });
      onClose();
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : t('print.failed'));
      }
    } finally {
      setBusy(false);
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="print-dialog"
      aria-labelledby="print-dialog-title"
      onCancel={event => { event.preventDefault(); handleClose(); }}
      onKeyDown={event => event.stopPropagation()}
    >
      <header>
        <h2 id="print-dialog-title">{t('print.title')}</h2>
        <div className="dialog-language"><LanguageSwitcher /></div>
        <button type="button" aria-label={t('m.close.bbfa77')} onClick={handleClose}>×</button>
      </header>
      <form onSubmit={e => void handlePrint(e)}>
        <div className="print-dialog-body">
          <fieldset disabled={busy} className="print-fieldset">
            <legend>{t('print.pageRange')}</legend>
            <label className="print-radio">
              <input type="radio" name="print-range" checked={rangeMode === 'all'} onChange={() => setRangeMode('all')} />
              <span>{t('print.rangeAll', { total: totalPages })}</span>
            </label>
            <label className="print-radio">
              <input type="radio" name="print-range" checked={rangeMode === 'current'} onChange={() => setRangeMode('current')} />
              <span>{t('print.rangeCurrent', { page: currentPage })}</span>
            </label>
            <label className="print-radio">
              <input type="radio" name="print-range" checked={rangeMode === 'custom'} onChange={() => setRangeMode('custom')} />
              <span>{t('print.rangeCustom')}</span>
            </label>
            {rangeMode === 'custom' && (
              <input
                type="text"
                className="print-range-input"
                value={customRange}
                onChange={e => setCustomRange(e.target.value)}
                placeholder={t('print.rangePlaceholder')}
                aria-label={t('print.rangeCustom')}
              />
            )}
          </fieldset>

          <fieldset disabled={busy} className="print-fieldset">
            <legend>{t('print.options')}</legend>
            <label className="print-check">
              <input type="checkbox" checked={includeAnnotations} onChange={e => setIncludeAnnotations(e.target.checked)} />
              <span>{t('print.includeAnnotations')}</span>
            </label>
            <label className="print-check">
              <input type="checkbox" checked={grayscale} onChange={e => setGrayscale(e.target.checked)} />
              <span>{t('print.grayscale')}</span>
            </label>
          </fieldset>

          {busy && (
            <div className="print-progress" role="status">
              <progress max={progress.total} value={progress.completed} />
              <span>{t('print.preparing', { completed: progress.completed, total: progress.total })}</span>
            </div>
          )}
          {error && <div className="print-error" role="alert"><ErrorMessage error={error} /></div>}
        </div>
        <footer>
          <button type="button" onClick={handleClose}>{t('m.cancel.77dfd2')}</button>
          <button type="submit" className="print-primary" disabled={busy}>{t('print.action')}</button>
        </footer>
      </form>
    </dialog>
  );
}

export default PrintDialog;
