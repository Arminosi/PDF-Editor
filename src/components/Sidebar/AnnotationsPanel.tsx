import { useMemo, useState } from 'react';
import { Trash2, Download, MessageSquare, Highlighter, Underline, Strikethrough, Pencil, Type, Stamp, Image as ImageIcon, Shapes } from 'lucide-react';
import { useLocale, t } from '../../i18n';
import { useAnnotationStore } from '../../store/annotationStore';
import { appConfirm, showAppNotice } from '../../store/appDialogStore';
import type { Annotation, AnnotationType } from '../../annotations/types';
import {
  annotationSummaryText,
  downloadTextFile,
  formatAnnotationsExport,
  groupAnnotationsByPage,
  type AnnotationExportFormat,
} from '../../annotations/AnnotationExporter';
import './AnnotationsPanel.css';

interface AnnotationsPanelProps {
  fileName?: string;
  onNavigateToPage: (page: number) => void;
}

const FILTER_GROUPS: Array<{ id: 'all' | 'markup' | 'notes' | 'text' | 'drawings' | 'media'; labelKey: string }> = [
  { id: 'all', labelKey: 'annotations.panel.filter.all' },
  { id: 'markup', labelKey: 'annotations.panel.filter.markup' },
  { id: 'notes', labelKey: 'annotations.panel.filter.notes' },
  { id: 'text', labelKey: 'annotations.panel.filter.text' },
  { id: 'drawings', labelKey: 'annotations.panel.filter.drawings' },
  { id: 'media', labelKey: 'annotations.panel.filter.media' },
];

function matchesGroup(type: AnnotationType, group: typeof FILTER_GROUPS[number]['id']): boolean {
  if (group === 'all') return true;
  if (group === 'markup') return type === 'highlight' || type === 'underline' || type === 'strikeout';
  if (group === 'notes') return type === 'sticky-note';
  if (group === 'text') return type === 'freetext';
  if (group === 'drawings') return type === 'ink' || type === 'line' || type === 'arrow' || type === 'rectangle' || type === 'ellipse';
  return type === 'stamp' || type === 'image';
}

function AnnotationIcon({ type }: { type: AnnotationType }) {
  switch (type) {
    case 'highlight': return <Highlighter size={14} />;
    case 'underline': return <Underline size={14} />;
    case 'strikeout': return <Strikethrough size={14} />;
    case 'sticky-note': return <MessageSquare size={14} />;
    case 'freetext': return <Type size={14} />;
    case 'ink': return <Pencil size={14} />;
    case 'stamp': return <Stamp size={14} />;
    case 'image': return <ImageIcon size={14} />;
    default: return <Shapes size={14} />;
  }
}

function annotationTypeLabelKey(type: AnnotationType): string {
  switch (type) {
    case 'highlight': return 'annotations.panel.type.highlight';
    case 'underline': return 'annotations.panel.type.underline';
    case 'strikeout': return 'annotations.panel.type.strikeout';
    case 'sticky-note': return 'annotations.panel.type.stickyNote';
    case 'freetext': return 'annotations.panel.type.freetext';
    case 'ink': return 'annotations.panel.type.ink';
    case 'rectangle': return 'annotations.panel.type.rectangle';
    case 'ellipse': return 'annotations.panel.type.ellipse';
    case 'line': return 'annotations.panel.type.line';
    case 'arrow': return 'annotations.panel.type.arrow';
    case 'stamp': return 'annotations.panel.type.stamp';
    case 'image': return 'annotations.panel.type.image';
  }
}

export function AnnotationsPanel({ fileName = 'document.pdf', onNavigateToPage }: AnnotationsPanelProps) {
  useLocale();
  const annotationsMap = useAnnotationStore(state => state.annotations);
  const selectedId = useAnnotationStore(state => state.selectedAnnotationId);
  const selectAnnotation = useAnnotationStore(state => state.selectAnnotation);
  const deleteAnnotation = useAnnotationStore(state => state.deleteAnnotation);
  const updateAnnotation = useAnnotationStore(state => state.updateAnnotation);

  const [filterGroup, setFilterGroup] = useState<typeof FILTER_GROUPS[number]['id']>('all');
  const [colorFilter, setColorFilter] = useState<string>('all');
  const [searchText, setSearchText] = useState('');
  const [exportFormat, setExportFormat] = useState<AnnotationExportFormat>('markdown');

  const allAnnotations = useMemo(() => {
    const items: Annotation[] = [];
    for (const list of annotationsMap.values()) items.push(...list);
    return items;
  }, [annotationsMap]);

  const colors = useMemo(() => {
    const set = new Set<string>();
    for (const item of allAnnotations) {
      if (item.color) set.add(item.color.toUpperCase());
    }
    return [...set];
  }, [allAnnotations]);

  const filtered = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return allAnnotations.filter(item => {
      if (!matchesGroup(item.type, filterGroup)) return false;
      if (colorFilter !== 'all' && item.color.toUpperCase() !== colorFilter) return false;
      if (q) {
        const hay = `${annotationSummaryText(item)} ${item.author ?? ''} ${item.type === 'sticky-note' ? (item.replies ?? []).map(r => r.content).join(' ') : ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allAnnotations, filterGroup, colorFilter, searchText]);

  const groups = useMemo(() => groupAnnotationsByPage(filtered), [filtered]);

  const handleLocate = (item: Annotation) => {
    onNavigateToPage(item.pageNumber);
    selectAnnotation(item.id);
    if (item.type === 'sticky-note' && !item.isOpen) {
      updateAnnotation(item.id, { isOpen: true });
    }
  };

  const handleExport = () => {
    if (!filtered.length) return;
    const { content, extension, mimeType } = formatAnnotationsExport(filtered, exportFormat, fileName);
    const stem = fileName.replace(/\.pdf$/i, '') || 'document';
    downloadTextFile(content, `${stem}-annotations.${extension}`, mimeType);
    showAppNotice(t('annotations.panel.exported', { count: filtered.length }));
  };

  const handleBulkDelete = async () => {
    if (!filtered.length) return;
    const confirmed = await appConfirm({
      title: t('annotations.panel.deleteAll'),
      message: t('annotations.panel.deleteAllConfirm', { count: filtered.length }),
      confirmLabel: t('m.delete.f6fdbe'),
      danger: true,
    });
    if (!confirmed) return;
    for (const item of filtered) deleteAnnotation(item.id);
  };

  return (
    <div className="annotations-panel">
      <div className="annotations-panel-header">
        <span className="annotations-panel-count">{t('annotations.panel.count', { count: filtered.length })}</span>
        <div className="annotations-panel-export">
          <select
            aria-label={t('annotations.panel.exportFormat')}
            value={exportFormat}
            onChange={e => setExportFormat(e.target.value as AnnotationExportFormat)}
          >
            <option value="markdown">{t('annotations.panel.format.markdown')}</option>
            <option value="txt">{t('annotations.panel.format.txt')}</option>
            <option value="json">{t('annotations.panel.format.json')}</option>
          </select>
          <button
            type="button"
            className="annotations-icon-btn"
            disabled={!filtered.length}
            onClick={handleExport}
            title={t('annotations.panel.export')}
            aria-label={t('annotations.panel.export')}
          >
            <Download size={14} />
          </button>
          <button
            type="button"
            className="annotations-icon-btn danger"
            disabled={!filtered.length}
            onClick={() => void handleBulkDelete()}
            title={t('annotations.panel.deleteAll')}
            aria-label={t('annotations.panel.deleteAll')}
          >
            <Trash2 size={14} />
          </button>
        </div>
      </div>

      <div className="annotations-panel-controls">
        <input
          type="search"
          className="annotations-search-input"
          value={searchText}
          onChange={e => setSearchText(e.target.value)}
          placeholder={t('annotations.panel.searchPlaceholder')}
          aria-label={t('annotations.panel.searchPlaceholder')}
        />
        <select
          className="annotations-filter-select"
          value={filterGroup}
          onChange={e => setFilterGroup(e.target.value as typeof FILTER_GROUPS[number]['id'])}
          aria-label={t('annotations.panel.filterType')}
        >
          {FILTER_GROUPS.map(g => (
            <option key={g.id} value={g.id}>{t(g.labelKey)}</option>
          ))}
        </select>
        {colors.length > 1 && (
          <div className="annotations-color-chips" role="group" aria-label={t('annotations.panel.filterColor')}>
            <button
              type="button"
              className={`color-chip all-chip ${colorFilter === 'all' ? 'active' : ''}`}
              onClick={() => setColorFilter('all')}
              title={t('annotations.panel.filter.all')}
            >
              {t('annotations.panel.filter.all')}
            </button>
            {colors.map(color => (
              <button
                key={color}
                type="button"
                className={`color-chip ${colorFilter === color ? 'active' : ''}`}
                style={{ backgroundColor: color }}
                onClick={() => setColorFilter(colorFilter === color ? 'all' : color)}
                aria-label={color}
                title={color}
              />
            ))}
          </div>
        )}
      </div>

      <div className="annotations-panel-list">
        {groups.length === 0 ? (
          <div className="annotations-panel-empty">
            {allAnnotations.length === 0 ? t('annotations.panel.empty') : t('annotations.panel.noMatches')}
          </div>
        ) : (
          groups.map(group => (
            <div key={group.pageNumber} className="annotations-page-group">
              <div className="annotations-page-heading">
                {t('m.page.523251', { v0: group.pageNumber })} ({group.items.length})
              </div>
              {group.items.map(item => {
                const summary = annotationSummaryText(item);
                const replyCount = item.type === 'sticky-note' ? (item.replies?.length ?? 0) : 0;
                return (
                  <div
                    key={item.id}
                    className={`annotation-card ${selectedId === item.id ? 'selected' : ''}`}
                  >
                    <button
                      type="button"
                      className="annotation-card-main"
                      onClick={() => handleLocate(item)}
                    >
                      <div className="annotation-card-top">
                        <span className="annotation-color-dot" style={{ backgroundColor: item.color }} />
                        <AnnotationIcon type={item.type} />
                        <span className="annotation-type-name">{t(annotationTypeLabelKey(item.type))}</span>
                        {replyCount > 0 && (
                          <span className="annotation-reply-badge">{t('annotations.panel.replies', { count: replyCount })}</span>
                        )}
                      </div>
                      {summary && <p className="annotation-card-text">{summary}</p>}
                      {item.author && <span className="annotation-card-meta">{item.author}</span>}
                    </button>
                    <button
                      type="button"
                      className="annotation-card-delete"
                      onClick={() => deleteAnnotation(item.id)}
                      title={t('m.delete.f6fdbe')}
                      aria-label={t('m.delete.f6fdbe')}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
