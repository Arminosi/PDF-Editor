import { useState } from 'react';
import { FileText, Plus, X } from 'lucide-react';
import { useLocale, t } from '../../i18n';
import { useTabStore } from '../../store/tabStore';
import './DocumentTabBar.css';

export const PAGE_DRAG_MIME = 'application/x-pdf-editor-pages';

interface DocumentTabBarProps {
  disabled?: boolean;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onOpenNewTab: () => void;
  onDropPagesOnTab: (targetTabId: string, sourcePages: number[]) => void;
}

export function DocumentTabBar({
  disabled = false,
  onSelectTab,
  onCloseTab,
  onOpenNewTab,
  onDropPagesOnTab,
}: DocumentTabBarProps) {
  useLocale();
  const tabs = useTabStore(state => state.tabs);
  const activeTabId = useTabStore(state => state.activeTabId);
  const [dropTabId, setDropTabId] = useState<string | null>(null);

  if (tabs.length === 0) return null;

  return (
    <div className="document-tab-bar" role="tablist" aria-label={t('tabs.barLabel')}>
      <div className="document-tabs-scroll">
        {tabs.map(tab => {
          const isActive = tab.id === activeTabId;
          const isDropTarget = dropTabId === tab.id && !isActive;
          return (
            <div
              key={tab.id}
              className={`document-tab ${isActive ? 'active' : ''} ${isDropTarget ? 'drop-target' : ''}`}
              onDragOver={event => {
                if (isActive || disabled) return;
                if (event.dataTransfer.types.includes(PAGE_DRAG_MIME)) {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'copy';
                  setDropTabId(tab.id);
                }
              }}
              onDragLeave={() => {
                if (dropTabId === tab.id) setDropTabId(null);
              }}
              onDrop={event => {
                setDropTabId(null);
                if (isActive || disabled) return;
                const raw = event.dataTransfer.getData(PAGE_DRAG_MIME);
                if (!raw) return;
                event.preventDefault();
                try {
                  const pages = JSON.parse(raw) as number[];
                  if (Array.isArray(pages) && pages.length) {
                    onDropPagesOnTab(tab.id, pages);
                  }
                } catch {
                  // Ignore malformed drop payload
                }
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={isActive}
                className="document-tab-select"
                disabled={disabled}
                title={tab.fileName}
                onClick={() => { if (!isActive) onSelectTab(tab.id); }}
              >
                <FileText size={13} />
                <span className="document-tab-name">{tab.fileName}</span>
                {tab.isDirty && <span className="document-tab-dirty" aria-label={t('tabs.unsaved')}>●</span>}
              </button>
              <button
                type="button"
                className="document-tab-close"
                disabled={disabled}
                title={t('tabs.close')}
                aria-label={t('tabs.close')}
                onClick={event => {
                  event.stopPropagation();
                  onCloseTab(tab.id);
                }}
              >
                <X size={12} />
              </button>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className="document-tab-new"
        disabled={disabled}
        onClick={onOpenNewTab}
        title={t('tabs.openNew')}
        aria-label={t('tabs.openNew')}
      >
        <Plus size={14} />
      </button>
    </div>
  );
}
