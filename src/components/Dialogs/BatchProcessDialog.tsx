import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocale, t } from '../../i18n';
import { LanguageSwitcher } from '../Workspace/LanguageSwitcher';
import { ErrorMessage } from '../Feedback/ErrorMessage';
import { runBatchProcess, type BatchFileResult, type BatchOperationType } from '../../core/BatchProcessor';
import type { OCRLanguage } from '../../ocr/types';
import { downloadPDF } from '../../core/PDFManipulator';
import './BatchProcessDialog.css';

export interface BatchProcessDialogProps {
  onClose: () => void;
}

export function BatchProcessDialog({ onClose }: BatchProcessDialogProps) {
  useLocale();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [operation, setOperation] = useState<BatchOperationType>('compress');
  const [watermarkText, setWatermarkText] = useState('CONFIDENTIAL');
  const [watermarkOpacity, setWatermarkOpacity] = useState(0.25);
  const [userPassword, setUserPassword] = useState('');
  const [imageFormat, setImageFormat] = useState<'png' | 'jpeg'>('png');
  const [imageDpi, setImageDpi] = useState(150);
  const [ocrLanguage, setOcrLanguage] = useState<OCRLanguage>('chi_sim+eng');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ completed: 0, total: 0 });
  const [results, setResults] = useState<BatchFileResult[]>([]);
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

  const addFiles = (incoming: File[]) => {
    const pdfs = incoming.filter(f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
    if (!pdfs.length) return;
    setFiles(prev => [...prev, ...pdfs].slice(0, 50));
    setResults([]);
    setError(null);
  };

  const handleRun = async (event: FormEvent) => {
    event.preventDefault();
    if (!files.length || busy) return;
    if (operation === 'encrypt' && !userPassword.trim()) {
      setError(t('batch.passwordRequired'));
      return;
    }

    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    setError(null);
    setProgress({ completed: 0, total: files.length });

    try {
      const output = await runBatchProcess(files, {
        operation,
        watermarkText,
        watermarkOpacity,
        userPassword,
        imageFormat,
        imageDpi,
        ocrLanguage,
      }, {
        signal: controller.signal,
        onProgress: update => {
          setProgress({ completed: update.completed, total: update.total });
          setResults(update.results);
        },
      });

      setResults(output.results);
      if (output.singlePdf) {
        await downloadPDF(output.singlePdf.bytes, output.singlePdf.name);
      } else {
        const blob = new Blob([new Uint8Array(output.zipBytes)], { type: 'application/zip' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `pdf-batch-${operation}.zip`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : t('batch.failed'));
      }
    } finally {
      setBusy(false);
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="batch-dialog"
      aria-labelledby="batch-title"
      onCancel={e => { e.preventDefault(); handleClose(); }}
      onKeyDown={e => e.stopPropagation()}
    >
      <header>
        <div>
          <h2 id="batch-title">{t('batch.title')}</h2>
          <p>{t('batch.subtitle')}</p>
        </div>
        <div className="dialog-language"><LanguageSwitcher /></div>
        <button type="button" aria-label={t('m.close.bbfa77')} onClick={handleClose}>×</button>
      </header>
      <form onSubmit={e => void handleRun(e)}>
        <div className="batch-body">
          <fieldset disabled={busy} className="batch-fieldset">
            <label className="batch-file-input">
              <span>{t('batch.selectFiles')}</span>
              <input type="file" multiple accept=".pdf,application/pdf" onChange={e => {
                addFiles([...(e.target.files ?? [])]);
                e.target.value = '';
              }} />
            </label>

            {files.length > 0 && (
              <div className="batch-file-list">
                <div className="batch-file-list-head">
                  <span>{t('batch.fileCount', { count: files.length })}</span>
                  <button type="button" onClick={() => { setFiles([]); setResults([]); }}>{t('m.clear.719ea3')}</button>
                </div>
                <ul>
                  {files.map((file, idx) => {
                    const status = results[idx]?.status;
                    return (
                      <li key={`${file.name}-${idx}`}>
                        <span className="batch-file-name">{file.name}</span>
                        {status && <span className={`batch-status batch-status-${status}`}>{t(`batch.status.${status}`)}</span>}
                        <button
                          type="button"
                          onClick={() => setFiles(prev => prev.filter((_, i) => i !== idx))}
                          aria-label={t('m.remove.e96390')}
                        >
                          ×
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            <label>
              {t('batch.operationLabel')}
              <select value={operation} onChange={e => setOperation(e.target.value as BatchOperationType)}>
                <option value="compress">{t('batch.op.compress')}</option>
                <option value="watermark">{t('batch.op.watermark')}</option>
                <option value="encrypt">{t('batch.op.encrypt')}</option>
                <option value="to-images">{t('batch.op.toImages')}</option>
                <option value="ocr">{t('batch.op.ocr')}</option>
                <option value="merge">{t('batch.op.merge')}</option>
              </select>
            </label>

            {operation === 'watermark' && (
              <div className="batch-sub-options">
                <label>
                  {t('batch.watermarkText')}
                  <input value={watermarkText} onChange={e => setWatermarkText(e.target.value)} />
                </label>
                <label>
                  {t('m.opacity.f0fa69')} ({Math.round(watermarkOpacity * 100)}%)
                  <input type="range" min="0.1" max="0.9" step="0.05" value={watermarkOpacity} onChange={e => setWatermarkOpacity(Number(e.target.value))} />
                </label>
              </div>
            )}

            {operation === 'encrypt' && (
              <label>
                {t('batch.passwordLabel')}
                <input type="password" value={userPassword} onChange={e => setUserPassword(e.target.value)} />
              </label>
            )}

            {operation === 'to-images' && (
              <div className="batch-sub-options">
                <label>
                  {t('textExport.formatLabel')}
                  <select value={imageFormat} onChange={e => setImageFormat(e.target.value as 'png' | 'jpeg')}>
                    <option value="png">{t('batch.format.png')}</option>
                    <option value="jpeg">{t('batch.format.jpeg')}</option>
                  </select>
                </label>
                <label>
                  {t('batch.dpiLabel')}
                  <select value={imageDpi} onChange={e => setImageDpi(Number(e.target.value))}>
                    <option value={96}>{t('batch.dpiOption', { value: 96 })}</option>
                    <option value={150}>{t('batch.dpiOption', { value: 150 })}</option>
                    <option value={300}>{t('batch.dpiOption', { value: 300 })}</option>
                  </select>
                </label>
              </div>
            )}

            {operation === 'ocr' && (
              <label>
                {t('m.recognition.language.9f7dbf')}
                <select value={ocrLanguage} onChange={e => setOcrLanguage(e.target.value as OCRLanguage)}>
                  <option value="eng">{t('m.english.649df0')}</option>
                  <option value="chi_sim+eng">{t('m.simplified.chinese.english.c53863')}</option>
                  <option value="chi_tra+eng">{t('ocr.lang.chiTra')}</option>
                  <option value="jpn+eng">{t('ocr.lang.jpn')}</option>
                  <option value="kor+eng">{t('ocr.lang.kor')}</option>
                </select>
              </label>
            )}
          </fieldset>

          {busy && (
            <div className="batch-progress" role="status">
              <progress max={Math.max(1, progress.total)} value={progress.completed} />
              <span>{t('batch.processing', { completed: progress.completed, total: progress.total })}</span>
            </div>
          )}
          {error && <div className="batch-error" role="alert"><ErrorMessage error={error} /></div>}
        </div>
        <footer>
          <button type="button" onClick={handleClose}>{busy ? t('m.cancel.77dfd2') : t('m.close.bbfa77')}</button>
          <button type="submit" className="batch-primary" disabled={busy || !files.length}>{t('batch.start')}</button>
        </footer>
      </form>
    </dialog>
  );
}

export default BatchProcessDialog;
