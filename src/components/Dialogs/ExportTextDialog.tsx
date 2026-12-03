import { useEffect, useRef, useState } from 'react';
import { useLocale, t } from '../../i18n';
import { LanguageSwitcher } from '../Workspace/LanguageSwitcher';
import { ErrorMessage } from '../Feedback/ErrorMessage';
import { exportPDFToTextFormat, type TextExportFormat } from '../../core/DocumentTextExport';
import { downloadTextFile } from '../../annotations/AnnotationExporter';
import { parsePrintPageRange } from '../../core/PDFPrint';
import { showAppNotice } from '../../store/appDialogStore';
import './ExportTextDialog.css';

export interface ExportTextDialogProps {
  totalPages: number;
  currentPage: number;
  readPDF: (signal: AbortSignal) => Promise<{ data: Uint8Array; fileName: string }>;
  onClose: () => void;
}

export function ExportTextDialog({ totalPages, currentPage, readPDF, onClose }: ExportTextDialogProps) {
  useLocale();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const [format, setFormat] = useState<TextExportFormat>('markdown');
  const [pageRange, setPageRange] = useState(totalPages === 1 ? '1' : `1-${totalPages}`);
  const [includePageHeaders, setIncludePageHeaders] = useState(true);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ content: string; extension: string; mimeType: string; fileName: string } | null>(null);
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

  const handleGenerate = async () => {
    if (busy) return;
    setError(null);
    let pages: number[];
    try {
      pages = parsePrintPageRange(pageRange, totalPages);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('print.invalidRange'));
      return;
    }

    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    try {
      const { data, fileName } = await readPDF(controller.signal);
      const result = await exportPDFToTextFormat(new Uint8Array(data).buffer, {
        pages,
        format,
        includePageHeaders,
        signal: controller.signal,
      }, fileName);
      setPreview({ ...result, fileName });
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : t('textExport.failed'));
      }
    } finally {
      setBusy(false);
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  };

  const handleDownload = () => {
    if (!preview) return;
    const stem = preview.fileName.replace(/\.pdf$/i, '') || 'document';
    downloadTextFile(preview.content, `${stem}.${preview.extension}`, preview.mimeType);
    showAppNotice(t('textExport.downloaded', { fileName: `${stem}.${preview.extension}` }));
  };

  const handleCopy = async () => {
    if (!preview) return;
    try {
      await navigator.clipboard.writeText(preview.content);
      showAppNotice(t('textExport.copied'));
    } catch {
      setError(t('textExport.copyFailed'));
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="export-text-dialog"
      aria-labelledby="export-text-title"
      onCancel={e => { e.preventDefault(); handleClose(); }}
      onKeyDown={e => e.stopPropagation()}
    >
      <header>
        <div>
          <h2 id="export-text-title">{t('textExport.title')}</h2>
          <p>{t('textExport.subtitle')}</p>
        </div>
        <div className="dialog-language"><LanguageSwitcher /></div>
        <button type="button" aria-label={t('m.close.bbfa77')} onClick={handleClose}>×</button>
      </header>
      <div className="export-text-body">
        <div className="export-text-controls">
          <label>
            {t('textExport.formatLabel')}
            <select value={format} disabled={busy} onChange={e => setFormat(e.target.value as TextExportFormat)}>
              <option value="markdown">{t('textExport.format.markdown')}</option>
              <option value="txt">{t('textExport.format.txt')}</option>
              <option value="html">{t('textExport.format.html')}</option>
            </select>
          </label>
          <label>
            {t('m.pages.600584')}
            <div className="export-text-range-row">
              <input value={pageRange} disabled={busy} onChange={e => setPageRange(e.target.value)} />
              <button type="button" disabled={busy} onClick={() => setPageRange(totalPages === 1 ? '1' : `1-${totalPages}`)}>{t('m.all.pages.921a7e')}</button>
              <button type="button" disabled={busy} onClick={() => setPageRange(String(currentPage))}>{t('m.current.page.af778b')}</button>
            </div>
          </label>
          <label className="export-text-check">
            <input type="checkbox" checked={includePageHeaders} disabled={busy} onChange={e => setIncludePageHeaders(e.target.checked)} />
            <span>{t('textExport.includePageHeaders')}</span>
          </label>
        </div>

        <div className="export-text-actions-bar">
          <button type="button" className="export-text-primary" disabled={busy} onClick={() => void handleGenerate()}>
            {busy ? t('textExport.extracting') : t('textExport.extract')}
          </button>
          {preview && (
            <>
              <button type="button" onClick={() => void handleCopy()}>{t('textExport.copy')}</button>
              <button type="button" className="export-text-primary" onClick={handleDownload}>{t('textExport.download')}</button>
            </>
          )}
        </div>

        {error && <div className="export-text-error" role="alert"><ErrorMessage error={error} /></div>}

        {preview && (
          <textarea
            className="export-text-preview"
            readOnly
            value={preview.content}
            aria-label={t('textExport.previewLabel')}
          />
        )}
      </div>
      <footer>
        <button type="button" onClick={handleClose}>{t('m.close.bbfa77')}</button>
      </footer>
    </dialog>
  );
}

export default ExportTextDialog;
