import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocale, t } from '../../i18n';
import { LanguageSwitcher } from '../Workspace/LanguageSwitcher';
import { ErrorMessage } from '../Feedback/ErrorMessage';
import {
  createNUpPDF,
  enhanceScannedPages,
  PAGE_SIZE_PRESETS,
  resizePDFPages,
  splitSpreadPages,
  type StandardPagePreset,
} from '../../core/PageLayoutTools';
import { parsePrintPageRange } from '../../core/PDFPrint';
import './PageLayoutDialog.css';

export type PageLayoutTab = 'resize' | 'nup' | 'spread' | 'enhance';

export interface PageLayoutDialogProps {
  totalPages: number;
  currentPage: number;
  initialTab?: PageLayoutTab;
  onApply: (label: string, transform: (data: ArrayBuffer, signal: AbortSignal) => Promise<Uint8Array>) => Promise<void>;
  onClose: () => void;
}

export function PageLayoutDialog({ totalPages, currentPage, initialTab = 'resize', onApply, onClose }: PageLayoutDialogProps) {
  useLocale();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const [tab, setTab] = useState<PageLayoutTab>(initialTab);
  const [pageRange, setPageRange] = useState(totalPages === 1 ? '1' : `1-${totalPages}`);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ completed: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Resize options
  const [resizePreset, setResizePreset] = useState<StandardPagePreset>('a4');
  const [resizeOrientation, setResizeOrientation] = useState<'auto' | 'portrait' | 'landscape'>('auto');
  const [resizeFit, setResizeFit] = useState<'contain' | 'stretch'>('contain');

  // N-up options
  const [pagesPerSheet, setPagesPerSheet] = useState<2 | 4 | 6 | 9>(2);
  const [nupPreset, setNupPreset] = useState<StandardPagePreset>('a4');
  const [nupOrientation, setNupOrientation] = useState<'landscape' | 'portrait'>('landscape');
  const [nupBorders, setNupBorders] = useState(true);
  const [nupBooklet, setNupBooklet] = useState(false);

  // Split spread options
  const [spreadDir, setSpreadDir] = useState<'vertical' | 'horizontal'>('vertical');
  const [spreadRtl, setSpreadRtl] = useState(false);
  const [spreadOnlyWide, setSpreadOnlyWide] = useState(true);

  // Scan enhance options
  const [whitenBg, setWhitenBg] = useState(true);
  const [contrastBoost, setContrastBoost] = useState(1.25);
  const [enhanceGrayscale, setEnhanceGrayscale] = useState(false);
  const [autoDeskew, setAutoDeskew] = useState(true);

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

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError(null);
    let pages: number[] | undefined;
    if (tab !== 'nup') {
      try {
        pages = parsePrintPageRange(pageRange, totalPages);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : t('print.invalidRange'));
        return;
      }
    }

    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    setProgress(null);

    try {
      if (tab === 'resize') {
        await onApply('Resize pages', (data, sig) => resizePDFPages(data, {
          preset: resizePreset,
          orientation: resizeOrientation,
          fit: resizeFit,
          pages,
          signal: sig,
        }));
      } else if (tab === 'nup') {
        await onApply(nupBooklet ? 'Booklet layout' : `${pagesPerSheet}-up layout`, (data, sig) => createNUpPDF(data, {
          pagesPerSheet,
          sheetPreset: nupPreset,
          orientation: nupOrientation,
          drawBorders: nupBorders,
          booklet: nupBooklet,
          signal: sig,
        }));
      } else if (tab === 'spread') {
        await onApply('Split spread pages', (data, sig) => splitSpreadPages(data, {
          direction: spreadDir,
          rtl: spreadRtl,
          onlyWidePages: spreadOnlyWide,
          pages,
          signal: sig,
        }));
      } else {
        const targetPages = pages ?? Array.from({ length: totalPages }, (_, i) => i + 1);
        setProgress({ completed: 0, total: targetPages.length });
        await onApply('Enhance scanned pages', (data, sig) => enhanceScannedPages(data, {
          pages: targetPages,
          whitenBackground: whitenBg,
          contrastBoost,
          grayscale: enhanceGrayscale,
          autoDeskew,
          signal: sig,
          onProgress: (completed, total) => setProgress({ completed, total }),
        }));
      }
      onClose();
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : t('pageLayout.failed'));
      }
    } finally {
      setBusy(false);
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="page-layout-dialog"
      aria-labelledby="page-layout-title"
      onCancel={e => { e.preventDefault(); handleClose(); }}
      onKeyDown={e => e.stopPropagation()}
    >
      <header>
        <div>
          <h2 id="page-layout-title">{t('pageLayout.title')}</h2>
          <p>{t('pageLayout.subtitle')}</p>
        </div>
        <div className="dialog-language"><LanguageSwitcher /></div>
        <button type="button" aria-label={t('m.close.bbfa77')} onClick={handleClose}>×</button>
      </header>

      <div className="page-layout-tabs" role="tablist" aria-label={t('pageLayout.title')}>
        <button type="button" role="tab" aria-selected={tab === 'resize'} disabled={busy} onClick={() => setTab('resize')}>{t('pageLayout.tab.resize')}</button>
        <button type="button" role="tab" aria-selected={tab === 'nup'} disabled={busy} onClick={() => setTab('nup')}>{t('pageLayout.tab.nup')}</button>
        <button type="button" role="tab" aria-selected={tab === 'spread'} disabled={busy} onClick={() => setTab('spread')}>{t('pageLayout.tab.spread')}</button>
        <button type="button" role="tab" aria-selected={tab === 'enhance'} disabled={busy} onClick={() => setTab('enhance')}>{t('pageLayout.tab.enhance')}</button>
      </div>

      <form onSubmit={e => void handleSubmit(e)}>
        <div className="page-layout-body">
          <fieldset disabled={busy} className="page-layout-fieldset">
            {tab !== 'nup' && (
              <label>
                {t('m.pages.600584')}
                <div className="page-layout-range">
                  <input value={pageRange} onChange={e => setPageRange(e.target.value)} />
                  <button type="button" onClick={() => setPageRange(totalPages === 1 ? '1' : `1-${totalPages}`)}>{t('m.all.pages.921a7e')}</button>
                  <button type="button" onClick={() => setPageRange(String(currentPage))}>{t('m.current.page.af778b')}</button>
                </div>
              </label>
            )}

            {tab === 'resize' && (
              <>
                <label>
                  {t('pageLayout.targetSize')}
                  <select value={resizePreset} onChange={e => setResizePreset(e.target.value as StandardPagePreset)}>
                    {(Object.keys(PAGE_SIZE_PRESETS) as StandardPagePreset[]).map(k => (
                      <option key={k} value={k}>{PAGE_SIZE_PRESETS[k].label}</option>
                    ))}
                  </select>
                </label>
                <label>
                  {t('m.orientation.86e4e3')}
                  <select value={resizeOrientation} onChange={e => setResizeOrientation(e.target.value as 'auto' | 'portrait' | 'landscape')}>
                    <option value="auto">{t('pageLayout.orientation.auto')}</option>
                    <option value="portrait">{t('m.portrait.92b6b1')}</option>
                    <option value="landscape">{t('m.landscape.7dc4be')}</option>
                  </select>
                </label>
                <label>
                  {t('pageLayout.fitMode')}
                  <select value={resizeFit} onChange={e => setResizeFit(e.target.value as 'contain' | 'stretch')}>
                    <option value="contain">{t('pageLayout.fit.contain')}</option>
                    <option value="stretch">{t('pageLayout.fit.stretch')}</option>
                  </select>
                </label>
              </>
            )}

            {tab === 'nup' && (
              <>
                <label className="page-layout-check">
                  <input type="checkbox" checked={nupBooklet} onChange={e => setNupBooklet(e.target.checked)} />
                  <span>{t('pageLayout.nup.booklet')}</span>
                </label>
                {!nupBooklet && (
                  <label>
                    {t('pageLayout.nup.perSheet')}
                    <select value={pagesPerSheet} onChange={e => setPagesPerSheet(Number(e.target.value) as 2 | 4 | 6 | 9)}>
                      <option value={2}>{t('pageLayout.nup.2up')}</option>
                      <option value={4}>{t('pageLayout.nup.4up')}</option>
                      <option value={6}>{t('pageLayout.nup.6up')}</option>
                      <option value={9}>{t('pageLayout.nup.9up')}</option>
                    </select>
                  </label>
                )}
                <label>
                  {t('pageLayout.targetSize')}
                  <select value={nupPreset} onChange={e => setNupPreset(e.target.value as StandardPagePreset)}>
                    {(Object.keys(PAGE_SIZE_PRESETS) as StandardPagePreset[]).map(k => (
                      <option key={k} value={k}>{PAGE_SIZE_PRESETS[k].label}</option>
                    ))}
                  </select>
                </label>
                <label>
                  {t('m.orientation.86e4e3')}
                  <select value={nupOrientation} onChange={e => setNupOrientation(e.target.value as 'landscape' | 'portrait')}>
                    <option value="landscape">{t('m.landscape.7dc4be')}</option>
                    <option value="portrait">{t('m.portrait.92b6b1')}</option>
                  </select>
                </label>
                <label className="page-layout-check">
                  <input type="checkbox" checked={nupBorders} onChange={e => setNupBorders(e.target.checked)} />
                  <span>{t('pageLayout.nup.drawBorders')}</span>
                </label>
              </>
            )}

            {tab === 'spread' && (
              <>
                <label>
                  {t('pageLayout.spread.direction')}
                  <select value={spreadDir} onChange={e => setSpreadDir(e.target.value as 'vertical' | 'horizontal')}>
                    <option value="vertical">{t('pageLayout.spread.vertical')}</option>
                    <option value="horizontal">{t('pageLayout.spread.horizontal')}</option>
                  </select>
                </label>
                <label className="page-layout-check">
                  <input type="checkbox" checked={spreadOnlyWide} onChange={e => setSpreadOnlyWide(e.target.checked)} />
                  <span>{t('pageLayout.spread.onlyWide')}</span>
                </label>
                {spreadDir === 'vertical' && (
                  <label className="page-layout-check">
                    <input type="checkbox" checked={spreadRtl} onChange={e => setSpreadRtl(e.target.checked)} />
                    <span>{t('pageLayout.spread.rtl')}</span>
                  </label>
                )}
              </>
            )}

            {tab === 'enhance' && (
              <>
                <label className="page-layout-check">
                  <input type="checkbox" checked={whitenBg} onChange={e => setWhitenBg(e.target.checked)} />
                  <span>{t('pageLayout.enhance.whiten')}</span>
                </label>
                <label>
                  {t('pageLayout.enhance.contrast', { value: contrastBoost.toFixed(2) })}
                  <input type="range" min="1" max="2" step="0.05" value={contrastBoost} onChange={e => setContrastBoost(Number(e.target.value))} />
                </label>
                <label className="page-layout-check">
                  <input type="checkbox" checked={enhanceGrayscale} onChange={e => setEnhanceGrayscale(e.target.checked)} />
                  <span>{t('print.grayscale')}</span>
                </label>
                <label className="page-layout-check">
                  <input type="checkbox" checked={autoDeskew} onChange={e => setAutoDeskew(e.target.checked)} />
                  <span>{t('pageLayout.enhance.deskew')}</span>
                </label>
              </>
            )}
          </fieldset>

          {progress && (
            <div className="page-layout-progress" role="status">
              <progress max={progress.total} value={progress.completed} />
              <span>{t('pageLayout.progress', { completed: progress.completed, total: progress.total })}</span>
            </div>
          )}
          {error && <div className="page-layout-error" role="alert"><ErrorMessage error={error} /></div>}
        </div>
        <footer>
          <button type="button" onClick={handleClose}>{t('m.cancel.77dfd2')}</button>
          <button type="submit" className="page-layout-primary" disabled={busy}>{busy ? t('pageLayout.applying') : t('m.apply.cfea41')}</button>
        </footer>
      </form>
    </dialog>
  );
}

export default PageLayoutDialog;
