import { SearchDocumentContext } from '../../utils/searchDocumentContext';
import { ErrorMessage } from '../Feedback/ErrorMessage';
import { translateMessage } from '../../i18n';
import { useLocale, t } from "../../i18n";
import { useContext, useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { useSearchStore, searchDocument, type SearchOptions, type SearchResult } from '../../store/searchStore';
import {
  highlightAllSearchMatches,
  markSearchMatchesForRedaction,
  replaceTextInDocument,
  SEARCH_REGEX_PRESETS,
} from '../../utils/searchActions';
import { showAppNotice } from '../../store/appDialogStore';
import { useUIStore } from '../../store/uiStore';
import './SearchDialog.css';

interface SearchDialogProps {
  document: PDFDocumentProxy;
  onNavigateToPage: (page: number) => void;
  onClose: () => void;
}

interface CompletedSearch {
  document: PDFDocumentProxy;
  query: string;
  options: SearchOptions;
  results: SearchResult[];
  error?: string;
}

export function SearchDialog({ document, onNavigateToPage, onClose }: SearchDialogProps) {
  useLocale();
  const source = useContext(SearchDocumentContext);
  const searchable = source ? source.document : document;
  const inputRef = useRef<HTMLInputElement>(null);
  const [completed, setCompleted] = useState<CompletedSearch | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showMatchList, setShowMatchList] = useState(false);
  const [replaceText, setReplaceText] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const {
    query, results, currentResultIndex, isSearching, options,
    setQuery, setResults, setCurrentResultIndex, setIsSearching, setOptions, nextResult, previousResult,
  } = useSearchStore();
  const isCurrent = !!searchable && completed?.document === searchable && completed.query === query && completed.options === options;
  const currentResults = isCurrent && completed.results === results ? results : [];

  useEffect(() => { inputRef.current?.focus(); }, []);

  useEffect(() => {
    const controller = new AbortController();
    setResults([]);
    setIsSearching(Boolean(query) && !source?.error);
    const timer = setTimeout(async () => {
      if (!query || !searchable) return;
      try {
        const found = await searchDocument(searchable, query, options, controller.signal);
        if (controller.signal.aborted) return;
        setResults(found);
        setCompleted({ document: searchable, query, options, results: found });
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error('Search error:', error);
        const empty: SearchResult[] = [];
        setResults(empty);
        const msg = error instanceof Error && error.message.startsWith('Invalid regular expression')
          ? error.message
          : 'Unable to search this document. Change the query to retry.';
        setCompleted({ document: searchable, query, options, results: empty, error: msg });
      } finally {
        if (!controller.signal.aborted) setIsSearching(false);
      }
    }, 300);
    return () => {
      controller.abort();
      clearTimeout(timer);
      setIsSearching(false);
    };
  }, [searchable, source?.error, query, options, setResults, setIsSearching]);

  useEffect(() => {
    if (!isCurrent || completed.results !== results) return;
    const result = results[currentResultIndex];
    if (result) onNavigateToPage(result.pageNumber);
  }, [isCurrent, completed, currentResultIndex, results, onNavigateToPage]);

  const handleHighlightAll = async () => {
    if (!searchable || !query || actionBusy) return;
    setActionBusy(true);
    setActionMessage(null);
    try {
      const count = await highlightAllSearchMatches(searchable, query, options);
      const msg = count ? t('search.action.highlighted', { count }) : t('m.no.matches.found.a68d28');
      setActionMessage(msg);
      if (count) showAppNotice(msg);
    } catch (err) {
      setActionMessage(err instanceof Error ? err.message : t('search.action.failed'));
    } finally {
      setActionBusy(false);
    }
  };

  const handleRedactAll = async () => {
    if (!searchable || !query || actionBusy) return;
    setActionBusy(true);
    setActionMessage(null);
    try {
      const count = await markSearchMatchesForRedaction(searchable, query, options);
      const msg = count ? t('search.action.redacted', { count }) : t('m.no.matches.found.a68d28');
      setActionMessage(msg);
      if (count) {
        useUIStore.getState().setWorkspace('protect');
        showAppNotice(msg);
      }
    } catch (err) {
      setActionMessage(err instanceof Error ? err.message : t('search.action.failed'));
    } finally {
      setActionBusy(false);
    }
  };

  const handleReplace = async (currentPageOnly: boolean) => {
    if (!searchable || !query || actionBusy) return;
    setActionBusy(true);
    setActionMessage(null);
    try {
      const activePage = currentPageOnly ? currentResults[currentResultIndex]?.pageNumber : undefined;
      const { replacedOccurrences } = await replaceTextInDocument(searchable, query, replaceText, options, activePage);
      const msg = replacedOccurrences
        ? t('search.action.replaced', { count: replacedOccurrences })
        : t('search.action.replaceNone');
      setActionMessage(msg);
      if (replacedOccurrences) showAppNotice(msg);
    } catch (err) {
      setActionMessage(err instanceof Error ? err.message : t('search.action.failed'));
    } finally {
      setActionBusy(false);
    }
  };

  const applyPreset = (pattern: string) => {
    if (!options.regex) setOptions({ regex: true });
    setQuery(pattern);
  };

  return (
    <div className="search-dialog" role="search" aria-label={t("m.document.search.ef750f")} onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'Escape') { event.preventDefault(); onClose(); }
    }}>
      <div className="search-input-row">
        <input
          ref={inputRef}
          type="text"
          aria-label={t("m.search.document.text.b75d58")}
          placeholder={t("m.search.in.document.afd43a")}
          value={query}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (currentResults.length) {
                if (event.shiftKey) previousResult();
                else nextResult();
              }
            }
          }}
          className="search-input"
        />
        <button onClick={previousResult} disabled={!currentResults.length} className="search-nav-btn" title={t("m.previous.shift.enter.fac0d0")} aria-label={t("m.previous.search.result.6ec78d")}>↑</button>
        <button onClick={nextResult} disabled={!currentResults.length} className="search-nav-btn" title={t("m.next.enter.fb0aa7")} aria-label={t("m.next.search.result.b2c6a2")}>↓</button>
        <button onClick={onClose} className="search-close-btn" title={t("m.close.esc.6ae84e")} aria-label={t("m.close.search.0906f9")}>✕</button>
      </div>
      <div className="search-options">
        <label className="search-option">
          <input type="checkbox" checked={options.caseSensitive} onChange={event => setOptions({ caseSensitive: event.target.checked })} />
          <span>{t("m.match.case.d18bbf")}</span>
        </label>
        <label className="search-option">
          <input type="checkbox" checked={options.wholeWord} onChange={event => setOptions({ wholeWord: event.target.checked })} />
          <span>{t("m.whole.word.6171b6")}</span>
        </label>
        <label className="search-option">
          <input type="checkbox" checked={Boolean(options.regex)} onChange={event => setOptions({ regex: event.target.checked })} />
          <span>{t("search.regex")}</span>
        </label>
        <button
          type="button"
          className={`search-toggle-btn ${showAdvanced ? 'active' : ''}`}
          onClick={() => setShowAdvanced(v => !v)}
        >
          {t('search.replaceAndBatch')}
        </button>
      </div>

      {showAdvanced && (
        <div className="search-advanced-panel">
          <div className="search-replace-row">
            <input
              type="text"
              className="search-input"
              value={replaceText}
              onChange={e => setReplaceText(e.target.value)}
              placeholder={t('search.replacePlaceholder')}
              aria-label={t('search.replacePlaceholder')}
            />
            <button
              type="button"
              className="search-action-btn"
              disabled={!currentResults.length || actionBusy}
              onClick={() => void handleReplace(true)}
            >
              {t('search.replacePage')}
            </button>
            <button
              type="button"
              className="search-action-btn primary"
              disabled={!currentResults.length || actionBusy}
              onClick={() => void handleReplace(false)}
            >
              {t('search.replaceAll')}
            </button>
          </div>
          <div className="search-batch-row">
            <button
              type="button"
              className="search-action-btn"
              disabled={!currentResults.length || actionBusy}
              onClick={() => void handleHighlightAll()}
            >
              {t('search.highlightAll')}
            </button>
            <button
              type="button"
              className="search-action-btn danger"
              disabled={!currentResults.length || actionBusy}
              onClick={() => void handleRedactAll()}
            >
              {t('search.redactAll')}
            </button>
          </div>
          <div className="search-presets-row">
            <span className="search-presets-label">{t('search.presetsLabel')}</span>
            {SEARCH_REGEX_PRESETS.map(preset => (
              <button
                key={preset.id}
                type="button"
                className="search-preset-chip"
                onClick={() => applyPreset(preset.pattern)}
              >
                {t(preset.labelKey)}
              </button>
            ))}
          </div>
          {actionMessage && <div className="search-action-status" role="status">{actionMessage}</div>}
        </div>
      )}

      <div className="search-status-row">
        <div className="search-status" role="status" aria-live="polite">
          {query && (source?.error ? t('search.editsFailed') : isSearching || !isCurrent ? t("m.searching.ba2b5a") : translateMessage(completed.error) || (
            currentResults.length ? t("m.of.matches.749f03", { v0: currentResultIndex + 1, v1: currentResults.length }) : t("m.no.matches.found.a68d28")
          ))}
        </div>
        {currentResults.length > 0 && (
          <button
            type="button"
            className="search-toggle-btn"
            onClick={() => setShowMatchList(v => !v)}
          >
            {showMatchList ? t('search.hideResults') : t('search.showResults')}
          </button>
        )}
      </div>

      {showMatchList && currentResults.length > 0 && (
        <ul className="search-results-list" aria-label={t('search.resultsList')}>
          {currentResults.slice(0, 200).map((item, idx) => (
            <li key={`${item.pageNumber}-${item.matchIndex}-${idx}`}>
              <button
                type="button"
                className={`search-result-item ${idx === currentResultIndex ? 'active' : ''}`}
                onClick={() => {
                  setCurrentResultIndex(idx);
                  onNavigateToPage(item.pageNumber);
                }}
              >
                <span className="search-result-page">{t('m.page.523251', { v0: item.pageNumber })}</span>
                <span className="search-result-snippet">{item.textContent}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {!!source?.error && <div className="search-index-error"><ErrorMessage error={source.error} operation="Search edited PDF" /><button onClick={source.retry}>{t('search.retry')}</button></div>}
      {!!source?.warning && <div className="search-index-error" role="status"><p>{t('search.partial', { pages: source.skippedPages?.join(', ') ?? '' })}</p><details><summary>{t('diagnostics.details')}</summary><ErrorMessage error={source.warning} operation="Search edited PDF" /></details><button onClick={source.retry}>{t('search.retry')}</button></div>}
    </div>
  );
}
